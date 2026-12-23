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
let rejectDisplay=false, replay=0, reads=0, lastState
S3Client.prototype.send = async function(cmd) {
  const x = cmd.input
  assert.equal(x.Bucket,'fixture-bucket')
  if(cmd.constructor.name==='PutObjectCommand'){
    assert.equal(x.IfNoneMatch,'*')
    if(rejectDisplay && x.Key.includes('/display/')) throw Error('fixture connection lost')
    if(objects.has(x.Key)){replay++;throw Object.assign(Error('replay'),{$metadata:{httpStatusCode:412}})}
    const parts=[]
    for await(const part of x.Body) parts.push(part)
    const bytes=Buffer.concat(parts)
    assert.equal(bytes.length,x.ContentLength)
    assert.equal(sha(bytes),Buffer.from(x.ChecksumSHA256,'base64').toString('hex'))
    objects.set(x.Key,bytes)
    return {}
  }
  const bytes=objects.get(x.Key)
  assert.ok(bytes)
  if(cmd.constructor.name==='HeadObjectCommand') return {ContentLength:bytes.length}
  assert.equal(cmd.constructor.name,'GetObjectCommand')
  reads++
  return {ContentLength:bytes.length,Body:Readable.from([bytes.subarray(0,51),bytes.subarray(51)])}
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
async function run(id,expected){
  await query("update snapflare_direct.work set available=now() where session_id=$1",[id])
  const file=require.resolve('../../dist/media-worker.cjs')
  delete require.cache[file]
  const log=console.info
  lastState=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('worker timeout')),6000)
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
async function test(){
  assert.match(process.env.PGHOST,/^\/(private\/)?tmp\/sf-direct\.[a-zA-Z0-9]+\/sock$/)
  process.argv.push('--once')
  await admin.connect()
  await query("insert into projects values($1,$2,'{}')",[project,{auto_publish:true,publish_strategy:'immediate'}])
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
  const next=await upload(after,true)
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
  assert.equal((await query('select * from project_events')).length,0)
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
  await query("insert into photo_files(photo_id,branch_type,version_no) values ($1,'display',3)",[photo])
  const edited=await live()
  await run(stale,'uploaded')
  assert.deepEqual(await live(),edited)
  assert.equal((await one('select count(*) from project_events')).count,'1')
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
  await requester.end()
  console.log('PASS same worker watermark publish, no repeat render, latest version, disable, GC manifest')
  console.log('PASS real CLI + PG17 + Sharp; fake S3; successful initial, failed PUT, rollback, replay, replacement, checksum retry cap, cleanup',{reads,replay})
}
test().then(async()=>{await admin.end();process.exit(0)}).catch(e=>{console.error(e);process.exit(1)})
