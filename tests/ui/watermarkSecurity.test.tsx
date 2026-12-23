import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {NextRequest} from 'next/server'
import sharp from 'sharp'
const queue=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/watermarkProgressPg',()=>({requestCurrentPreview:queue}))
const state=vi.hoisted(()=>({enabled:true,logo:'https://fixture.invalid/logo.png' as string|undefined,logoStatus:404,sourceCalls:0,logoCalls:0,projectExists:true,logoBytes:new Uint8Array(0) as Uint8Array}))
vi.mock('@/lib/supabase/server',()=>({supabase:{from:(table:string)=>{
 const result=()=>table==='photos'?{data:{global_photo_id:'photo',project_id:'project',is_published:true},error:null}:table==='projects'?{data:state.projectExists?{project_assets:state.logo?{watermark_logo:{url:state.logo}}:{},visual_settings:{watermark:{enabled:state.enabled}}}:null,error:null}:table==='photo_files'?{data:[{id:'display',photo_id:'photo',branch_type:'display',version_no:1,object_key:'fixture'}],error:null}:{data:null,error:null}
 const chain:any={select:()=>chain,is:()=>chain,eq:()=>chain,order:()=>chain,maybeSingle:async()=>result(),then:(resolve:any,reject:any)=>Promise.resolve(result()).then(resolve,reject)};return chain
}}}))
vi.mock('@/lib/photoVersions',()=>({getLatestVersionFiles:()=>({versionNo:1,byBranch:{display:{id:'display'}}})}))
vi.mock('@/lib/photoFileCopies',()=>({buildLegacyCopyFromPhotoFile:()=>({storage_provider:'r2',storage_key:'fixture'}),isPhotoFileCopyRow:()=>true,selectReadableCopy:()=>({copy:{storage_provider:'r2',storage_key:'fixture'}}),resolveCopyPublicUrl:()=> 'https://fixture.invalid/source.jpg'}))
import {GET,HEAD} from '../../app/api/photos/[id]/client-render/route'
const context={params:Promise.resolve({id:'photo'})}
beforeEach(()=>{
 state.enabled=true;state.logo='https://fixture.invalid/logo.png';state.logoStatus=404;state.sourceCalls=state.logoCalls=0;state.projectExists=true
 vi.stubEnv('SNAPFLARE_POSTGREST_SOCKET','/fixture/private.sock')
 vi.stubGlobal('fetch',async(url:string)=>{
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
 const head=await HEAD(new NextRequest('https://fixture.invalid/api/photos/photo/client-render'),context);expect(head.status).toBe(503)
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
