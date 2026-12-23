import { beforeEach,expect,it,vi } from 'vitest'
import JSZip from 'jszip'
const state=vi.hoisted(()=>({
  photos:[] as any[], projects:[] as any[], folders:[] as any[], files:[] as any[], sessions:[] as any[],
  authenticated:true, accessible:null as string[]|null, ready:new Map<string,string>(), adminReady:new Map<string,string>(),adminChecks:[] as any[],
  largeReady:new Map<string,any>(),largeChecks:[] as any[],enqueued:[] as any[],largeState:'pending',
  signed:vi.fn<(_client:unknown,cmd:any,options:unknown)=>Promise<string>>(),
  send:vi.fn<(cmd:any,options:unknown)=>Promise<any>>(), reads:[] as {table:string,count:number}[]
}))
vi.mock('@/lib/auth/session',()=>({requireAdminApiAuth:async()=>state.authenticated?{id:'owner'}:Response.json({error:'Not logged in'},{status:401})}))
vi.mock('@/lib/auth/projectPermissions',()=>({getAccessibleProjectIdsForAdmin:async()=>state.accessible}))
vi.mock('@/lib/watermarkProgressPg',()=>({readReadyWatermarkPreviews:async(entries:any[])=>new Map(entries.flatMap(x=>state.ready.has(x.photoId)?[[x.photoId,state.ready.get(x.photoId)]]:[])),readReadyManagementWatermarkPreviews:async(entries:any[])=>{
  state.adminChecks.push(...entries);return new Map(entries.flatMap(x=>state.adminReady.has(x.photoId)?[[x.photoId,state.adminReady.get(x.photoId)]]:[]))
}}))
vi.mock('@/lib/largeWatermarkPg',()=>({
 readReadyLargeWatermarkDescriptors:async(entries:any[])=>{state.largeChecks.push(...entries);return new Map(entries.flatMap(x=>state.largeReady.has(x.photoId)?[[x.photoId,state.largeReady.get(x.photoId)]]:[]))},
 enqueueLargeWatermark:async(entry:any)=>{state.enqueued.push(entry);return state.largeState}
}))
vi.mock('@/lib/r2/client',()=>({r2:{send:state.send}}))
vi.mock('@aws-sdk/s3-request-presigner',()=>({getSignedUrl:state.signed}))
vi.mock('@/lib/supabase/server',()=>({supabase:{from:(table:string)=>{
  let selected:any[]=table==='photos'?state.photos:table==='projects'?state.projects:table==='project_folders'?state.folders:table==='upload_sessions'?state.sessions:state.files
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
  state.folders=[];state.files=[row('a','a-orig1','original',1),row('a','a-disp1','display',1),{...row('a','a-orig2','original',2),width:5000,height:2500,derived_from:'ai_retouch'},{...row('a','a-disp2','display',2),width:4000,height:2000},row('b','b-disp','display',1)]
  state.authenticated=true;state.accessible=null;state.ready.clear();state.adminReady.clear();state.adminChecks=[];state.sessions=[];state.signed.mockReset();state.send.mockReset();state.reads=[]
  vi.stubEnv('R2_BUCKET_NAME','fixture-bucket')
  vi.stubEnv('SNAPFLARE_WATERMARK_QUEUE_ENABLED','true')
  vi.stubEnv('SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED','false')
  state.largeReady.clear();state.largeChecks=[];state.enqueued=[];state.largeState='pending'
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
 expect((await good.json()).entries[0].fileId).toMatch(/^wm:[0-9a-f]{64}$/)
 expect((await POST(request({photoIds:['a'],mode:'links',clientSafe:true,variant:'original'}))).status).toBe(403)
 expect((await POST(request({photoIds:['a'],mode:'links',clientSafe:true,variant:'full'}))).status).toBe(403)
 const forced=await POST(request({photoIds:['a'],mode:'links',clientSafe:true,includeWatermark:false}))
 expect(forced.status).toBe(200);expect((await forced.json()).entries[0].fileId).toMatch(/^wm:/)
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

it('mixed large download chooses current true large or current HD, including equal-resolution byte oversize and unknown sizes',async()=>{
 const mb=1024*1024
 state.photos.push(...['c','d','e'].map(id=>({global_photo_id:id,project_id:'project',folder_id:null,is_published:true})))
 state.files.push(
  {...row('b','b-small','original',1,mb),width:4000,height:2000},
  {...row('b','b-hd','display',1,mb),width:4000,height:2000,created_at:'2026-01-02'},
  {...row('c','c-orig','original',1,5*mb+1),width:4000,height:2000},
  {...row('c','c-hd','display',1,mb),width:4000,height:2000},
  {...row('d','d-orig','original',1,10*mb)},row('d','d-hd','display',1,mb),
  {...row('e','e-orig','original',1,5*mb),width:4000,height:2000},
  {...row('e','e-hd','display',1,mb),width:4000,height:2000,original_file_name:'source.png'},
 )
 const r=await POST(request({photoIds:['a','b','c','d','e'],variant:'full',mode:'plan'}))
 expect(r.status).toBe(200)
 const entries=(await r.json()).entries
 expect(entries.map((x:any)=>x.fileId)).toEqual(['a-orig2','b-hd','c-orig','d-hd','e-hd'])
 expect(entries[4].name).toMatch(/\.jpg$/)
 expect(state.signed).not.toHaveBeenCalled();expect(state.send).not.toHaveBeenCalled()
})

it('camera-original ZIP uses first original and RAW native extension/bytes, checkbox cannot alter them',async()=>{
 state.files=state.files.filter(f=>f.photo_id!=='b').concat({
  ...row('b','b-raw','raw',1,3),original_file_name:'IM_999.CR3',file_name:'IM_999.CR3'
 })
 state.projects[0].visual_settings={watermark:{enabled:true}}
 const r=await POST(request({photoIds:['a','b'],variant:'original',includeWatermark:true,mode:'plan'}))
 expect(r.status).toBe(200)
 const entries=(await r.json()).entries
 expect(entries.map((x:any)=>x.fileId)).toEqual(['a-orig1','b-raw'])
 expect(entries[1].name).toBe('IM_999.CR3')
 expect(state.adminChecks).toHaveLength(0)
 const zip=await POST(request({photoIds:['b'],variant:'original',includeWatermark:true}))
 expect(zip.status).toBe(200)
 const bytes=await zip.arrayBuffer()
 const archive=await JSZip.loadAsync(bytes)
 expect(await archive.file('IM_999.CR3')!.async('uint8array')).toEqual(new Uint8Array([1,2,3]))
 expect(state.send.mock.calls.at(-1)?.[0].input.Key).toBe('b/b-raw')
})

it('never returns an edited or unknown later source as camera original; exact overwrite receipt is accepted',async()=>{
 state.files=state.files.filter(f=>f.photo_id!=='a'||f.version_no!==1)
 const req=()=>request({photoIds:['a'],variant:'original',mode:'links'})
 let r=await POST(req());expect(r.status).toBe(404);expect(state.signed).not.toHaveBeenCalled()
 const later=state.files.find(f=>f.id==='a-orig2')
 delete later.derived_from
 r=await POST(req());expect(r.status).toBe(404)
 const sid='00000000-0000-4000-8000-000000000033'
 later.upload_session_id=sid
 state.sessions=[{id:sid,project_id:'project',target_photo_id:'a',result_photo_id:'a',result_original_file_id:'a-orig2',
  classification:'retouch_upload',upload_category:'retouch',upload_decision:null,upload_source:'admin',status:'completed'}]
 r=await POST(req());expect(r.status).toBe(404)
 Object.assign(state.sessions[0],{classification:'duplicate_original',upload_category:'overwrite-original',upload_decision:'overwrite'})
 state.reads=[]
 r=await POST(req());expect(r.status).toBe(200);expect((await r.json()).entries[0].fileId).toBe('a-orig2')
 expect(state.reads.filter(q=>q.table==='upload_sessions'&&q.count===1).length).toBe(2) // one query with two bounded IN filters
 expect(state.signed).toHaveBeenCalledTimes(1)
 state.sessions[0].result_original_file_id='foreign'
 r=await POST(req());expect(r.status).toBe(404)
})

it('management checkbox reuses ready current HD watermark even when unpublished, and fails closed on stale or large not ready',async()=>{
 state.photos[0].is_published=false
 const project=state.projects[0]
 project.visual_settings={watermark:{enabled:true,scale:1,opacity:.35}}
 project.project_assets={watermark_logo:{url:'https://photo.filmstein.com/logo.png'}}
 const signature=getWatermarkVersionSignature(project as any)
 const wm={...row('a','wm-admin','client_preview',2,3,'project/a/client-preview/fixture.jpg'),watermark_signature:signature}
 state.files.push(wm)
 const req=(variant:string='preview',includeWatermark=true,mode='plan')=>request({photoIds:['a'],variant,includeWatermark,mode})
 let response=await POST(req('preview',false));expect(response.status).toBe(200);expect((await response.json()).entries[0].fileId).toBe('a-disp2')
 response=await POST(req());expect(response.status).toBe(409)
 expect(state.adminChecks.at(-1)).toMatchObject({projectId:'project',photoId:'a',signature,sourceFileId:'a-disp2'})
 state.adminReady.set('a',wm.object_key)
 response=await POST(req());expect(response.status).toBe(200)
 const first=(await response.json()).entries[0]
 expect(first.fileId).toMatch(/^wm-admin:/)
 response=await POST(req('preview',true,'links'));expect(response.status).toBe(200)
 expect(state.signed.mock.calls.at(-1)?.[1].input.Key).toBe(wm.object_key)
 expect(state.send).not.toHaveBeenCalled()
 const oldkey=wm.object_key
 wm.object_key='project/a/client-preview/fixture2.jpg';state.adminReady.set('a',wm.object_key)
 response=await POST(req());expect(response.status).toBe(200)
 expect((await response.json()).entries[0].fileId).not.toBe(first.fileId)
 state.adminReady.set('a',oldkey)
 response=await POST(req());expect(response.status).toBe(409)
 // Enabled-watermark distinct large must never silently return raw or HD.
 response=await POST(req('full',true,'links'));expect(response.status).toBe(409)
 expect(state.signed.mock.calls).toHaveLength(1)
 // Unpublished album cannot call the public endpoint even with ready private preview.
 expect((await POST(request({photoIds:['a'],clientSafe:true,includeWatermark:false,mode:'links'}))).status).toBe(404)
 state.accessible=['foreign'];expect((await POST(req())).status).toBe(404)
})

it('management watermark checkbox mixes disabled watermarks and safe non-big HD fallbacks',async()=>{
 state.files.find(f=>f.id==='a-orig2').width=4000
 state.files.find(f=>f.id==='a-orig2').height=2000
 const project=state.projects[0];project.visual_settings={watermark:{enabled:true}}
 project.project_assets={watermark_logo:{url:'https://photo.filmstein.com/logo.png'}}
 const signature=getWatermarkVersionSignature(project as any)
 const wm={...row('a','wm-admin','client_preview',2,3,'project/a/client-preview/fixture.jpg'),watermark_signature:signature}
 state.files.push(wm);state.adminReady.set('a',wm.object_key)
 const response=await POST(request({photoIds:['a','b'],variant:'full',includeWatermark:true,mode:'links'}))
 expect(response.status).toBe(200)
 const entries=(await response.json()).entries
 expect(entries[0].fileId).toMatch(/^wm-admin:/);expect(entries[1].fileId).toBe('b-disp')
 expect(state.adminChecks.map(x=>x.photoId)).toEqual(['a'])
})

it('management large watermark plan prepares only selected distinct photos and reuses exact HD/current large with immutable manifest',async()=>{
 vi.stubEnv('SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED','true')
 const project=state.projects[0];project.visual_settings={watermark:{enabled:true,opacity:.35}}
 project.project_assets={watermark_logo:{url:'https://photo.filmstein.com/logo.png'}}
 const signature=getWatermarkVersionSignature(project as any),jobId='00000000-0000-4000-8000-000000000022',generation='00000000-0000-4000-8000-000000000033'
 state.photos[0].is_published=false
 state.photos.push({global_photo_id:'c',project_id:'project',folder_id:null,is_published:true})
 const wm={...row('c','wm-c','client_preview',1,3,'project/c/client-preview/current.jpg'),watermark_signature:signature}
 state.adminReady.set('c',wm.object_key)
 state.files.push(row('c','c-display','display',1),wm)
 const req=(mode:string='plan')=>request({photoIds:['a','c','b'],mode,variant:'full',includeWatermark:true})
 const pending=await POST(req())
 expect(pending.status).toBe(409);expect(await pending.json()).toMatchObject({state:'preparing_large_watermarks',ready:0,total:1,requested:1})
 expect(state.enqueued).toEqual([{photoId:'a',projectId:'project',sourceFileId:'a-orig2',signature,requirePublished:false}])
 expect(state.signed).not.toHaveBeenCalled();expect(state.send).not.toHaveBeenCalled()
 expect((await POST(req('links'))).status).toBe(409);expect(state.enqueued).toHaveLength(1)
 state.largeReady.set('a',{key:'project/a/client-large/'+generation+'/a-orig2-'+jobId+'.jpg',bytes:3,sourceFileId:'a-orig2',jobId})
 const good=await POST(req())
 expect(good.status).toBe(200)
 const entries=(await good.json()).entries
 expect(entries.map((x:any)=>x.fileId)).toEqual([expect.stringMatching(/^large:/),expect.stringMatching(/^wm-c:/),'b-disp'])
 const links=await POST(req('links'));expect(links.status).toBe(200)
 expect(state.signed.mock.calls[0][1].input.Key).toBe(state.largeReady.get('a').key)
 expect(state.signed.mock.calls[1][1].input.Key).toBe(wm.object_key)
 expect(state.signed.mock.calls[2][1].input.Key).toBe('b/b-disp')
 state.largeReady.get('a').sourceFileId='stale-source'
 expect((await POST(req('links'))).status).toBe(409);expect(state.signed.mock.calls).toHaveLength(3)
 state.largeReady.get('a').sourceFileId='a-orig2';state.largeReady.get('a').key='project/a/original/raw.jpg'
 expect((await POST(req('links'))).status).toBe(409);expect(state.signed.mock.calls).toHaveLength(3)
 state.accessible=['foreign'];expect((await POST(req())).status).toBe(404);expect(state.enqueued).toHaveLength(1)
})
it('large preparation accepts at most eight requested jobs per plan; terminal unsupported or queue busy never yields a download',async()=>{
 vi.stubEnv('SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED','true')
 const project=state.projects[0];project.visual_settings={watermark:{enabled:true}}
 project.project_assets={watermark_logo:{url:'https://photo.filmstein.com/logo.png'}}
 const ids=Array.from({length:16},(_,i)=>'p'+i)
 state.photos=ids.map(global_photo_id=>({global_photo_id,project_id:'project',folder_id:null,is_published:false}))
 state.files=ids.flatMap(id=>[{...row(id,id+'-large','original',1),width:5000,height:2500},{...row(id,id+'-hd','display',1),width:4000,height:2000}])
 const req=()=>request({photoIds:ids,mode:'plan',variant:'full',includeWatermark:true})
 let r=await POST(req());expect(r.status).toBe(409);expect(await r.json()).toMatchObject({ready:0,total:16,requested:8})
 expect(state.enqueued.map(e=>e.photoId)).toEqual(ids.slice(0,8))
 state.enqueued=[];state.largeState='busy'
 r=await POST(req());expect(r.status).toBe(409);expect(await r.json()).toMatchObject({requested:0});expect(state.enqueued).toHaveLength(1)
 state.enqueued=[];state.largeState='unsupported'
 r=await POST(req());expect(r.status).toBe(409);expect(await r.json()).not.toHaveProperty('state');expect(state.enqueued).toHaveLength(1)
 expect(state.signed).not.toHaveBeenCalled();expect(state.send).not.toHaveBeenCalled()
})
