import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'

import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import sharp from 'sharp'

import type { Project, ProjectAiRetouchConfig } from '@/data/mockData'
import {
  DEFAULT_AI_RETOUCH_CONFIG,
  buildRetouchServiceHeaders,
  extractProjectAiRetouchConfig,
  getCandidateLocalPaths,
} from '@/lib/aiRetouchConfig'
import {
  BRANCH_TYPE_CLIENT_PREVIEW,
  buildWatermarkedClientPreview,
  getClientPreviewFileName,
  getClientPreviewKey,
} from '@/lib/clientPreviewAsset'
import { getWatermarkVersionSignature } from '@/lib/clientWatermark'
import { canPublish } from '@/lib/liveGallery'
import { getFirstVersionFiles, getLatestVersionNo, type PhotoFileRow } from '@/lib/photoVersions'
import { invalidateProjectReadCaches } from '@/lib/projectReadCache'
import { r2 } from '@/lib/r2/client'
import { resolvePhotoPublicUrl } from '@/lib/resolvePhotoPublicUrl'
import { getPullWorkerStatus, isPullWorkerConfigured } from '@/lib/retouchWorkerStore'
import { supabase } from '@/lib/supabase/server'

export { DEFAULT_AI_RETOUCH_CONFIG, extractProjectAiRetouchConfig }

export function getRetouchServiceBaseUrl(): string {
  return (process.env.SNAPFLARE_RETOUCH_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '')
}

export function getRetouchServiceHeaders(extra?: Record<string, string>): Record<string, string> {
  return buildRetouchServiceHeaders(process.env.SNAPFLARE_RETOUCH_SECRET, extra)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function sha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, '_')
}

export async function checkRetouchServiceHealth(): Promise<{
  online: boolean
  disabled?: boolean
  mode?: 'pull' | 'http'
  workerName?: string
  lastSeenAt?: string
  baseUrl: string
  engineVersion?: string
  availablePresets?: string[]
  error?: string
}> {
  const baseUrl = getRetouchServiceBaseUrl()
  if (process.env.SNAPFLARE_RETOUCH_DISABLED === '1') return { online: false, disabled: true, baseUrl }

  const pullStatus = getPullWorkerStatus()
  if (pullStatus.online) {
    return {
      online: true,
      mode: 'pull',
      workerName: pullStatus.workerName,
      lastSeenAt: pullStatus.lastSeenAt,
      baseUrl: 'mac-worker',
      engineVersion: pullStatus.engineVersion || 'v5.1.2',
      availablePresets: ['clean_tech_cool', 'natural_commercial', 'clean_editorial'],
    }
  }

  const pullConfigured = await isPullWorkerConfigured()
  if (pullConfigured && !process.env.SNAPFLARE_RETOUCH_URL) {
    return {
      online: false,
      mode: 'pull',
      workerName: pullStatus.workerName,
      lastSeenAt: pullStatus.lastSeenAt,
      baseUrl: 'mac-worker',
      error: 'Mac worker offline',
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3500)
  try {
    const res = await fetch(`${baseUrl}/health`, {
      headers: getRetouchServiceHeaders(),
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!res.ok) {
      return { online: false, baseUrl, error: `HTTP ${res.status}` }
    }
    const data = (await res.json()) as Record<string, unknown>
    return {
      online: data.status === 'ok',
      baseUrl,
      engineVersion: typeof data.engine_version === 'string' ? data.engine_version : undefined,
      availablePresets: Array.isArray(data.available_presets)
        ? data.available_presets.filter((v): v is string => typeof v === 'string')
        : undefined,
    }
  } catch (err) {
    return {
      online: false,
      baseUrl,
      error: err instanceof Error ? err.message : 'Service unreachable',
    }
  } finally {
    clearTimeout(timer)
  }
}

async function findReadableLocalPath(objectKey: string): Promise<string | null> {
  for (const candidate of getCandidateLocalPaths(objectKey)) {
    try {
      await fs.access(candidate)
      return candidate
    } catch {
      // Try next candidate
    }
  }
  return null
}

async function readStoredPhotoBuffer(fileRow: PhotoFileRow): Promise<Buffer> {
  const provider = String(fileRow.storage_provider || '').trim().toLowerCase()
  const objectKey = String(fileRow.object_key || '').trim()

  if (provider === 'local' && objectKey) {
    for (const candidate of getCandidateLocalPaths(objectKey)) {
      try {
        const readLocal: (p: string) => Promise<Buffer> = fs.readFile
        return await readLocal(candidate)
      } catch {
        // Try next candidate
      }
    }
    throw new Error(`Local source photo file unavailable (${fileRow.id})`)
  }

  if (provider === 'r2' && objectKey) {
    const bucket = String(fileRow.bucket_name || process.env.R2_BUCKET_NAME || '')
    const base = (
      process.env.R2_PUBLIC_BASE_URL ||
      process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL ||
      ''
    ).replace(/\/+$/, '')
    const key = base && objectKey.startsWith(`${base}/`) ? objectKey.slice(base.length + 1) : objectKey
    if (bucket && key && !key.startsWith('http://') && !key.startsWith('https://')) {
      try {
        const res = await r2.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
        if (res.Body) {
          const bytes = await res.Body.transformToByteArray()
          return Buffer.from(bytes)
        }
      } catch {
        // Fall through to HTTP fetch
      }
    }
  }

  const publicUrl = resolvePhotoPublicUrl(fileRow as Record<string, unknown>)
  if (publicUrl && (publicUrl.startsWith('http://') || publicUrl.startsWith('https://'))) {
    const resp = await fetch(publicUrl, { cache: 'no-store' })
    if (resp.ok) {
      return Buffer.from(await resp.arrayBuffer())
    }
  }

  throw new Error(`Unable to read source photo file (${fileRow.id})`)
}

export async function resolveOriginalDownloadForWorker(
  fileRow: PhotoFileRow,
  projectId: string,
  photoId: string,
  fallbackDisplayRow?: PhotoFileRow | null,
): Promise<{ url: string; requiresWorkerAuth: boolean }> {
  const provider = String(fileRow.storage_provider || '').trim().toLowerCase()
  const objectKey = String(fileRow.object_key || '').trim()

  if (provider === 'local') {
    const localPath = objectKey ? await findReadableLocalPath(objectKey) : null
    if (localPath) {
      return {
        url: `/api/retouch-worker/file?projectId=${encodeURIComponent(projectId)}&photoId=${encodeURIComponent(photoId)}`,
        requiresWorkerAuth: true,
      }
    }
    if (
      fallbackDisplayRow &&
      fallbackDisplayRow.id !== fileRow.id &&
      String(fallbackDisplayRow.storage_provider || '').trim().toLowerCase() !== 'local'
    ) {
      return resolveOriginalDownloadForWorker(fallbackDisplayRow, projectId, photoId, null)
    }
    return {
      url: `/api/retouch-worker/file?projectId=${encodeURIComponent(projectId)}&photoId=${encodeURIComponent(photoId)}`,
      requiresWorkerAuth: true,
    }
  }

  if (provider === 'r2' && objectKey) {
    const bucket = String(fileRow.bucket_name || process.env.R2_BUCKET_NAME || '')
    const base = (
      process.env.R2_PUBLIC_BASE_URL ||
      process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL ||
      ''
    ).replace(/\/+$/, '')
    const key = base && objectKey.startsWith(`${base}/`) ? objectKey.slice(base.length + 1) : objectKey
    if (bucket && key && !key.startsWith('http://') && !key.startsWith('https://')) {
      try {
        const signed = await getSignedUrl(r2, new GetObjectCommand({ Bucket: bucket, Key: key }), {
          expiresIn: 300,
        })
        return { url: signed, requiresWorkerAuth: false }
      } catch {
        // Fall through to public URL or server proxy
      }
    }
  }

  const publicUrl = resolvePhotoPublicUrl(fileRow as Record<string, unknown>)
  if (publicUrl && (publicUrl.startsWith('http://') || publicUrl.startsWith('https://'))) {
    return { url: publicUrl, requiresWorkerAuth: false }
  }

  return {
    url: `/api/retouch-worker/file?projectId=${encodeURIComponent(projectId)}&photoId=${encodeURIComponent(photoId)}`,
    requiresWorkerAuth: true,
  }
}

export async function readOriginalPhotoBufferForWorker(
  projectId: string,
  photoId: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const [{ data: photoRow, error: photoErr }, { data: fileRows, error: filesErr }] = await Promise.all([
    supabase
      .from('photos')
      .select('global_photo_id')
      .eq('project_id', projectId)
      .eq('global_photo_id', photoId)
      .maybeSingle(),
    supabase
      .from('photo_files')
      .select('id, photo_id, branch_type, version_no, object_key, storage_provider, bucket_name, mime_type, processing_meta')
      .eq('photo_id', photoId)
      .is('processing_meta->>bin_id', null),
  ])
  if (photoErr || filesErr) throw photoErr || filesErr
  if (!photoRow) throw new Error('Photo not found')
  const typedFiles = (fileRows ?? []) as PhotoFileRow[]
  const firstVer = getFirstVersionFiles(typedFiles)
  const candidates: PhotoFileRow[] = []
  const seen = new Set<string>()
  for (const row of [firstVer?.byBranch.original, firstVer?.byBranch.display, ...typedFiles]) {
    if (row && !seen.has(row.id)) {
      seen.add(row.id)
      candidates.push(row)
    }
  }
  if (!candidates.length) throw new Error('Initial original file unavailable')

  let lastErr: unknown = null
  for (const sourceFile of candidates) {
    try {
      const buffer = await readStoredPhotoBuffer(sourceFile)
      const mimeType = String((sourceFile as Record<string, unknown>).mime_type || 'image/jpeg')
      return { buffer, mimeType }
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Initial original file unavailable')
}

async function uploadBufferToR2(key: string, body: Buffer): Promise<string> {
  await r2.send(
    new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME!,
      Key: key,
      Body: body,
      ContentType: 'image/jpeg',
    }),
  )
  const base = (
    process.env.R2_PUBLIC_BASE_URL ||
    process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL ||
    ''
  ).replace(/\/+$/, '')
  return `${base}/${key}`
}

export async function createWorkerStagedUpload(
  projectId: string,
  photoId: string,
  leaseId: string,
): Promise<{ uploadUrl: string; stagedObjectKey: string } | null> {
  const bucket = String(process.env.R2_BUCKET_NAME || '').trim()
  if (!bucket) return null
  const safeLease = leaseId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'lease'
  const stagedObjectKey = `_retouch-worker-staging/${projectId}/${photoId}/${safeLease}.jpg`
  try {
    const uploadUrl = await getSignedUrl(
      r2,
      new PutObjectCommand({
        Bucket: bucket,
        Key: stagedObjectKey,
        ContentType: 'image/jpeg',
      }),
      { expiresIn: 600 },
    )
    return { uploadUrl, stagedObjectKey }
  } catch {
    return null
  }
}

async function readAndDeleteWorkerStagedBuffer(
  projectId: string,
  photoId: string,
  stagedObjectKey: string,
): Promise<Buffer> {
  const expectedPrefix = `_retouch-worker-staging/${projectId}/${photoId}/`
  if (
    !stagedObjectKey.startsWith(expectedPrefix) ||
    stagedObjectKey.includes('..') ||
    !stagedObjectKey.endsWith('.jpg')
  ) {
    throw new Error('Invalid staged retouch object key')
  }
  const bucket = String(process.env.R2_BUCKET_NAME || '').trim()
  if (!bucket) throw new Error('R2_BUCKET_NAME not configured')
  try {
    const res = await r2.send(new GetObjectCommand({ Bucket: bucket, Key: stagedObjectKey }))
    if (!res.Body) throw new Error('Staged retouch object is empty')
    const bytes = await res.Body.transformToByteArray()
    return Buffer.from(bytes)
  } finally {
    await r2.send(new DeleteObjectCommand({ Bucket: bucket, Key: stagedObjectKey })).catch(() => undefined)
  }
}

async function buildThumbBuffer(buffer: Buffer): Promise<Buffer> {
  let quality = 82
  let output = await sharp(buffer)
    .rotate()
    .resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer()
  while (output.length > 100 * 1024 && quality > 40) {
    quality -= 8
    output = await sharp(buffer)
      .rotate()
      .resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer()
  }
  return output
}

async function maybeBuildWatermarkedPreview(params: {
  projectId: string
  photoId: string
  versionNo: number
  versionedBaseName: string
  originalFileName: string
  displayBuffer: Buffer
  projectRow: Record<string, unknown> | null
}) {
  const projectAssets = asRecord(params.projectRow?.project_assets) ?? {}
  const visualSettings = asRecord(params.projectRow?.visual_settings) ?? {}
  const watermark = asRecord(visualSettings.watermark) ?? {}
  const watermarkLogo = asRecord(projectAssets.watermark_logo)
  const logoUrl = typeof watermarkLogo?.url === 'string' ? watermarkLogo.url : undefined
  if (!watermark.enabled || !logoUrl) return null

  try {
    const logoRes = await fetch(logoUrl)
    if (!logoRes.ok) return null
    const logoBuffer = Buffer.from(await logoRes.arrayBuffer())
    const outputBuffer = await buildWatermarkedClientPreview({
      sourceBuffer: params.displayBuffer,
      logoBuffer,
      watermark,
      mode: 'preview',
    })
    const fileName = getClientPreviewFileName(params.versionedBaseName)
    const key = getClientPreviewKey({
      projectId: params.projectId,
      photoId: params.photoId,
      versionedBaseName: params.versionedBaseName,
    })
    const url = await uploadBufferToR2(key, outputBuffer)
    const meta = await sharp(outputBuffer).metadata()
    const watermarkSignature = getWatermarkVersionSignature({
      project_assets: (params.projectRow?.project_assets as Project['project_assets']) || undefined,
      visual_settings: (params.projectRow?.visual_settings as Project['visual_settings']) || undefined,
    } as Project)

    const { data, error } = await supabase
      .from('photo_files')
      .insert([
        {
          photo_id: params.photoId,
          branch_type: BRANCH_TYPE_CLIENT_PREVIEW,
          version_no: params.versionNo,
          variant_type: 1,
          file_name: fileName,
          original_file_name: params.originalFileName,
          storage_provider: 'r2',
          bucket_name: process.env.R2_BUCKET_NAME!,
          object_key: url,
          mime_type: 'image/jpeg',
          file_size_bytes: outputBuffer.length,
          width: meta.width ?? null,
          height: meta.height ?? null,
          checksum_sha256: sha256(outputBuffer),
          exif: {},
          processing_meta: {
            derived_from: 'ai_retouch',
            preset: 'client-preview-watermarked-v1',
            watermark_signature: watermarkSignature,
          },
          created_by: null,
        },
      ])
      .select('id')
      .single()

    return error || !data ? null : String(data.id)
  } catch {
    return null
  }
}

type UploadFiles = { originalId: string; displayId: string }

export async function retouchSinglePhoto(params: {
  projectId: string
  photoId: string
  config: ProjectAiRetouchConfig
  sessionId?: string
  runId?: string
  expectedFile?: UploadFiles
}): Promise<{
  photoId: string
  versionNo: number
  route: string
  qcPassed: boolean
  timingMs: number
  displayUrl: string
}> {
  const [{ data: photoRow, error: photoErr }, { data: fileRows, error: fileErr }, { data: projectRow }] =
    await Promise.all([
      supabase
        .from('photos')
        .select('global_photo_id, project_id, metadata, is_published, original_file_id, retouched_file_id')
        .eq('project_id', params.projectId)
        .eq('global_photo_id', params.photoId)
        .maybeSingle(),
      supabase
        .from('photo_files')
        .select(
          'id, photo_id, branch_type, version_no, file_name, original_file_name, object_key, storage_provider, bucket_name, created_at, processing_meta, exif',
        )
        .eq('photo_id', params.photoId)
        .is('processing_meta->>bin_id', null),
      supabase
        .from('projects')
        .select('project_assets, visual_settings')
        .eq('id', params.projectId)
        .maybeSingle(),
    ])

  if (photoErr || !photoRow) throw new Error(photoErr?.message || 'Photo not found')
  if (
    params.expectedFile &&
    (photoRow.original_file_id !== params.expectedFile.originalId ||
      photoRow.retouched_file_id !== params.expectedFile.displayId ||
      asRecord(photoRow.metadata)?.bin_id)
  ) {
    throw new Error('Photo changed while waiting for retouch')
  }
  if (fileErr || !fileRows || fileRows.length === 0)
    throw new Error(fileErr?.message || 'Photo files not found')

  const typedFiles = fileRows as PhotoFileRow[]
  // Always source from initial original (version 1) so repeated retouching NEVER compounds artifacts or touches original!
  const firstBundle = getFirstVersionFiles(typedFiles)
  const sourceFile = firstBundle?.byBranch.original ?? firstBundle?.byBranch.display ?? typedFiles[0]
  if (!sourceFile) throw new Error('Initial original file unavailable')

  let sourceBuffer: Buffer
  try {
    sourceBuffer = await readStoredPhotoBuffer(sourceFile)
  } catch (err) {
    const fallback = firstBundle?.byBranch.display
    if (fallback && fallback.id !== sourceFile.id) {
      sourceBuffer = await readStoredPhotoBuffer(fallback)
    } else {
      throw err
    }
  }
  const capturedAtRaw = asRecord(sourceFile.exif)?.captured_at
  const capturedTs =
    typeof capturedAtRaw === 'string' && !Number.isNaN(Date.parse(capturedAtRaw))
      ? Date.parse(capturedAtRaw) / 1000
      : undefined

  const baseUrl = getRetouchServiceBaseUrl()
  const resp = await fetch(`${baseUrl}/v1/retouch`, {
    signal: AbortSignal.timeout(120000),
    method: 'POST',
    headers: getRetouchServiceHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      image_base64: sourceBuffer.toString('base64'),
      max_edge: 1920,
      jpeg_quality: 91,
      preset: params.config.preset,
      intensity: params.config.intensity,
      skin_smooth_strength: params.config.skin_smooth_strength,
      enable_crop_2a: params.config.enable_crop_2a,
      enable_screen_moire: params.config.enable_screen_moire,
      session_id: params.sessionId || `project-${params.projectId}`,
      timestamp: capturedTs,
      return_mode: 'json_b64',
    }),
  })

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '')
    throw new Error(`Retouch service error (${resp.status}): ${errText.slice(0, 200)}`)
  }

  const payload = (await resp.json()) as RetouchServicePayload

  return persistRetouchedPhotoResult({
    projectId: params.projectId,
    photoId: params.photoId,
    config: params.config,
    payload,
    runId: params.runId,
    expectedFile: params.expectedFile,
    preloaded: { projectRow: asRecord(projectRow), photoRow, typedFiles, sourceFile },
  })
}

export type RetouchServicePayload = {
  engine_version?: string
  image_base64?: string
  staged_object_key?: string
  qc?: { passed?: boolean; warnings?: string[] }
  timing_ms?: { total?: number }
  params?: Record<string, unknown>
  screen_moire_meta?: Record<string, unknown>
}

export type WorkerCullDecision = {
  photo_id: string
  burst_id: number
  status: string
  burst_score: number
  reason: string
  quality?: { eye_open_score?: number; face_sharpness?: number; blink_state?: string }
}

export async function persistRetouchedPhotoResult(params: {
  projectId: string
  photoId: string
  config: ProjectAiRetouchConfig
  payload: RetouchServicePayload
  runId?: string
  expectedFile?: UploadFiles
  preloaded?: {
    projectRow: Record<string, unknown> | null
    photoRow: { global_photo_id: string; metadata?: unknown; original_file_id?: string | null; retouched_file_id?: string | null }
    typedFiles: PhotoFileRow[]
    sourceFile: PhotoFileRow
  }
}): Promise<{
  photoId: string
  versionNo: number
  route: string
  qcPassed: boolean
  timingMs: number
  displayUrl: string
}> {
  let projectRow = params.preloaded?.projectRow ?? null
  let photoRow = params.preloaded?.photoRow
  let typedFiles = params.preloaded?.typedFiles
  let sourceFile = params.preloaded?.sourceFile

  if (!photoRow || !typedFiles || !sourceFile) {
    const [{ data: pRow, error: projectErr }, { data: phRow, error: photoErr }, { data: fileRows, error: filesErr }] =
      await Promise.all([
        supabase
          .from('projects')
          .select('id, project_assets, visual_settings')
          .eq('id', params.projectId)
          .maybeSingle(),
        supabase
          .from('photos')
          .select('global_photo_id, project_id, metadata, original_file_id, retouched_file_id')
          .eq('global_photo_id', params.photoId)
          .eq('project_id', params.projectId)
          .maybeSingle(),
        supabase
          .from('photo_files')
          .select('id, photo_id, branch_type, version_no, variant_type, file_name, original_file_name, object_key, storage_provider, bucket_name, mime_type, file_size_bytes, width, height, exif, processing_meta')
          .eq('photo_id', params.photoId)
          .is('processing_meta->>bin_id', null),
      ])
    if (projectErr || photoErr || filesErr) throw projectErr || photoErr || filesErr
    if (!phRow) throw new Error('Photo not found')
    projectRow = asRecord(pRow)
    photoRow = phRow
    typedFiles = (fileRows ?? []) as PhotoFileRow[]
    const firstVer = getFirstVersionFiles(typedFiles)
    sourceFile = firstVer?.byBranch.original ?? firstVer?.byBranch.display ?? typedFiles[0]
    if (!sourceFile) throw new Error('Initial original file unavailable')
  }

  const { payload } = params
  let retouchedDisplayBuffer: Buffer
  if (typeof payload.staged_object_key === 'string' && payload.staged_object_key.trim()) {
    retouchedDisplayBuffer = await readAndDeleteWorkerStagedBuffer(
      params.projectId,
      params.photoId,
      payload.staged_object_key.trim(),
    )
  } else if (typeof payload.image_base64 === 'string' && payload.image_base64.length > 0) {
    retouchedDisplayBuffer = Buffer.from(payload.image_base64, 'base64')
  } else {
    throw new Error('Missing retouched image payload')
  }
  const thumbBuffer = await buildThumbBuffer(retouchedDisplayBuffer)

  const latestVer = getLatestVersionNo(typedFiles) ?? 1
  const nextVersionNo = latestVer + 1
  const origFileName = String(
    sourceFile.original_file_name || sourceFile.file_name || `${params.photoId}.jpg`,
  )
  const safeStem = sanitizeFileName(origFileName.replace(/\.[^.]+$/, '')) || params.photoId
  const versionedBaseName = `${safeStem}_ai_v${nextVersionNo}`
  const baseKey = `${params.projectId}/${params.photoId}`
  const thumbKey = `${baseKey}/thumb/${versionedBaseName}.jpg`
  const displayKey = `${baseKey}/display/${versionedBaseName}.jpg`

  const [thumbUrl, displayUrl, thumbMeta, displayMeta] = await Promise.all([
    uploadBufferToR2(thumbKey, thumbBuffer),
    uploadBufferToR2(displayKey, retouchedDisplayBuffer),
    sharp(thumbBuffer).metadata(),
    sharp(retouchedDisplayBuffer).metadata(),
  ])

  const aiMetaTag = {
    derived_from: 'ai_retouch',
    engine_version: payload.engine_version || 'unknown',
    preset: params.config.preset,
    intensity: params.config.intensity,
  }

  const { error: thumbInsertErr } = await supabase.from('photo_files').insert([
    {
      photo_id: params.photoId,
      branch_type: 'thumb',
      version_no: nextVersionNo,
      variant_type: 1,
      file_name: `${versionedBaseName}.jpg`,
      original_file_name: origFileName,
      storage_provider: 'r2',
      bucket_name: process.env.R2_BUCKET_NAME!,
      object_key: thumbUrl,
      mime_type: 'image/jpeg',
      file_size_bytes: thumbBuffer.length,
      width: thumbMeta.width ?? null,
      height: thumbMeta.height ?? null,
      checksum_sha256: sha256(thumbBuffer),
      exif: {},
      processing_meta: { ...aiMetaTag, kind: 'thumb' },
      created_by: null,
    },
  ])
  if (thumbInsertErr) throw new Error(thumbInsertErr.message)

  const { data: displayRow, error: displayInsertErr } = await supabase
    .from('photo_files')
    .insert([
      {
        photo_id: params.photoId,
        branch_type: 'display',
        version_no: nextVersionNo,
        variant_type: 1,
        file_name: `${versionedBaseName}.jpg`,
        original_file_name: origFileName,
        storage_provider: 'r2',
        bucket_name: process.env.R2_BUCKET_NAME!,
        object_key: displayUrl,
        mime_type: 'image/jpeg',
        file_size_bytes: retouchedDisplayBuffer.length,
        width: displayMeta.width ?? null,
        height: displayMeta.height ?? null,
        checksum_sha256: sha256(retouchedDisplayBuffer),
        exif: {},
        processing_meta: { ...aiMetaTag, kind: 'display' },
        created_by: null,
      },
    ])
    .select('id')
    .single()

  if (displayInsertErr || !displayRow)
    throw new Error(displayInsertErr?.message || 'Failed to save AI display file')

  await maybeBuildWatermarkedPreview({
    projectId: params.projectId,
    photoId: params.photoId,
    versionNo: nextVersionNo,
    versionedBaseName,
    originalFileName: origFileName,
    displayBuffer: retouchedDisplayBuffer,
    projectRow,
  })

  const existingMeta = asRecord(photoRow.metadata) ?? {}
  const sceneRoute = asRecord(asRecord(payload.params)?.scene_route)
  const cropInfo = asRecord(asRecord(payload.params)?.crop)
  const routeName = typeof sceneRoute?.route === 'string' ? sceneRoute.route : 'default_clean_adaptive'

  const nextMeta = {
    ...existingMeta,
    ai_retouch: {
      ...(params.runId ? { run_id: params.runId } : {}),
      engine_version: payload.engine_version || 'unknown',
      preset: params.config.preset,
      intensity: params.config.intensity,
      route: routeName,
      is_group_photo: sceneRoute?.is_group_photo === true,
      crop_applied: cropInfo?.applied === true,
      crop_deg: typeof cropInfo?.rotate_deg === 'number' ? cropInfo.rotate_deg : 0,
      moire_applied: asRecord(payload.screen_moire_meta)?.applied === true,
      qc_passed: payload.qc?.passed !== false,
      timing_ms: Number(payload.timing_ms?.total ?? 0),
      version_no: nextVersionNo,
      applied_at: new Date().toISOString(),
    },
  }

  let update = supabase
    .from('photos')
    .update({
      retouched_file_id: displayRow.id,
      metadata: nextMeta,
      updated_at: new Date().toISOString(),
    })
    .eq('global_photo_id', params.photoId)
    .eq('project_id', params.projectId)
  if (params.expectedFile) {
    update = update
      .eq('original_file_id', params.expectedFile.originalId)
      .eq('retouched_file_id', params.expectedFile.displayId)
      .is('metadata->>bin_id', null)
  }
  const { error: photoUpdateErr } = await update.select('global_photo_id').single()
  if (photoUpdateErr) throw new Error(photoUpdateErr.message)

  invalidateProjectReadCaches(params.projectId)

  return {
    photoId: params.photoId,
    versionNo: nextVersionNo,
    route: routeName,
    qcPassed: payload.qc?.passed !== false,
    timingMs: Number(payload.timing_ms?.total ?? 0),
    displayUrl,
  }
}

export async function revertPhotoAiRetouch(params: {
  projectId: string
  photoId: string
}): Promise<{ photoId: string; reverted: boolean }> {
  const [{ data: photoRow }, { data: fileRows }] = await Promise.all([
    supabase
      .from('photos')
      .select('global_photo_id, metadata, original_file_id')
      .eq('project_id', params.projectId)
      .eq('global_photo_id', params.photoId)
      .maybeSingle(),
    supabase
      .from('photo_files')
      .select('id, branch_type, version_no, object_key, storage_provider, bucket_name, processing_meta')
      .eq('photo_id', params.photoId),
  ])

  if (!photoRow || !fileRows) return { photoId: params.photoId, reverted: false }

  const aiFiles = fileRows.filter((row) => asRecord(row.processing_meta)?.derived_from === 'ai_retouch')
  if (aiFiles.length === 0) return { photoId: params.photoId, reverted: false }

  const base = (
    process.env.R2_PUBLIC_BASE_URL ||
    process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL ||
    ''
  ).replace(/\/+$/, '')
  for (const f of aiFiles) {
    if (f.storage_provider === 'r2' && f.bucket_name && typeof f.object_key === 'string') {
      const key =
        base && f.object_key.startsWith(`${base}/`) ? f.object_key.slice(base.length + 1) : f.object_key
      await r2
        .send(new DeleteObjectCommand({ Bucket: String(f.bucket_name), Key: key }))
        .catch(() => undefined)
    }
  }

  await supabase
    .from('photo_files')
    .delete()
    .in(
      'id',
      aiFiles.map((f) => f.id),
    )

  const remaining = fileRows.filter((row) => asRecord(row.processing_meta)?.derived_from !== 'ai_retouch')
  const fallbackDisplay =
    remaining.find((r) => r.branch_type === 'display') ??
    remaining.find((r) => r.branch_type === 'original') ??
    null

  const existingMeta = { ...(asRecord(photoRow.metadata) ?? {}) }
  delete existingMeta.ai_retouch

  await supabase
    .from('photos')
    .update({
      retouched_file_id: fallbackDisplay?.id ?? photoRow.original_file_id ?? null,
      metadata: existingMeta,
      updated_at: new Date().toISOString(),
    })
    .eq('global_photo_id', params.photoId)

  invalidateProjectReadCaches(params.projectId)
  return { photoId: params.photoId, reverted: true }
}

export async function cullAndRetouchProjectPhotos(params: {
  projectId: string
  photoIds: string[]
  config: ProjectAiRetouchConfig
  autoRetouchWinners: boolean
  forceRetouch?: boolean
  runId?: string
  expectedFiles?: ReadonlyMap<string, UploadFiles>
}): Promise<{
  total: number
  burstCount: number
  selectedCount: number
  culledBlink: number
  culledBlur: number
  culledDuplicate: number
  retouchedWinners: number
  errors: Array<{ photoId: string; error: string }>
}> {
  if (params.photoIds.length === 0) {
    return {
      total: 0,
      burstCount: 0,
      selectedCount: 0,
      culledBlink: 0,
      culledBlur: 0,
      culledDuplicate: 0,
      retouchedWinners: 0,
      errors: [],
    }
  }

  const [
    { data: projectRow, error: projectErr },
    { data: photoRows, error: photosErr },
    { data: fileRows, error: filesErr },
  ] = await Promise.all([
    supabase.from('projects').select('visual_settings').eq('id', params.projectId).maybeSingle(),
    supabase
      .from('photos')
      .select('global_photo_id, metadata, updated_at')
      .eq('project_id', params.projectId)
      .in('global_photo_id', params.photoIds),
    supabase
      .from('photo_files')
      .select(
        'id, photo_id, branch_type, version_no, object_key, storage_provider, bucket_name, created_at, exif, processing_meta',
      )
      .in('photo_id', params.photoIds)
      .is('processing_meta->>bin_id', null),
  ])

  if (projectErr || photosErr || filesErr) throw projectErr || photosErr || filesErr
  const filesByPhoto = new Map<string, PhotoFileRow[]>()
  for (const row of (fileRows ?? []) as PhotoFileRow[]) {
    const list = filesByPhoto.get(row.photo_id) ?? []
    list.push(row)
    filesByPhoto.set(row.photo_id, list)
  }

  // Sort chronologically by captured_at / created_at so consecutive bursts align with camera shutter order!
  const prepared: Array<{
    photoId: string
    timestamp: number
    fileRow: PhotoFileRow
    metadata: Record<string, unknown>
    updatedAt: string | null
  }> = []

  for (const p of photoRows ?? []) {
    const pid = String(p.global_photo_id)
    const fList = filesByPhoto.get(pid) ?? []
    const first = getFirstVersionFiles(fList)
    const src = first?.byBranch.display ?? first?.byBranch.original ?? fList[0]
    if (!src) continue
    const cap = asRecord(first?.byBranch.original?.exif)?.captured_at ?? asRecord(src.exif)?.captured_at
    const tsStr = typeof cap === 'string' && cap ? cap : String(src.created_at || p.updated_at || '')
    const ts = !Number.isNaN(Date.parse(tsStr)) ? Date.parse(tsStr) / 1000 : Date.now() / 1000
    prepared.push({
      photoId: pid,
      timestamp: ts,
      fileRow: src,
      metadata: asRecord(p.metadata) ?? {},
      updatedAt: p.updated_at,
    })
  }
  prepared.sort((a, b) => a.timestamp - b.timestamp || a.photoId.localeCompare(b.photoId))

  const cullItems: Array<{ photo_id: string; image_base64: string; timestamp: number }> = []
  const preparedIds = new Set(prepared.map((p) => p.photoId))
  const errors = params.photoIds
    .filter((id) => !preparedIds.has(id))
    .map((photoId) => ({ photoId, error: 'Photo unavailable' }))
  for (const item of prepared) {
    try {
      const buf = await sharp(await readStoredPhotoBuffer(item.fileRow))
        .rotate()
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 92 })
        .toBuffer()
      cullItems.push({
        photo_id: item.photoId,
        image_base64: buf.toString('base64'),
        timestamp: item.timestamp,
      })
    } catch (err) {
      errors.push({ photoId: item.photoId, error: err instanceof Error ? err.message : 'Read failed' })
    }
  }

  if (!cullItems.length) throw new Error('No readable photos to screen')
  const baseUrl = getRetouchServiceBaseUrl()
  const resp = await fetch(`${baseUrl}/v1/cull-batch`, {
    signal: AbortSignal.timeout(120000),
    method: 'POST',
    headers: getRetouchServiceHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      items: cullItems,
      max_gap_sec: 2.5,
      max_burst_span_sec: 5.5,
      max_burst_size: 7,
      burst_sim_threshold: 0.85,
      drop_single_blink: true,
    }),
  })
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '')
    throw new Error(`Cull service error (${resp.status}): ${txt.slice(0, 200)}`)
  }

  const cullRes = (await resp.json()) as {
    burst_count: number
    decisions: Array<{
      photo_id: string
      burst_id: number
      status: string
      burst_score: number
      reason: string
      quality?: { eye_open_score?: number; face_sharpness?: number; blink_state?: string }
    }>
  }

  const expected = new Set(cullItems.map((item) => item.photo_id))
  for (const decision of cullRes.decisions) {
    if (
      !expected.delete(decision.photo_id) ||
      ![
        'SELECTED_BEST',
        'SELECTED_BEST_FALLBACK',
        'CULLED_BLINK',
        'CULLED_BLUR',
        'CULLED_DUPLICATE',
      ].includes(decision.status)
    ) {
      throw new Error('Invalid screening decision')
    }
  }
  if (expected.size) throw new Error('Incomplete screening results')
  const prepMap = new Map(prepared.map((p) => [p.photoId, p]))
  const autoPublish = canPublish(asRecord(projectRow?.visual_settings) ?? undefined)
  let selectedCount = 0
  let culledBlink = 0
  let culledBlur = 0
  let culledDuplicate = 0
  let retouchedWinners = 0

  for (const dec of cullRes.decisions) {
    const p = prepMap.get(dec.photo_id)
    if (!p) continue
    const isSelected = dec.status === 'SELECTED_BEST' || dec.status === 'SELECTED_BEST_FALLBACK'
    if (isSelected) selectedCount += 1
    else if (dec.status === 'CULLED_BLINK') culledBlink += 1
    else if (dec.status === 'CULLED_BLUR') culledBlur += 1
    else culledDuplicate += 1

    const nextMeta = {
      ...p.metadata,
      ai_cull: {
        ...(params.runId ? { run_id: params.runId } : {}),
        status: dec.status,
        reason: dec.reason,
        burst_id: dec.burst_id,
        burst_score: dec.burst_score,
        eye_open_score: dec.quality?.eye_open_score ?? null,
        face_sharpness: dec.quality?.face_sharpness ?? null,
        blink_state: dec.quality?.blink_state ?? null,
        updated_at: new Date().toISOString(),
      },
    }

    // Automatic screening never republishes a keeper that a photographer hid.
    const expectedFile = params.expectedFiles?.get(dec.photo_id)
    let update = supabase
      .from('photos')
      .update({
        metadata: nextMeta,
        ...(!isSelected
          ? { is_published: false }
          : (!expectedFile || params.runId) && autoPublish
            ? { is_published: true }
            : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('global_photo_id', dec.photo_id)
      .eq('project_id', params.projectId)
    if (expectedFile) {
      update = update
        .eq('original_file_id', expectedFile.originalId)
        .eq('retouched_file_id', expectedFile.displayId)
        .is('metadata->>bin_id', null)
      if (p.updatedAt) update = update.eq('updated_at', p.updatedAt)
    }
    const { error: writeError } = await update.select('global_photo_id').single()
    if (writeError) {
      errors.push({ photoId: dec.photo_id, error: writeError.message })
      continue
    }

    if (isSelected && params.autoRetouchWinners) {
      const alreadyRetouched = Boolean(asRecord(p.metadata.ai_retouch)?.engine_version)
      if (!alreadyRetouched || params.forceRetouch) {
        try {
          await retouchSinglePhoto({
            projectId: params.projectId,
            photoId: dec.photo_id,
            runId: params.runId,
            expectedFile,
            config: params.config,
            sessionId: `project-${params.projectId}`,
          })
          retouchedWinners += 1
        } catch (err) {
          errors.push({ photoId: dec.photo_id, error: err instanceof Error ? err.message : 'Retouch failed' })
        }
      }
    }
  }

  invalidateProjectReadCaches(params.projectId)

  return {
    total: cullRes.decisions.length,
    burstCount: cullRes.burst_count,
    selectedCount,
    culledBlink,
    culledBlur,
    culledDuplicate,
    retouchedWinners,
    errors,
  }
}

export async function persistWorkerCullDecisions(params: {
  projectId: string
  decisions: WorkerCullDecision[]
  runId?: string
  expectedFiles?: ReadonlyMap<string, UploadFiles>
}): Promise<{
  savedIds: Set<string>
  errors: Array<{ photoId: string; error: string }>
}> {
  const savedIds = new Set<string>()
  const errors: Array<{ photoId: string; error: string }> = []
  if (!params.decisions.length) return { savedIds, errors }

  const photoIds = params.decisions.map((d) => d.photo_id)
  const [{ data: projectRow, error: projectErr }, { data: photoRows, error: photosErr }] = await Promise.all([
    supabase.from('projects').select('visual_settings').eq('id', params.projectId).maybeSingle(),
    supabase
      .from('photos')
      .select('global_photo_id, metadata, updated_at')
      .eq('project_id', params.projectId)
      .in('global_photo_id', photoIds),
  ])
  if (projectErr || photosErr) throw projectErr || photosErr

  const rowMap = new Map((photoRows ?? []).map((r) => [String(r.global_photo_id), r]))
  const autoPublish = canPublish(asRecord(projectRow?.visual_settings) ?? undefined)
  const validStatuses = new Set([
    'SELECTED_BEST',
    'SELECTED_BEST_FALLBACK',
    'CULLED_BLINK',
    'CULLED_BLUR',
    'CULLED_DUPLICATE',
  ])

  for (const dec of params.decisions) {
    if (!validStatuses.has(dec.status)) {
      errors.push({ photoId: dec.photo_id, error: 'Invalid screening decision' })
      continue
    }
    const row = rowMap.get(dec.photo_id)
    if (!row) {
      errors.push({ photoId: dec.photo_id, error: 'Photo not found' })
      continue
    }
    const isSelected = dec.status === 'SELECTED_BEST' || dec.status === 'SELECTED_BEST_FALLBACK'
    const nextMeta = {
      ...(asRecord(row.metadata) ?? {}),
      ai_cull: {
        ...(params.runId ? { run_id: params.runId } : {}),
        status: dec.status,
        reason: dec.reason,
        burst_id: dec.burst_id,
        burst_score: dec.burst_score,
        eye_open_score: dec.quality?.eye_open_score ?? null,
        face_sharpness: dec.quality?.face_sharpness ?? null,
        blink_state: dec.quality?.blink_state ?? null,
        updated_at: new Date().toISOString(),
      },
    }

    const expectedFile = params.expectedFiles?.get(dec.photo_id)
    let update = supabase
      .from('photos')
      .update({
        metadata: nextMeta,
        ...(!isSelected
          ? { is_published: false }
          : (!expectedFile || params.runId) && autoPublish
            ? { is_published: true }
            : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('global_photo_id', dec.photo_id)
      .eq('project_id', params.projectId)
    if (expectedFile) {
      update = update
        .eq('original_file_id', expectedFile.originalId)
        .eq('retouched_file_id', expectedFile.displayId)
        .is('metadata->>bin_id', null)
      if (row.updated_at) update = update.eq('updated_at', row.updated_at)
    }
    const { error: writeError } = await update.select('global_photo_id').single()
    if (writeError) {
      errors.push({ photoId: dec.photo_id, error: writeError.message })
    } else {
      savedIds.add(dec.photo_id)
    }
  }

  invalidateProjectReadCaches(params.projectId)
  return { savedIds, errors }
}
