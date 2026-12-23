import { requestCurrentPreview, readReadyWatermarkPreviews } from '@/lib/watermarkProgressPg'
import { enqueueLargeWatermark,readReadyLargeWatermarks,requestCurrentLargeWatermark } from '@/lib/largeWatermarkPg'
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { r2 } from '@/lib/r2/client'
import { extractFolderShareAccessConfig, extractProjectShareAccessConfig, isFolderShareAccessGranted, isProjectShareAccessGranted } from '@/lib/shareAccess'
import { BoundedBufferCache } from '@/lib/boundedBufferCache'
import { supabase as internalSupabase } from '@/lib/supabase/server'
export const runtime = 'nodejs';

import { NextRequest } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import sharp from 'sharp'
import { getLatestVersionFiles, type PhotoFileRow } from '@/lib/photoVersions'
import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { hasLargeImage } from '@/lib/displayPolicy'
import { buildLegacyCopyFromPhotoFile, isPhotoFileCopyRow, resolveCopyPublicUrl, selectReadableCopy } from '@/lib/photoFileCopies'
import type { PhotoFileCopyRow } from '@/lib/photoFileCopies'
import { buildWatermarkedClientPreview } from '@/lib/clientPreviewAsset'
import { getWatermarkVersionSignature } from '@/lib/clientWatermark'
import type { Project } from '@/data/mockData'

type RouteContext = { params: Promise<{ id: string }> }

type JsonObject = Record<string, unknown>

type CacheEntry = {
  buffer: Buffer
  contentType: string
  filename: string
  expiresAt: number
}

type LogoCacheEntry = {
  buffer: Buffer
  aspectRatio: number
  expiresAt: number
}

type OriginalCopyFailureEntry = {
  reason: string
  expiresAt: number
}

const watermarkedImageCache = new BoundedBufferCache<CacheEntry>(12, 12 * 1024 * 1024)
const watermarkLogoCache = new BoundedBufferCache<LogoCacheEntry>(12, 6 * 1024 * 1024)
const watermarkLogoInflightCache = new Map<string, Promise<{ buffer: Buffer | null, cacheHit: boolean, status?: number, aspectRatio?: number }>>()
const originalCopyFailureCache = new Map<string, OriginalCopyFailureEntry>()
const CACHE_TTL_MS = 1000 * 60 * 10
const ORIGINAL_COPY_FAILURE_TTL_MS = 1000 * 60 * 30
// Interim legacy route safety guard. Production queued HD doesn't enter this
// path. Distinct oversized watermark renders are deferred to the capped media
// worker once available; never decode an 8k/120MiB source in the web process.
const WEB_RENDER_MAX_BYTES=12*1024*1024
const WEB_RENDER_MAX_PIXELS=24_000_000
let webRenderBusy=false
async function boundedResponseBuffer(response:Response,limit:number) {
  const size=Number(response.headers.get('content-length')||0)
  if (size>limit) {await response.body?.cancel().catch(()=>undefined);throw new Error('Image exceeds web render byte limit')}
  if (!response.body) throw new Error('Missing image body')
  const reader=response.body.getReader(), chunks:Buffer[]=[]
  let total=0
  try {
    for(;;){
      const next=await reader.read()
      if(next.done)break
      total+=next.value.byteLength
      if(total>limit)throw new Error('Image exceeds web render byte limit')
      chunks.push(Buffer.from(next.value))
    }
    if(size>0&&total!==size)throw new Error('Truncated image response')
    return Buffer.concat(chunks,total)
  } finally {await reader.cancel().catch(()=>undefined);reader.releaseLock()}
}
async function boundedLocalBuffer(file:string) {
  const stat=await fs.stat(file)
  if(!stat.isFile()||stat.size>WEB_RENDER_MAX_BYTES)throw new Error('Image exceeds web render byte limit')
  return boundedResponseBuffer(new Response(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>,{headers:{'Content-Length':String(stat.size)}}),WEB_RENDER_MAX_BYTES)
}
function sizeOf(file?:PhotoFileRow) {
  const read=(n:unknown)=>{const v=Number(n);return Number.isSafeInteger(v)&&v>0?v:undefined}
  return {width:read(file?.width),height:read(file?.height),bytes:read((file as {file_size_bytes?:unknown}|undefined)?.file_size_bytes)}
}
function provenSameHd(version:NonNullable<ReturnType<typeof getLatestVersionFiles>>) {
  const full=sizeOf(version.byBranch.original),display=sizeOf(version.byBranch.display)
  return [full.width,full.height,full.bytes,display.width,display.height,display.bytes].every(Boolean)
    && !hasLargeImage({full,display})
}
function canRenderInWeb(version:NonNullable<ReturnType<typeof getLatestVersionFiles>>,mode:'preview'|'download') {
  const selected=mode==='download'?version.byBranch.original:version.byBranch.display
  const size=sizeOf(selected)
  // Metadata may be absent on old displays; actual byte/pixel limits still
  // enforce those. Legacy large requires known dimensions and exact size.
  if(mode==='download'&&(!size.width||!size.height||!size.bytes))return false
  return Boolean(selected) && (size.bytes??0)<=WEB_RENDER_MAX_BYTES &&
    (size.width??0)*(size.height??0)<=WEB_RENDER_MAX_PIXELS
}


function msSince(startedAt: number) {
  return Date.now() - startedAt
}

function isDebugEnabled(request: NextRequest) {
  return request.nextUrl.searchParams.get('debug') === '1'
}

function buildDebugHeaders(debugEnabled: boolean, entries: Record<string, string | number | undefined>) {
  if (!debugEnabled) return {}
  return Object.fromEntries(
    Object.entries(entries)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)])
  )
}

function getSupabaseAdmin() {
  if (process.env.SNAPFLARE_POSTGREST_SOCKET) return internalSupabase
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing Supabase env')
  }

  return createClient(supabaseUrl, supabaseKey)
}

function getCacheKey(input: {
  photoId: string
  mode: 'preview' | 'download'
  versionNo: number
  watermarkVersionSignature?: string
  sourceKey?: string
}) {
  return JSON.stringify(input)
}

function resolvePublicRequestOrigin(request: NextRequest) {
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const host = request.headers.get('host')?.trim()
  const protocol = forwardedProto || request.nextUrl.protocol.replace(/:$/, '') || 'https'

  if (forwardedHost) return `${protocol}://${forwardedHost}`
  if (host) return `${protocol}://${host}`
  return request.nextUrl.origin
}

function resolveWatermarkLogoFetchUrl(request: NextRequest, projectId: string, logoUrl: string) {
  if (/^https?:\/\//i.test(logoUrl)) {
    try {
      const parsed = new URL(logoUrl)
      if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
        return parsed.toString()
      }
    } catch {
      // fall through to same-origin asset API
    }
  }

  return `${resolvePublicRequestOrigin(request)}/api/projects/${projectId}/assets/watermark_logo`
}

function asRecord(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : null
}

async function getNormalizedWatermarkLogoBuffer(input: {
  cacheKey: string
  logoUrl: string
}) {
  const cached = watermarkLogoCache.get(input.cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return { buffer: cached.buffer, aspectRatio: cached.aspectRatio, cacheHit: true }
  }

  const inflight = watermarkLogoInflightCache.get(input.cacheKey)
  if (inflight) {
    return inflight
  }

  const promise = (async () => {
    const logoRes = await fetch(input.logoUrl)
    if (!logoRes.ok) {
      return { buffer: null, cacheHit: false, status: logoRes.status }
    }

    const rawBuffer = await boundedResponseBuffer(logoRes,5*1024*1024)
    const normalized = sharp(rawBuffer,{limitInputPixels:8_000_000}).rotate().ensureAlpha().resize({ width: 1200, withoutEnlargement: true })
    const metadata = await normalized.metadata()
    const normalizedBuffer = await normalized
      .png({ compressionLevel: 6, adaptiveFiltering: false })
      .toBuffer()

    const aspectRatio = (metadata.width || 1) / Math.max(1, metadata.height || 1)

    watermarkLogoCache.set(input.cacheKey, {
      buffer: normalizedBuffer,
      aspectRatio,
      expiresAt: Date.now() + CACHE_TTL_MS,
    })

    return { buffer: normalizedBuffer, aspectRatio, cacheHit: false }
  })()

  watermarkLogoInflightCache.set(input.cacheKey, promise)
  try {
    return await promise
  } finally {
    watermarkLogoInflightCache.delete(input.cacheKey)
  }
}

function getOriginalCopyFailureKey(copy: PhotoFileCopyRow) {
  return [copy.storage_provider, copy.bucket_name || '', copy.storage_key].join('|')
}

function getCachedOriginalCopyFailure(copy: PhotoFileCopyRow) {
  const cached = originalCopyFailureCache.get(getOriginalCopyFailureKey(copy))
  if (!cached) return null
  if (cached.expiresAt <= Date.now()) {
    originalCopyFailureCache.delete(getOriginalCopyFailureKey(copy))
    return null
  }
  return cached
}

function rememberOriginalCopyFailure(copy: PhotoFileCopyRow, reason: string) {
  originalCopyFailureCache.set(getOriginalCopyFailureKey(copy), {
    reason,
    expiresAt: Date.now() + ORIGINAL_COPY_FAILURE_TTL_MS,
  })
}

function orderReadableCopies(copies: PhotoFileCopyRow[]): PhotoFileCopyRow[] {
  const available = copies.filter((copy) => copy.status === 'available' && typeof copy.storage_key === 'string' && copy.storage_key.trim())
  return [...available].sort((a, b) => {
    const suppressedDiff = Number(Boolean(getCachedOriginalCopyFailure(a))) - Number(Boolean(getCachedOriginalCopyFailure(b)))
    if (suppressedDiff !== 0) return suppressedDiff

    const primaryDiff = Number(Boolean(b.is_primary_read_source)) - Number(Boolean(a.is_primary_read_source))
    if (primaryDiff !== 0) return primaryDiff

    const healthScore = (copy: PhotoFileCopyRow) => {
      let score = 0
      if (!copy.last_error) score += 4
      if (copy.checksum_verified !== false) score += 2
      if (copy.size_verified !== false) score += 2
      return score
    }
    const healthDiff = healthScore(b) - healthScore(a)
    if (healthDiff !== 0) return healthDiff

    const providerRank = (copy: PhotoFileCopyRow) => {
      if (copy.storage_provider === 'local') return 2
      if (copy.storage_provider === 'r2') return 1
      return 0
    }
    const providerDiff = providerRank(b) - providerRank(a)
    if (providerDiff !== 0) return providerDiff

    return (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || '')
  })
}

function trimTrailingSlash(value: string) {
  return value.replace(/\/+$/, '')
}

function buildHolderProxyRenderUrl(input: {
  holderPublicBaseUrl: string | null
  currentRequestOrigin: string
  photoId: string
  mode: 'preview' | 'download'
}) {
  if (!input.holderPublicBaseUrl) return null
  const holderBase = trimTrailingSlash(input.holderPublicBaseUrl)
  const currentOrigin = trimTrailingSlash(input.currentRequestOrigin)
  if (!holderBase || holderBase === currentOrigin) return null
  return `${holderBase}/api/photos/${input.photoId}/client-render?mode=${input.mode}&disposition=inline`
}

async function readFromHolderProxy(url: string) {
  const readStartedAt = Date.now()
  const res = await fetch(url)
  if (!res.ok) return { buffer: null as Buffer | null, sourceReadMs: Date.now() - readStartedAt }
  return { buffer: await boundedResponseBuffer(res,WEB_RENDER_MAX_BYTES), sourceReadMs: Date.now() - readStartedAt }
}

async function loadPreferredImageSource(params: {
  mode: 'preview' | 'download'
  photoId: string
  latestVersion: ReturnType<typeof getLatestVersionFiles>
  currentRequestOrigin: string
  holderPublicBaseUrl: string | null
}) {
  const selectionStartedAt = Date.now()
  if (!params.latestVersion) {
    return {
      buffer: null as Buffer | null,
      sourceKey: '',
      sourceType: 'none' as const,
      fallbackMessage: null as string | null,
      timing: { sourceSelectMs: Date.now() - selectionStartedAt, sourceReadMs: 0 },
      debug: { hasOriginalBranch: false, originalCopyCount: 0, selectedOriginalCopy: null as Record<string, unknown> | null, originalReadFailure: null as string | null }
    }
  }

  if (params.mode === 'preview') {
    const displayFile = params.latestVersion.byBranch.display
    if (!displayFile) return { buffer: null, sourceKey: '', sourceType: 'none' as const, fallbackMessage: 'No display preview file found', timing: { sourceSelectMs: Date.now() - selectionStartedAt, sourceReadMs: 0 }, debug: { hasOriginalBranch: Boolean(params.latestVersion.byBranch.original), originalCopyCount: 0, selectedOriginalCopy: null, originalReadFailure: null } }
    const selectedDisplayCopy = selectReadableCopy(displayFile.file_copies?.length ? displayFile.file_copies : [buildLegacyCopyFromPhotoFile(displayFile)].filter(isPhotoFileCopyRow)).copy
    const sourceSelectMs = Date.now() - selectionStartedAt
    if (selectedDisplayCopy?.storage_provider === 'local' && selectedDisplayCopy.storage_key) {
      try {
        const readStartedAt = Date.now()
        const buffer = await boundedLocalBuffer(selectedDisplayCopy.storage_key)
        return { buffer, sourceKey: selectedDisplayCopy.storage_key, sourceType: 'display-local' as const, fallbackMessage: null, timing: { sourceSelectMs, sourceReadMs: Date.now() - readStartedAt }, debug: { hasOriginalBranch: Boolean(params.latestVersion.byBranch.original), originalCopyCount: 0, selectedOriginalCopy: null, originalReadFailure: null } }
      } catch {
        const holderProxyUrl = buildHolderProxyRenderUrl({ holderPublicBaseUrl: params.holderPublicBaseUrl, currentRequestOrigin: params.currentRequestOrigin, photoId: params.photoId, mode: 'preview' })
        if (holderProxyUrl) {
          const proxied = await readFromHolderProxy(holderProxyUrl)
          if (proxied.buffer) {
            return { buffer: proxied.buffer, sourceKey: holderProxyUrl, sourceType: 'display-holder-proxy' as const, fallbackMessage: null, timing: { sourceSelectMs, sourceReadMs: proxied.sourceReadMs }, debug: { hasOriginalBranch: Boolean(params.latestVersion.byBranch.original), originalCopyCount: 0, selectedOriginalCopy: null, originalReadFailure: null } }
          }
        }
        // continue to URL fallback
      }
    }
    const displayUrl = resolveCopyPublicUrl(selectedDisplayCopy)
    if (!displayUrl) return { buffer: null, sourceKey: '', sourceType: 'none' as const, fallbackMessage: 'Display preview source unavailable', timing: { sourceSelectMs, sourceReadMs: 0 }, debug: { hasOriginalBranch: Boolean(params.latestVersion.byBranch.original), originalCopyCount: 0, selectedOriginalCopy: null, originalReadFailure: null } }
    const readStartedAt = Date.now()
    const res = await fetch(displayUrl)
    if (!res.ok) return { buffer: null, sourceKey: displayUrl, sourceType: 'display' as const, fallbackMessage: 'Failed to fetch display preview', timing: { sourceSelectMs, sourceReadMs: Date.now() - readStartedAt }, debug: { hasOriginalBranch: Boolean(params.latestVersion.byBranch.original), originalCopyCount: 0, selectedOriginalCopy: null, originalReadFailure: null } }
    return { buffer: await boundedResponseBuffer(res,WEB_RENDER_MAX_BYTES), sourceKey: displayUrl, sourceType: 'display' as const, fallbackMessage: null, timing: { sourceSelectMs, sourceReadMs: Date.now() - readStartedAt }, debug: { hasOriginalBranch: Boolean(params.latestVersion.byBranch.original), originalCopyCount: 0, selectedOriginalCopy: null, originalReadFailure: null } }
  }

  const originalFile = params.latestVersion.byBranch.original
  const originalCopies = originalFile?.file_copies?.length
    ? originalFile.file_copies
    : [buildLegacyCopyFromPhotoFile(originalFile ?? {})].filter(isPhotoFileCopyRow)
  const orderedOriginalCopies = orderReadableCopies(originalCopies)
    .filter((copy) => !getCachedOriginalCopyFailure(copy))
  const selectedOriginalCopy = originalFile
    ? selectReadableCopy(originalCopies).copy
    : null
  let originalReadFailure: string | null = null
  let attemptedOriginalCopyDebug: Record<string, unknown> | null = null

  for (const candidateCopy of orderedOriginalCopies) {
    attemptedOriginalCopyDebug = {
      storage_provider: candidateCopy.storage_provider,
      status: candidateCopy.status,
      is_primary_read_source: candidateCopy.is_primary_read_source,
      storage_key: candidateCopy.storage_key,
    }

    if (candidateCopy.storage_provider === 'local' && candidateCopy.storage_key) {
      try {
        const readStartedAt = Date.now()
        const buffer = await boundedLocalBuffer(candidateCopy.storage_key)
        return { buffer, sourceKey: candidateCopy.storage_key, sourceType: 'local-original' as const, fallbackMessage: null, timing: { sourceSelectMs: msSince(selectionStartedAt), sourceReadMs: msSince(readStartedAt) }, debug: { hasOriginalBranch: Boolean(originalFile), originalCopyCount: originalCopies.length, selectedOriginalCopy: attemptedOriginalCopyDebug, originalReadFailure: null } }
      } catch (error) {
        const holderProxyUrl = buildHolderProxyRenderUrl({ holderPublicBaseUrl: params.holderPublicBaseUrl, currentRequestOrigin: params.currentRequestOrigin, photoId: params.photoId, mode: 'download' })
        if (holderProxyUrl) {
          const proxied = await readFromHolderProxy(holderProxyUrl)
          if (proxied.buffer) {
            return { buffer: proxied.buffer, sourceKey: holderProxyUrl, sourceType: 'holder-proxy-original' as const, fallbackMessage: null, timing: { sourceSelectMs: msSince(selectionStartedAt), sourceReadMs: proxied.sourceReadMs }, debug: { hasOriginalBranch: Boolean(originalFile), originalCopyCount: originalCopies.length, selectedOriginalCopy: attemptedOriginalCopyDebug, originalReadFailure: null } }
          }
        }
        originalReadFailure = error instanceof Error ? error.message : String(error)
        rememberOriginalCopyFailure(candidateCopy, originalReadFailure)
        console.warn('[client-render] original local copy read failed, trying next copy', {
          storageKey: candidateCopy.storage_key,
          error: originalReadFailure,
        })
        continue
      }
    }

    const originalUrl = resolveCopyPublicUrl(candidateCopy)
    if (!originalUrl) {
      originalReadFailure = 'original copy resolved to empty URL'
      continue
    }

    try {
      const readStartedAt = Date.now()
      const res = await fetch(originalUrl)
      if (res.ok) {
        return { buffer: await boundedResponseBuffer(res,WEB_RENDER_MAX_BYTES), sourceKey: originalUrl, sourceType: 'remote-original' as const, fallbackMessage: null, timing: { sourceSelectMs: msSince(selectionStartedAt), sourceReadMs: msSince(readStartedAt) }, debug: { hasOriginalBranch: Boolean(originalFile), originalCopyCount: originalCopies.length, selectedOriginalCopy: attemptedOriginalCopyDebug, originalReadFailure: null } }
      }
      originalReadFailure = `remote original fetch failed (${res.status})`
      if (res.status === 404 || res.status === 410) {
        rememberOriginalCopyFailure(candidateCopy, originalReadFailure)
      }
      console.warn('[client-render] original remote copy fetch failed, trying next copy', {
        storageKey: candidateCopy.storage_key,
        status: res.status,
      })
    } catch (error) {
      originalReadFailure = error instanceof Error ? error.message : String(error)
      rememberOriginalCopyFailure(candidateCopy, originalReadFailure)
      console.warn('[client-render] original remote copy request threw, trying next copy', {
        storageKey: candidateCopy.storage_key,
        error: originalReadFailure,
      })
    }
  }

  const sourceSelectMs = Date.now() - selectionStartedAt

  const originalCopyDebug = attemptedOriginalCopyDebug ?? (selectedOriginalCopy
    ? {
        storage_provider: selectedOriginalCopy.storage_provider,
        status: selectedOriginalCopy.status,
        is_primary_read_source: selectedOriginalCopy.is_primary_read_source,
        storage_key: selectedOriginalCopy.storage_key,
      }
    : null)

  return { buffer: null, sourceKey: '', sourceType: 'none' as const, fallbackMessage: 'Large original unavailable', timing: { sourceSelectMs, sourceReadMs: 0 }, debug: { hasOriginalBranch: Boolean(originalFile), originalCopyCount: originalCopies.length, selectedOriginalCopy: originalCopyDebug, originalReadFailure } }
}

async function hasPreferredImageSource(params: {
  mode: 'preview'|'download', photoId: string,
  latestVersion: NonNullable<ReturnType<typeof getLatestVersionFiles>>,
  currentRequestOrigin: string, holderPublicBaseUrl: string|null
}) {
  const branch=params.latestVersion.byBranch
  const head=async(url:string)=>{
    if (!url) return false
    try {
      const result=await fetch(url,{method:'HEAD',signal:AbortSignal.timeout(6000)})
      return result.ok
    } catch { return false }
  }
  const available=async(copy:PhotoFileCopyRow|null,mode:'preview'|'download')=>{
    if (!copy) return false
    if (copy.storage_provider==='local' && copy.storage_key) {
      try { if ((await fs.stat(copy.storage_key)).isFile()) return true } catch { /* holder fallback */ }
      const holder=buildHolderProxyRenderUrl({holderPublicBaseUrl:params.holderPublicBaseUrl,currentRequestOrigin:params.currentRequestOrigin,photoId:params.photoId,mode})
      if (holder && await head(holder)) return true
    }
    return head(resolveCopyPublicUrl(copy))
  }
  const copies=(file:PhotoFileRow)=>file.file_copies?.length ? file.file_copies : [buildLegacyCopyFromPhotoFile(file)].filter(isPhotoFileCopyRow)
  if (params.mode==='download') {
    if(branch.original)for (const copy of orderReadableCopies(copies(branch.original)).filter(x=>!getCachedOriginalCopyFailure(x))) {
      if (await available(copy,'download')) return true
    }
    return false
  }
  return branch.display ? available(selectReadableCopy(copies(branch.display)).copy,'preview') : false
}

async function streamUnwatermarked(params:{
  mode:'preview'|'download',disposition:'inline'|'attachment',photoId:string,
  latestVersion: NonNullable<ReturnType<typeof getLatestVersionFiles>>, request:NextRequest
}) {
  const file=params.mode==='download'?params.latestVersion.byBranch.original:params.latestVersion.byBranch.display
  if(!file)return null
  const copies=file.file_copies?.length?file.file_copies:[buildLegacyCopyFromPhotoFile(file)].filter(isPhotoFileCopyRow)
  const ordered=params.mode==='download'?orderReadableCopies(copies):[selectReadableCopy(copies).copy].filter(isPhotoFileCopyRow)
  const headers={'Content-Type':'image/jpeg','Content-Disposition':`${params.disposition}; filename*=UTF-8''${encodeURIComponent(params.photoId+'-'+params.mode+'.jpg')}`,'Cache-Control':'private, no-store','X-Watermark-Cache':'BYPASS'}
  for(const copy of ordered) {
    try {
      if(copy.storage_provider==='local'&&copy.storage_key){
        const info=await fs.stat(copy.storage_key)
        if(info.isFile())return new Response(Readable.toWeb(createReadStream(copy.storage_key,{signal:params.request.signal})) as ReadableStream<Uint8Array>,{headers:{...headers,'Content-Length':String(info.size)}})
      }
      const url=resolveCopyPublicUrl(copy)
      if(!url)continue
      const result=await fetch(url,{signal:params.request.signal})
      if(!result.ok||!result.body){await result.body?.cancel().catch(()=>undefined);continue}
      const length=result.headers.get('content-length')
      return new Response(result.body,{headers:{...headers,...(length?{'Content-Length':length}:{})}})
    }catch{ /* Try next authorized original copy. Never use display as large. */ }
  }
  return null
}

async function buildClientImage(request: NextRequest, context: RouteContext, headOnly = false) {
  const requestStartedAt = Date.now()
  const debugEnabled = isDebugEnabled(request)
  let releaseWebRender:(()=>void)|undefined
  try {
    const { id } = await context.params
    const supabase = getSupabaseAdmin()
    let mode:'preview'|'download' = request.nextUrl.searchParams.get('mode') === 'download' ? 'download' : 'preview'
    const disposition = request.nextUrl.searchParams.get('disposition') === 'attachment' ? 'attachment' : 'inline'

    const { data: photoRow, error: photoError } = await supabase
      .from('photos')
      .select('global_photo_id, project_id, folder_id, is_published')
      .is("metadata->>bin_id",null)
      .eq('global_photo_id', id)
      .maybeSingle()

    if (photoError) return Response.json({ error: photoError.message }, { status: 500 })
    if (!photoRow || photoRow.is_published !== true) return Response.json({ error: 'Photo is not available' }, { status: 403 })

    const { data: projectRow, error: projectError } = await supabase
      .from('projects')
      .select('project_assets, visual_settings')
      .eq('id', photoRow.project_id)
      .maybeSingle()

    if (projectError) return Response.json({ error: projectError.message }, { status: 500 })
    if (!projectRow) return Response.json({error:'Project unavailable'},{status:404})

    const visualSettings = asRecord(projectRow?.visual_settings)
    const projectAssets = asRecord(projectRow?.project_assets)
    const watermark = asRecord(visualSettings?.watermark) ?? {}
    const watermarkLogo = asRecord(projectAssets?.watermark_logo)
    const logoUrl = typeof watermarkLogo?.url === 'string' ? watermarkLogo.url : undefined
    const watermarkVersionSignature = getWatermarkVersionSignature({
      project_assets: (projectRow?.project_assets as Project['project_assets']) || undefined,
      visual_settings: (projectRow?.visual_settings as Project['visual_settings']) || undefined,
    } as Project)
    if (watermark.enabled && !logoUrl) return new Response(null,{status:503,headers:{'Cache-Control':'private, no-store'}})
    const watermarkEnabled = Boolean(watermark.enabled && logoUrl)

    const unavailable=()=>new Response(null,{status:503,headers:{'Cache-Control':'private, no-store','Retry-After':'2'}})
    const forbidden=()=>new Response(null,{status:403,headers:{'Cache-Control':'private, no-store'}})
    const project=String(photoRow.project_id)
    // All client-render paths are share endpoints, including full-size,
    // attachments, no-watermark and HEAD. Do not let those bypass access.
    const share=extractProjectShareAccessConfig(visualSettings)
    if (share.paused || (share.enabled && (!share.password_hash || !isProjectShareAccessGranted(request,project,share.password_hash)))) return forbidden()
    if (photoRow.folder_id) {
      const {data:folder,error}=await supabase.from('project_folders').select('access_mode,password_hash').eq('project_id',project).eq('id',photoRow.folder_id).maybeSingle()
      if (error || !folder) return forbidden()
      const access=extractFolderShareAccessConfig(folder)
      if (access.access_mode==='hidden' || (access.access_mode==='password_protected' &&
        (!access.password_hash || !isFolderShareAccessGranted(request,project,photoRow.folder_id,access.password_hash)))) return forbidden()
    }

    let selectedVersion:ReturnType<typeof getLatestVersionFiles>|undefined
    const loadFiles=async()=>{
      if(selectedVersion!==undefined)return selectedVersion
      const { data: fileRows, error: fileError } = await supabase
      .from('photo_files')
      .select('id, photo_id, branch_type, file_name, original_file_name, object_key, storage_provider, bucket_name, version_no, created_at, file_size_bytes, width, height, checksum_sha256, file_copies:photo_file_copies(id, photo_file_id, storage_provider, bucket_name, storage_key, status, checksum_verified, size_bytes, size_verified, is_primary_read_source, last_verified_at, last_error, created_at, updated_at)')
      .is("processing_meta->>bin_id",null)
      .eq('photo_id', id)
      .order('version_no', { ascending: false })
      .order('created_at', { ascending: false })


      if(fileError)throw new Error('Photo metadata unavailable')
      selectedVersion=getLatestVersionFiles((fileRows??[]) as PhotoFileRow[])
      return selectedVersion
    }
    if(mode==='download'){
      const version=await loadFiles()
      if(!version)return new Response(null,{status:404,headers:{'Cache-Control':'private, no-store'}})
      if(provenSameHd(version))mode='preview'
    }

    const queuedLarge=mode==='download'&&watermarkEnabled&&process.env.SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED==='true'
    if ((mode === 'preview' && watermarkEnabled && process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED === 'true')||queuedLarge) {
      try {
        const base=(process.env.R2_PUBLIC_BASE_URL || '').replace(/\/+$/,'')
        if (!base.startsWith('https://') || !/^[a-zA-Z0-9_-]+$/.test(id)) return unavailable()
        // GET can prioritize a photo. HEAD only looks up persisted metadata,
        // never schedules a render or downloads/decodes the source.
        let key:string|null|undefined
        if(queuedLarge){
          const entry={projectId:project,photoId:id,signature:watermarkVersionSignature,requirePublished:true}
          const unavailableLarge=(state:string)=>new Response(null,{status:503,headers:{'Cache-Control':'private, no-store','Retry-After':'3','X-Large-Render-State':state}})
          if(!headOnly&&request.nextUrl.searchParams.get('prepare')==='1'){
            const state=await enqueueLargeWatermark(entry)
            return new Response(null,{status:state==='ready'?200:state==='pending'?202:503,headers:{'Cache-Control':'private, no-store','Retry-After':'3','X-Large-Render-State':state}})
          }
          if(headOnly){
            key=(await readReadyLargeWatermarks([entry])).get(id)
            if(!key)return unavailableLarge('pending')
          }else{
            const result=await requestCurrentLargeWatermark(entry)
            key=result.key
            if(!key)return unavailableLarge(result.state)
          }
        }else{
          key=headOnly
            ? (await readReadyWatermarkPreviews([{projectId:project,photoId:id,signature:watermarkVersionSignature}])).get(id)
            : await requestCurrentPreview(project,id,watermarkVersionSignature)
        }
        const prefix=project+'/'+id+'/'+(queuedLarge?'client-large/':'client-preview/')
        if (!key?.startsWith(prefix) || !/^[0-9a-f-]{36}\/[0-9a-f-]{73}\.jpg$/.test(key.slice(prefix.length))) return unavailable()
        if (!queuedLarge && !headOnly && disposition==='inline') return new Response(null,{status:307,headers:{Location:base+'/'+key,'Cache-Control':'private, no-store'}})
        // The authorized lookup is only for a generated CURRENT watermarked
        // asset. Never sign a display/raw/original or accept a key from a client.
        const bucket=process.env.R2_BUCKET_NAME
        if (!bucket) return unavailable()
        const object={Bucket:bucket,Key:key}
        const filename=photoRow.global_photo_id+'-watermarked-'+(queuedLarge?'large':'preview')+'.jpg'
        const attachment=`${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`
        const headers={'Content-Type':'image/jpeg','Content-Disposition':attachment,'Cache-Control':'private, no-store','X-Image-Source':queuedLarge?'persisted-large-watermark':'persisted-watermark','X-Watermark-Cache':'PERSISTED'}
        if (headOnly) {
          const info=await r2.send(new HeadObjectCommand(object),{abortSignal:AbortSignal.timeout(6000)})
          const size=info.ContentLength
          if (!Number.isSafeInteger(size) || Number(size)<=0 || Number(size)>64*1024*1024 || info.ContentType!=='image/jpeg') return unavailable()
          return new Response(null,{headers:{...headers,'Content-Length':String(size)}})
        }
        // Only enable this capability after actual R2 response-disposition
        // acceptance. Streaming below guarantees an attachment until then.
        if(queuedLarge&&disposition==='inline'){
          // Large preview bytes bypass the VPS via a short-lived URL for the
          // authorized watermarked artifact (never the source asset).
          const url=await getSignedUrl(r2,new GetObjectCommand(object),{expiresIn:60})
          return new Response(null,{status:307,headers:{Location:url,'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}})
        }
        if (process.env.SNAPFLARE_WATERMARK_R2_ATTACHMENT_REDIRECT==='true') {
          const url=await getSignedUrl(r2,new GetObjectCommand({...object,ResponseContentDisposition:attachment,ResponseContentType:'image/jpeg',ResponseCacheControl:'private, no-store'}),{expiresIn:60})
          return new Response(null,{status:307,headers:{Location:url,'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}})
        }
        const obj=await r2.send(new GetObjectCommand(object),{abortSignal:request.signal})
        const size=obj.ContentLength
        if (!obj.Body || !Number.isSafeInteger(size) || Number(size)<=0 || Number(size)>64*1024*1024 || obj.ContentType!=='image/jpeg') {
          ;(obj.Body as {destroy?:()=>void}|undefined)?.destroy?.()
          return unavailable()
        }
        return new Response(obj.Body.transformToWebStream(),{headers:{...headers,'Content-Length':String(size)}})
      } catch { return unavailable() }
    }

    const { data: storageStateRow } = await supabase
      .from('project_storage_state')
      .select('location_mode, holder_node_id')
      .eq('project_id', photoRow.project_id)
      .maybeSingle()

    let holderPublicBaseUrl: string | null = null
    if (storageStateRow?.location_mode === 'node_local' && typeof storageStateRow.holder_node_id === 'string' && storageStateRow.holder_node_id) {
      const { data: holderNodeRow } = await supabase
        .from('storage_nodes')
        .select('public_base_url')
        .eq('id', storageStateRow.holder_node_id)
        .maybeSingle()
      holderPublicBaseUrl = typeof holderNodeRow?.public_base_url === 'string' ? holderNodeRow.public_base_url.replace(/\/+$/, '') : null
    }

    const latestVersion=await loadFiles()
    if(!latestVersion)return new Response(null,{status:404,headers:{'Cache-Control':'private, no-store'}})

    // Fail before allocating/decoding a legacy full-size render which cannot
    // fit a conservative web budget. Large preparation moves to the media
    // worker; no silent resolution downgrade on this path.
    if(watermarkEnabled&&!canRenderInWeb(latestVersion,mode))return new Response(null,{status:503,headers:{'Cache-Control':'private, no-store','Retry-After':'5','X-Large-Render-State':'resource-limit'}})

    // Metadata-only preflight for legacy preview/full-size. A successful HEAD
    // verifies available source and logo metadata, not the success of future
    // image decode/compositing. GET still fails closed if that render fails.
    if (headOnly) {
      const available=await hasPreferredImageSource({mode,photoId:id,latestVersion,currentRequestOrigin:resolvePublicRequestOrigin(request),holderPublicBaseUrl})
      if (!available) return new Response(null,{status:404,headers:{'Cache-Control':'private, no-store'}})
      if (watermarkEnabled) {
        const cached=watermarkLogoCache.get(project+':'+watermarkVersionSignature)
        if (!cached || cached.expiresAt<=Date.now()) {
          try {
            const logoHead=await fetch(resolveWatermarkLogoFetchUrl(request,project,logoUrl!),{method:'HEAD',signal:AbortSignal.timeout(6000)})
            if (!logoHead.ok) return unavailable()
          } catch { return unavailable() }
        }
      }
      return new Response(null,{headers:{'Content-Type':'image/jpeg','Cache-Control':'private, no-store'}})
    }
    if(!watermarkEnabled) {
      return (await streamUnwatermarked({mode,disposition,photoId:id,latestVersion,request}))
        ?? new Response(null,{status:404,headers:{'Cache-Control':'private, no-store'}})
    }
    if(webRenderBusy)return new Response(null,{status:503,headers:{'Cache-Control':'private, no-store','Retry-After':'3','X-Large-Render-State':'busy'}})
    webRenderBusy=true;releaseWebRender=()=>{webRenderBusy=false}
    // Avoid libvips retaining decoded image memory after this single render.
    sharp.cache(false);sharp.concurrency(1)
    const source = await loadPreferredImageSource({ mode, photoId: id, latestVersion, currentRequestOrigin: resolvePublicRequestOrigin(request), holderPublicBaseUrl })
    const debugSourceMeta = Buffer.from(JSON.stringify(source.debug ?? {})).toString('base64url')
    if (!source.buffer) {
      return Response.json({ error: source.fallbackMessage || 'Image source unavailable' }, { status: 404, headers: {
        'X-Debug-Source-Meta': debugSourceMeta,
        ...buildDebugHeaders(debugEnabled, {
          'X-Debug-Preview-Path': 'client-render',
          'X-Debug-Render-Mode': mode,
          'X-Debug-Image-Source': source.sourceType,
          'X-Debug-Watermark-Version': watermarkVersionSignature,
          'X-Debug-Source-Select-Ms': source.timing?.sourceSelectMs,
          'X-Debug-Source-Read-Ms': source.timing?.sourceReadMs,
          'X-Debug-Total-Ms': msSince(requestStartedAt),
        }),
      } })
    }

    if (debugEnabled) {
      console.debug('[client-render]', {
        photoId: id,
        mode,
        sourceType: source.sourceType,
        sourceKey: source.sourceKey,
        sourceSelectMs: source.timing?.sourceSelectMs ?? null,
        sourceReadMs: source.timing?.sourceReadMs ?? null,
      })
    }

    const sourceBuffer = source.buffer
    const versionNo = Number(latestVersion.versionNo ?? 1)
    const cacheKey = getCacheKey({
      photoId: id,
      mode,
      versionNo,
      watermarkVersionSignature,
      sourceKey: source.sourceKey,
    })

    const cached = mode==='preview'?watermarkedImageCache.get(cacheKey):undefined
    if (cached && cached.expiresAt > Date.now()) {
      return new Response(headOnly ? null : new Uint8Array(cached.buffer), {
        headers: {
          'Content-Type': cached.contentType,
          'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(cached.filename)}`,
          'Cache-Control': 'private, no-store',
          'X-Watermark-Cache': 'HIT',
          'X-Image-Source': source.sourceType,
          'X-Debug-Source-Meta': debugSourceMeta,
          ...buildDebugHeaders(debugEnabled, {
            'X-Debug-Preview-Path': 'client-render',
            'X-Debug-Preview-Source-Url': source.sourceKey,
            'X-Debug-Render-Mode': mode,
            'X-Debug-Image-Source': source.sourceType,
            'X-Debug-Watermark-Version': watermarkVersionSignature,
            'X-Debug-Source-Select-Ms': source.timing?.sourceSelectMs,
            'X-Debug-Source-Read-Ms': source.timing?.sourceReadMs,
            'X-Debug-Watermark-Fetch-Ms': 0,
            'X-Debug-Composite-Ms': 0,
            'X-Debug-Total-Ms': msSince(requestStartedAt),
          }),
          ...(source.fallbackMessage ? { 'X-Image-Fallback': source.fallbackMessage } : {}),
        },
      })
    }

    const logoFetchUrl = resolveWatermarkLogoFetchUrl(request, photoRow.project_id, logoUrl!)

    // Never return the unwatermarked source when a required watermark fails.
    const buildBypassResponse = () => new Response(null, {
      status: 503,
      headers: { 'Cache-Control': 'private, no-store', 'X-Watermark-Cache': 'ERROR' },
    })

    let logoResult: Awaited<ReturnType<typeof getNormalizedWatermarkLogoBuffer>>
    const watermarkFetchStartedAt = Date.now()
    const logoCacheKey = `${photoRow.project_id}:${watermarkVersionSignature}`
    try {
      logoResult = await getNormalizedWatermarkLogoBuffer({
        cacheKey: logoCacheKey,
        logoUrl: logoFetchUrl,
      })
    } catch {
      return buildBypassResponse()
    }
    const watermarkFetchMs = msSince(watermarkFetchStartedAt)
    if (!logoResult.buffer) {
      return buildBypassResponse()
    }
    const logoBuffer = logoResult.buffer

    let outputBuffer: Buffer
    const compositeStartedAt = Date.now()
    try {
      outputBuffer = await buildWatermarkedClientPreview({
        sourceBuffer,
        logoBuffer,
        logoAspectRatio: logoResult.aspectRatio,
        watermark,
        mode,
        maxInputPixels:WEB_RENDER_MAX_PIXELS,
      })
    } catch {
      return buildBypassResponse()
    }

    const compositeMs = msSince(compositeStartedAt)

    if (debugEnabled) {
      console.debug('[client-render]', {
        photoId: id,
        mode,
        sourceType: source.sourceType,
        sourceUrl: source.sourceKey,
        watermarkUrl: logoFetchUrl,
        watermarkCacheHit: logoResult.cacheHit,
        sourceSelectMs: source.timing?.sourceSelectMs ?? null,
        sourceReadMs: source.timing?.sourceReadMs ?? null,
        watermarkFetchMs,
        compositeMs,
        totalMs: msSince(requestStartedAt),
      })
    }

    const filename = `${photoRow.global_photo_id}-${mode === 'download' ? 'watermarked-large' : 'watermarked-preview'}.jpg`
    if(mode==='preview')watermarkedImageCache.set(cacheKey, {
      buffer: outputBuffer,
      contentType: 'image/jpeg',
      filename,
      expiresAt: Date.now() + CACHE_TTL_MS,
    })

    return new Response(headOnly ? null : new Uint8Array(outputBuffer), {
      headers: {
        'Content-Type': 'image/jpeg',
        'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'private, no-store',
        'X-Watermark-Cache': 'MISS',
        'X-Image-Source': source.sourceType,
        'X-Debug-Source-Meta': debugSourceMeta,
        ...buildDebugHeaders(debugEnabled, {
          'X-Debug-Preview-Path': 'client-render',
          'X-Debug-Preview-Source-Url': source.sourceKey,
          'X-Debug-Render-Mode': mode,
          'X-Debug-Image-Source': source.sourceType,
          'X-Debug-Watermark-Version': watermarkVersionSignature,
          'X-Debug-Source-Select-Ms': source.timing?.sourceSelectMs,
          'X-Debug-Source-Read-Ms': source.timing?.sourceReadMs,
          'X-Debug-Watermark-Url': logoFetchUrl,
          'X-Debug-Watermark-Fetch-Ms': watermarkFetchMs,
          'X-Debug-Composite-Ms': compositeMs,
          'X-Debug-Total-Ms': msSince(requestStartedAt),
        }),
        ...(source.fallbackMessage ? { 'X-Image-Fallback': source.fallbackMessage } : {}),
      },
    })
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Server error' }, { status: 500 })
  } finally {releaseWebRender?.()}
}

export async function GET(request: NextRequest, context: RouteContext) {
  return buildClientImage(request, context, false)
}

export async function HEAD(request: NextRequest, context: RouteContext) {
  return buildClientImage(request, context, true)
}
