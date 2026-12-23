import 'server-only'
import type { Client } from 'pg'
import { createHash } from 'node:crypto'
import { HeadObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
import { r2 } from './r2/client'
import sharp from 'sharp'
import type { Project } from '@/data/mockData'
import { BoundedBufferCache } from './boundedBufferCache'
import { WatermarkOverlayCache } from './watermarkOverlayCache'
import { getWatermarkVersionSignature } from './clientWatermark'
import { verifyScratchSource } from './mediaScratch'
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

type LargeClaim=Claim&{signature:string;bucket:string;object_key:string;bytes:number|string;width:number;height:number;source_checksum?:string|null}
/** Same single worker, shared PostgreSQL scratch budget, unchanged native
 * memory/service cap. Only an explicitly requested current original is read. */
export async function processLargeWatermark(client:Client,root:string,shutdown:AbortSignal){
 const job:LargeClaim|undefined=(await client.query('select * from snapflare_watermark.claim_large()')).rows[0]
 if(!job)return 'idle'
 const lease=[job.job_id,job.lease_token]
 const signal=AbortSignal.any([shutdown,AbortSignal.timeout(240000)])
 try{
  const base=(process.env.R2_PUBLIC_BASE_URL||'').replace(/\/+$/,'')
  if(job.bucket!==process.env.R2_BUCKET_NAME||!base.startsWith('https://')||!/^[-A-Za-z0-9_]+$/.test(job.photo_id))throw Error('Large source unavailable')
  const project={project_assets:{watermark_logo:job.config.logo},visual_settings:{watermark:job.config.watermark}} as Project
  const signature=getWatermarkVersionSignature(project)
  if(signature!==job.signature)throw Error('Stale watermark settings')
  const photo=job.project_id+'/'+job.photo_id+'/'
  const sourceKey=job.object_key.startsWith(base+'/')?job.object_key.slice(base.length+1):job.object_key
  if(!sourceKey.startsWith(photo+'original/'))throw Error('Only same-photo originals are allowed')
  const sourceBytes=Number(job.bytes)
  if(!Number.isSafeInteger(sourceBytes)||sourceBytes<=0||sourceBytes>120*1024*1024||job.width*job.height>48_000_000)throw Error('Large source too big')
  const prefix=photo+'client-large/'+job.generation
  const key=prefix+'/'+job.source_file_id+'-'+job.job_id+'.jpg'
  const saved=await withR2MediaScratch({root,budget:createMediaScratchBudget(client),jobId:job.job_id,bucket:job.bucket,key:sourceKey,sourceBytes,
   outputBytes:64*1024*1024,read:streamR2ScratchObject,signal,async process(file,ws){
    if(job.source_checksum){
      if(!/^[a-f0-9]{64}$/.test(job.source_checksum))throw Error('Invalid original checksum')
      await verifyScratchSource(file,job.source_checksum)
    }
    const logo=await logoFor(job,job.bucket,base,signature,signal)
    const image=await renderScratchWatermark(file,logo.buffer,job.config.watermark,ws,signal,{logoAspectRatio:logo.aspectRatio,overlayReuse:{cache:overlays,identity:{projectId:logo.projectId,revision:logo.overlayRevision}}},'download')
    if(!((image.width===job.width&&image.height===job.height)||(image.width===job.height&&image.height===job.width)))throw Error('Large image dimensions changed')
    if(!(await client.query('select snapflare_watermark.stage_large($1,$2,$3,$4,$5) as ok',[...lease,key,image.bytes,image.checksumSha256])).rows[0]?.ok)throw Error('Stale large staging lease')
    const result=await publishScratchJpeg({root,file:image.path,expectedPrefix:prefix,key,bytes:image.bytes,checksumSha256:image.checksumSha256,store:configuredScratchObjectStore(),signal})
    return {...result,width:image.width,height:image.height}
   }
  })
  const result=await client.query('select snapflare_watermark.complete_large($1,$2,$3,$4,$5,$6,$7,$8) as ok',[...lease,saved.key,saved.bytes,saved.checksumSha256,saved.width,saved.height,signature])
  return result.rows[0]?.ok?'completed':'stale'
 }catch(error){
  const permanent=error instanceof Error&&/^(Large progressive or CMYK|Unsupported large JPEG|Only same-photo originals|Invalid original checksum|Large source too big)/.test(error.message)
  await client.query('select snapflare_watermark.fail_large($1,$2,$3)',[...lease,permanent])
  return 'deferred'
 }
}


type LargeGc={jobId:string;projectId:string;photoId:string;generation:string;sourceFileId:string;bucket:string;key:string;bytes:number;sha:string}
/** Only temporary generated large outputs. Disabled by default; exact local
 * stage identity, R2 checksum, bytes and ETag must all match before conditional
 * delete. A receipt can never be reactivated after retirement/final failure. */
export async function collectExpiredLargeWatermark(client:Client,shutdown:AbortSignal){
 if(process.env.SNAPFLARE_WATERMARK_LARGE_GC!=='apply')return
 const item:LargeGc|null=(await client.query('select snapflare_watermark.large_gc_candidate() as item')).rows[0]?.item??null
 if(!item)return
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
 if(item.bucket!==process.env.R2_BUCKET_NAME||![item.jobId,item.projectId,item.generation,item.sourceFileId].every(v=>uuid.test(v))||!/^[-A-Za-z0-9_]+$/.test(item.photoId)||item.key!==item.projectId+'/'+item.photoId+'/client-large/'+item.generation+'/'+item.sourceFileId+'-'+item.jobId+'.jpg'||!Number.isSafeInteger(item.bytes)||item.bytes<=0||item.bytes>64*1024*1024||!/^[0-9a-f]{64}$/.test(item.sha))return
 const signal=AbortSignal.any([shutdown,AbortSignal.timeout(8000)]),object={Bucket:item.bucket,Key:item.key}
 const head=async()=>{
  try{return await r2.send(new HeadObjectCommand({...object,ChecksumMode:'ENABLED'}),{abortSignal:signal})}
  catch(e){const error=e as {name:string;$metadata?:{httpStatusCode?:number}};if(error.$metadata?.httpStatusCode===404&&['NotFound','NoSuchKey'].includes(error.name))return null;throw e}
 }
 try{
  const before=await head()
  if(before){
   if(before.ContentLength!==item.bytes||before.ContentType!=='image/jpeg'||before.ChecksumSHA256!==Buffer.from(item.sha,'hex').toString('base64')||!before.ETag||!/^"[a-fA-F0-9]{32}"$/.test(before.ETag))return
   await r2.send(new DeleteObjectCommand({...object,IfMatch:before.ETag}),{abortSignal:signal})
   if(await head())return
  }
  await client.query('select snapflare_watermark.large_gc_ack($1,$2)',[item.jobId,item.key])
 }catch{ /* Metadata fence and daily backoff persist; no broad deletion or retry loop. */ }
}
