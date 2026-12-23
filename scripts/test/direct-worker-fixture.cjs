// Execute the actual bundled worker CLI. Simulate S3 and lost ACK after a real PG commit; use real
// Sharp, filesystem operations and database transactions.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const {Readable} = require('node:stream')
const {readdir} = require('node:fs/promises')
const {Client,Pool} = require('pg')
const sharp = require('sharp')
const {S3Client} = require('@aws-sdk/client-s3')
const objects = new Map()
const sha = data => crypto.createHash('sha256').update(data).digest('hex')
let rejectDisplay=false, replay=0, reads=0, originalPuts=0, lastState
S3Client.prototype.send = async function(cmd) {
  const x = cmd.input
  assert.equal(x.Bucket,'fixture-bucket')
  if(cmd.constructor.name==='PutObjectCommand'){
    assert.equal(x.IfNoneMatch,'*')
    if(/\/(original|raw)\//.test(x.Key))originalPuts++
    if(rejectDisplay && x.Key.includes('/display/')) throw Error('fixture connection lost')
    if(objects.has(x.Key)){replay++;throw Object.assign(Error('replay'),{$metadata:{httpStatusCode:412}})}
    const parts=[]
    if(Buffer.isBuffer(x.Body))parts.push(x.Body)
    else for await(const part of x.Body) parts.push(part)
    const bytes=Buffer.concat(parts)
    assert.equal(bytes.length,x.ContentLength)
    assert.equal(sha(bytes),Buffer.from(x.ChecksumSHA256,'base64').toString('hex'))
    objects.set(x.Key,bytes)
    return {}
  }
  const bytes=objects.get(x.Key)
  assert.ok(bytes)
  const ETag='"'+crypto.createHash('md5').update(bytes).digest('hex')+'"'
  if(cmd.constructor.name==='HeadObjectCommand') return {ContentLength:bytes.length,ChecksumSHA256:Buffer.from(sha(bytes),'hex').toString('base64'),ETag}
  assert.equal(cmd.constructor.name,'GetObjectCommand')
  reads++
  return {ContentLength:bytes.length,ETag,Body:Readable.from([bytes.subarray(0,51),bytes.subarray(51)])}
}
// The real Next completion handler uses a fixture permission context and
// a tiny PostgREST-shaped adapter pointing only at the disposable PG cluster.
const admin=new Client()
function completionRoute(){
  const {buildSync}=require('esbuild')
  const js=buildSync({entryPoints:['app/api/upload/direct/complete/route.ts'],platform:'node',bundle:true,format:'cjs',write:false,
    external:['@aws-sdk/client-s3','@/lib/*']}).outputFiles[0].text
  const module={exports:{}}
  const fixture={
    '@/lib/auth/session':{requireAdminApiAuth:async()=>({username:'fixture'})},
    '@/lib/auth/projectPermissions':{getProjectPermissionContext:async(_a,p)=>({exists:true,canManageProject:p===project})},
    '@/lib/r2/client':{r2:new S3Client({region:'auto'})},
    '@/lib/r2CanonicalOriginal':{isCanonicalOriginalSource:(projectId,photoId,fileName,key)=>!!key?.startsWith(projectId+'/'+photoId+'/original/')},
    '@/lib/supabase/server':{supabase:{from(table){
      assert.equal(table,'upload_sessions')
      const filter={}
      let updating=false
      return {select(){return this},eq(k,v){filter[k]=v;return this},
        update(patch){assert.equal(patch.status,'uploaded');updating=true;return this},
        async maybeSingle(){
          if(updating)assert.equal(filter.status,'initiated')
          const data=await one(updating ? "update upload_sessions set status='uploaded',processing_error=null where id=$1 and status='initiated' returning status" : 'select * from upload_sessions where id=$1',[filter.id])
          return {data,error:null}
        }}
    }}}
  }
  new Function('module','exports','require',js)(module,module.exports,k=>fixture[k]??require(k))
  return module.exports.POST
}
const query=async (sql,params=[]) => (await admin.query(sql,params)).rows
const one=async (...args) => (await query(...args))[0]
const project=crypto.randomUUID(), photo='GP-1234567890AB'
async function upload(bytes,replace=false,checksum=sha(bytes),preset='4000'){
  const id=crypto.randomUUID(), key='uploads/'+project+'/'+id+'/test.jpg'
  objects.set(key,bytes)
  if(!replace) await query('insert into photos(global_photo_id,project_id,metadata) values ($1,$2,$3)',[photo,project,{pending_upload:{session_id:id,status:'uploading'}}])
  await query(`insert into upload_sessions(id,project_id,target_photo_id,file_name,file_size_bytes,checksum_sha256,upload_source,classification,upload_decision,upload_category,matched_photo_id,source_object_key,source_bucket_name,display_preset)
  values($1,$2,$3,'test.jpg',$4,$5,'admin',$6,$7,$8,$9,$10,'fixture-bucket',$11)`,[id,project,photo,bytes.length,checksum,replace?'duplicate_original':'new_original',replace?'overwrite':null,replace?'overwrite-original':'publish-immediate',replace?photo:null,key,preset])
  const route=completionRoute(),n=reads
  for(let i=0;i<2;i++){
    const response=await route(new Request('http://fixture.invalid/api/upload/direct/complete',{method:'POST',body:JSON.stringify({sessionId:id})}))
    assert.equal(response.status,200)
    assert.equal((await response.json()).data.status,'uploaded')
  }
  assert.equal(reads,n)
  return id
}
async function run(id,expected,timeoutMs=6000){
  await query("update snapflare_direct.work set available=now() where session_id=$1",[id])
  const file=require.resolve('../../dist/media-worker.cjs')
  delete require.cache[file]
  const log=console.info
  lastState=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('worker timeout')),timeoutMs)
    console.info=(tag,state)=>{if(tag==='media worker:'){clearTimeout(timer);console.info=log;resolve(state)}}
    require(file)
  })
  assert.equal(lastState,expected)
  assert.deepEqual(await readdir(process.env.SNAPFLARE_MEDIA_SCRATCH_ROOT),['.snapflare-media-scratch-v1'])
  assert.equal((await one('select count(*) from snapflare_media_scratch.reservations')).count,'0')
}
async function live(){
  return query(`select id,branch_type,object_key from photo_files where processing_meta->>'bin_id' is null order by branch_type`)
}
// Exercise the old multipart endpoint itself, not just its direct-session helper.
async function legacyOverwrite(bytes){
 const {buildSync}=require('esbuild')
 const js=buildSync({entryPoints:['app/api/upload/route.ts'],platform:'node',bundle:true,format:'cjs',write:false,
   external:['sharp','@aws-sdk/client-s3','@/lib/*']}).outputFiles[0].text
 const module={exports:{}}
 const id=crypto.randomUUID()
 await query("insert into admin_users(id,username,password) values($1,'fixture-admin','invalid-fixture')",[id])
 let authorized=false
 const db={from(t){
  const filter={};let change
  assert.ok(['photos','upload_sessions'].includes(t))
  return {select(){return this},eq(k,v){filter[k]=v;return this},update(data){change=data;return this},
    async maybeSingle(){
      if(t==='photos')return {data:await one('select global_photo_id,project_id from photos where global_photo_id=$1',[filter.global_photo_id])}
      assert.equal(change.status,'uploaded');assert.equal(filter.status,'initiated')
      return {data:await one("update upload_sessions set status='uploaded' where id=$1 and status='initiated' returning status",[filter.id])}
    }}
 }}
 const mocks={
  '@/lib/auth/session':{requireAdminApiAuth:async()=>({username:'fixture',id})},
  '@/lib/auth/projectPermissions':{getProjectPermissionContext:async(_a,p)=>({canManageProject:authorized&&p===project})},
  '@/lib/folderSettings':{resolveUploadFolderByPrefix:async()=>({folderId:null})},
  '@/lib/uploadClaimReadiness':{uploadClaimsReady:async direct=>direct},
  '@/lib/r2/client':{r2:new S3Client({region:'auto'})},
  '@/lib/supabase/server':{supabase:db,createScopedLegacyClaimClient(scope){
    assert.deepEqual(scope,{projectId:project,photoId:photo,checksum:sha(bytes),directOverwrite:true})
    return {from:t=>({insert:async ([data])=>{
      assert.equal(t,'upload_sessions')
      const names=Object.keys(data)
      assert.ok(names.every(k=>/^[a-z_0-9]+$/.test(k)))
      await query('insert into upload_sessions('+names.join(',')+') values('+names.map((_,n)=>'$'+(n+1)).join(',')+')',Object.values(data))
      return {error:null}
    }})}
  }}
 }
 new Function('module','exports','require',js)(module,module.exports,k=>mocks[k]??(k.startsWith('@/lib/')?{}:require(k)))
 const send=()=>{
   const form=new FormData()
   form.set('photoId',photo);form.set('projectId',project);form.set('uploadCategory','overwrite-original')
   form.set('file',new File([bytes],'test.jpg',{type:'image/jpeg'}))
   return module.exports.POST(new Request('https://fixture.invalid/api/upload',{method:'POST',body:form}))
 }
 const baseline=await live()
 assert.equal((await send()).status,403)
 authorized=true
 const response=await send()
 assert.equal(response.status,202)
 const result=await response.json()
 assert.equal(result.status,'uploaded')
 assert.deepEqual(await live(),baseline)
 return result.sessionId
}

async function canonicalIntakeChecks(){
 const actor=crypto.randomUUID()
 await query("insert into admin_users(id,username,password) values($1,'canonical-fixture','invalid-fixture')",[actor])
 const create=async bytes=>{
  const sid=crypto.randomUUID(),pid='GP-'+crypto.randomUUID().replace(/-/g,'').slice(0,12).toUpperCase()
  await query("insert into photos(global_photo_id,project_id,metadata) values($1,$2,$3)",[pid,project,{pending_upload:{session_id:sid,status:'uploading'}}])
  await query("insert into upload_sessions(id,project_id,target_photo_id,file_name,file_size_bytes,checksum_sha256,upload_source,classification,source_bucket_name,created_by_admin_user_id) values($1,$2,$3,'canonical.jpg',$4,$5,'admin','new_original','fixture-bucket',$6)",[sid,project,pid,bytes.length,sha(bytes),actor])
  return {sid,pid,bytes}
 }
 async function bind(f){
  const scope={sf_canonical_intake:{session_id:f.sid,project_id:project,actor_id:actor}}
  await query('select set_config($1,$2,false)',['request.jwt.claims',JSON.stringify(scope)])
  try{
   await query('set role anon')
   return (await one('select public.snapflare_prepare_canonical_original($1,$2,$3) as k',[f.sid,project,actor])).k
  }finally{await query('reset role');await query('reset request.jwt.claims')}
 }
 const f=await create(await sharp({create:{width:96,height:72,channels:3,background:'#174990'}}).jpeg().toBuffer())
 await assert.rejects(query('select public.snapflare_prepare_canonical_original($1,$2,$3)',[f.sid,project,actor]),/scope refused/)
 const key=await bind(f)
 assert.equal(key,project+'/'+f.pid+'/original/'+(await one('select orig_key from snapflare_direct.work where session_id=$1',[f.sid])).orig_key+'.bin')
 assert.equal(await bind(f),key)
 await assert.rejects(query("update upload_sessions set source_object_key='uploads/other' where id=$1",[f.sid]),/immutable/)
 await assert.rejects(query("update upload_sessions set checksum_sha256=repeat('0',64) where id=$1",[f.sid]),/immutable/)
 assert.equal((await one("select has_table_privilege('anon','snapflare_direct.canonical_intake','select') as ok")).ok,false)
 // Simulate the already acknowledged direct-to-final-key browser PUT. The
 // actual completion handler verifies provider SHA before changing status.
 objects.set(key,f.bytes)
 const route=completionRoute()
 assert.equal((await route(new Request('http://fixture.invalid/api/upload/direct/complete',{method:'POST',body:JSON.stringify({sessionId:f.sid})}))).status,200)
 const before=originalPuts
 const send=Client.prototype.query;let lost=false
 Client.prototype.query=function(sql,...args){
  const real=send.call(this,sql,...args)
  if(typeof sql==='string'&&sql.startsWith('select snapflare_direct.publish('))return real.then(()=>{lost=true;throw Error('canonical response lost after COMMIT')})
  return real
 }
 try{await run(f.sid,'completed')}finally{Client.prototype.query=send}
 assert.ok(lost);assert.equal(originalPuts,before)
 assert.deepEqual(objects.get(key),f.bytes)
 const receipt=await one("select r.source_key,f.object_key,c.registered_at,c.original_id,r.original_id as receipt_original from snapflare_direct.receipts r join photo_files f on f.id=r.original_id join snapflare_direct.canonical_intake c on c.session_id=r.session_id where r.session_id=$1",[f.sid])
 assert.equal(receipt.source_key,key);assert.equal(receipt.object_key,key);assert.ok(receipt.registered_at);assert.equal(receipt.original_id,receipt.receipt_original)
 await run(f.sid,'idle');assert.equal(originalPuts,before)
 // Even an aged receipt cannot enter staging GC because source == final.
 await query("update upload_sessions set completed_at=now()-interval '25 hours' where id=$1",[f.sid])
 await query("update snapflare_direct.receipts set committed_at=now()-interval '25 hours' where session_id=$1",[f.sid])
 assert.equal((await one("select count(*) from snapflare_gc.candidates where victim=$1",[key])).count,'0')
 const abandoned=await create(await sharp({create:{width:97,height:72,channels:3,background:'#fed123'}}).jpeg().toBuffer())
 const abandonedKey=await bind(abandoned)
 await query("update upload_sessions set status='failed',processing_error='Upload expired' where id=$1",[abandoned.sid])
 await query("update snapflare_direct.canonical_intake set signed_until=now()-interval '25 hours' where session_id=$1",[abandoned.sid])
 // Fixture clock only; production never disables the updated_at trigger.
 await query("alter table upload_sessions disable trigger trg_upload_sessions_updated_at")
 try{await query("update upload_sessions set updated_at=now()-interval '25 hours' where id=$1",[abandoned.sid])}
 finally{await query("alter table upload_sessions enable trigger trg_upload_sessions_updated_at")}
 assert.equal((await one("select count(*) from snapflare_direct.canonical_recovery_candidates where object_key=$1",[abandonedKey])).count,'1')
 assert.equal((await one("select count(*) from snapflare_direct.canonical_recovery_candidates where object_key=$1",[key])).count,'0')
 assert.equal((await one("select count(*) from snapflare_gc.candidates where victim=$1",[abandonedKey])).count,'0')
 console.log('PASS direct canonical original: scoped binding, freeze, actual worker no original PUT, atomic receipt, lost ACK, GC protection, recovery audit')
}

async function gcChecks(old,current,sid){
 const app=process.argv.slice(), savedSend=S3Client.prototype.send
 const savedAccount=process.env.R2_ACCOUNT_ID
 process.env.R2_ACCOUNT_ID='0'.repeat(32)
 const gc=async(...flags)=>{
  process.argv=[app[0],app[1],'--gc',...flags]
  const file=require.resolve('../../dist/media-worker.cjs')
  delete require.cache[file]
  const log=console.info,err=console.error
  try{
   return await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('GC deadline')),10000)
    console.info=(prefix,result)=>{if(prefix==='media worker:'){clearTimeout(timer);resolve(result)}}
    console.error=()=>{clearTimeout(timer);reject(Error('GC refused'))}
    require(file)
   })
  }finally{console.info=log;console.error=err;process.argv=app;process.exitCode=0}
 }
 const stage=(await one('select source_key from snapflare_direct.receipts where session_id=$1',[sid])).source_key
 const original=(await one('select f.object_key from photo_files f join snapflare_direct.receipts r on r.original_id=f.id where r.session_id=$1',[sid])).object_key
 const initial=new Map(objects)
 const calls=[],deleted=[]
 const etag=buf=>'"'+sha(buf).slice(0,32)+'"'
 let inject='none',afterSeal=false
 const copy=key=>query("insert into photo_file_copies(photo_file_id,storage_key,storage_provider) values($1,$2,'r2')",[current.id,key])
 S3Client.prototype.send=async function(cmd){
  const k=cmd.input.Key,bytes=objects.get(k)
  assert.equal(cmd.input.Bucket,'fixture-bucket')
  calls.push(cmd.constructor.name)
  if(cmd.constructor.name==='HeadObjectCommand'){
   assert.equal(cmd.input.ChecksumMode,'ENABLED')
   if(!bytes)throw Object.assign(Error('missing'),{name:'NotFound',$metadata:{httpStatusCode:404}})
   if(inject==='late-ref'&&k===old.object_key)await copy(k)
   return {ContentLength:bytes.length,ContentType:'image/jpeg',LastModified:new Date(Date.now()-172800000),
     ETag:etag(bytes),ChecksumSHA256:inject==='bad-head'?'incorrect':Buffer.from(sha(bytes),'hex').toString('base64')}
  }
  assert.equal(cmd.constructor.name,'DeleteObjectCommand')
  assert.ok([stage,old.object_key].includes(k))
  assert.equal(cmd.input.IfMatch,etag(bytes))
  assert.equal((await one('select refs from snapflare_gc.gate where victim=$1',[k])).refs,'0')
  await assert.rejects(copy('https://cdn.invalid/'+k),/retired media namespace/)
  afterSeal=true
  if(inject==='precondition')throw Object.assign(Error('condition failed'),{$metadata:{httpStatusCode:412}})
  objects.delete(k);deleted.push(k)
  if(inject==='lost-ack')throw Error('response lost after delete')
  return {}
 }
 try{
  assert.equal((await gc()).preview,0)
  await query("update snapflare_watermark.garbage set not_before=now()-interval '1 hour',created_at=now()-interval '2 hours'")
  await query("update snapflare_direct.receipts set committed_at=now()-interval '2 days'")
  await query("update upload_sessions set completed_at=now()-interval '2 days' where status='completed'")
  await query("insert into snapflare_watermark.garbage(bucket,object_key,reason,not_before,created_at) values('fixture-bucket',$1,'legacy_review',now()-interval '3 days',now()-interval '3 days')",[original])
  const plan=await gc('--limit=5')
  assert.deepEqual(plan,{mode:'dry-run',preview:1,stage:1,held:0,removed:0,reconciled:0})
  assert.equal(calls.length,0)
  await assert.rejects(gc('--apply'),/refused/)
  await assert.rejects(gc('--limit=6'),/refused/)
  assert.equal(calls.length,0)
  process.env.SNAPFLARE_MEDIA_GC='apply'
  await copy('https://cdn.invalid/'+encodeURIComponent(old.object_key)+'?cache=1')
  await query('update projects set project_assets=project_assets||$1::jsonb where id=$2',[{banner:{url:stage}},project])
  const none=await gc('--apply','--limit=5')
  assert.equal(none.stage+none.preview,0)
  await query("update projects set project_assets=project_assets-'banner' where id=$1",[project])
  await query('delete from photo_file_copies')
  // An uncommitted reference holds the gate. Planning cannot authorize a deletion.
  await query('select pg_advisory_lock(734992145::bigint)')
  await assert.rejects(gc('--apply'),/refused/)
  await query('select pg_advisory_unlock(734992145::bigint)')
  await query('alter table photo_file_copies disable trigger snapflare_gc_track')
  await assert.rejects(gc(),/refused/)
  await query('alter table photo_file_copies enable always trigger snapflare_gc_track')
  assert.equal(calls.length,0)
  inject='bad-head'
  assert.equal((await gc('--apply','--limit=5')).held,2)
  assert.equal(deleted.length,0)
  inject='precondition'
  await assert.rejects(gc('--apply'),/refused/)
  assert.ok(afterSeal)
  assert.ok(objects.has(stage))
  assert.equal((await one('select source_object_key from upload_sessions where id=$1',[sid])).source_object_key,null)
  inject='none'
  const first=await gc('--apply')
  assert.equal(first.removed,1)
  assert.deepEqual(deleted,[stage])
  assert.ok((await one('select staged_removed_at from snapflare_direct.receipts where session_id=$1',[sid])).staged_removed_at)
  inject='late-ref'
  assert.equal((await gc('--apply')).held,1)
  assert.ok(objects.has(old.object_key))
  await query('delete from photo_file_copies')
  inject='lost-ack'
  await assert.rejects(gc('--apply'),/refused/)
  assert.deepEqual(deleted,[stage,old.object_key])
  assert.equal((await gc('--apply')).reconciled,1)
  assert.equal((await gc('--apply')).removed,0)
  assert.equal(deleted.length,2)
  for(const [k,v] of initial)if(!deleted.includes(k))assert.deepEqual(objects.get(k),v)
  assert.ok(objects.has(current.object_key)&&objects.has(original))
  const worker=new Client({user:'snapflare_media_worker'})
  await worker.connect()
  try{
   await assert.rejects(worker.query('select * from snapflare_gc.gate'),/permission denied/)
   await assert.rejects(worker.query('select snapflare_gc.plan(6)'),/invalid GC limit/)
   await assert.rejects(worker.query("select snapflare_gc.seal('{}','x')"),/singleton required/)
  }finally{await worker.end()}
  console.log('PASS GC CLI dry-run, copy/cover guard, disabled trigger, late reference, conditional retry, lost ACK; only one retired preview and its eligible staging duplicate deleted')
 }finally{
  S3Client.prototype.send=savedSend
  process.env.R2_ACCOUNT_ID=savedAccount
  delete process.env.SNAPFLARE_MEDIA_GC
 }
}

async function test(){
  assert.match(process.env.PGHOST,/^\/(private\/)?tmp\/sf-direct\.[a-zA-Z0-9]+\/sock$/)
  process.argv.push('--once')
  await admin.connect()
  await query("insert into projects(id,visual_settings,project_assets) values($1,$2,'{}')",[project,{auto_publish:true,publish_strategy:'immediate'}])
  const jpeg=color=>sharp({create:{width:1600,height:1000,channels:3,background:color}}).jpeg().toBuffer()
  const before=await jpeg('red'), after=await jpeg('green')
  assert.equal((await one('select public.snapflare_direct_ready() as ok')).ok,true)
  const first=await upload(before)
  await query('select pg_advisory_lock(734992145::bigint)')
  const child = require('node:child_process').spawnSync(process.execPath,['dist/media-worker.cjs','--once'],{encoding:'utf8',timeout:5000})
  assert.equal(child.status,1);assert.match(child.stdout,/busy/)
  assert.equal((await one('select status from upload_sessions where id=$1',[first])).status,'uploaded')
  // Simulate owner exit after claim, before it downloaded anything.
  const pressure=(await one('select snapflare_direct.claim($1,$2) as job',[first,385*1024*1024])).job
  assert.ok(pressure.pressure)
  assert.equal((await one('select attempts from snapflare_direct.work where session_id=$1',[first])).attempts,0)
  assert.equal((await one('select status from upload_sessions where id=$1',[first])).status,'uploaded')
  const lost=(await one('select snapflare_direct.claim($1,$2) as job',[first,2**31])).job
  await query('select pg_advisory_unlock(734992145::bigint)')
  await run(first,'idle')
  await query("update snapflare_direct.work set deadline=now()-interval '1 minute' where session_id=$1",[first])
  await run(first,'idle')
  assert.equal((await one('select status from upload_sessions where id=$1',[first])).status,'uploaded')
  assert.ok(lost.lease)
  await run(first,'completed')
  const old=await live()
  assert.equal(old.length,3)
  assert.deepEqual(objects.get(old.find(x=>x.branch_type==='original').object_key),before)
  assert.equal((await sharp(objects.get(old.find(x=>x.branch_type==='thumb').object_key)).metadata()).width,400)
  const pointers=await one('select original_file_id,retouched_file_id,is_published,metadata from photos')
  assert.ok(pointers.is_published);assert.deepEqual(pointers.metadata,{})
  await assert.rejects(upload(before,true),/checksum already exists/)
  await query('select set_config($1,$2,false)',['request.jwt.claims',JSON.stringify({sf_direct_overwrite:{project_id:project,photo_id:photo,checksum:sha(before)}})])
  const signed=await upload(before,true)
  await query("delete from upload_sessions where id=$1",[signed])
  await query("reset request.jwt.claims")
  const next=await legacyOverwrite(after)
  rejectDisplay=true
  await run(next,'uploaded')
  assert.deepEqual(await live(),old)
  rejectDisplay=false
  // Force rollback after all new objects and references, including bin
  // operations, have been written but before the session ACK.
  await query("alter table upload_sessions add constraint fixture_failure check(status<>'completed' or upload_decision is null)")
  await run(next,'uploaded')
  assert.deepEqual(await live(),old)
  assert.deepEqual(await one('select original_file_id,retouched_file_id,is_published,metadata from photos'),pointers)
  assert.equal((await query("select * from project_events where action='trash'")).length,0)
  await query('alter table upload_sessions drop constraint fixture_failure')
  const send=Client.prototype.query
  let lostAck=false
  Client.prototype.query=function(sql,...args){
    const real=send.call(this,sql,...args)
    if(typeof sql==='string' && sql.startsWith('select snapflare_direct.publish(')){
      return real.then(()=>{lostAck=true;throw Error('response lost after COMMIT')})
    }
    return real
  }
  try { await run(next,'completed') } finally { Client.prototype.query=send }
  assert.ok(lostAck)
  assert.equal((await one('select status from upload_sessions where id=$1',[next])).status,'completed')
  await run(next,'idle')
  assert.ok(replay>=5)
  const active=await live()
  assert.equal(active.length,3)
  for(const file of old) assert.ok(objects.has(file.object_key))
  assert.equal((await one("select count(*) from photo_files f join project_events e on e.id::text=f.processing_meta->>'bin_id' where e.action='trash'")).count,'3')
  assert.deepEqual(objects.get(active.find(x=>x.branch_type==='original').object_key),after)
  assert.equal((await one('select original_file_id from photos')).original_file_id,active.find(x=>x.branch_type==='original').id)
  const bad=await upload(await jpeg('blue'),true,'a'.repeat(64))
  for(const status of ['uploaded','uploaded','failed','idle']) await run(bad,status)
  assert.deepEqual(await live(),active)
  assert.equal((await one('select count(*) from snapflare_direct.receipts')).count,'2')
  const stale=await upload(await jpeg('yellow'),true)
  await query("insert into photo_files(photo_id,branch_type,version_no,object_key,bucket_name,storage_provider) values ($1,'display',3,'fixture-stale','fixture-bucket','r2')",[photo])
  const edited=await live()
  await run(stale,'uploaded')
  assert.deepEqual(await live(),edited)
  assert.equal((await one("select count(*) from project_events where action='trash'")).count,'1')
  // Simulate an existing project changing its logo and position while the
  // same singleton owns both render paths. No HTTP image download involved.
  await query("delete from photo_files where version_no=3")
  await query("update upload_sessions set status='failed' where id=$1",[stale])
  process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED='true'
  process.env.R2_PUBLIC_BASE_URL='https://cdn.invalid'
  const logo='projects/'+project+'/assets/watermark_logo.png'
  objects.set(logo,await sharp({create:{width:160,height:80,channels:4,background:{r:200,g:0,b:0,alpha:1}}}).png().toBuffer())
  const asset={watermark_logo:{url:'https://cdn.invalid/'+logo,version_token:'v1'}}
  const settings=position=>({watermark:{enabled:true,position,opacity:0.65}})
  await query('update projects set project_assets=$1,visual_settings=$2 where id=$3',[asset,settings('bottom-left'),project])
  await run(stale,'completed')
  const wm=await one("select * from photo_files where branch_type='client_preview'")
  assert.ok(wm.processing_meta.watermark_signature.includes('bottom-left'))
  assert.ok(objects.has(wm.object_key))
  const requester=new Pool({user:'snapflare_watermark_api',max:3})
  const lookup=async signature=>(await requester.query('select snapflare_watermark.current_preview($1,$2,$3) as k',[project,photo,signature])).rows[0].k
  await assert.rejects(requester.query('select * from photo_files'),/permission denied/)
  assert.equal(await lookup(wm.processing_meta.watermark_signature),wm.object_key)
  assert.equal(await lookup('wrong-signature'),null)
  await query("update photos set is_published=false")
  assert.equal(await lookup(wm.processing_meta.watermark_signature),null)
  await query("update photos set is_published=true")
  const totalReads=reads
  await run(stale,'idle')
  assert.equal(reads,totalReads)
  await query('update projects set visual_settings=$1 where id=$2',[settings('top-left'),project])
  await query('update projects set visual_settings=$1 where id=$2',[settings('top-right'),project])
  assert.equal(await lookup(wm.processing_meta.watermark_signature),null)
  await Promise.all(Array.from({length:10},()=>requester.query('select snapflare_watermark.prioritize($1,$2)',[project,photo])))
  await run(stale,'completed')
  const current=await one("select * from photo_files where branch_type='client_preview'")
  assert.notEqual(current.object_key,wm.object_key)
  assert.ok(current.processing_meta.watermark_signature.includes('top-right'))
  assert.equal((await one("select count(*) from snapflare_watermark.garbage where object_key=$1",[wm.object_key])).count,'1')
  assert.equal((await one("select count(*) from snapflare_watermark.garbage where object_key=$1",[current.object_key])).count,'0')
  await gcChecks(wm,current,next)
  await query("update projects set visual_settings='{}' where id=$1",[project])
  await run(stale,'idle')
  assert.equal((await one('select snapflare_watermark.progress($1) as p',[project])).p.enabled,false)
  assert.equal(await lookup(current.processing_meta.watermark_signature),null)
  // Real ingestion and publication: entropy retained, private metadata stripped,
  // raw asset remains byte-identical. Includes one progressive source.
  let finalDisplay
  for(const width of [1600,4000,6000]){
    const source=await sharp({create:{width,height:600,channels:3,background:'#4974cd'}})
      .withExif({IFD0:{Artist:'private-fixture'}}).jpeg({quality:97,progressive:width===4000}).toBuffer()
    assert.ok(source.includes('private-fixture'))
    const id=await upload(source,true,sha(source),String(width))
    await run(id,'completed')
    const files=await live()
    const original=files.find(f=>f.branch_type==='original'),display=files.find(f=>f.branch_type==='display')
    assert.notEqual(original.object_key,display.object_key)
    assert.deepEqual(objects.get(original.object_key),source)
    finalDisplay=objects.get(display.object_key)
    assert.ok(!finalDisplay.includes('private-fixture'))
    const scan=Buffer.from([255,218])
    assert.deepEqual(finalDisplay.subarray(finalDisplay.indexOf(scan)),source.subarray(source.indexOf(scan)))
    assert.equal((await sharp(finalDisplay).metadata()).width,width)
    assert.equal((await sharp(objects.get(files.find(f=>f.branch_type==='thumb').object_key)).metadata()).width,400)
  }
  await query('update projects set visual_settings=$1 where id=$2',[settings('bottom-left'),project])
  await run(stale,'completed')
  const preview=await lookup(wm.processing_meta.watermark_signature)
  assert.ok(preview && objects.has(preview))
  assert.notDeepEqual(objects.get(preview),finalDisplay)
  await query("update projects set visual_settings='{}' where id=$1",[project])
  const rotated=await sharp({create:{width:1600,height:800,channels:3,background:'#fed123'}})
    .withMetadata({orientation:6}).jpeg().toBuffer()
  await run(await upload(rotated,true,sha(rotated),'1600'),'completed')
  const rotatedAssets=await live()
  const rotatedMeta=await sharp(objects.get(rotatedAssets.find(x=>x.branch_type==='display').object_key)).metadata()
  assert.equal(rotatedMeta.width,800);assert.equal(rotatedMeta.height,1600);assert.ok(!rotatedMeta.exif)
  assert.deepEqual(objects.get(rotatedAssets.find(x=>x.branch_type==='original').object_key),rotated)
  console.log('PASS matching JPEG entropy 1600/4000/6000; EXIF privacy, original, thumb, watermark and rotation')
  // Actual 45MP-like large render: uses the same worker's scratch/budget,
  // checks exact dimensions/alpha and retains one temporary generated object.
  const largeProject=crypto.randomUUID(),largePhoto='GP-LARGE45MP'
  const largeOriginal=largeProject+'/'+largePhoto+'/original/fixture.jpg'
  const largeDisplay=largeProject+'/'+largePhoto+'/display/fixture.jpg'
  const largeLogo='projects/'+largeProject+'/assets/watermark_logo.png'
  const largeBytes=await sharp({create:{width:8192,height:5464,channels:3,background:'#000000'}}).jpeg().toBuffer()
  objects.set(largeOriginal,largeBytes)
  objects.set(largeDisplay,await sharp({create:{width:4000,height:2668,channels:3,background:'#000000'}}).jpeg().toBuffer())
  objects.set(largeLogo,await sharp({create:{width:1600,height:800,channels:4,background:{r:255,g:255,b:255,alpha:1}}}).png().toBuffer())
  const largeVisual={watermark:{enabled:true,position:'top-left',scale:1,opacity:0.3}}
  const largeAssets={watermark_logo:{url:'https://cdn.invalid/'+largeLogo,version_token:'v1'}}
  await query('insert into projects(id,visual_settings,project_assets) values($1,$2,$3)',[largeProject,largeVisual,largeAssets])
  await query("insert into photos(global_photo_id,project_id,is_published,metadata) values($1,$2,true,'{}')",[largePhoto,largeProject])
  for(const [branch,key,w,h] of [['original',largeOriginal,8192,5464],['display',largeDisplay,4000,2668]]){
    await query("insert into photo_files(photo_id,branch_type,version_no,storage_provider,bucket_name,object_key,mime_type,file_size_bytes,width,height,checksum_sha256) values($1,$2,1,'r2','fixture-bucket',$3,'image/jpeg',$4,$5,$6,$7)",[largePhoto,branch,key,objects.get(key).length,w,h,sha(objects.get(key))])
  }
  // Match exact server watermark signature, not a forged client parameter.
  const { getWatermarkVersionSignature }=await import('../../src/lib/clientWatermark.ts')
  const largeSig=getWatermarkVersionSignature({project_assets:largeAssets,visual_settings:largeVisual})
  const requestLarge=()=>requester.query('select snapflare_watermark.enqueue_large($1,$2,$3,true) as state',[largeProject,largePhoto,largeSig])
  await Promise.all(Array.from({length:6},()=>requestLarge()))
  assert.equal((await one('select count(*) from snapflare_watermark.large_jobs where project_id=$1',[largeProject])).count,'1')
  process.env.SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED='true'
  const beforeLargeOriginalPuts=originalPuts
  await run(stale,'completed',45000)
  const readyLarge=(await requester.query('select snapflare_watermark.current_large($1,$2,$3,true) as item',[largeProject,largePhoto,largeSig])).rows[0].item
  assert.ok(readyLarge&&objects.has(readyLarge.key))
  assert.equal(readyLarge.bytes,objects.get(readyLarge.key).length)
  assert.equal((await sharp(objects.get(readyLarge.key)).metadata()).width,8192)
  assert.equal((await sharp(objects.get(readyLarge.key)).metadata()).height,5464)
  // 4% short-side margin ~219px; inside white logo at 30% on black.
  const sample=await sharp(objects.get(readyLarge.key)).extract({left:300,top:300,width:1,height:1}).raw().toBuffer()
  for(const channel of sample)assert.ok(channel>=72&&channel<=82)
  assert.equal(originalPuts,beforeLargeOriginalPuts)
  assert.deepEqual(objects.get(largeOriginal),largeBytes)
  assert.equal((await one("select count(*) from photo_files where photo_id=$1 and branch_type='client-large'",[largePhoto])).count,'0')
  assert.equal((await requestLarge()).rows[0].state,'ready')
  // Do not allow the remaining ordinary HD job to obscure the no-repeat check.
  process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED='false'
  const afterLargeReads=reads
  await run(stale,'idle')
  assert.equal(reads,afterLargeReads)
  assert.equal((await one('select count(*) from snapflare_watermark.large_jobs where project_id=$1',[largeProject])).count,'1')
  // Only test-clock advancement + exact synthetic generated artifact, never
  // a raw/original key. Checksum mismatch must hold receipt/object, then
  // verified conditional deletion and HEAD404 can acknowledge retirement.
  await query("update snapflare_watermark.large_jobs set status='retired',expires_at=now()-interval '1 hour',retire_after=now()-interval '1 hour' where id=$1",[readyLarge.jobId])
  const sendBeforeGc=S3Client.prototype.send
  let mismatch=true,deletes=0
  S3Client.prototype.send=async function(cmd){
    if(cmd.input.Key!==readyLarge.key)return sendBeforeGc.call(this,cmd)
    const bytes=objects.get(readyLarge.key)
    if(cmd.constructor.name==='HeadObjectCommand'){
      if(!bytes)throw Object.assign(Error('missing'),{name:'NotFound',$metadata:{httpStatusCode:404}})
      return {ContentLength:bytes.length,ContentType:'image/jpeg',ChecksumSHA256:mismatch?Buffer.from('0'.repeat(64),'hex').toString('base64'):Buffer.from(sha(bytes),'hex').toString('base64'),ETag:'"'+crypto.createHash('md5').update(bytes).digest('hex')+'"'}
    }
    assert.equal(cmd.constructor.name,'DeleteObjectCommand');assert.equal(cmd.input.IfMatch,'"'+crypto.createHash('md5').update(bytes).digest('hex')+'"')
    deletes++;objects.delete(readyLarge.key);return {}
  }
  process.env.SNAPFLARE_WATERMARK_LARGE_GC='apply'
  try{
    await run(stale,'idle')
    assert.equal(deletes,0);assert.ok(objects.has(readyLarge.key))
    await query("update snapflare_watermark.large_jobs set gc_next_at=now()-interval '1 hour' where id=$1",[readyLarge.jobId])
    mismatch=false;await run(stale,'idle')
    assert.equal(deletes,1);assert.ok(!objects.has(readyLarge.key));assert.deepEqual(objects.get(largeOriginal),largeBytes)
    assert.ok((await one('select collected_at from snapflare_watermark.large_jobs where id=$1',[readyLarge.jobId])).collected_at)
  }finally{S3Client.prototype.send=sendBeforeGc;process.env.SNAPFLARE_WATERMARK_LARGE_GC='dry-run'}
  process.env.SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED='false'
  process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED='true'
  await query("update projects set visual_settings='{}' where id=$1",[largeProject])
  console.log('PASS actual 45MP on-demand large watermark worker: bound scratch, alpha, exact dimensions, no duplicate render/PUT')
  await requester.end()
  await canonicalIntakeChecks()
  console.log('PASS same worker watermark publish, no repeat render, latest version, disable, GC manifest')
  console.log('PASS real CLI + PG17 + Sharp; fake S3; successful initial, failed PUT, rollback, replay, replacement, checksum retry cap, cleanup',{reads,replay})
}
test().then(async()=>{await admin.end();process.exit(0)}).catch(e=>{console.error(e);process.exit(1)})
