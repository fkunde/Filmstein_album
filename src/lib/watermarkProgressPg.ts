import 'server-only'
import path from 'node:path'
import { Pool } from 'pg'

let pool: Pool | undefined
/** This role can only execute explicitly granted queue functions over a peer-authenticated socket. */
function database() {
  const host = process.env.SNAPFLARE_WATERMARK_DB_SOCKET_DIR
  const database = process.env.SNAPFLARE_WATERMARK_DB_NAME
  const port = Number(process.env.SNAPFLARE_WATERMARK_DB_PORT || 5432)
  if (!host || !path.isAbsolute(host) || !database || !/^[a-zA-Z0-9_]+$/.test(database) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid watermark database configuration')
  pool ??= new Pool({ host, database, port, user: 'snapflare_watermark_api', max: 1, idleTimeoutMillis: 10000, connectionTimeoutMillis: 3000, statement_timeout: 5000 })
  return pool
}
export async function readWatermarkProgress(projectId: string): Promise<unknown> {
  const result = await database().query('select snapflare_watermark.progress($1::uuid) as progress', [projectId])
  return result.rows[0]?.progress
}

const pending = new Map<string,Promise<string|null>>()

// One bounded wait per photo/signature in each web process. The PG row and
// singleton (not this map) protect against duplicate renders across processes.
export async function requestCurrentPreview(project:string,photo:string,signature:string) {
  const identity=JSON.stringify([project,photo,signature])
  const existing=pending.get(identity)
  if (existing) return existing
  if (pending.size>=12 || signature.length>4096) return null
  const task=(async()=>{
    const db=database()
    const lookup=async()=> (await db.query('select snapflare_watermark.current_preview($1,$2,$3) as key',
      [project,photo,signature])).rows[0]?.key as string|null
    const ready=await lookup()
    if (ready) return ready
    await db.query('select snapflare_watermark.prioritize($1,$2)',[project,photo])
    for (const ms of [200,400,800,1200,1800,2200]) {
      await new Promise(resolve=>setTimeout(resolve,ms))
      const key=await lookup()
      if (key) return key
    }
    return null
  })()
  pending.set(identity,task)
  try { return await task } finally { pending.delete(identity) }
}

/** Read-only batch lookup, unlike requestCurrentPreview: never prioritizes or
 * starts a render from a download request. Existing peer grants only permit
 * the scoped current_preview function. */
export async function readReadyWatermarkPreviews(entries: readonly {projectId:string;photoId:string;signature:string}[]) {
  const result = new Map<string,string>()
  for (let i=0; i<entries.length; i+=50) {
    const rows = entries.slice(i,i+50)
    if (rows.some(x=>x.signature.length>4096)) throw new Error('Invalid watermark signature')
    const query = await database().query(
      'select x.photo_id, snapflare_watermark.current_preview(x.project_id::uuid,x.photo_id,x.signature) as key from jsonb_to_recordset($1::jsonb) as x(project_id text,photo_id text,signature text)',
      [JSON.stringify(rows.map(x=>({project_id:x.projectId,photo_id:x.photoId,signature:x.signature})))],
    )
    for (const row of query.rows) if (typeof row.key==='string') result.set(row.photo_id,row.key)
  }
  return result
}

/** Server-only, read-only management batch lookup. Caller MUST first verify
 * each photo's project access; this intentionally does not require public
 * publication and is never used in a client-safe request. */
export async function readReadyManagementWatermarkPreviews(entries:readonly {projectId:string;photoId:string;signature:string;sourceFileId:string}[]){
  const result=new Map<string,string>()
  for(let i=0;i<entries.length;i+=50){
    const rows=entries.slice(i,i+50)
    if(rows.some(x=>x.signature.length>4096))throw Error('Invalid watermark signature')
    const query=await database().query(
      'select x.photo_id, snapflare_watermark.admin_current_preview(x.project_id::uuid,x.photo_id,x.signature,x.source_file_id::uuid) as key from jsonb_to_recordset($1::jsonb) as x(project_id text,photo_id text,signature text,source_file_id text)',
      [JSON.stringify(rows.map(x=>({project_id:x.projectId,photo_id:x.photoId,signature:x.signature,source_file_id:x.sourceFileId})))])
    for(const row of query.rows)if(typeof row.key==='string')result.set(row.photo_id,row.key)
  }
  return result
}

export type LargeWatermarkRequest={projectId:string;photoId:string;signature:string;requirePublished:boolean}
export type LargeWatermarkDescriptor={key:string;bytes:number;sourceFileId:string;jobId:string}
export async function readReadyLargeWatermarkDescriptors(entries:readonly LargeWatermarkRequest[]) {
 const result=new Map<string,LargeWatermarkDescriptor>()
 if(process.env.SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED!=='true')return result
 for(let i=0;i<entries.length;i+=50){
  const rows=entries.slice(i,i+50)
  if(rows.some(x=>x.signature.length>4096||typeof x.requirePublished!=='boolean'))throw Error('Invalid large watermark query')
  const q=await database().query('select x.photo_id,snapflare_watermark.current_large(x.project_id::uuid,x.photo_id,x.signature,x.require_published) as item from jsonb_to_recordset($1::jsonb) as x(project_id text,photo_id text,signature text,require_published boolean)',[JSON.stringify(rows.map(x=>({project_id:x.projectId,photo_id:x.photoId,signature:x.signature,require_published:x.requirePublished})))])
  for(const row of q.rows){
   const d=row.item as LargeWatermarkDescriptor|null
   if(d&&typeof d.key==='string'&&Number.isSafeInteger(d.bytes)&&d.bytes>0&&d.bytes<=64*1024*1024)result.set(row.photo_id,d)
  }
 }
 return result
}
export async function readReadyLargeWatermarks(entries:readonly LargeWatermarkRequest[]){
 return new Map([...await readReadyLargeWatermarkDescriptors(entries)].map(([id,d])=>[id,d.key]))
}
export async function enqueueLargeWatermark(entry:LargeWatermarkRequest):Promise<'pending'|'ready'|'busy'|'unavailable'|'failed'|'unsupported'>{
 if(process.env.SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED!=='true'||entry.signature.length>4096||typeof entry.requirePublished!=='boolean')return 'unavailable'
 const q=await database().query('select snapflare_watermark.enqueue_large($1::uuid,$2,$3,$4) as status',[entry.projectId,entry.photoId,entry.signature,entry.requirePublished])
 const s=q.rows[0]?.status
 return ['pending','ready','busy','unavailable','failed','unsupported'].includes(s)?s:'unavailable'
}
const largeWaits=new Map<string,Promise<{key?:string;state:string}>>()
export async function requestCurrentLargeWatermark(entry:LargeWatermarkRequest){
 const id=JSON.stringify(entry),existing=largeWaits.get(id)
 if(existing)return existing
 if(largeWaits.size>=8)return {state:'busy'}
 const task=(async()=>{
  const ready=async()=>(await readReadyLargeWatermarks([entry])).get(entry.photoId)
  let key=await ready()
  if(key)return {state:'ready',key}
  const state=await enqueueLargeWatermark(entry)
  if(state!=='ready'&&state!=='pending')return {state}
  for(const ms of [300,600,1200,2400,3600]){
   await new Promise(resolve=>setTimeout(resolve,ms))
   key=await ready()
   if(key)return {key,state:'ready'}
  }
  return {state:'pending'}
 })()
 largeWaits.set(id,task)
 try{return await task}finally{largeWaits.delete(id)}
}
