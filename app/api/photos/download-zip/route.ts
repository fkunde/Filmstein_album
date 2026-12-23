import { supabase } from '@/lib/supabase/server'
export const runtime = 'nodejs'

import {createHash} from 'node:crypto'
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { r2 } from '@/lib/r2/client'
import type { PhotoFileRow } from '@/lib/photoVersions'
import {firstCameraCandidate,cameraOverwriteSessionId,verifyCameraOverwrite,selectStrictDownloadFile,sourceDownloadName,type CameraOverwriteReceipt} from '@/lib/photoDownloadVariant'
import { requireAdminApiAuth } from '@/lib/auth/session'
import { getAccessibleProjectIdsForAdmin } from '@/lib/auth/projectPermissions'
import { extractFolderShareAccessConfig, extractProjectShareAccessConfig, isFolderShareAccessGranted, isProjectShareAccessGranted } from '@/lib/shareAccess'
import { getClientWatermarkConfig, getWatermarkVersionSignature } from '@/lib/clientWatermark'
import { canUsePersistedClientPreview } from '@/lib/clientPreviewPolicy'
import { readReadyWatermarkPreviews,readReadyManagementWatermarkPreviews } from '@/lib/watermarkProgressPg'
import { readReadyLargeWatermarkDescriptors,enqueueLargeWatermark,type LargeWatermarkRequest,type LargeWatermarkDescriptor } from '@/lib/largeWatermarkPg'
import { getCandidateLocalPaths } from '@/lib/aiRetouchConfig'
import { getPhotoPublicBase, resolvePhotoPublicUrl } from '@/lib/resolvePhotoPublicUrl'
import { MAX_BULK_BYTES, MAX_BULK_FILES, planZip, readableChunks, zipChunks } from '@/lib/streamingZip'
import type { Project } from '@/data/mockData'

const MAX_BODY_BYTES = 512 * 1024
const PAGE = 200
const BATCH = 25
const LINK_BATCH = 20
const MAX_METADATA_ROWS = 30_000
const MAX_CONCURRENT_ZIPS = 2
type DownloadVariant = 'preview' | 'full' | 'original'
type Mode = 'zip' | 'plan' | 'links'
type FileRow = PhotoFileRow & { size: number | string | null; watermark_signature?: string|null }
type PhotoRow = {global_photo_id:string; project_id:string; folder_id:string|null; is_published:boolean}
type ProjectRow = {id:string;visual_settings:unknown;project_assets:unknown}
type FolderRow = {id:string;project_id:string;access_mode:unknown;password_hash:unknown}
type PreparedSource = { type:'r2'; bucket:string; key:string } | { type:'local'; file:FileRow } | { type:'remote'; url:string }
type PreparedFile = { photoId:string; fileId:string; name:string; size:number; source:PreparedSource }

class DownloadError extends Error { constructor(message:string, readonly status=400) { super(message) } }
const unavailable = () => new DownloadError('One or more selected photos are unavailable or no longer permitted.', 404)
const largeWatermarkUnavailable=()=>new DownloadError('A selected large watermarked image is unavailable. Try HD instead; no unwatermarked substitute will be downloaded.',409)
const MAX_LARGE_ENQUEUE_PER_PLAN=8
type LargeRequest=LargeWatermarkRequest&{sourceFileId:string}
function assertLargeDescriptor(entry:LargeRequest,descriptor:LargeWatermarkDescriptor){
  const prefix=entry.projectId+'/'+entry.photoId+'/client-large/'
  const suffix='/'+entry.sourceFileId+'-'+descriptor.jobId+'.jpg'
  const generation=descriptor.key.slice(prefix.length,-suffix.length)
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if(descriptor.sourceFileId!==entry.sourceFileId||!uuid.test(descriptor.jobId)||!uuid.test(generation)||!descriptor.key.startsWith(prefix)||!descriptor.key.endsWith(suffix)||!safeKey(descriptor.key)||!Number.isSafeInteger(descriptor.bytes)||descriptor.bytes<=0||descriptor.bytes>64*1024*1024)throw new DownloadError('The selected files changed, please retry.',409)
}
const watermarkUnavailable = () => new DownloadError('Some watermarked previews are not ready. Wait for photo processing to complete and retry.', 409)
const badSource = () => new DownloadError('A selected file has no safely downloadable source.', 409)
const chunks=<T,>(values:readonly T[], n=BATCH)=>Array.from({ length: Math.ceil(values.length/n) }, (_,i)=>values.slice(i*n,(i+1)*n))
const unique=<T,>(values:readonly T[])=>Array.from(new Set(values))
function safeKey(key:string) { return Boolean(key) && !key.startsWith('/') && !/[\x00-\x1f\\?#]/.test(key) && !key.split('/').some(s=>!s||s==='.'||s==='..') }
function configuredR2Key(file:FileRow): PreparedSource | null {
  const bucket = process.env.R2_BUCKET_NAME?.trim()
  if (file.storage_provider !== 'r2' || !bucket || (file.bucket_name && file.bucket_name !== bucket)) return null
  let key = file.object_key?.trim() || ''
  const bases=unique([process.env.R2_PUBLIC_BASE_URL,process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL,getPhotoPublicBase(),'https://photo.filmstein.com'].filter(Boolean).map(v=>String(v).replace(/\/+$/,'')))
  for (const base of bases) if (key.startsWith(base+'/')) { key=key.slice(base.length+1); break }
  if (/^https?:\/\//i.test(key) || !safeKey(key)) return null
  return { type:'r2', bucket, key }
}
function sourceFor(file:FileRow): PreparedSource {
  const r2Source=configuredR2Key(file)
  if (r2Source) return r2Source
  if(file.storage_provider==='r2')throw badSource()
  // Local originals remain streamable; only paths inside configured storage
  // are opened, following the existing release/shared remapping.
  if (file.storage_provider==='local' && file.object_key) return {type:'local',file}
  // Legacy public/backup provider support, never fetch a DB-supplied arbitrary
  // host or follow an arbitrary redirect.
  const allowed=unique([getPhotoPublicBase(),process.env.R2_PUBLIC_BASE_URL,'https://photo.filmstein.com',process.env.BACKUP_REMOTE_PUBLIC_BASE_URL||'https://snapflarebackup.filmstein.com'].filter(Boolean).map(x=>String(x).replace(/\/+$/,'')))
  const url=resolvePhotoPublicUrl(file as unknown as Record<string,unknown>)
  if (url && allowed.some(base=>base.startsWith('https://') && url.startsWith(base+'/'))) {
    const parsed=new URL(url)
    if (parsed.protocol==='https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash && safeKey(parsed.pathname.slice(1))) return {type:'remote',url}
  }
  throw badSource()
}
async function requestPayload(req:Request) {
  const type=req.headers.get('content-type')?.split(';')[0]
  if (type !== 'application/json' && type !== 'application/x-www-form-urlencoded') throw new DownloadError('Unsupported request',415)
  if (type==='application/x-www-form-urlencoded') {
    // Same-site form navigation is used for native streamed downloads.
    // Reject cross-site attempts even if a browser sends a session cookie.
    if (req.headers.get('sec-fetch-site')==='cross-site') throw new DownloadError('Forbidden',403)
    const origin=req.headers.get('origin')
    if (!origin || new URL(origin).host !== (req.headers.get('host') || new URL(req.url).host)) throw new DownloadError('Forbidden',403)
  }
  if (Number(req.headers.get('content-length'))>MAX_BODY_BYTES) throw new DownloadError('Request too large',413)
  const reader=req.body?.getReader()
  if(!reader) throw new DownloadError('Missing request')
  let length=0
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let value=''
  try {
    for (;;) {
      const row=await reader.read()
      if(row.done)break
      length+=row.value.byteLength
      if(length>MAX_BODY_BYTES)throw new DownloadError('Request too large',413)
      value+=decoder.decode(row.value,{stream:true})
    }
    value+=decoder.decode()
  } finally { await reader.cancel().catch(()=>undefined); reader.releaseLock() }
  try {
    return JSON.parse(type==='application/x-www-form-urlencoded'? new URLSearchParams(value).get('request')||'' : value) as unknown
  } catch { throw new DownloadError('Invalid request JSON') }
}
function normalizeBulkRequest(value:unknown) {
  const b=value as {photoIds?:unknown;clientSafe?:unknown;includeWatermark?:unknown;variant?:unknown;mode?:unknown;expectedFiles?:unknown}|null
  if(!b || !Array.isArray(b.photoIds) || !b.photoIds.length || b.photoIds.length>MAX_BULK_FILES ||
      b.photoIds.some(id=>typeof id!=='string'||! /^[a-zA-Z0-9_-]{1,128}$/.test(id))) throw new DownloadError('Select 1–1000 valid photos')
  const ids=unique(b.photoIds as string[])
  const clientSafe=b.clientSafe===true
  const variant:DownloadVariant=b.variant==='original'||b.variant==='full'?b.variant:'preview'
  if(clientSafe && variant!=='preview') throw new DownloadError('Client ZIP downloads require the preview variant',403)
  if(b.includeWatermark!==undefined&&typeof b.includeWatermark!=='boolean')throw new DownloadError('Invalid watermark option')
  // Client-safe always honors current publication watermark settings; an
  // unchecked or malicious checkbox can never remove them. Camera original
  // is unconditionally unwatermarked in management.
  const includeWatermark=clientSafe||(variant!=='original'&&b.includeWatermark===true)
  if(b.mode!==undefined && b.mode!=='zip' && b.mode!=='plan' && b.mode!=='links')throw new DownloadError('Invalid download mode')
  const mode:Mode=b.mode==='plan'||b.mode==='links'?b.mode:'zip'
  let expected:Map<string,{fileId:string;size:number}>|undefined
  if(b.expectedFiles!==undefined){
    if(mode!=='zip'||!Array.isArray(b.expectedFiles)||b.expectedFiles.length!==ids.length)throw new DownloadError('Invalid download manifest')
    expected=new Map()
    const requested=new Set(ids)
    for(const entry of b.expectedFiles as {photoId?:unknown;fileId?:unknown;size?:unknown}[]){
      if(!entry||typeof entry.photoId!=='string'||!requested.has(entry.photoId)||typeof entry.fileId!=='string'||entry.fileId.length>128||
        typeof entry.size!=='number'||!Number.isSafeInteger(entry.size)||entry.size<=0||expected.has(entry.photoId))throw new DownloadError('Invalid download manifest')
      expected.set(entry.photoId,{fileId:entry.fileId,size:entry.size})
    }
  }
  if(mode==='links' && ids.length>LINK_BATCH) throw new DownloadError('At most 20 signed links per request')
  return {ids,clientSafe,variant,mode,expected,includeWatermark}
}
async function loadAuthorizedPhotos(req:Request, ids:string[],clientSafe:boolean,includeWatermark:boolean) {
  const allowed=clientSafe?null:await requireAdminApiAuth()
  if(allowed instanceof Response) return allowed
  const accessible=allowed?await getAccessibleProjectIdsForAdmin(allowed):null
  const rows:PhotoRow[]=[]
  for(const batch of chunks(ids)) {
    req.signal.throwIfAborted()
    let query=supabase.from('photos').select('global_photo_id,project_id,folder_id,is_published').is('metadata->>bin_id',null).in('global_photo_id',batch)
    if(clientSafe) query=query.eq('is_published',true)
    const {data,error}=await query
    if(error) throw new DownloadError('Download metadata unavailable',503)
    rows.push(...(data||[]) as PhotoRow[])
  }
  const accessSet=accessible===null ? null : new Set(accessible)
  if(rows.length!==ids.length || (!clientSafe && accessSet && rows.some(p=>!accessSet.has(p.project_id)))) throw unavailable()
  const byId=new Map(rows.map(p=>[p.global_photo_id,p]))
  if(ids.some(id=>!byId.has(id))) throw unavailable()
  const projects=new Map<string,ProjectRow>()
  const folders=new Map<string,FolderRow>()
  if(includeWatermark) {
    for(const batch of chunks(unique(rows.map(p=>p.project_id)))) {
      const {data,error}=await supabase.from('projects').select('id,visual_settings,project_assets').in('id',batch)
      if(error)throw new DownloadError('Share access unavailable',503)
      for(const row of data||[])projects.set(row.id,row as ProjectRow)
    }
    if(rows.some(p=>!projects.has(p.project_id)))throw unavailable()
  }
  if(clientSafe){
    const folderIds=unique(rows.flatMap(p=>p.folder_id?[p.folder_id]:[]))
    for(const batch of chunks(folderIds)) {
      const {data,error}=await supabase.from('project_folders').select('id,project_id,access_mode,password_hash').in('id',batch)
      if(error)throw new DownloadError('Album access unavailable',503)
      for(const row of data||[])folders.set(row.id,row as FolderRow)
    }
    for(const p of rows) {
      const project=projects.get(p.project_id)
      if(!p.is_published || !project)throw unavailable()
      const a=extractProjectShareAccessConfig(project.visual_settings)
      if(a.paused || (a.enabled && (!a.password_hash || !isProjectShareAccessGranted(req,p.project_id,a.password_hash))))throw unavailable()
      if(p.folder_id) {
        const folder=folders.get(p.folder_id)
        if(!folder||folder.project_id!==p.project_id)throw unavailable()
        const f=extractFolderShareAccessConfig(folder)
        if(f.access_mode==='hidden'||(f.access_mode==='password_protected'&&(!f.password_hash||!isFolderShareAccessGranted(req,p.project_id,p.folder_id,f.password_hash))))throw unavailable()
      }
    }
  }
  return {byId,projects}
}
async function prepare(req:Request, ids:string[], clientSafe:boolean, variant:DownloadVariant,includeWatermark:boolean,mode:Mode):Promise<Response|PreparedFile[]> {
  const authorized=await loadAuthorizedPhotos(req,ids,clientSafe,includeWatermark)
  if(authorized instanceof Response)return authorized
  const result:PreparedFile[]=[]
  let rowCount=0,totalBytes=0,legacySizeLookups=0
  const pendingLarge:LargeRequest[]=[]
  let largeCount=0
  for(const batch of chunks(ids)) {
    req.signal.throwIfAborted()
    const files:FileRow[]=[]
    for(let offset=0;;offset+=PAGE) {
      const {data,error}=await supabase.from('photo_files')
        .select('id,photo_id,branch_type,file_name,original_file_name,object_key,storage_provider,bucket_name,version_no,created_at,width,height,size:file_size_bytes,derived_from:processing_meta->>derived_from,upload_session_id:processing_meta->>session_id,watermark_signature:processing_meta->>watermark_signature')
        .is('processing_meta->>bin_id',null).in('photo_id',batch)
        .in('branch_type',variant==='preview'?(includeWatermark?['display','client_preview']:['display']):includeWatermark?['original','raw','display','client_preview']:['original','raw','display'])
        .order('photo_id').order('id').range(offset,offset+PAGE-1)
      if(error)throw new DownloadError('Download metadata unavailable',503)
      const rows=(data||[]) as FileRow[]
      rowCount+=rows.length
      if(rowCount>MAX_METADATA_ROWS)throw new DownloadError('Too many photo versions in this selection. Split the download.',413)
      files.push(...rows)
      if(rows.length<PAGE)break
    }
    const byPhoto=new Map<string,FileRow[]>()
    for(const f of files){ const list=byPhoto.get(f.photo_id)||[];list.push(f);byPhoto.set(f.photo_id,list) }
    // A later original must be proven to be a deliberate camera-source
    // overwrite, not an AI/manual edit after the original disappeared.
    // Only one bounded lookup for this batch, only if such rows are present.
    const verifiedCameraOverwrites=new Set<string>()
    if(!clientSafe&&variant==='original') {
      const candidates=batch.flatMap(id=>{
        const file=firstCameraCandidate(byPhoto.get(id)||[])?.file
        const sid=file?cameraOverwriteSessionId(file):null
        return file&&sid?[{id,file,sid}]:[]
      })
      if(candidates.length) {
        const {data:receiptRows,error}=await supabase.from('upload_sessions')
          .select('id,project_id,target_photo_id,result_photo_id,result_original_file_id,classification,upload_category,upload_decision,upload_source,status')
          .in('id',unique(candidates.map(x=>x.sid))).in('project_id',unique(candidates.map(x=>authorized.byId.get(x.id)!.project_id)))
        if(error)throw new DownloadError('Camera original provenance unavailable',503)
        const receipts=new Map(((receiptRows||[]) as CameraOverwriteReceipt[]).map(r=>[r.id,r]))
        for(const candidate of candidates)if(verifyCameraOverwrite(candidate.file,authorized.byId.get(candidate.id)!.project_id,receipts.get(candidate.sid)))
          verifiedCameraOverwrites.add(candidate.file.id)
      }
    }
    const watermarkChecks:{projectId:string;photoId:string;signature:string;sourceFileId:string}[]=[]
    const needed=new Map<string,string>()
    const largeChecks=new Map<string,LargeRequest>()
    const selection=new Map<string,FileRow>()
    for(const id of batch) {
      const rows=byPhoto.get(id)||[]
      const displayRows=rows.filter(f=>f.branch_type!=='client_preview')
      // Client preview rows must never advance the selected photographic version.
      const resolved=variant==='original'?selectStrictDownloadFile(displayRows,'original',verifiedCameraOverwrites)
        :variant==='full'?(selectStrictDownloadFile(displayRows,'large')??selectStrictDownloadFile(displayRows,'current'))
        :selectStrictDownloadFile(displayRows,'current')
      if(!resolved) {
        if(variant==='original')throw new DownloadError('Camera original is unavailable for one or more selected photos.',404)
        throw unavailable()
      }
      selection.set(id,resolved.file)
      if(!includeWatermark)continue
      const project=authorized.projects.get(authorized.byId.get(id)!.project_id)!
      const p={visual_settings:project.visual_settings,project_assets:project.project_assets} as Project
      const config=getClientWatermarkConfig(p)
      if(config.enabled) {
        if(!config.logoUrl)throw watermarkUnavailable()
        const signature=getWatermarkVersionSignature(p)
        // Distinct large output requires a separately verified ready artifact.
        // Never silently substitute the unwatermarked original or HD here.
        if(resolved.file.branch_type!=='display'){
          if(clientSafe||process.env.SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED!=='true')throw largeWatermarkUnavailable()
          largeChecks.set(id,{projectId:project.id,photoId:id,signature,sourceFileId:resolved.file.id,requirePublished:false})
          largeCount++
          continue
        }
        needed.set(id,signature)
        watermarkChecks.push({projectId:project.id,photoId:id,signature,sourceFileId:resolved.file.id})
      }
    }
    // Read-only checks: neither a plan nor signed-link retrieval queues or
    // renders photos. The management lookup permits unpublished photos after
    // admin access validation, but verifies the exact current source generation.
    const queuedMode=process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED==='true'
    let ready=new Map<string,string>()
    if(queuedMode&&watermarkChecks.length) {
      try {ready=clientSafe?await readReadyWatermarkPreviews(watermarkChecks):await readReadyManagementWatermarkPreviews(watermarkChecks)}
      catch {throw watermarkUnavailable()}
    }
    const largeReady=largeChecks.size?await readReadyLargeWatermarkDescriptors([...largeChecks.values()]):new Map<string,LargeWatermarkDescriptor>()
    for(const id of batch) {
      const originalSelection=selection.get(id)!
      const large=largeChecks.get(id)
      if(large){
        const descriptor=largeReady.get(id)
        if(!descriptor){pendingLarge.push(large);continue}
        assertLargeDescriptor(large,descriptor)
        const bucket=process.env.R2_BUCKET_NAME?.trim()
        if(!bucket)throw badSource()
        totalBytes+=descriptor.bytes
        if(totalBytes>MAX_BULK_BYTES)throw new DownloadError('Archive exceeds size limit',413)
        result.push({photoId:id,fileId:'large:'+descriptor.jobId+':'+createHash('sha256').update(descriptor.key).digest('hex'),
          name:sourceDownloadName(originalSelection,id).replace(/\.[^.]+$/,'')+'.jpg',size:descriptor.bytes,source:{type:'r2',bucket,key:descriptor.key}})
        continue
      }
      let file=originalSelection
      const signature=needed.get(id)
      if(signature) {
        const candidate=(byPhoto.get(id)||[]).find(f=>f.branch_type==='client_preview' && f.version_no===originalSelection.version_no &&
          canUsePersistedClientPreview(true,signature,f.watermark_signature) && (!queuedMode||f.object_key===ready.get(id)))
        if(!candidate)throw watermarkUnavailable()
        file=candidate
      }
      const source=sourceFor(file)
      let size=Number(file.size)
      // Some old rows have no recorded length. Resolve only these missing
      // metadata fields (one HEAD/stat at a time), never read their bytes in
      // preflight. Bound the number of remote lookups for old archives.
      if(file.size===null||file.size===undefined||size===0){
        if(++legacySizeLookups>50)throw new DownloadError('Too many files with missing size metadata. Split this download.',409)
        size=await lookupSize(source,req.signal)
      }
      if(!Number.isSafeInteger(size)||size<=0||size>MAX_BULK_BYTES)throw badSource()
      totalBytes+=size
      if(totalBytes>MAX_BULK_BYTES)throw new DownloadError('Archive exceeds size limit',413)
      let name=sourceDownloadName(file,id)
      // Mixed large ZIP keeps every selected photo. HD fallback is JPEG,
      // irrespective of the incoming original's file extension.
      if(file.branch_type==='display'||file.branch_type==='client_preview')name=name.replace(/\.[^.]+$/,'')+'.jpg'
      // The preview row can be updated in-place when watermark generation
      // changes. Bind a selected archive to the exact immutable object, not
      // merely the mutable photo_files UUID or its coincidentally equal size.
      const fileId=signature?String(file.id)+':'+createHash('sha256').update(file.object_key||'').digest('hex'):String(file.id)
      result.push({photoId:id,fileId,name,size,source})
    }
  }
  if(pendingLarge.length){
    // Only an explicit management plan may book worker slots. Links and ZIP
    // verify the immutable manifest and never enqueue, render, or wait.
    if(mode!=='plan')throw new DownloadError('Large watermark preparation is incomplete or expired. Please retry the download.',409)
    let requested=0
    for(const entry of pendingLarge.slice(0,MAX_LARGE_ENQUEUE_PER_PLAN)){
      req.signal.throwIfAborted()
      const state=await enqueueLargeWatermark(entry)
      if(state==='unsupported'||state==='unavailable'||state==='failed')throw largeWatermarkUnavailable()
      if(state==='busy')break
      requested++
    }
    return Response.json({error:'Large watermarked photos are being prepared. Retry shortly.',state:'preparing_large_watermarks',ready:largeCount-pendingLarge.length,total:largeCount,requested},{status:409,headers:{'Cache-Control':'private, no-store','Retry-After':'5'}})
  }
  return result
}
async function localPath(file:FileRow) {
  const root=await realpath(process.env.LOCAL_ORIGINALS_DIR||path.join(process.cwd(),'storage')).catch(()=>null)
  if(!root)throw badSource()
  for(const candidate of getCandidateLocalPaths(file.object_key||'')) {
    try {
      const resolved=await realpath(candidate)
      if(!resolved.startsWith(root+path.sep))continue
      const info=await stat(resolved)
      if(info.isFile())return {resolved,size:info.size}
    } catch { /* try only authorized, configured paths */ }
  }
  throw unavailable()
}
async function lookupSize(source:PreparedSource,signal:AbortSignal) {
  signal.throwIfAborted()
  const lookupSignal=AbortSignal.any([signal,AbortSignal.timeout(15_000)])
  if(source.type==='local')return (await localPath(source.file)).size
  if(source.type==='r2') {
    const obj=await r2.send(new HeadObjectCommand({Bucket:source.bucket,Key:source.key}),{abortSignal:lookupSignal})
    return Number(obj.ContentLength)
  }
  const response=await fetch(source.url,{method:'HEAD',cache:'no-store',redirect:'error',signal:lookupSignal})
  if(!response.ok)throw unavailable()
  return Number(response.headers.get('content-length'))
}
async function localStream(file:FileRow,size:number,signal:AbortSignal) {
  const local=await localPath(file)
  if(local.size!==size)throw unavailable()
  return createReadStream(local.resolved,{highWaterMark:64*1024,signal})
}
async function openFile(file:PreparedFile,signal:AbortSignal):Promise<AsyncIterable<Uint8Array>> {
  signal.throwIfAborted()
  const requestSignal=AbortSignal.any([signal,AbortSignal.timeout(30*60*1000)])
  const source=file.source
  if(source.type==='local')return localStream(source.file,file.size,requestSignal)
  if(source.type==='r2') {
    const obj=await r2.send(new GetObjectCommand({Bucket:source.bucket,Key:source.key}),{abortSignal:requestSignal})
    const body=obj.Body as (AsyncIterable<Uint8Array>&{destroy?:()=>void})|undefined
    if(!body||typeof body[Symbol.asyncIterator]!=='function'||obj.ContentLength!==file.size) { body?.destroy?.();throw unavailable() }
    // Cancel a live Node R2 stream even while a downstream consumer stops
    // between chunks, and always destroy it on early iterator return.
    async function* bounded() {
      const abort=()=>body!.destroy?.()
      requestSignal.addEventListener('abort',abort,{once:true})
      try {requestSignal.throwIfAborted();for await(const chunk of body!){requestSignal.throwIfAborted();yield chunk}} finally {requestSignal.removeEventListener('abort',abort);body!.destroy?.()}
    }
    return bounded()
  }
  const response=await fetch(source.url,{cache:'no-store',redirect:'error',signal:requestSignal})
  if(!response.ok||!response.body||Number(response.headers.get('content-length'))!==file.size){await response.body?.cancel().catch(()=>undefined);throw unavailable()}
  return readableChunks(response.body,requestSignal)
}
let activeZips=0
export async function POST(req:Request) {
  try {
    const {ids,clientSafe,variant,mode,expected,includeWatermark}=normalizeBulkRequest(await requestPayload(req))
    const files=await prepare(req,ids,clientSafe,variant,includeWatermark,mode)
    if(files instanceof Response)return files
    if(expected&&files.some(f=>expected.get(f.photoId)?.fileId!==f.fileId||expected.get(f.photoId)?.size!==f.size))throw new DownloadError('The selected files changed, please retry.',409)
    const plan=planZip(files)
    const metadata=plan.entries.map(x=>({photoId:x.entry.photoId,fileId:x.entry.fileId,name:new TextDecoder().decode(x.name),size:x.entry.size}))
    const directAvailable=files.every(f=>f.source.type==='r2')
    const commonHeaders={'Cache-Control':'private, no-store'}
    if(mode==='plan')return Response.json({success:true,entries:metadata,totalBytes:plan.length,directAvailable},{headers:commonHeaders})
    if(mode==='links') {
      if(!directAvailable)throw badSource()
      const entries=[]
      for(let i=0;i<files.length;i++) {
        const source=files[i].source as Extract<PreparedSource,{type:'r2'}>
        const url=await getSignedUrl(r2,new GetObjectCommand({Bucket:source.bucket,Key:source.key}),{expiresIn:1800})
        entries.push({...metadata[i],url})
      }
      return Response.json({success:true,entries},{headers:commonHeaders})
    }
    if(activeZips>=MAX_CONCURRENT_ZIPS)return Response.json({error:'Server download slots busy; retry shortly.'},{status:503,headers:{...commonHeaders,'Retry-After':'5'}})
    activeZips++
    const abort=new AbortController()
    const signal=AbortSignal.any([req.signal,abort.signal,AbortSignal.timeout(files.some(f=>f.fileId.startsWith('large:'))?30*60*1000:6*60*60*1000)])
    let finished=false
    const release=()=>{if(!finished){finished=true;activeZips--;signal.removeEventListener('abort',release);abort.abort()}}
    signal.addEventListener('abort',release,{once:true})
    if(signal.aborted){release();throw new DownloadError('Download cancelled',499)}
    const iterator=zipChunks(plan,openFile,signal)
    const stream=new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const {done,value}=await iterator.next()
          if(done){controller.close();release()}else controller.enqueue(value)
        }catch(error){release();controller.error(error)}
      },
      async cancel(){release();await iterator.return(undefined).catch(()=>undefined)}
    },{highWaterMark:1})
    return new Response(stream as ReadableStream<Uint8Array<ArrayBuffer>>,{
      headers:{...commonHeaders,'Cache-Control':'private, no-store, no-transform',
        'Content-Type':'application/zip','Content-Disposition':`attachment; filename="photos-${variant}.zip"`,
        'Content-Length':String(plan.length),'X-Accel-Buffering':'no',
        'X-Zip-Included-Count':String(files.length),'X-Zip-Skipped-Count':'0'}
    })
  }catch(error){
    const status=error instanceof DownloadError?error.status:500
    return Response.json({error:error instanceof DownloadError?error.message:'Download unavailable. Please retry.'},{status,headers:{'Cache-Control':'private, no-store'}})
  }
}
