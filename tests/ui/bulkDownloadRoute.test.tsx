import { beforeEach,expect,it,vi } from 'vitest'
import JSZip from 'jszip'
const state=vi.hoisted(()=>({
  photos:[] as any[], projects:[] as any[], folders:[] as any[], files:[] as any[],
  authenticated:true, accessible:null as string[]|null, ready:new Map<string,string>(),
  signed:vi.fn<(_client:unknown,cmd:any,options:unknown)=>Promise<string>>(),
  send:vi.fn<(cmd:any,options:unknown)=>Promise<any>>(), reads:[] as {table:string,count:number}[]
}))
vi.mock('@/lib/auth/session',()=>({requireAdminApiAuth:async()=>state.authenticated?{id:'owner'}:Response.json({error:'Not logged in'},{status:401})}))
vi.mock('@/lib/auth/projectPermissions',()=>({getAccessibleProjectIdsForAdmin:async()=>state.accessible}))
vi.mock('@/lib/watermarkProgressPg',()=>({readReadyWatermarkPreviews:async(entries:any[])=>new Map(entries.flatMap(x=>state.ready.has(x.photoId)?[[x.photoId,state.ready.get(x.photoId)]]:[]))}))
vi.mock('@/lib/r2/client',()=>({r2:{send:state.send}}))
vi.mock('@aws-sdk/s3-request-presigner',()=>({getSignedUrl:state.signed}))
vi.mock('@/lib/supabase/server',()=>({supabase:{from:(table:string)=>{
  let selected:any[]=table==='photos'?state.photos:table==='projects'?state.projects:table==='project_folders'?state.folders:state.files
  const q:any={
    select:()=>q,is:(_key:string,_value:unknown)=>q,
    in:(key:string,values:unknown[])=>{state.reads.push({table,count:values.length});selected=selected.filter(x=>values.includes(x[key]));return q},
    eq:(key:string,value:unknown)=>{selected=selected.filter(x=>x[key]===value);return q},
    order:()=>q,range:(a:number,b:number)=>{selected=selected.slice(a,b+1);return q},
    then:(res:(arg:unknown)=>unknown)=>Promise.resolve(res({data:selected,error:null})),
  };return q
}}}))
import {POST} from '../../app/api/photos/download-zip/route'
import {getWatermarkVersionSignature} from '../../src/lib/clientWatermark'
const request=(body:unknown,headers:Record<string,string>={})=>new Request('https://snapflare.test/api/photos/download-zip',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)})
const row=(photo_id:string,id:string,branch_type:string,version_no:number,size:number=3,object_key?:string)=>({photo_id,id,branch_type,version_no,size,file_name:id+'.jpg',original_file_name:'same.jpg',object_key:object_key??photo_id+'/'+id,storage_provider:'r2',bucket_name:'fixture-bucket',created_at:'2026-01-01'})
beforeEach(()=>{
  state.photos=[{global_photo_id:'a',project_id:'project',folder_id:null,is_published:true},{global_photo_id:'b',project_id:'foreign',folder_id:null,is_published:true}]
  state.projects=[{id:'project',visual_settings:{},project_assets:{}},{id:'foreign',visual_settings:{},project_assets:{}}]
  state.folders=[];state.files=[row('a','a-orig1','original',1),row('a','a-disp1','display',1),row('a','a-orig2','original',2),row('a','a-disp2','display',2),row('b','b-disp','display',1)]
  state.authenticated=true;state.accessible=null;state.ready.clear();state.signed.mockReset();state.send.mockReset();state.reads=[]
  vi.stubEnv('R2_BUCKET_NAME','fixture-bucket')
  vi.stubEnv('SNAPFLARE_WATERMARK_QUEUE_ENABLED','true')
  state.signed.mockImplementation(async(_client,cmd)=>'https://a.r2.cloudflarestorage.com/'+cmd.input.Key)
  state.send.mockImplementation(async()=>({ContentLength:3,Body:(async function*(){yield new Uint8Array([1,2,3])})()}))
})
it('authorizes every file and preserves first original vs full/latest display; plan never signs or opens files',async()=>{
  state.accessible=['project']
  expect((await POST(request({photoIds:['a','b'],mode:'plan'}))).status).toBe(404)
  expect(state.signed).not.toHaveBeenCalled();expect(state.send).not.toHaveBeenCalled()
  for(const [variant,fileId] of [['original','a-orig1'],['full','a-orig2'],['preview','a-disp2']]){
    const res=await POST(request({photoIds:['a'],mode:'plan',variant}));expect(res.status).toBe(200)
    expect((await res.json()).entries[0].fileId).toBe(fileId)
  }
  expect(state.signed).not.toHaveBeenCalled();expect(state.send).not.toHaveBeenCalled()
  state.authenticated=false
  expect((await POST(request({photoIds:['a'],mode:'links'}))).status).toBe(401)
})
it('client preview never issues unwatermarked or stale link; blocked folder and unpublished are denied',async()=>{
 const project=state.projects[0];project.visual_settings={watermark:{enabled:true,scale:1,opacity:1}};project.project_assets={watermark_logo:{url:'https://photo.filmstein.com/logo.png'}}
 const signature=getWatermarkVersionSignature(project as any)
 state.files.push({...row('a','wm','client_preview',2,3,'project/a/client-preview/fixture.jpg'),watermark_signature:'old'})
 expect((await POST(request({photoIds:['a'],mode:'links',clientSafe:true}))).status).toBe(409)
 expect(state.signed).not.toHaveBeenCalled()
 state.files.at(-1).watermark_signature=signature
 expect((await POST(request({photoIds:['a'],mode:'links',clientSafe:true}))).status).toBe(409)
 state.ready.set('a',state.files.at(-1).object_key)
 const good=await POST(request({photoIds:['a'],mode:'links',clientSafe:true}));expect(good.status).toBe(200)
 expect(state.signed.mock.calls[0][1].input.Key).toBe(state.files.at(-1).object_key)
 expect((await good.json()).entries[0].fileId).toBe('wm')
 expect((await POST(request({photoIds:['a'],mode:'links',clientSafe:true,variant:'original'}))).status).toBe(403)
 state.photos[0].folder_id='hidden';state.folders=[{id:'hidden',project_id:'project',access_mode:'hidden'}]
 expect((await POST(request({photoIds:['a'],mode:'links',clientSafe:true}))).status).toBe(404)
 state.photos[0].is_published=false
 expect((await POST(request({photoIds:['a'],mode:'links',clientSafe:true}))).status).toBe(404)
})
it('metadata batches and signed links are bounded; more than old 50-photo cap works',async()=>{
 state.photos=Array.from({length:300},(_,i)=>({global_photo_id:`p${i}`,project_id:'project',folder_id:null,is_published:true}))
 state.files=state.photos.map(p=>row(p.global_photo_id,p.global_photo_id+'-disp','display',1))
 const ids=state.photos.map(p=>p.global_photo_id)
 const res=await POST(request({photoIds:ids,mode:'plan'}));expect(res.status).toBe(200);expect((await res.json()).entries).toHaveLength(300)
 expect(Math.max(...state.reads.map(q=>q.count))).toBeLessThanOrEqual(25)
 expect((await POST(request({photoIds:ids.slice(0,21),mode:'links'}))).status).toBe(400)
 expect(state.signed).not.toHaveBeenCalled()
 expect((await POST(request({photoIds:ids.slice(0,20),mode:'links'}))).status).toBe(200)
 expect(state.signed).toHaveBeenCalledTimes(20)
 expect((await POST(request({photoIds:Array.from({length:1001},(_,i)=>`p${i}`)}))).status).toBe(400)
})
it('stream response disables proxy buffering, exact length and no compression; changed expected file rejected',async()=>{
 const changed=await POST(request({photoIds:['a'],mode:'zip',expectedFiles:[{photoId:'a',fileId:'old',size:3}]}))
 expect(changed.status).toBe(409);expect(state.send).not.toHaveBeenCalled()
 const good=await POST(request({photoIds:['a'],mode:'zip',expectedFiles:[{photoId:'a',fileId:'a-disp2',size:3}]}))
 expect(good.status).toBe(200);expect(good.headers.get('x-accel-buffering')).toBe('no')
 const bytes=await good.arrayBuffer();expect(bytes.byteLength).toBe(Number(good.headers.get('content-length')))
 const zip=await JSZip.loadAsync(bytes);expect(Object.keys(zip.files)).toEqual(['same.jpg']);expect(await zip.file('same.jpg')!.async('uint8array')).toEqual(new Uint8Array([1,2,3]))
})
it('cancellation destroys current body, does not open next object; missing object errors instead of complete archive',async()=>{
 let destroyed=0,opened=0
 state.send.mockImplementation(async()=>{
   opened++
   const body=(async function*(){yield new Uint8Array([1,2,3])})() as AsyncGenerator<Uint8Array>&{destroy:()=>void}
   body.destroy=()=>{destroyed++}
   return {ContentLength:3,Body:body}
 })
 const response=await POST(request({photoIds:['a','b']}));const reader=response.body!.getReader()
 await reader.read()
 await reader.cancel()
 expect(opened).toBe(1);expect(destroyed).toBeGreaterThan(0)
 state.send.mockImplementation(async()=>({ContentLength:3,Body:(async function*(){yield new Uint8Array([1])})()}))
 const truncated=await POST(request({photoIds:['a']}));await expect(truncated.arrayBuffer()).rejects.toThrow()
})
it('native form is same-origin only',async()=>{
 const body=new URLSearchParams({request:JSON.stringify({photoIds:['a'],mode:'zip'})})
 const bad=await POST(new Request('https://snapflare.test/api/photos/download-zip',{method:'POST',body:body.toString(),headers:{'content-type':'application/x-www-form-urlencoded','origin':'https://evil.test','sec-fetch-site':'cross-site'}}))
 expect(bad.status).toBe(403);expect(state.send).not.toHaveBeenCalled()
 const good=await POST(new Request('https://snapflare.test/api/photos/download-zip',{method:'POST',body:body.toString(),headers:{'content-type':'application/x-www-form-urlencoded','origin':'https://snapflare.test','sec-fetch-site':'same-origin'}}))
 expect(good.status).toBe(200);await good.arrayBuffer()
})
