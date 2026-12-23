import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {NextRequest} from 'next/server'
import sharp from 'sharp'
const queue=vi.hoisted(()=>vi.fn())
const ready=vi.hoisted(()=>vi.fn())
const r2send=vi.hoisted(()=>vi.fn())
const sign=vi.hoisted(()=>vi.fn())
const largeReady=vi.hoisted(()=>vi.fn())
const largeEnqueue=vi.hoisted(()=>vi.fn())
const largeRequest=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/largeWatermarkPg',()=>({readReadyLargeWatermarks:largeReady,enqueueLargeWatermark:largeEnqueue,requestCurrentLargeWatermark:largeRequest}))

vi.mock('@/lib/watermarkProgressPg',()=>({requestCurrentPreview:queue,readReadyWatermarkPreviews:ready}))
vi.mock('@/lib/r2/client',()=>({r2:{send:r2send}}))
vi.mock('@aws-sdk/s3-request-presigner',()=>({getSignedUrl:sign}))
const state=vi.hoisted(()=>({enabled:true,logo:'https://fixture.invalid/logo.png' as string|undefined,logoStatus:404,sourceCalls:0,logoCalls:0,projectExists:true,paused:false,published:true,folderId:null as string|null,folderMode:'public',methods:[] as string[],original:null as null|{id:string;width:number;height:number;file_size_bytes:number},display:{id:'display',width:4000,height:2600,file_size_bytes:1000},logoBytes:new Uint8Array(0) as Uint8Array}))
vi.mock('@/lib/supabase/server',()=>({supabase:{from:(table:string)=>{
 const result=()=>table==='photos'?{data:{global_photo_id:'photo',project_id:'project',is_published:state.published,folder_id:state.folderId},error:null}:table==='projects'?{data:state.projectExists?{project_assets:state.logo?{watermark_logo:{url:state.logo}}:{},visual_settings:{watermark:{enabled:state.enabled},share_access:{paused:state.paused}}}:null,error:null}:table==='project_folders'?{data:{access_mode:state.folderMode},error:null}:table==='photo_files'?{data:[{id:'display',photo_id:'photo',branch_type:'display',version_no:1,object_key:'fixture'}],error:null}:{data:null,error:null}
 const chain:any={select:()=>chain,is:()=>chain,eq:()=>chain,order:()=>chain,maybeSingle:async()=>result(),then:(resolve:any,reject:any)=>Promise.resolve(result()).then(resolve,reject)};return chain
}}}))
vi.mock('@/lib/photoVersions',()=>({getLatestVersionFiles:()=>({versionNo:1,byBranch:{display:state.display,...(state.original?{original:state.original}:{})}})}))
vi.mock('@/lib/photoFileCopies',()=>({buildLegacyCopyFromPhotoFile:()=>({storage_provider:'r2',storage_key:'fixture'}),isPhotoFileCopyRow:()=>true,selectReadableCopy:()=>({copy:{storage_provider:'r2',storage_key:'fixture'}}),resolveCopyPublicUrl:()=> 'https://fixture.invalid/source.jpg'}))
import {GET,HEAD} from '../../app/api/photos/[id]/client-render/route'
const context={params:Promise.resolve({id:'photo'})}
beforeEach(()=>{
 state.enabled=true;state.logo='https://fixture.invalid/logo.png';state.logoStatus=404;state.sourceCalls=state.logoCalls=0;state.projectExists=true;state.paused=false;state.published=true;state.folderId=null;state.folderMode='public';state.methods=[];state.original=null;state.display={id:'display',width:4000,height:2600,file_size_bytes:1000}
 queue.mockReset();ready.mockReset();r2send.mockReset();sign.mockReset();largeReady.mockReset();largeEnqueue.mockReset();largeRequest.mockReset()
 vi.stubEnv('SNAPFLARE_POSTGREST_SOCKET','/fixture/private.sock')
 vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
  state.methods.push(init?.method||'GET')
  if(String(url).includes('source.jpg')){state.sourceCalls++;return new Response('private-original-bytes',{status:200})}
  if(String(url).includes('logo.png')){state.logoCalls++;return new Response(state.logoStatus===200?new Uint8Array(state.logoBytes):null,{status:state.logoStatus})}
  throw new Error('unexpected network')
 })
})
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})
it('enabled watermark with missing logo never reads or returns source',async()=>{
 state.logo=undefined;const response=await GET(new NextRequest('https://fixture.invalid/api/photos/photo/client-render'),context)
 expect(response.status).toBe(503);expect(await response.text()).toBe('');expect(state.sourceCalls).toBe(0);expect(response.headers.get('cache-control')).toBe('private, no-store')
})
it('logo fetch failure returns 503, never raw image bytes',async()=>{
 const response=await GET(new NextRequest('https://fixture.invalid/api/photos/photo/client-render'),context)
 expect(state.sourceCalls).toBe(1);expect(state.logoCalls).toBe(1);expect(response.status).toBe(503);expect(await response.text()).toBe('')
 state.methods=[];const head=await HEAD(new NextRequest('https://fixture.invalid/api/photos/photo/client-render'),context);expect(head.status).toBe(503);expect(state.methods).toEqual(['HEAD','HEAD'])
})
it('composite failure cannot fall back to source',async()=>{
 state.logoStatus=200;state.logoBytes=new Uint8Array(await sharp({create:{width:20,height:20,channels:4,background:{r:200,g:0,b:0,alpha:1}}}).png().toBuffer())
 const response=await GET(new NextRequest('https://fixture.invalid/api/photos/photo/client-render'),context)
 expect(response.status).toBe(503);expect(await response.text()).toBe('')
})
it('watermark disabled can serve normal preview; missing project is denied',async()=>{
 state.enabled=false;const response=await GET(new NextRequest('https://fixture.invalid/api/photos/photo/client-render'),context)
 expect(response.status).toBe(200);expect(await response.text()).toBe('private-original-bytes')
 state.projectExists=false;const missing=await GET(new NextRequest('https://fixture.invalid/api/photos/photo/client-render'),context);expect(missing.status).toBe(404)
})

it('queue mode only redirects to the matching immutable preview and never pulls the display',async()=>{
 vi.stubEnv('SNAPFLARE_WATERMARK_QUEUE_ENABLED','true')
 vi.stubEnv('R2_PUBLIC_BASE_URL','https://fixture.invalid')
 const key='project/photo/client-preview/'+'a'.repeat(36)+'/'+'b'.repeat(36)+'-'+'c'.repeat(36)+'.jpg'
 const get=()=>GET(new NextRequest('https://fixture.invalid/api/photos/photo/client-render'),context)
 queue.mockResolvedValueOnce(null).mockResolvedValueOnce('project/photo/original/private.bin').mockResolvedValueOnce(key)
 expect((await get()).status).toBe(503)
 expect((await get()).status).toBe(503)
 const response=await get()
 expect(response.status).toBe(307)
 expect(response.headers.get('location')).toBe('https://fixture.invalid/'+key)
 expect(response.headers.get('cache-control')).toBe('private, no-store')
 expect(state.sourceCalls+state.logoCalls).toBe(0)
})

const queuedKey='project/photo/client-preview/'+'a'.repeat(36)+'/'+'b'.repeat(36)+'-'+'c'.repeat(36)+'.jpg'
const attachmentUrl='https://fixture.invalid/api/photos/photo/client-render?mode=preview&disposition=attachment'
function queueMode(){
 vi.stubEnv('SNAPFLARE_WATERMARK_QUEUE_ENABLED','true')
 vi.stubEnv('R2_PUBLIC_BASE_URL','https://fixture.invalid')
 vi.stubEnv('R2_BUCKET_NAME','fixture-bucket')
}
it('HD attachment streams only the current persisted watermark, HEAD looks up metadata without prioritizing',async()=>{
 queueMode();ready.mockResolvedValue(new Map([['photo',queuedKey]]))
 r2send.mockResolvedValueOnce({ContentLength:3,ContentType:'image/jpeg'})
 const head=await HEAD(new NextRequest(attachmentUrl),context)
 expect(head.status).toBe(200);expect(await head.text()).toBe('')
 expect(queue).not.toHaveBeenCalled();expect(r2send.mock.calls[0][0].constructor.name).toBe('HeadObjectCommand')
 queue.mockResolvedValueOnce(queuedKey)
 r2send.mockResolvedValueOnce({ContentLength:3,ContentType:'image/jpeg',Body:{transformToWebStream:()=>new ReadableStream({start(c){c.enqueue(new Uint8Array([9,8,7]));c.close()}})}})
 const result=await GET(new NextRequest(attachmentUrl),context)
 expect(result.status).toBe(200);expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([9,8,7]))
 expect(result.headers.get('content-disposition')).toContain('attachment')
 expect(result.headers.get('x-image-source')).toBe('persisted-watermark')
 expect(r2send.mock.calls[1][0].constructor.name).toBe('GetObjectCommand')
 expect(r2send.mock.calls[1][0].input).toEqual({Bucket:'fixture-bucket',Key:queuedKey})
 expect(state.sourceCalls+state.logoCalls).toBe(0)
})
it('HD attachment missing/stale preview is unavailable without recompositing or signing',async()=>{
 queueMode();ready.mockResolvedValue(new Map());queue.mockResolvedValueOnce('project/photo/original/private.bin').mockResolvedValueOnce(null)
 expect((await HEAD(new NextRequest(attachmentUrl),context)).status).toBe(503)
 expect((await GET(new NextRequest(attachmentUrl),context)).status).toBe(503)
 expect((await GET(new NextRequest(attachmentUrl),context)).status).toBe(503)
 expect(r2send).not.toHaveBeenCalled();expect(sign).not.toHaveBeenCalled();expect(state.sourceCalls+state.logoCalls).toBe(0)
})
it('optional presigned attachment is only authorized for the exact generated key and GET, never HEAD',async()=>{
 queueMode();vi.stubEnv('SNAPFLARE_WATERMARK_R2_ATTACHMENT_REDIRECT','true');queue.mockResolvedValue(queuedKey)
 sign.mockResolvedValue('https://fixture-r2.invalid/presigned-get')
 const res=await GET(new NextRequest(attachmentUrl),context)
 expect(res.status).toBe(307);expect(res.headers.get('location')).toBe('https://fixture-r2.invalid/presigned-get')
 const [_,command,options]=sign.mock.calls[0];expect(options.expiresIn).toBe(60)
 expect(command.input.Key).toBe(queuedKey);expect(command.input.ResponseContentDisposition).toContain('attachment')
 expect(r2send).not.toHaveBeenCalled()
})
it('paused share, hidden folder and missing password deny all client-render variants before image/storage access',async()=>{
 queueMode()
 for(const mode of ['preview','download']){
  for(const disposition of ['inline','attachment']){
   const url=`https://fixture.invalid/api/photos/photo/client-render?mode=${mode}&disposition=${disposition}`
   for(const deny of ['paused','hidden','password','unpublished']){
    state.paused=deny==='paused';state.folderId=deny==='hidden'||deny==='password'?'folder':null
    state.folderMode=deny==='hidden'?'hidden':'password_protected';state.published=deny!=='unpublished'
    expect((await GET(new NextRequest(url),context)).status).toBe(403)
    expect((await HEAD(new NextRequest(url),context)).status).toBe(403)
   }
  }
 }
 expect(queue).not.toHaveBeenCalled();expect(ready).not.toHaveBeenCalled()
 expect(r2send).not.toHaveBeenCalled();expect(state.sourceCalls+state.logoCalls).toBe(0)
})

it('known same resolution/size large request resolves to current HD without original render',async()=>{
 queueMode();state.original={id:'original',width:4000,height:2600,file_size_bytes:1000}
 ready.mockResolvedValue(new Map([['photo',queuedKey]]))
 r2send.mockResolvedValueOnce({ContentLength:3,ContentType:'image/jpeg'})
 const res=await HEAD(new NextRequest('https://fixture.invalid/api/photos/photo/client-render?mode=download&disposition=attachment'),context)
 expect(res.status).toBe(200);expect(r2send.mock.calls[0][0].input.Key).toBe(queuedKey)
 expect(queue).not.toHaveBeenCalled();expect(state.sourceCalls+state.logoCalls).toBe(0)
})
it('large exceeding legacy web pixel/byte budget returns resource-limit before any source or logo read',async()=>{
 state.original={id:'original',width:8000,height:6000,file_size_bytes:30*1024*1024}
 const url='https://fixture.invalid/api/photos/photo/client-render?mode=download&disposition=attachment'
 for(const method of [GET,HEAD]){
  const res=await method(new NextRequest(url),context)
  expect(res.status).toBe(503);expect(res.headers.get('x-large-render-state')).toBe('resource-limit')
 }
 expect(state.sourceCalls+state.logoCalls).toBe(0)
})
it('one legacy web renderer in flight and concurrent client requests fail before source read',async()=>{
 let signalStart!:()=>void,release!:()=>void
 const started=new Promise<void>(r=>{signalStart=r}), unblock=new Promise<void>(r=>{release=r})
 vi.stubGlobal('fetch',async(url:string)=>{
   if(String(url).includes('source.jpg')){state.sourceCalls++;signalStart();await unblock;return new Response('fixture')}
   return new Response(null,{status:404})
 })
 const req=()=>new NextRequest('https://fixture.invalid/api/photos/photo/client-render?mode=preview')
 const first=GET(req(),context)
 await started
 const second=await GET(req(),context)
 expect(second.status).toBe(503);expect(second.headers.get('x-large-render-state')).toBe('busy')
 expect(state.sourceCalls).toBe(1)
 release();expect((await first).status).toBe(503)
})

const largeKey='project/photo/client-large/'+'a'.repeat(36)+'/'+'b'.repeat(36)+'-'+'c'.repeat(36)+'.jpg'
const largeUrl='https://fixture.invalid/api/photos/photo/client-render?mode=download&disposition=attachment'
function largeMode(){
 queueMode();vi.stubEnv('SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED','true')
 state.original={id:'original',width:8192,height:5464,file_size_bytes:8*1024*1024}
}
it('large HEAD pending never queues or touches source; bounded prepare requests exactly the current public photo',async()=>{
 largeMode();largeReady.mockResolvedValue(new Map());largeEnqueue.mockResolvedValue('pending')
 const head=await HEAD(new NextRequest(largeUrl),context)
 expect(head.status).toBe(503);expect(head.headers.get('x-large-render-state')).toBe('pending')
 expect(largeEnqueue).not.toHaveBeenCalled();expect(largeRequest).not.toHaveBeenCalled()
 expect(r2send).not.toHaveBeenCalled();expect(state.sourceCalls+state.logoCalls).toBe(0)
 const prep=await GET(new NextRequest(largeUrl+'&prepare=1'),context)
 expect(prep.status).toBe(202);expect(prep.headers.get('x-large-render-state')).toBe('pending')
 expect(largeEnqueue).toHaveBeenCalledTimes(1);expect(largeEnqueue.mock.calls[0][0]).toMatchObject({projectId:'project',photoId:'photo',requirePublished:true})
 expect(largeRequest).not.toHaveBeenCalled();expect(r2send).not.toHaveBeenCalled()
})
it('large current result serves generated key only, short signed inline and streamed attachment, no web rasterization',async()=>{
 largeMode();largeReady.mockResolvedValue(new Map([['photo',largeKey]]))
 r2send.mockResolvedValueOnce({ContentLength:3,ContentType:'image/jpeg'})
 const head=await HEAD(new NextRequest(largeUrl),context)
 expect(head.status).toBe(200);expect(r2send.mock.calls[0][0].input.Key).toBe(largeKey)
 largeRequest.mockResolvedValue({state:'ready',key:largeKey})
 sign.mockResolvedValue('https://fixture-r2.invalid/presigned-get')
 const preview=await GET(new NextRequest(largeUrl.replace('attachment','inline')),context)
 expect(preview.status).toBe(307);expect(sign.mock.calls[0][1].input.Key).toBe(largeKey)
 r2send.mockResolvedValueOnce({ContentLength:3,ContentType:'image/jpeg',Body:{transformToWebStream:()=>new ReadableStream({start(c){c.enqueue(new Uint8Array([9,8,7]));c.close()}})}})
 const result=await GET(new NextRequest(largeUrl),context)
 expect(result.status).toBe(200);expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([9,8,7]))
 expect(result.headers.get('x-image-source')).toBe('persisted-large-watermark')
 expect(r2send.mock.calls[1][0].input.Key).toBe(largeKey)
 expect(state.sourceCalls+state.logoCalls).toBe(0)
})
it('large queued request never signs source/raw or permits unpublished public access',async()=>{
 largeMode();largeRequest.mockResolvedValue({state:'ready',key:'project/photo/original/private.bin'})
 expect((await GET(new NextRequest(largeUrl),context)).status).toBe(503)
 expect(sign).not.toHaveBeenCalled();expect(r2send).not.toHaveBeenCalled()
 state.published=false;largeRequest.mockReset()
 expect((await GET(new NextRequest(largeUrl+'&prepare=1'),context)).status).toBe(403)
 expect(largeEnqueue).not.toHaveBeenCalled();expect(largeRequest).not.toHaveBeenCalled()
})
