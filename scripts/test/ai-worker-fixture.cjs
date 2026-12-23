// Real route handlers, worker HTTP request construction, AWS presigner and PG17.
// The model, PostgREST metadata adapter and object storage are synthetic.
const assert=require('node:assert/strict')
const {build}=require('esbuild')
const {Client}=require('pg')
const {S3Client}=require('@aws-sdk/client-s3')
const {spawn}=require('node:child_process')
const {createInterface}=require('node:readline')
const {createHash,randomUUID}=require('node:crypto')
const {readFile}=require('node:fs/promises')
const {existsSync}=require('node:fs')
const sharp=require('sharp')
const db=new Client()
const project=randomUUID(), photo='GP-TESTAI'
const dir=process.env.SNAPFLARE_PHOTO_JOBS_DIR
const key=project+'/'+photo+'/original/synthetic.jpg'
let pending=Promise.resolve()
function rows(sql,args){
 const result=pending.then(()=>db.query(sql,args)).then(r=>r.rows)
 pending=result.catch(()=>{})
 return result
}
const one=async(...args)=>(await rows(...args))[0]
const objects=new Map()
let badHead=false
S3Client.prototype.send=async function(cmd){
  assert.equal(cmd.constructor.name,'HeadObjectCommand')
  assert.equal(cmd.input.Bucket,'fixture-bucket')
  const d=objects.get(cmd.input.Key)
  assert.ok(d)
  return {...d,ContentLength:d.ContentLength+(badHead?1:0)}
}
const adapter={from(t){
  const values=[]
  const where=[]
  const push=(col,val,inList)=>{
    assert.match(col,/^[a-z_]+$/)
    values.push(val)
    where.push(col+'='+(inList?'any($'+values.length+')':'$'+values.length))
  }
  assert.ok(['photos','photo_files','projects'].includes(t))
  async function run(){return {data:JSON.parse(JSON.stringify(await rows('select * from '+t+' where '+where.join(' AND '),values)))}}
  return {select(){return this},eq(k,v){push(k,v,false);return this},in(k,v){push(k,v,true);return this},
    is(){return this},not(){return this},or(){return this},order(){return this},then(resolve,reject){return run().then(resolve,reject)},
    async maybeSingle(){return {data:(await run()).data[0]}}}
}}
async function entry(){
 const js=await build({stdin:{resolveDir:process.cwd(),contents:`
 export {POST as claim} from './app/api/retouch-worker/claim/route'
 export {POST as prepare} from './app/api/retouch-worker/prepare/route'
 export {POST as complete} from './app/api/retouch-worker/complete/route'
 export {POST as submit,GET as progress} from './app/api/projects/[id]/ai-retouch/route'
 `},platform:'node',bundle:true,format:'cjs',write:false,external:['pg','@aws-sdk/*','server-only'],
 plugins:[{name:'doubles',setup(build){
  build.onResolve({filter:/auth\/(projectPermissions|session)$/},()=>({path:'auth',external:true}))
  build.onResolve({filter:/supabase\/server$|projectReadCache$/},a=>({path:a.path.includes('supabase')?'adapter':'cache',external:true}))
 }}]})
 const mod={exports:{}}
 const auth={requireAdminApiAuth:async()=>({username:'fixture'}),
    getProjectPermissionContext:async(_user,id)=>({exists:true,canAccessProject:true,canManageProject:id!=='forbidden'})}
 new Function('module','exports','require',js.outputFiles[0].text)(mod,mod.exports,k=>({'server-only':{},auth,adapter:{supabase:adapter},cache:{invalidateProjectReadCaches(){}}})[k]??require(k))
 return mod.exports
}
const identity={workerName:'fixture',engineVersion:'test'}
let api
async function submit(id,photoIds,status=202,extra={}){
 const response=await api.submit(new Request('https://web.invalid/api/projects/'+id+'/ai-retouch',{method:'POST',
   body:JSON.stringify({action:'cull_and_retouch',photoIds,autoRetouchWinners:false,...extra})}),{params:Promise.resolve({id})})
 assert.equal(response.status,status)
 return response.json()
}
async function progress(id,runId){
 const response=await api.progress(new Request('https://web.invalid/api/projects/'+id+'/ai-retouch?progress=1'),{params:Promise.resolve({id})})
 assert.equal(response.status,200)
 return (await response.json()).runs.find(r=>r.id===runId)
}
async function request(endpoint,body,expected=200,secret='fixture-key',protocol='r2-v2'){
 const json=JSON.stringify(body)
 const res=await api[endpoint](new Request('https://web.invalid/api/retouch-worker/'+endpoint,{method:'POST',
   headers:{'X-Snapflare-Worker-Key':secret,'X-Snapflare-Protocol':protocol},body:json}))
 const response=await res.json()
 assert.equal(res.status,expected,endpoint+' '+res.status+' '+response.error)
 return response
}
const signed=url=>{
 const u=new URL(url)
 assert.equal(u.host,'fake.r2.cloudflarestorage.com')
 assert.match(u.searchParams.get('X-Amz-Signature'),/^[0-9a-f]{64}$/)
 assert.ok(+u.searchParams.get('X-Amz-Expires')<=600)
 return u.pathname.slice('/fixture-bucket/'.length)
}
async function render(job){
 const proc=spawn('python3',['ai-lab/retouch_service/test_worker.py',dir],{stdio:['pipe','pipe','inherit']})
 const exited=new Promise(resolve=>proc.once('exit',resolve))
 const reply=o=>proc.stdin.write(JSON.stringify(o)+'\n')
 let complete,urls
 reply(job)
 try{
 for await(const line of createInterface({input:proc.stdout})){
  const msg=JSON.parse(line)
  if(msg.get){assert.equal(signed(msg.get),key);reply(true)}
  else if(msg.prepare){
   assert.equal(msg.headers['x-snapflare-protocol'],'r2-v2')
   assert.equal(msg.headers['x-snapflare-worker-key'],'fixture-key')
   const body=msg.prepare
   assert.ok(JSON.stringify(body).length<1200)
   await request('prepare',{...body,workerName:'wrong'},409)
   await request('prepare',{...body,photoId:'not-in-lease'},409)
   await request('prepare',{...body,files:{...body.files,original:{...body.files.original,width:1}}},409)
   const result=await request('prepare',body)
   urls=result.uploads
   const other=structuredClone(body);other.files.thumb.sha256='f'.repeat(64)
   await request('prepare',other,409)
   reply(result)
  }else if(msg.put){
   assert.ok(Object.values(urls).includes(msg.put))
   const path=signed(msg.put),branch=path.split('/')[2]
   assert.equal(urls[branch],msg.put)
   assert.ok(path.startsWith(project+'/'+photo+'/') && !objects.has(path))
   const bytes=await readFile(dir+'/'+msg.digest)
   assert.equal(createHash('sha256').update(bytes).digest('base64'),msg.headers['x-amz-checksum-sha256'])
   const meta=await sharp(bytes).metadata()
   // New AI claims use canonical 4000px HD even for a historical 1600 preset.
   assert.equal(job.items[0].edge,'4000')
   assert.equal(meta.width,branch==='thumb'?400:1800)
   assert.ok(!meta.exif)
   objects.set(path,{ContentLength:bytes.length,ContentType:'image/jpeg',Metadata:{sha256:msg.digest}})
   reply(true)
  }else{complete=msg.complete;reply(true)}
 }
 assert.equal(await exited,0);assert.ok(complete);return complete
 }finally{proc.stdin.end();proc.kill()}
}
async function main(){
 await db.connect()
 api=await entry()
 await request('claim',identity,401,'incorrect')
 await request('claim',identity,426,'fixture-key','v1')
 await request('complete',{image_base64:'AA'},415)
 assert.equal((await request('claim',identity)).job,null)
 await sharp({create:{width:1800,height:1200,channels:3,background:'blue'}}).jpeg().toFile(dir+'/source.jpg')
 await rows('insert into projects(id,visual_settings) values($1,$2)',[project,{auto_publish:true,publish_strategy:'retouch'}])
 await rows('insert into photos(global_photo_id,project_id) values($1,$2)',[photo,project])
 const ids=[]
 for(const branch of ['original','display']){
  ids.push((await one("insert into photo_files(photo_id,branch_type,version_no,object_key,bucket_name,storage_provider,width,height,processing_meta,file_name) values($1,$2,1,$3,'fixture-bucket','r2',1800,1200,$4,'fixture.jpg') returning id",[photo,branch,key.replace('/original/','/'+branch+'/'),{preset:'1600'}])).id)
 }
 await rows('update photo_files set checksum_sha256=$2 where id=$1',[ids[0],createHash('sha256').update(await readFile(dir+'/source.jpg')).digest('hex')])
 await rows('update photos set original_file_id=$2,retouched_file_id=$3 where global_photo_id=$1',[photo,...ids])
 await rows("insert into snapflare_ai.inbox values($1,$2)",[randomUUID(),{photoId:photo,projectId:project,folderId:null,originalId:ids[0],displayId:ids[1],category:'publish-retouch',settings:{auto_publish:true,publish_strategy:'retouch'}}])
 const both=await Promise.all([request('claim',identity),request('claim',identity)])
 const jobs=both.filter(x=>x.job)
 assert.equal(jobs.length,1)
 const job=jobs[0].job
 assert.equal(job.items.length,1)
 const c=await render(job)
 assert.equal(objects.size,3)
 await request('complete',{...c,workerName:'wrong'},409)
 await request('complete',{...c,leaseId:randomUUID()},409)
 await request('complete',{...c,retouchedPhotos:c.retouchedPhotos.concat(c.retouchedPhotos)},409)
 await request('complete',{...c,retouchedPhotos:[{...c.retouchedPhotos[0],objectKey:'arbitrary'}]},409)
 badHead=true;await request('complete',c,409);badHead=false
 const files=()=>rows('select * from photo_files where photo_id=$1',[photo])
 assert.equal((await files()).length,2)
 await rows("create function public.reject_test() returns trigger language plpgsql as $$begin raise exception 'failure'; end$$; create trigger fail before update on public.photos for each row execute function public.reject_test()")
 await request('complete',c,409)
 assert.equal((await files()).length,2)
 await rows('drop trigger fail on public.photos')
 const finished=await Promise.all([request('complete',c),request('complete',c)])
 assert.ok(finished.every(x=>x.persistedRetouched===1))
 assert.equal((await files()).length,5)
 const current=await one('select * from photos where global_photo_id=$1',[photo])
 assert.equal(current.original_file_id,ids[0]);assert.notEqual(current.retouched_file_id,ids[1])
 assert.equal(current.is_published,true)
 assert.equal(current.metadata.ai_retouch.version_no,2)
 assert.equal((await request('claim',identity)).job,null)
 await submit('forbidden',[photo],403)
 await submit(project,[photo],415,{image_base64:'AA'})
 await submit(project,[photo],413,{data:'A'.repeat(262145)})
 const manual=()=>submit(project,[photo])
 assert.equal((await manual()).queued,1)
 const cj=(await request('claim',identity)).job
 const result={...identity,leaseId:cj.leaseId,cullDecisions:[{photo_id:photo,status:'CULLED_BLINK',burst_id:1,burst_score:1,reason:'synthetic'}],retouchedPhotos:[],failedPhotoIds:[]}
 assert.equal((await request('complete',result)).persistedCulled,1)
 assert.equal((await one('select is_published from photos where global_photo_id=$1',[photo])).is_published,false)
 await manual()
 const stale=(await request('claim',identity)).job
 await rows('update photos set retouched_file_id=$2 where global_photo_id=$1',[photo,ids[1]])
 await request('complete',{...result,leaseId:stale.leaseId},409)
 await rows("update snapflare_ai.tasks set deadline=now()-interval '1 minute' where lease=$1",[stale.leaseId])
 await request('complete',{...result,leaseId:stale.leaseId},409)
 // A completed database lease may carry an unfinished burst into the next
 // claim. Only committed decisions advance progress, even after a web restart.
 const album=randomUUID()
 await rows('insert into projects(id,visual_settings) values($1,$2)',[album,{}])
 const photos=Array.from({length:500},(_,i)=>'GP-BURST-'+String(i).padStart(4,'0'))
 await rows("insert into photos(global_photo_id,project_id,updated_at) select pid,$1,now()+(501-idx)*interval '100 milliseconds' from unnest($2::text[]) with ordinality as x(pid,idx)",[album,photos])
 await rows(`insert into photo_files(photo_id,branch_type,version_no,object_key,bucket_name,storage_provider,width,height,created_at,exif)
 select global_photo_id,b,1,$1::text||'/'||global_photo_id||'/'||b||'/test.jpg','fixture-bucket','r2',1600,800,updated_at,
 jsonb_build_object('captured_at',to_char(timestamp '2026-01-01 10:00:00'+regexp_replace(global_photo_id,'^.*-','')::int*interval '100 milliseconds','YYYY-MM-DD"T"HH24:MI:SS.MS')||'Z')
 from photos cross join unnest(array['original','display']) b where project_id=$1::uuid`,[album])
 await rows("update photos p set original_file_id=o.id,retouched_file_id=d.id from photo_files o,photo_files d where o.photo_id=p.global_photo_id and d.photo_id=p.global_photo_id and o.branch_type='original' and d.branch_type='display' and p.project_id=$1",[album])
 const queued=await submit(album,[...photos].reverse())
 assert.equal(queued.queued,500)
 let committed=0,pages=0
 while(committed<500){
   let next=(await request('claim',identity)).job
   // After restart the earlier stale-version task may be acknowledged as skipped first.
   if(!next && pages===1)next=(await request('claim',identity)).job
   assert.ok(next,'no job on page '+pages)
   assert.equal(next.projectId,album)
   assert.equal(next.partialRetouchComplete,false)
   assert.deepEqual(next.items.map(x=>x.photoId),photos.slice(committed,committed+14))
   assert.equal(next.moreFrames,committed+14<500)
   const delay=pages===0?3:0
   const cullDecisions=next.items.slice(0,next.items.length-delay).map(x=>({photo_id:x.photoId,status:'SELECTED_BEST',burst_id:1,burst_score:1,reason:'synthetic'}))
   const page={...identity,leaseId:next.leaseId,cullDecisions,retouchedPhotos:[],failedPhotoIds:[],deferredPhotoIds:next.items.slice(cullDecisions.length).map(x=>x.photoId)}
   if(pages===0){
     await request('complete',{...page,deferredPhotoIds:[photos[0]]},409)
     await request('complete',{...page,partial:true},409)
     assert.equal((await request('claim',identity)).job,null)
   }
   assert.equal((await request('complete',page)).persistedCulled,cullDecisions.length)
   if(pages===0){
     delete global.photoQueue;delete global.retouchWorkerLeases
     api=await entry()
     assert.equal((await progress(album,queued.runId)).remaining,489)
   }
   committed+=cullDecisions.length;pages++
 }
 assert.equal((await one("select count(*) from photos where project_id=$1 and metadata->'ai_cull' is not null",[album])).count,'500')
 const finalRun=await progress(album,queued.runId)
 assert.equal(finalRun.remaining,0);assert.equal(finalRun.failed,0);assert.equal(finalRun.skipped,0)
 console.log('PASS 500 photos across '+pages+' actual PG-backed claims, deferred group and restart')
 // One source may be repeatedly deferred because of interleaved old claims.
 // Emulate two *valid* historical tail checkpoints and ensure its next lease
 // is forced to close (including a different tail member's malicious defer).
 const forcedAlbum=randomUUID()
 const forcedPhotos=Array.from({length:40},(_,i)=>'GP-DEFER-'+String(i).padStart(2,'0'))
 await rows('insert into projects(id,visual_settings) values($1,$2)',[forcedAlbum,{}])
 await rows("insert into photos(global_photo_id,project_id,updated_at) select pid,$1,now()+idx*interval '100 milliseconds' from unnest($2::text[]) with ordinality as x(pid,idx)",[forcedAlbum,forcedPhotos])
 await rows(`insert into photo_files(photo_id,branch_type,version_no,object_key,bucket_name,storage_provider,width,height,created_at,exif)
 select global_photo_id,b,1,$1::text||'/'||global_photo_id||'/'||b||'/test.jpg','fixture-bucket','r2',1600,800,updated_at,
 jsonb_build_object('captured_at',to_char(timestamp '2026-01-01 10:00:00'+regexp_replace(global_photo_id,'^.*-','')::int*interval '100 milliseconds','YYYY-MM-DD"T"HH24:MI:SS.MS')||'Z')
 from photos cross join unnest(array['original','display']) b where project_id=$1::uuid`,[forcedAlbum])
 await rows("update photos p set original_file_id=o.id,retouched_file_id=d.id from photo_files o,photo_files d where o.photo_id=p.global_photo_id and d.photo_id=p.global_photo_id and o.branch_type='original' and d.branch_type='display' and p.project_id=$1",[forcedAlbum])
 const forcedRun=await submit(forcedAlbum,forcedPhotos)
 const firstTail=(await request('claim',identity)).job
 assert.equal(firstTail.projectId,forcedAlbum);assert.equal(firstTail.moreFrames,true)
 const decisionsFor=items=>items.map(x=>({photo_id:x.photoId,status:'SELECTED_BEST',burst_id:1,burst_score:1,reason:'synthetic'}))
 const tailId=firstTail.items.at(-1).photoId
 const deferredPage={...identity,leaseId:firstTail.leaseId,cullDecisions:decisionsFor(firstTail.items.slice(0,-1)),retouchedPhotos:[],failedPhotoIds:[],deferredPhotoIds:[tailId]}
 await request('complete',deferredPage)
 // Make the second previously validated tail receipt durable; equivalent to
 // a second deferral whose neighbouring frames have since changed.
 await rows(`insert into snapflare_ai.tasks(lease,pid,project,identity_hash,deadline,spec,snapshot,changed,manifest,receipt,finished)
 select gen_random_uuid(),pid,project,identity_hash,deadline,spec,snapshot,changed,manifest,receipt,finished from snapflare_ai.tasks
 where lease=$1 and pid=$2 and receipt->>'deferred'='true'`,[firstTail.leaseId,tailId])
 const closingLease=(await request('claim',identity)).job
 assert.equal(closingLease.moreFrames,false)
 assert.ok(closingLease.items.some(x=>x.photoId===tailId))
 assert.equal((await one("select count(*) from snapflare_ai.tasks where lease=$1 and spec->>'forceFinalizeTail'='true'",[closingLease.leaseId])).count,'1')
 const malicious={...identity,leaseId:closingLease.leaseId,cullDecisions:decisionsFor(closingLease.items.slice(0,-1)),retouchedPhotos:[],failedPhotoIds:[],deferredPhotoIds:[closingLease.items.at(-1).photoId]}
 assert.notEqual(malicious.deferredPhotoIds[0],tailId)
 await request('complete',malicious,409)
 const closeAll={...malicious,cullDecisions:decisionsFor(closingLease.items),deferredPhotoIds:[]}
 assert.equal((await request('complete',closeAll)).persistedCulled,closingLease.items.length)
 assert.equal((await request('complete',closeAll)).persistedCulled,closingLease.items.length)
 while((await progress(forcedAlbum,forcedRun.runId)).remaining){
   const lease=(await request('claim',identity)).job
   assert.equal(lease.projectId,forcedAlbum)
   await request('complete',{...identity,leaseId:lease.leaseId,cullDecisions:decisionsFor(lease.items),retouchedPhotos:[],failedPhotoIds:[],deferredPhotoIds:[]})
 }
 assert.equal((await progress(forcedAlbum,forcedRun.runId)).failed,0)
 assert.equal((await one("select count(*) from photos where project_id=$1 and metadata->'ai_cull' is not null",[forcedAlbum])).count,'40')
 console.log('PASS durable defer budget forces atomic finalization, rejects another tail defer, exact ACK replay; all 40 decisions survive')
 // Durable chronological boundary: a later arrival predating a published
 // burst gets independent quality checks, not a retroactive duplicate vote.
 const lateAlbum=randomUUID()
 const cullSettings={ai_retouch:{cull_on_upload:true}}
 await rows('insert into projects(id,visual_settings) values($1,$2)',[lateAlbum,cullSettings])
 const auto=async(pid,captured_at)=>{
   await rows("insert into photos(global_photo_id,project_id,updated_at,upload_source) values($1,$2,now(),'admin')",[pid,lateAlbum])
   const ids=[]
   for(const b of ['original','display']){
     ids.push((await one("insert into photo_files(photo_id,branch_type,version_no,object_key,bucket_name,storage_provider,width,height,exif) values($1,$2,1,$3,'fixture-bucket','r2',1600,800,$4) returning id",[pid,b,lateAlbum+'/'+pid+'/'+b+'/test.jpg',captured_at?{captured_at}:{}])).id)
   }
   await rows('update photos set original_file_id=$2,retouched_file_id=$3 where global_photo_id=$1',[pid,...ids])
   await rows("insert into snapflare_ai.inbox values($1,$2)",[randomUUID(),{photoId:pid,projectId:lateAlbum,folderId:null,originalId:ids[0],displayId:ids[1],category:null,settings:cullSettings}])
 }
 const claimCapture=async()=>await request('claim',{...identity,captureOrderingV1:true})
 await auto('GP-CAP-FIRST','2026-01-01T10:00:01.100Z')
 assert.equal((await claimCapture()).job,null)
 await new Promise(resolve=>setTimeout(resolve,3650))
 const committedCapture=(await claimCapture()).job
 assert.equal(committedCapture.projectId,lateAlbum)
 assert.equal(committedCapture.items[0].timestamp,Date.parse('2026-01-01T10:00:01.100Z')/1000)
 await request('complete',{...identity,leaseId:committedCapture.leaseId,cullDecisions:decisionsFor(committedCapture.items),retouchedPhotos:[],failedPhotoIds:[]})
 delete global.photoQueue;delete global.retouchWorkerLeases
 api=await entry()
 await auto('GP-CAP-LATE','2026-01-01T10:00:00.100Z')
 assert.equal((await claimCapture()).job,null)
 await new Promise(resolve=>setTimeout(resolve,3650))
 const late=(await claimCapture()).job
 assert.equal(late.items[0].photoId,'GP-CAP-LATE')
 assert.equal(late.items[0].timestamp,null);assert.equal(late.moreFrames,false)
 await request('complete',{...identity,leaseId:late.leaseId,cullDecisions:decisionsFor(late.items),retouchedPhotos:[],failedPhotoIds:[]})
 await auto('GP-CAP-UNKNOWN-1');await auto('GP-CAP-UNKNOWN-2')
 const old=(await request('claim',identity)).job
 assert.equal(old.items.length,1);assert.equal(old.items[0].timestamp,null);assert.equal(old.moreFrames,false)
 await request('complete',{...identity,leaseId:old.leaseId,cullDecisions:decisionsFor(old.items),retouchedPhotos:[],failedPhotoIds:[]})
 await auto('GP-CAP-UNKNOWN-3')
 assert.equal((await claimCapture()).job,null)
 await new Promise(resolve=>setTimeout(resolve,3650))
 const modern=(await claimCapture()).job
 assert.ok(modern.items.length>=1)
 assert.ok(modern.items.every(x=>x.timestamp===null));assert.equal(modern.moreFrames,false)
 await request('complete',{...identity,leaseId:modern.leaseId,cullDecisions:decisionsFor(modern.items),retouchedPhotos:[],failedPhotoIds:[]})
 console.log('PASS authority EXIF order, durable late capture after restart, legacy unknown isolation and negotiated unknown batch')


 // Retouch-only rolling lease: 12 reserved once, immediate subset publication
 // and retry, even after losing Node in-memory state. No customer data.
 const rollingAlbum=randomUUID()
 const rolling=Array.from({length:13},(_,i)=>'GP-ROLL-'+String(i).padStart(2,'0'))
 await rows('insert into projects(id,visual_settings) values($1,$2)',[rollingAlbum,{}])
 await rows("insert into photos(global_photo_id,project_id,updated_at) select pid,$1,now()+idx*interval '100 milliseconds' from unnest($2::text[]) with ordinality as x(pid,idx)",[rollingAlbum,rolling])
 await rows(`insert into photo_files(photo_id,branch_type,version_no,object_key,bucket_name,storage_provider,width,height,created_at,processing_meta)
 select global_photo_id,b,1,$1::text||'/'||global_photo_id||'/'||b||'/test.jpg','fixture-bucket','r2',1600,800,updated_at,'{"preset":"1600"}'
 from photos cross join unnest(array['original','display']) b where project_id=$1::uuid`,[rollingAlbum])
 await rows("update photos p set original_file_id=o.id,retouched_file_id=d.id from photo_files o,photo_files d where o.photo_id=p.global_photo_id and d.photo_id=p.global_photo_id and o.branch_type='original' and d.branch_type='display' and p.project_id=$1",[rollingAlbum])
 const rollRun=await submit(rollingAlbum,rolling,202,{action:'retouch_photos'})
 const cap=await request('claim',{...identity,retouchBatchSize:12})
 assert.equal(cap.capabilities.partialRetouchComplete,true)
 const lease=cap.job
 assert.equal(lease.items.length,12)
 assert.equal(lease.partialRetouchComplete,true)
 assert.equal((await request('claim',{...identity,retouchBatchSize:12})).job,null)
 delete global.photoQueue;delete global.retouchWorkerLeases
 api=await entry()
 assert.equal((await request('claim',{...identity,retouchBatchSize:12})).job,null)
 const [first,second,third]=lease.items.map(x=>x.photoId)
 const sha='b'.repeat(64)
 const desc=(width,height)=>({width,height,bytes:1024,sha256:sha})
 const manifest={original:desc(1600,800),display:desc(1600,800),thumb:desc(400,200)}
 const prep=await request('prepare',{...identity,leaseId:lease.leaseId,photoId:first,files:manifest})
 for(const name of Object.keys(manifest)){
   objects.set(signed(prep.uploads[name]),{ContentLength:1024,ContentType:'image/jpeg',Metadata:{sha256:sha}})
 }
 const edit={photoId:first,qc_passed:true,timing_ms:25,route:'synthetic',crop_applied:false,crop_deg:0,moire_applied:false,is_group_photo:false}
 let part={...identity,leaseId:lease.leaseId,partial:true,retouchedPhotos:[edit],cullDecisions:[],failedPhotoIds:[]}
 await request('complete',{...part,partial:false},409) // old whole lease still strict
 badHead=true;await request('complete',part,409);badHead=false
 await request('complete',{...part,workerName:'wrong'},409)
 const bridge=process.env.SNAPFLARE_PARTIAL_REPORTER_FIXTURE || 'tests/python/worker_partial_contract_fixture.py'
 let p
 global.retouchWorkerHeartbeat.lastSeenAt=Date.now()-40000
 if(existsSync(bridge)){
   const proc=spawn('python3',[bridge],{stdio:['pipe','pipe','inherit']})
   const exited=new Promise(resolve=>proc.once('exit',resolve))
   const reply=o=>proc.stdin.write(JSON.stringify(o)+'\n')
   let attempt=0,finished
   reply({job:lease,capabilities:cap.capabilities,outcomes:[{photoId:first,edit}],flushEach:true})
   try {
     for await(const line of createInterface({input:proc.stdout})){
       const msg=JSON.parse(line)
       if(msg.complete){
         attempt++
         if(attempt===1){
           part=msg.complete
           p=await request('complete',part)
           assert.equal((await progress(rollingAlbum,rollRun.runId)).remaining,12)
           reply({transportError:true}) // DB already committed, client lost ACK
         }else{
           assert.deepEqual(msg.complete,part)
           reply({code:200,body:await request('complete',msg.complete)})
         }
       }else finished=msg.done
     }
     assert.equal(await exited,0);assert.equal(attempt,2)
     assert.deepEqual(finished,{committed:1,failed:false,enabled:true})
   } finally {proc.stdin.end();proc.kill()}
   console.log('PASS actual Mac Python partial reporter against real Web claim/complete route and durable dropped-ACK replay')
 }else p=await request('complete',part)
 assert.equal(p.persistedRetouched,1);assert.equal(p.remaining,11)
 assert.ok(Date.now()-global.retouchWorkerHeartbeat.lastSeenAt<10000)
 assert.equal((await progress(rollingAlbum,rollRun.runId)).remaining,12)
 assert.equal((await request('complete',part)).remaining,11) // lost ACK replay
 assert.equal((await one('select count(*) from photo_files where photo_id=$1',[first])).count,'5')
 await request('complete',{...part,failedPhotoIds:[second]},409) // changed/mixed receipt
 const next=await request('claim',{...identity,retouchBatchSize:12})
 assert.equal(next.job.items.length,1);assert.equal(next.job.items[0].photoId,rolling[12])
 assert.equal((await request('claim',{...identity,retouchBatchSize:12})).job,null)
 const failPart={...part,retouchedPhotos:[],failedPhotoIds:[second]}
 assert.equal((await request('complete',failPart)).remaining,10)
 assert.equal((await request('complete',failPart)).remaining,10)
 await rows("update snapflare_ai.tasks set deadline=now()-interval '1 minute' where lease=$1 and pid=$2",[lease.leaseId,third])
 await request('complete',{...failPart,failedPhotoIds:[third]},409)
 const rest=lease.items.slice(3).map(x=>x.photoId)
 const disjoint=await Promise.all([request('complete',{...failPart,failedPhotoIds:rest.slice(0,4)}),request('complete',{...failPart,failedPhotoIds:rest.slice(4)})])
 assert.ok(disjoint.some(x=>x.remaining===0))
 assert.equal((await one("select count(*) from snapflare_ai.tasks where lease=$1 and finished is not null",[lease.leaseId])).count,'11')
 await request('complete',{...failPart,leaseId:next.job.leaseId,failedPhotoIds:[rolling[12]]})
 await rows("update snapflare_ai.tasks set finished=now() where lease=$1 and pid=$2",[lease.leaseId,third])
 console.log('PASS partial retouch real route: durable capacity, restart, R2 HEAD verification, subset progress, lost ACK, mixed replay denied, expired task denied')
 assert.equal((await one("select has_function_privilege('anon','snapflare_ai.worker_active(text)','EXECUTE') as allowed")).allowed,false)
 await rows('set role snapflare_ai_api')
 await assert.rejects(rows('select * from public.photo_files'),/permission denied/)
 await assert.rejects(rows('select * from snapflare_ai.tasks'),/permission denied/)
 console.log('PASS AI real routes + Python worker + PG17 + fake S3: race, signed GET/3 conditional PUTs, HEAD, stale/expired/wrong worker, rollback, replay, cull, ACL')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.end())
