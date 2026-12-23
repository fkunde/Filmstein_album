import {beforeEach,expect,it,vi} from 'vitest'
import {S3Client} from '@aws-sdk/client-s3'
const s=vi.hoisted(()=>({row:null as any,head:null as null|{bytes:number;checksum?:string},requestedHeads:[] as any[],binds:0,loseBind:false,canManageProject:true}))
vi.mock('@/lib/auth/session',()=>({requireAdminApiAuth:async()=>({id:'admin-test',username:'fixture'})}))
vi.mock('@/lib/auth/projectPermissions',()=>({getProjectPermissionContext:async()=>({exists:true,canManageProject:s.canManageProject})}))
vi.mock('@/lib/uploadClaimReadiness',()=>({uploadClaimsReady:async()=>true}))
vi.mock('@/lib/uploadDirect',()=>({
 analyzeUploadMetadata:async()=>({classification:'new_original',reason:'no matching rule'}),
 buildUploadTempKey:({projectId,sessionId,fileName}:any)=>'uploads/'+projectId+'/'+sessionId+'/'+fileName,
 buildR2PublicUrl:(k:string)=>'https://fixture.invalid/'+k,createPlaceholderPhoto:async()=> 'photo-id',
}))
vi.mock('@/lib/r2/client',()=>({r2:new S3Client({
 region:'auto',endpoint:'https://fixture.invalid',forcePathStyle:true,
 credentials:{accessKeyId:'fixture',secretAccessKey:'fixture-secret'},maxAttempts:1,
 requestHandler:{handle:async(request:any)=>{
   s.requestedHeads.push(request)
   if(request.method!=='HEAD')throw Error('unexpected network request')
   return s.head ? {response:{statusCode:200,headers:{'content-length':String(s.head.bytes),...(s.head.checksum?{'x-amz-checksum-sha256':s.head.checksum}:{})}}}
    : {response:{statusCode:404,headers:{}}}
 }} as any,
})}))
vi.mock('@/lib/supabase/server',()=>{
 const db={from:()=>{let op='read',patch:any=null,inserted:any=null,filters:Array<[string,unknown]>=[]
  const exec=()=>{
   if(op==='insert'){s.row={...inserted,status:'initiated'};return {data:s.row,error:null}}
   const row=s.row && filters.every(([k,v])=>s.row[k]===v)?s.row:null
   if(op==='update'){if(row)Object.assign(row,patch);return {data:row,error:null}}
   return {data:row,error:null}
  }
  const b:any={select:()=>b,insert:(rows:any[])=>{op='insert';inserted=rows[0];return b},update:(value:any)=>{op='update';patch=value;return b},
    eq:(k:string,v:unknown)=>{filters.push([k,v]);return b},single:async()=>exec(),maybeSingle:async()=>exec(),then:(r:any,j:any)=>Promise.resolve(exec()).then(r,j)}
  return b
 }}
 return {supabase:db,createScopedLegacyClaimClient:()=>db,createScopedCanonicalIntakeClient:({projectId,sessionId,actorId}:any)=>({
  async rpc(name:string,args:any){
   expect(name).toBe('snapflare_prepare_canonical_original')
   expect(args).toEqual({sid:sessionId,pid:projectId,actor:actorId})
   expect(s.row.project_id).toBe(projectId);expect(s.row.id).toBe(sessionId);expect(s.row.created_by_admin_user_id).toBe(actorId)
   const key=projectId+'/'+s.row.target_photo_id+'/original/00000000-0000-4000-8000-000000000099.bin'
   if(s.row.source_object_key && s.row.source_object_key!==key)return {data:null,error:{message:'conflict'}}
   s.row.source_object_key=key;s.row.source_public_url=null;s.binds++
   if(s.loseBind){s.loseBind=false;return {data:null,error:{message:'lost ACK'}}}
   return {data:key,error:null}
  }})}
})
import {POST as init} from '../../app/api/upload/direct/init/route'
import {POST as complete} from '../../app/api/upload/direct/complete/route'
const P='00000000-0000-4000-8000-000000000001', SID='00000000-0000-4000-8000-000000000002', sha='a'.repeat(64),b64=Buffer.from(sha,'hex').toString('base64')
const body={projectId:P,requestId:SID,fileName:'test.jpg',mimeType:'image/jpeg',fileSizeBytes:123,checksumSha256:sha}
const req=(value:unknown)=>new Request('http://local.test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)})
beforeEach(()=>{s.row=null;s.head=null;s.requestedHeads=[];s.binds=0;s.loseBind=false;s.canManageProject=true;vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL_TEST_PROJECT_ID','');vi.stubEnv('R2_BUCKET_NAME','fixture-bucket');vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL','disabled')})
it('disabled feature and legacy clients use legacy staging',async()=>{
 let res=await init(req({...body,directCanonicalOriginal:true}));expect(res.status).toBe(200)
 expect((await res.json()).data.headers).toEqual({'Content-Type':'image/jpeg'})
 expect(s.row.source_object_key).toBe(`uploads/${P}/${SID}/test.jpg`)
 s.row=null;vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL','enabled')
 res=await init(req(body));expect(res.status).toBe(200)
 expect((await res.json()).data.headers).toEqual({'Content-Type':'image/jpeg'})
 expect(s.row.source_object_key).toBe(`uploads/${P}/${SID}/test.jpg`)
})
it('opt-in write-once final key replay remains immutable when feature is disabled',async()=>{
 vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL','enabled')
 const res=await init(req({...body,directCanonicalOriginal:true}));expect(res.status).toBe(200)
 expect((await res.json()).data.headers).toMatchObject({'If-None-Match':'*','x-amz-checksum-sha256':b64})
 expect(s.row.source_object_key).toBe(`${P}/photo-id/original/00000000-0000-4000-8000-000000000099.bin`)
 vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL','disabled')
 // Existing staging object has not arrived; same request ID must reissue a
 // write-once URL (never sign this key with only Content-Type).
 const retry=await init(req(body));expect(retry.status).toBe(200)
 expect((await retry.json()).data.headers).toMatchObject({'If-None-Match':'*','x-amz-checksum-sha256':b64})
 expect(s.requestedHeads).toHaveLength(1)
})
it('canonical ACK requires size and actual provider SHA before accepting/replay',async()=>{
 vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL','enabled')
 expect((await init(req({...body,directCanonicalOriginal:true}))).status).toBe(200)
 s.head={bytes:123}
 let replay=await init(req(body));expect(replay.status).toBe(409)
 let ack=await complete(req({sessionId:SID}));expect(ack.status).toBe(409);expect(s.row.status).toBe('initiated')
 s.head={bytes:123,checksum:b64}
 replay=await init(req(body));expect(replay.status).toBe(200)
 expect((await replay.json()).data.needsComplete).toBe(true)
 ack=await complete(req({sessionId:SID}));expect(ack.status).toBe(200);expect(s.row.status).toBe('uploaded')
})
it('client transport forwards capability headers unchanged, lost ACK does not repeat the PUT',async()=>{
 const {runDirectUpload}=await import('../../src/lib/directUploadTransport')
 const headers={'Content-Type':'image/jpeg','If-None-Match':'*','x-amz-checksum-sha256':b64}
 let attempts=0,puts=0,acks=0
 const result=await runDirectUpload({
  init:async()=>({ok:true,status:200,body:{success:true,data:{sessionId:SID,status:'initiated',...(++attempts===1?{uploadUrl:'url',headers}:{needsComplete:true})}}}),
  put:async(url,actual)=>{puts++;expect(url).toBe('url');expect(actual).toEqual(headers);throw Error('response lost')},
  complete:async()=>{acks++;return {ok:true,status:200,body:{success:true,data:{status:'uploaded'}}}},
  sleep:async()=>{},
 })
 expect(result).toBe('queued');expect(puts).toBe(1);expect(attempts).toBe(2);expect(acks).toBe(1)
})

it('lost canonical binding response does not fall back to mutable staging, same session replay uses final key',async()=>{
 vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL','enabled');s.loseBind=true
 expect((await init(req({...body,directCanonicalOriginal:true}))).status).toBe(503)
 expect(s.row.source_object_key).toBe(`${P}/photo-id/original/00000000-0000-4000-8000-000000000099.bin`)
 const retry=await init(req({...body,directCanonicalOriginal:true}));expect(retry.status).toBe(200)
 expect((await retry.json()).data.headers).toMatchObject({'If-None-Match':'*','x-amz-checksum-sha256':b64})
 expect(s.binds).toBe(2)
})

it('canary enables capability only for exact valid project UUID, never without project permission',async()=>{
 const requested={...body,directCanonicalOriginal:true}
 for(const testId of ['', 'invalid-id', P.toUpperCase().replace('0001','000A'), '00000000-0000-4000-8000-000000000003', P+',other']){
  s.row=null;vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL_TEST_PROJECT_ID',testId)
  const res=await init(req(requested));expect(res.status).toBe(200)
  expect((await res.json()).data.headers).toEqual({'Content-Type':'image/jpeg'})
 }
 expect(s.binds).toBe(0)
 vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL_TEST_PROJECT_ID',P)
 s.row=null;s.canManageProject=false
 expect((await init(req(requested))).status).toBe(403)
 expect(s.row).toBeNull();expect(s.binds).toBe(0)
 s.canManageProject=true
 const res=await init(req(requested));expect(res.status).toBe(200)
 expect((await res.json()).data.headers).toMatchObject({'If-None-Match':'*','x-amz-checksum-sha256':b64})
 expect(s.binds).toBe(1)
 vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL_TEST_PROJECT_ID','')
 const retry=await init(req(requested));expect(retry.status).toBe(200)
 expect((await retry.json()).data.headers).toMatchObject({'If-None-Match':'*','x-amz-checksum-sha256':b64})
 s.row=null;vi.stubEnv('SNAPFLARE_R2_DIRECT_CANONICAL_TEST_PROJECT_ID',P)
 const legacy=await init(req(body));expect(legacy.status).toBe(200)
 expect((await legacy.json()).data.headers).toEqual({'Content-Type':'image/jpeg'})
})

it('new old-client requests bind 4000, but a pre-existing non-HD session replays only its original preset',async()=>{
 const requested={...body,displayPreset:'1600'}
 expect((await init(req(requested))).status).toBe(200)
 expect(s.row.display_preset).toBe('4000')
 // Existing canonical policy is identical regardless of obsolete preference.
 expect((await init(req({...body,displayPreset:'6000'}))).status).toBe(200)
 // Simulate a session durably created before rollout: the matching original
 // preference is allowed; a different preference cannot rebind the session.
 s.row.display_preset='1600'
 expect((await init(req(requested))).status).toBe(200)
 expect(s.row.display_preset).toBe('1600')
 expect((await init(req({...body,displayPreset:'6000'}))).status).toBe(409)
})
