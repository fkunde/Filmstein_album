import 'server-only'
import {createHash, randomUUID} from 'node:crypto'
import {isAbsolute} from 'node:path'
import {Pool,type PoolClient} from 'pg'
import {S3Client,GetObjectCommand,HeadObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3'
import {getSignedUrl} from '@aws-sdk/s3-request-presigner'
import type {PhotoJob} from './photoJobQueue'
import type {PhotoFileRow} from './photoVersions'
import type {ProjectAiRetouchConfig} from '../data/mockData'

// Path-style keeps the HTTPS hostname at account.r2.cloudflarestorage.com.
const r2=new S3Client({region:'auto',forcePathStyle:true,
  endpoint:'https://'+process.env.R2_ACCOUNT_ID+'.r2.cloudflarestorage.com',
  credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID!,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY!}})

const branches=['original','display','thumb'] as const
type Branch=typeof branches[number]
type Descriptor={width:number;height:number;bytes:number;sha256:string}
type Manifest=Record<Branch,Descriptor>
type Spec=PhotoJob & {
  timestamp?:number|null; moreFrames?:boolean; forceFinalizeTail?:boolean; action:'cull'|'retouch'; engine:string; sourceId:string; objectKey:string; width:number; height:number
  preset:string; intensity:number; edge:string; keys:Record<Branch,string>; attemptKey:string
}
export function check(ok:unknown):asserts ok {if(!ok) throw Error('Rejected worker metadata')}
export function fields(obj:unknown,keys:string[]):asserts obj is Record<string,unknown>{
  check(obj && typeof obj==='object' && !Array.isArray(obj) && Object.keys(obj).every(k=>keys.includes(k)))
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function identity(key:string,name:unknown,engine:unknown){
  check(key && typeof name==='string' && name.trim() && name.length<=128 && typeof engine==='string' && engine.trim() && engine.length<=128)
  return hash([key,name,engine])
}
export async function aiDB<T>(fn:(client:PoolClient)=>Promise<T>){
  const host=process.env.SNAPFLARE_MEDIA_DB_SOCKET_DIR,database=process.env.SNAPFLARE_MEDIA_DB_NAME
  const port=Number(process.env.SNAPFLARE_MEDIA_DB_PORT || 5432)
  check(process.env.SNAPFLARE_DATABASE_MODE==='postgres' && process.env.SNAPFLARE_RETOUCH_DISABLED!=='1' &&
    host && isAbsolute(host) && database && /^[a-zA-Z0-9_]+$/.test(database) && Number.isInteger(port) && port>0 && port<65536)
  // One bounded peer pool even when Next bundles multiple handlers separately.
  const runtime=globalThis as typeof globalThis & {snapflareAiPeer?: {target:string;pool:Pool}}
  const target=JSON.stringify([host,database,port])
  runtime.snapflareAiPeer ??= {target,pool:new Pool({host,database,port,user:'snapflare_ai_api',
    max:1,allowExitOnIdle:true,idleTimeoutMillis:10000,connectionTimeoutMillis:3000,
    statement_timeout:8000,query_timeout:10000,application_name:'snapflare-ai'})}
  check(runtime.snapflareAiPeer.target===target)
  const db=await runtime.snapflareAiPeer.pool.connect()
  let discard=false
  try {
    await db.query('BEGIN')
    const result=await fn(db)
    await db.query('COMMIT')
    return result
  } catch(e){await db.query('ROLLBACK').catch(()=>{discard=true});throw e}
  finally {db.release(discard)}
}
function bucket(){
  const name=process.env.R2_BUCKET_NAME
  check(name)
  return name
}
export function specification(job:PhotoJob,action:'cull'|'retouch',retouch:boolean,engine:string,
    config:ProjectAiRetouchConfig,source:PhotoFileRow,_preset:unknown):Spec {
  check(source.object_key && source.photo_id===job.photoId && source.storage_provider==='r2' && source.bucket_name===bucket())
  check(source.branch_type==='original'||(!retouch && source.branch_type==='display'))
  // New worker leases always use HD; already-issued leases carry their own immutable edge.
  const edge='4000'
  const width=Number(source.width),height=Number(source.height)
  check(!retouch || (width>0 && height>0 && width*height<=48_000_000))
  return {...job,action,retouch,engine,sourceId:source.id,objectKey:source.object_key,width,height,preset:config.preset,
    intensity:config.intensity,edge,keys:{original:randomUUID(),display:randomUUID(),thumb:randomUUID()},
    attemptKey:hash([job.projectId,job.photoId,job.originalId,job.displayId,job.runId,job.queuedAt])}
}
export async function signSource(s:Spec,branch:string,ttl:number){
  const base=(process.env.R2_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL || '').replace(/\/+$/,'')
  const key=base && s.objectKey.startsWith(base+'/') ? s.objectKey.slice(base.length+1):s.objectKey
  const prefix=[s.projectId,s.photoId,branch,''].join('/')
  check(/^[A-Za-z0-9_-]+$/.test(s.photoId) && key.startsWith(prefix) && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(key.slice(prefix.length)))
  return getSignedUrl(r2,new GetObjectCommand({Bucket:bucket(),Key:key}),{expiresIn:ttl})
}
const assetKey=(s:Spec,b:Branch)=>[s.projectId,s.photoId,b,s.keys[b]+'.jpg'].join('/')
const checksum=(d:Descriptor)=>Buffer.from(d.sha256,'hex').toString('base64')
function validate(files:Manifest,s:Spec){
  const {width:w,height:h}=files.original
  check(Math.max(w,h)===Math.max(s.width,s.height) && Math.min(w,h)===Math.min(s.width,s.height))
  for(const b of branches){
    const d=files[b]
    fields(d,['bytes','sha256','width','height'])
    check([d.bytes,d.width,d.height].every(n=>Number.isSafeInteger(n)&&n>0) && d.bytes<=128*1024*1024 &&
      typeof d.sha256==='string' && /^[a-f0-9]{64}$/.test(d.sha256))
    const edge=b==='thumb'?400:b==='display'&&s.edge!=='original'?Number(s.edge):Math.max(w,h)
    const scale=Math.min(1,edge/Math.max(w,h))
    check(Math.max(d.width,d.height)===Math.min(edge,Math.max(w,h)) && Math.abs(w*scale-d.width)<=1 && Math.abs(h*scale-d.height)<=1)
  }
}
export async function prepareWorker(body:Record<string,unknown>,worker:string){
  fields(body,['leaseId','photoId','workerName','engineVersion','files'])
  const files=body.files as Manifest
  fields(files,[...branches])
  const {spec,ttl}=await aiDB(async db=>{
    const {rows}=await db.query('SELECT snapflare_ai.prepare($1,$2,$3,$4) AS target',[body.leaseId,worker,body.photoId,files])
    const target=rows[0].target as {spec:Spec;ttl:number}
    validate(files,target.spec)
    check(target.ttl>5)
    return target
  })
  const uploads:Partial<Record<Branch,string>>={}
  for(const b of branches){
    const d=files[b]
    uploads[b]=await getSignedUrl(r2,new PutObjectCommand({Bucket:bucket(),Key:assetKey(spec,b),ContentType:'image/jpeg',
      ContentLength:d.bytes,IfNoneMatch:'*',ChecksumSHA256:checksum(d),Metadata:{sha256:d.sha256}}),
      {expiresIn:Math.min(180,ttl),signableHeaders:new Set(['content-type','content-length','if-none-match']),
       unhoistableHeaders:new Set(['x-amz-checksum-sha256','x-amz-meta-sha256'])})
    const signed=new URL(uploads[b]!).searchParams.get('X-Amz-SignedHeaders')?.split(';')
    check(['content-length','content-type','if-none-match','x-amz-checksum-sha256','x-amz-meta-sha256'].every(h=>signed?.includes(h)))
  }
  return uploads
}
async function verify(s:Spec,files:Manifest){
  validate(files,s)
  for(const b of branches){
    const head=await r2.send(new HeadObjectCommand({Bucket:bucket(),Key:assetKey(s,b)}),{abortSignal:AbortSignal.timeout(6000)})
    // The PUT signs both the service-validated checksum and the SHA metadata.
    check(head.ContentType==='image/jpeg' && head.ContentLength===files[b].bytes && head.Metadata?.sha256===files[b].sha256 &&
      (!head.ChecksumSHA256 || head.ChecksumSHA256===checksum(files[b])))
  }
}
type Task={spec:Spec;manifest:Manifest|null;receipt:unknown;finished:string|null}
function unique(items:unknown,field:string,ids:Set<string>){
  check(Array.isArray(items))
  const map=new Map<string,Record<string,unknown>>()
  for(const item of items){
    const key=item?.[field]
    check(ids.has(key) && !map.has(key))
    map.set(key,item)
  }
  return map
}
export async function publishResults(body:Record<string,unknown>,worker:string){
  fields(body,['workerName','engineVersion','leaseId','retouchedPhotos','cullDecisions','failedPhotoIds','deferredPhotoIds','partial'])
  const lease=body.leaseId
  check(typeof lease==='string')
  const read=async(db:PoolClient):Promise<Task[]> => (await db.query('SELECT snapflare_ai.batch($1,$2) AS task',[lease,worker])).rows.map(x=>x.task)
  const allTasks=await aiDB(read)
  check(allTasks.length>0)
  check(body.partial===undefined || typeof body.partial==='boolean')
  const partial=body.partial===true
  const tasks=allTasks
  const ids=new Set(tasks.map(t=>t.spec.photoId))
  const decisions=unique(body.cullDecisions,'photo_id',ids),edits=unique(body.retouchedPhotos,'photoId',ids)
  check(Array.isArray(body.failedPhotoIds))
  const failed=new Set(body.failedPhotoIds)
  check(failed.size===body.failedPhotoIds.length && [...failed].every(id=>ids.has(id)))
  const deferredIds=body.deferredPhotoIds??[]
  check(Array.isArray(deferredIds) && deferredIds.length<=6 && deferredIds.length<ids.size)
  const deferred=new Set(deferredIds)
  if(deferred.size){
    // A durable force-finalize marker on any member applies to the whole
    // mixed lease, not only the particular frame which exceeded its defer cap.
    check(allTasks.every(t=>!t.spec.forceFinalizeTail))
    const ordered=tasks.map(t=>t.spec).filter(j=>j.action==='cull'&&!failed.has(j.photoId))
      .sort((a,b)=>(a.timestamp??Infinity)-(b.timestamp??Infinity)||(a.photoId<b.photoId?-1:a.photoId>b.photoId?1:0))
    check(deferredIds.length===deferred.size && ordered.length>=deferred.size &&
      ordered.slice(-deferred.size).every(j=>j.moreFrames && typeof j.timestamp==='number' && deferred.has(j.photoId) && !decisions.has(j.photoId) && !edits.has(j.photoId)))
  }
  // Partial publication is restricted to pure retouch streams; combined/cull
  // streams must retain all-or-nothing burst semantics and deferred-tail checks.
  const selectedIds=new Set([...edits.keys(),...failed])
  if(partial)check(!decisions.size && !deferred.size && selectedIds.size>0 &&
    edits.size+failed.size===selectedIds.size &&
    allTasks.every(t=>t.spec.action==='retouch' && t.spec.retouch && !t.spec.cull))
  const selected=partial ? tasks.filter(t=>selectedIds.has(t.spec.photoId)) : tasks
  const digest=hash(body)
  const outputs=selected.map(({spec:s,manifest})=>{
    const pid=s.photoId,decision=decisions.get(pid),edit=edits.get(pid)
    if(deferred.has(pid))return {deferred:true,digest}
    if(failed.has(pid)){check(!edit && (!decision || s.action==='cull'));return {failed:true,digest}}
    check(Boolean(decision)===(s.action==='cull'))
    if(decision){
      fields(decision,['photo_id','status','burst_id','burst_score','reason','eye_open_score','blink_state','face_sharpness'])
      check(typeof decision.status==='string' && typeof decision.reason==='string' && decision.reason.length<=256 &&
        Number.isSafeInteger(decision.burst_id) && Number.isFinite(decision.burst_score))
      check([decision.eye_open_score,decision.face_sharpness].every(v=>v==null||Number.isFinite(v)) &&
        (decision.blink_state==null||typeof decision.blink_state==='string'&&decision.blink_state.length<80))
    }
    const selected=!decision||['SELECTED_BEST','SELECTED_BEST_FALLBACK'].includes(String(decision.status))
    check(Boolean(edit)===(selected && s.retouch))
    if(edit){
      fields(edit,['photoId','qc_passed','timing_ms','route','crop_applied','crop_deg','moire_applied','is_group_photo'])
      check(manifest && typeof edit.qc_passed==='boolean' && Number.isFinite(edit.timing_ms) && typeof edit.route==='string' &&
        edit.route.length<=128 && Number.isFinite(edit.crop_deg) &&
        [edit.crop_applied,edit.moire_applied,edit.is_group_photo].every(x=>typeof x==='boolean'))
    }
    return {decision,edit,digest}
  })
  const selectedKeys=new Set(selected.map(t=>t.spec.photoId))
  function replay(current:Task[]){
    const subset=current.filter(t=>selectedKeys.has(t.spec.photoId))
    check(subset.length===selected.length && (partial || current.length===tasks.length))
    if(!subset.some(t=>t.finished)) return false
    // Exact replay of the same subset only; never mix committed and new items.
    check(subset.every(t=>(t.receipt as {digest?:string})?.digest===digest))
    return true
  }
  let remaining=tasks.filter(t=>!t.finished).length
  if(!replay(tasks)){
    // No DB transaction/row locks held during R2 I/O.
    for(const t of selected) if(edits.has(t.spec.photoId))await verify(t.spec,t.manifest!)
    remaining=await aiDB(async db=>{
      const current=await read(db)
      if(!replay(current)){
        for(const [i,t] of selected.entries())await db.query('SELECT snapflare_ai.finish($1,$2,$3,$4)',[lease,worker,t.spec.photoId,outputs[i]])
      }
      return current.filter(t=>!t.finished && !selectedKeys.has(t.spec.photoId)).length
    })
  }
  return {lease,batch:selected.map(t=>t.spec).filter(j=>!deferred.has(j.photoId)),done:new Set([...selectedKeys].filter(id=>!failed.has(id)&&!deferred.has(id))),
    remaining,result:{persistedRetouched:edits.size,persistedCulled:[...decisions.keys()].filter(k=>!failed.has(k)).length,failed:failed.size,errors:[],...(partial?{remaining}:{})}}
}
