import 'server-only'
import {HeadObjectCommand} from '@aws-sdk/client-s3'
import {r2} from '@/lib/r2/client'
import {canonicalOriginalKey} from './r2CanonicalOriginal'
import {confirmCanonicalOriginal} from './mediaCanonicalOriginal'
import { open, statfs } from 'node:fs/promises'
import path from 'node:path'
import { Client } from 'pg'
import sharp from 'sharp'
import { processWatermark,processLargeWatermark,collectExpiredLargeWatermark } from './watermarkWorker'
import { cameraDate } from './cameraDate'
import { readCapture } from './captureMatch'
import { publishNewUpload } from './uploadPolicy'
import { publishStrategy, webPublishPlan } from './publishStrategy'
import type { UploadSessionRow } from './uploadDirect'
import { createMediaScratchBudget } from './mediaScratchPg'
import { MEDIA_SCRATCH_FREE_FLOOR, recoverMediaScratch, verifyScratchSource } from './mediaScratch'
import { withR2MediaScratch, streamR2ScratchObject } from './mediaR2ScratchServer'
import { configuredScratchObjectStore } from './mediaScratchPublishServer'
import { publishScratchJpeg, publishScratchOriginal } from './mediaScratchPublish'
import { renderScratchDisplay, renderScratchThumb, type RenderedScratchImage } from './mediaScratchRender'
import {maybeInspectThumbnailQuality} from './thumbnailQualityPrecheck'
import {extractProjectAiRetouchConfig} from './aiRetouchConfig'
import {createMediaTimingReporter,timeMediaPhase,type MediaJobTiming} from './mediaWorkerTiming'
const reportMediaTiming=createMediaTimingReporter()

type Job = { session: UploadSessionRow; lease: string; originalKey: string; displayKey: string; preferences: unknown }
const MIB = 1024 * 1024
const OUTPUT = 128 * MIB
class InvalidInput extends Error {}

async function describeOriginal(file: string, raw: boolean) {
  if (raw) return { mime: 'application/octet-stream' }
  const m = await sharp(file, { limitInputPixels: 48_000_000 }).metadata()
  if (!m.width || !m.height || !m.format || !['jpeg','png','webp'].includes(m.format) || (m.pages ?? 1) !== 1)
    throw new InvalidInput('Unsupported or animated image')
  const fd = await open(file, 'r')
  try {
    const header = Buffer.alloc(512 * 1024)
    const { bytesRead } = await fd.read(header, 0, header.length, 0)
    const bytes = header.subarray(0, bytesRead)
    return {
      mime: 'image/' + m.format, width: m.width, height: m.height,
      exif: { captured_at: cameraDate(bytes), capture: await readCapture(bytes), format: m.format,
        space: m.space, channels: m.channels, density: m.density, hasProfile: m.hasProfile,
        hasAlpha: m.hasAlpha, orientation: m.orientation },
    }
  } finally { await fd.close() }
}

// No DB mutations in the scratch callback. Even release/cleanup must succeed
// before publication. A lost ACK is replayed with the same conditional keys.
async function stage(client: Client, job: Job, root: string, signal: AbortSignal, timing:MediaJobTiming) {
  const s = job.session
  const bucket = s.source_bucket_name, key = s.source_object_key, sourceBytes = Number(s.file_size_bytes)
  const raw = /\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef|srw)$/i.test(s.file_name)
  const outputBytes = raw ? 0 : OUTPUT
  timing.raw=raw
  const finalOriginalKey=canonicalOriginalKey(s.project_id,s.target_photo_id??'',s.file_name,job.originalKey)
  const canonical=key===finalOriginalKey
  timing.canonicalOriginal=canonical
  if (!bucket || bucket !== process.env.R2_BUCKET_NAME || !key || !s.target_photo_id ||
      !/^[A-Za-z0-9_-]+$/.test(s.target_photo_id) ||
      (!canonical && key !== 'uploads/' + s.project_id + '/' + s.id + '/' + s.file_name.replace(/[^a-zA-Z0-9._-]+/g, '_')) ||
      !/^[a-f0-9]{64}$/.test(s.checksum_sha256) || !Number.isSafeInteger(sourceBytes) ||
      sourceBytes <= 0 || sourceBytes + outputBytes + MIB > 1024 * MIB ||
      !['1600','4000','6000','original'].includes(s.display_preset) || (raw && s.matched_photo_id))
    throw new InvalidInput('Invalid direct source')
  if(canonical && !(await client.query('select snapflare_direct.assert_canonical_source($1,$2) as ok',[s.id,job.lease])).rows[0]?.ok)
    throw new InvalidInput('Canonical source not durably bound')
  const base = s.project_id + '/' + s.target_photo_id + '/'
  const spoolStart=performance.now()
  return withR2MediaScratch({
    root, budget: createMediaScratchBudget(client), jobId: s.id, bucket, key, sourceBytes, outputBytes,
    read: streamR2ScratchObject, signal,
    async process(file, ws, source) {
      timing.phases.getSpool=performance.now()-spoolStart
      await timeMediaPhase(timing,'verifySource',()=>verifyScratchSource(file,s.checksum_sha256))
      const info = await timeMediaPhase(timing,'metadata',()=>describeOriginal(file, raw))
      const branch = raw ? 'raw' : 'original'
      const original = canonical ? await timeMediaPhase(timing,'canonicalHead',()=>confirmCanonicalOriginal({
        key,bytes:sourceBytes,checksumSha256:s.checksum_sha256,sourceEtag:source.etag,
      },async()=>{const h=await r2.send(new HeadObjectCommand({Bucket:bucket,Key:key,ChecksumMode:'ENABLED'}),{abortSignal:signal})
        return {bytes:h.ContentLength,sha256:h.ChecksumSHA256,etag:h.ETag}},
        ()=>verifyScratchSource(file,s.checksum_sha256),signal))
      : await timeMediaPhase(timing,'originalPutHead',()=>publishScratchOriginal({
        root, file, expectedPrefix: base + branch, key: finalOriginalKey,
        bytes: sourceBytes, checksumSha256: s.checksum_sha256,
        store: configuredScratchObjectStore('application/octet-stream'), signal,
      }))
      if (raw) return { raw: { ...original, ...info } }
      const store = configuredScratchObjectStore()
      async function persist(image: RenderedScratchImage, branch: string, id: string) {
        const saved = await publishScratchJpeg({
          root, file: image.path, key: base + branch + '/' + id + '.jpg', expectedPrefix: base + branch,
          bytes: image.bytes, checksumSha256: image.checksumSha256, store, signal,
        })
        return { ...saved, encodes: image.encodes, width: image.width, height: image.height }
      }
      const thumbImage=await timeMediaPhase(timing,'thumbRender',()=>renderScratchThumb(file,ws,signal))
      timing.thumbEncodes=thumbImage.encodes
      const thumb = await timeMediaPhase(timing,'thumbPutHead',()=>persist(thumbImage,'thumb',s.id))
      // Optional, versioned A/B research signal. No original/HD decode or extra
      // database query. Published only with this thumb in the normal receipt.
      const qualityPrecheck = process.env.SNAPFLARE_THUMBNAIL_QUALITY_PRECHECK !== 'false' && s.upload_source !== 'customer_qr' && s.classification !== 'retouch_upload' && extractProjectAiRetouchConfig(job.preferences).basic_screen_on_upload === true
        ? await timeMediaPhase(timing,'thumbQualityPrecheck',()=>maybeInspectThumbnailQuality(thumbImage.path,true)) : undefined
      // A replacement retains its full-size original branch but uses the same HD
      // as every new upload. Old explicitly non-HD sessions retain their bound policy.
      const preset = s.classification === 'retouch_upload' && s.display_preset !== '4000' ? 'original' : s.display_preset
      const displayImage=await timeMediaPhase(timing,'displayRender',()=>renderScratchDisplay(file,sourceBytes,preset,ws,signal))
      timing.displayEncodes=displayImage.encodes
      const display = await timeMediaPhase(timing,'displayPutHead',()=>persist(displayImage,'display',job.displayKey))
      return { original: { ...original, ...info }, thumb: { ...thumb, ...(qualityPrecheck?{exif:{quality_precheck:qualityPrecheck}}:{}) }, display }
    },
  })
}

export function mediaDBClient() {
  const host = process.env.SNAPFLARE_MEDIA_DB_SOCKET_DIR
  const database = process.env.SNAPFLARE_MEDIA_DB_NAME
  const port = Number(process.env.SNAPFLARE_MEDIA_DB_PORT || 5432)
  if (process.env.SNAPFLARE_DATABASE_MODE !== 'postgres' || !host || !path.isAbsolute(host) ||
      !database || !/^[a-zA-Z0-9_]+$/.test(database) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid private media database')
  return new Client({ host, database, port, user: 'snapflare_media_worker', connectionTimeoutMillis: 3000,
    statement_timeout: 15000, query_timeout: 20000, application_name: 'snapflare-media' })
}

export async function processDirectUploadSession(client: Client, root: string, shutdown: AbortSignal, id?: string) {
  const disk = await statfs(root)
  const { rows } = await client.query('select snapflare_direct.claim($1,$2) as job', [id ?? null, Number(disk.bavail)*Number(disk.bsize)])
  if (rows[0].job?.pressure) return 'pressure'
  const job: Job | null = rows[0].job
  if (!job) return 'idle'
  const s = job.session
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(240000)])
  const timing:MediaJobTiming={sourceBytes:Number(s.file_size_bytes),raw:false,phases:{}}
  const jobStart=performance.now()
  let completed=false
  try {
    const outputs = await timeMediaPhase(timing,'stageTotal',()=>stage(client,job,root,signal,timing))
    signal.throwIfAborted()
    const plan = publishNewUpload(s, s.target_photo_id)
      ? webPublishPlan(s.upload_category, publishStrategy(job.preferences)) : 'manual'
    await timeMediaPhase(timing,'dbPublish',()=>client.query('select snapflare_direct.publish($1,$2,$3,$4)', [s.id, job.lease, outputs, plan === 'immediate']))
    completed=true
    return 'completed'
  } catch (error) {
    // Includes ambiguous COMMIT. CAS cannot demote a completed session, and no
    // worker exception ever issues an R2 delete.
    const result = await client.query('select snapflare_direct.fail($1,$2,$3) as state',
      [s.id, job.lease, error instanceof InvalidInput])
    return String(result.rows[0].state)
  } finally {
    timing.phases.jobTotal=performance.now()-jobStart
    reportMediaTiming(timing,completed)
  }
}

export async function runMediaWorker(signal: AbortSignal, once = false, requested?: string) {
  if (process.env.SNAPFLARE_MEDIA_WORKER !== 'enabled') return 'paused'
  const root = process.env.SNAPFLARE_MEDIA_SCRATCH_ROOT
  if (!root || !path.isAbsolute(root)) throw new Error('Missing private scratch root')
  const client = mediaDBClient()
  const disconnected = new AbortController()
  client.on('error', () => disconnected.abort())
  const stop = AbortSignal.any([signal, disconnected.signal])
  await client.connect()
  try {
    if (!(await client.query('select pg_try_advisory_lock(734992145::bigint) as ok')).rows[0].ok) return 'busy'
    sharp.concurrency(1)
    sharp.cache(false)
    await recoverMediaScratch(root, createMediaScratchBudget(client))
    let watermarkTurn = false
    let largeTurn=0
    let nextLargeGc=0
    const largeEnabled=process.env.SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED==='true'
    const enabled = process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED === 'true'
    while (!stop.aborted) {
      const fs = await statfs(root)
      const pressure = Number(fs.bavail)*Number(fs.bsize) < MEDIA_SCRATCH_FREE_FLOOR + OUTPUT + MIB ||
        (await createMediaScratchBudget(client).list()).length > 0
      let result = pressure ? 'pressure' : 'idle'
      if (!pressure) {
        if(largeEnabled&&!requested&&largeTurn++%3===0)result=await processLargeWatermark(client,root,stop)
        const first = enabled && watermarkTurn && !requested
        if (first && result==='idle') result = await processWatermark(client, root, stop)
        if (result === 'idle') result = await processDirectUploadSession(client, root, stop, requested)
        if (result === 'idle' && enabled && !first && !requested) result = await processWatermark(client, root, stop)
        if(result==='idle'&&largeEnabled&&!requested)result=await processLargeWatermark(client,root,stop)
        if(largeEnabled&&!requested&&Date.now()>=nextLargeGc){nextLargeGc=Date.now()+60_000;await collectExpiredLargeWatermark(client,stop)}
        watermarkTurn = !watermarkTurn
      }
      if (once) return result
      if (result !== 'completed') await new Promise(resolve => setTimeout(resolve, result === 'pressure' ? 10000 : 2000))
    }
    if (disconnected.signal.aborted) throw new Error('Media database disconnected')
    return 'stopped'
  } finally { await client.end() }
}
