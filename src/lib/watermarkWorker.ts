import 'server-only'
import type { Client } from 'pg'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import type { Project } from '@/data/mockData'
import { BoundedBufferCache } from './boundedBufferCache'
import { WatermarkOverlayCache } from './watermarkOverlayCache'
import { getWatermarkVersionSignature } from './clientWatermark'
import { createMediaScratchBudget } from './mediaScratchPg'
import { streamR2ScratchObject, withR2MediaScratch } from './mediaR2ScratchServer'
import { configuredScratchObjectStore, publishScratchJpeg } from './mediaScratchPublishServer'
import { renderScratchWatermark } from './mediaScratchRender'
import type { WatermarkSettings } from './clientPreviewAsset'

// Total retained encoded asset/overlay bytes per worker <=16MiB; no photo cache.
const logos = new BoundedBufferCache<{buffer:Buffer;expiresAt:number;projectId:string;revision:string;overlayRevision:string;aspectRatio:number}>(8, 8 * 1024 * 1024)
const overlays = new WatermarkOverlayCache(24, 8 * 1024 * 1024)
const limit = 5 * 1024 * 1024

type Claim = {
  job_id:string; project_id:string; photo_id:string; lease_token:string; generation:string; source_file_id:string
  config:{watermark:WatermarkSettings;logo:{url?:string;version_token?:string}}
}

// Only object keys owned by this project, never a network fetch to a DB URL.
async function logoFor(job:Claim, bucket:string, base:string, signature:string, signal:AbortSignal) {
  const logo = job.config.logo
  const prefix = 'projects/' + job.project_id + '/assets/watermark_logo.'
  const key = ['png','svg'].map(ext=>prefix+ext).find(k=>base+'/'+k === logo?.url)
  if (!key) throw new Error('Logo outside authorized project')
  const revision = JSON.stringify([job.generation,signature,bucket,key])
  const cacheKey = JSON.stringify([job.project_id,revision])
  logos.deleteWhere(entry=>entry.projectId===job.project_id && entry.revision!==revision)
  const cached = logos.get(cacheKey)
  if (cached) return cached
  const response = await streamR2ScratchObject(bucket,key,signal)
  if (!response.body || !response.contentLength || response.contentLength>limit) {
    ;(response.body as {destroy?:()=>void}|undefined)?.destroy?.()
    throw new Error('Invalid logo length')
  }
  const bytes = Buffer.alloc(response.contentLength)
  let offset=0
  for await (const chunk of response.body) {
    signal.throwIfAborted()
    if (offset+chunk.length>bytes.length) throw new Error('Oversize logo')
    bytes.set(chunk,offset)
    offset+=chunk.length
  }
  if (offset!==bytes.length) throw new Error('Truncated logo')
  const meta = await sharp(bytes,{limitInputPixels:8_000_000}).metadata()
  if (!['png','svg'].includes(meta.format ?? '') || !meta.width || !meta.height || meta.width*meta.height>8_000_000)
    throw new Error('Invalid watermark logo')
  // Include the fetched content digest so even an unexpectedly changed
  // object after raw-cache expiry cannot reuse an old prepared bitmap.
  const overlayRevision=JSON.stringify([revision,createHash('sha256').update(bytes).digest('hex')])
  const entry={buffer:bytes,expiresAt:Date.now()+600000,projectId:job.project_id,revision,overlayRevision,aspectRatio:meta.width/meta.height}
  logos.set(cacheKey,entry)
  return entry
}

// The same PG connection owns the singleton for uploads and watermark jobs.
// Neither the browser nor an album settings request performs this work.
export async function processWatermark(client:Client,root:string,shutdown:AbortSignal) {
  await client.query('select snapflare_watermark.recover_expired()')
  const job:Claim|undefined = (await client.query('select * from snapflare_watermark.claim()')).rows[0]
  if (!job) return 'idle'
  const lease = [job.job_id, job.lease_token]
  const signal = AbortSignal.any([shutdown,AbortSignal.timeout(240000)])
  let code='source_unavailable'
  try {
    const source=(await client.query('select * from snapflare_watermark.source_info($1,$2)',lease)).rows[0]
    const base=(process.env.R2_PUBLIC_BASE_URL || '').replace(/\/+$/,'')
    if (!source || source.bucket!==process.env.R2_BUCKET_NAME || !base.startsWith('https://') ||
        !/^[a-zA-Z0-9_-]+$/.test(job.photo_id)) throw new Error('Source unavailable')
    const project={project_assets:{watermark_logo:job.config.logo},visual_settings:{watermark:job.config.watermark}} as Project
    const signature=getWatermarkVersionSignature(project)
    const photo=job.project_id+'/'+job.photo_id+'/'
    const key=source.object_key.startsWith(base+'/') ? source.object_key.slice(base.length+1) : source.object_key
    if (!key.startsWith(photo+'display/')) throw new Error('Only same-photo displays are allowed')
    const prefix=photo+'client-preview/'+job.generation
    const saved=await withR2MediaScratch({
      root,budget:createMediaScratchBudget(client),jobId:job.job_id,bucket:source.bucket,key,sourceBytes:Number(source.bytes),
      outputBytes:64*1024*1024,read:streamR2ScratchObject,signal,
      async process(file,ws){
        code='render_failed'
        const logo=await logoFor(job,source.bucket,base,signature,signal)
        const image=await renderScratchWatermark(file,logo.buffer,job.config.watermark,ws,signal,{
          logoAspectRatio:logo.aspectRatio,overlayReuse:{cache:overlays,identity:{projectId:logo.projectId,revision:logo.overlayRevision}},
        })
        code='storage_unavailable'
        const result=await publishScratchJpeg({root,file:image.path,expectedPrefix:prefix,
          key:prefix+'/'+job.source_file_id+'-'+job.job_id+'.jpg',bytes:image.bytes,
          checksumSha256:image.checksumSha256,store:configuredScratchObjectStore(),signal})
        return {...result,width:image.width,height:image.height}
      },
    })
    signal.throwIfAborted()
    const result=await client.query('select snapflare_watermark.complete($1,$2,$3,$4,$5,$6,$7,$8,$9) as ok',
      [...lease,source.bucket,saved.key,saved.bytes,saved.width,saved.height,saved.checksumSha256,signature])
    return result.rows[0].ok ? 'completed' : 'stale'
  } catch {
    await client.query('select snapflare_watermark.fail($1,$2,$3)',[...lease,code])
    return 'deferred'
  }
}
