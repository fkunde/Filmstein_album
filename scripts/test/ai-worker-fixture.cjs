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
  async function run(){return {data:await rows('select * from '+t+' where '+where.join(' AND '),values)}}
  return {select(){return this},eq(k,v){push(k,v,false);return this},in(k,v){push(k,v,true);return this},
    is(){return this},not(){return this},or(){return this},order(){return this},then(resolve,reject){return run().then(resolve,reject)},
    async maybeSingle(){return {data:(await run()).data[0]}}}
}}
async function entry(){
 const js=await build({stdin:{resolveDir:process.cwd(),contents:`
 export {POST as claim} from './app/api/retouch-worker/claim/route'
 export {POST as prepare} from './app/api/retouch-worker/prepare/route'
 export {POST as complete} from './app/api/retouch-worker/complete/route'
 export {enqueueManual} from './src/lib/automaticRetouch'
 `},platform:'node',bundle:true,format:'cjs',write:false,external:['pg','@aws-sdk/*','server-only'],
 plugins:[{name:'doubles',setup(build){
  build.onResolve({filter:/supabase\/server$|projectReadCache$/},a=>({path:a.path.includes('supabase')?'adapter':'cache',external:true}))
 }}]})
 const mod={exports:{}}
 new Function('module','exports','require',js.outputFiles[0].text)(mod,mod.exports,k=>({'server-only':{},adapter:{supabase:adapter},cache:{invalidateProjectReadCaches(){}}})[k]??require(k))
 return mod.exports
}
const identity={workerName:'fixture',engineVersion:'test'}
let api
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
   assert.equal(meta.width,branch==='thumb'?400:branch==='display'?1600:1800)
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
 const manual=async()=>api.enqueueManual({projectId:project,config:{preset:'clean_tech_cool',intensity:1},cull:true,retouch:false,forceRetouch:false},[photo])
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
 await rows('set role snapflare_ai_api')
 await assert.rejects(rows('select * from public.photo_files'),/permission denied/)
 await assert.rejects(rows('select * from snapflare_ai.tasks'),/permission denied/)
 console.log('PASS AI real routes + Python worker + PG17 + fake S3: race, signed GET/3 conditional PUTs, HEAD, stale/expired/wrong worker, rollback, replay, cull, ACL')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.end())
