import {beforeEach,expect,it,vi} from 'vitest'
import {NextRequest} from 'next/server'
const st=vi.hoisted(()=>({photos:[] as any[],files:[] as any[],sessions:[] as any[],auth:true,access:true,read:vi.fn(),send:vi.fn()}))
vi.mock('@/lib/auth/session',()=>({requireAdminApiAuth:async()=>st.auth?{id:'owner'}:Response.json({error:'Not logged in'},{status:401})}))
vi.mock('@/lib/auth/projectPermissions',()=>({getProjectPermissionContext:async()=>({exists:true,canAccessProject:st.access})}))
vi.mock('@/lib/r2/client',()=>({r2:{send:st.send}}))
vi.mock('@/lib/supabase/server',()=>({supabase:{from:(table:string)=>{
 st.read(table)
 let rows=table==='photos'?st.photos.slice():table==='photo_files'?st.files.slice():st.sessions.slice()
 const q:any={select:()=>q,is:()=>q,order:()=>q,eq:(key:string,value:unknown)=>{rows=rows.filter(x=>x[key]===value);return q},
  maybeSingle:async()=>({data:rows[0]??null,error:null}),then:(res:(arg:unknown)=>unknown)=>Promise.resolve(res({data:rows,error:null}))}
 return q
}}}))
import { GET, HEAD } from '../../app/api/photos/[id]/download/route'
const req=(variant:string,clientSafe=false)=>new NextRequest('https://snapflare.test/api/photos/a/download?variant='+variant+(clientSafe?'&clientSafe=true':''))
const ctx={params:Promise.resolve({id:'a'})}
const row=(id:string,branch_type:string,version_no:number,size:number=3,width:number=4000)=>({id,photo_id:'a',branch_type,version_no,file_name:id+'.jpg',original_file_name:'camera.jpg',object_key:'a/'+id,storage_provider:'r2',bucket_name:'fixture-bucket',file_size_bytes:size,width,height:2000,created_at:'2026-01-01'})
beforeEach(()=>{
 vi.stubEnv('SNAPFLARE_POSTGREST_SOCKET','/fixture.sock')
 st.photos=[{global_photo_id:'a',project_id:'project',is_published:false,folder_id:null}]
 st.files=[row('a-orig1','original',1),row('a-hd1','display',1),{...row('a-orig2','original',2,5*1024*1024+1),derived_from:'ai_retouch'},row('a-hd2','display',2)]
 st.sessions=[];st.auth=true;st.access=true;st.read.mockClear();st.send.mockReset()
 st.send.mockImplementation(async(cmd:any)=>({ContentLength:3,Body:{transformToByteArray:async()=>new Uint8Array(cmd.input.Key.endsWith('orig1')?[1,2,3]:[9,8,7])}}))
})
it('large resolves current independent rendition, camera original remains first unretouched exact bytes',async()=>{
 const large=await HEAD(req('large'),ctx);expect(large.status).toBe(200)
 expect(large.headers.get('x-download-resolved-file-id')).toBe('a-orig2')
 expect(st.send.mock.calls.at(-1)?.[0].input.Key).toBe('a/a-orig2')
 const camera=await GET(req('original'),ctx);expect(camera.status).toBe(200)
 expect(camera.headers.get('x-download-resolved-file-id')).toBe('a-orig1')
 expect(camera.headers.get('x-download-watermarked')).toBe('false')
 expect(Array.from(new Uint8Array(await camera.arrayBuffer()))).toEqual([1,2,3])
 st.files.find(f=>f.id==='a-orig2').file_size_bytes=5*1024*1024
 expect((await HEAD(req('large'),ctx)).status).toBe(404)
})
it('unknown/AI later source never serves a camera original; original overwrite receipt checked exactly',async()=>{
 st.files=st.files.filter(r=>r.version_no!==1)
 let r=await HEAD(req('original'),ctx);expect(r.status).toBe(404)
 let later=st.files.find(f=>f.id==='a-orig2');delete later.derived_from
 r=await HEAD(req('original'),ctx);expect(r.status).toBe(404);expect(st.send).not.toHaveBeenCalled()
 later.upload_session_id='00000000-0000-4000-8000-000000000033'
 st.sessions=[{id:later.upload_session_id,project_id:'project',target_photo_id:'a',result_photo_id:'a',result_original_file_id:later.id,classification:'duplicate_original',upload_category:'overwrite-original',upload_decision:'overwrite',upload_source:'admin',status:'completed'}]
 r=await HEAD(req('original'),ctx);expect(r.status).toBe(200)
 expect(r.headers.get('x-download-resolved-file-id')).toBe('a-orig2')
 st.sessions[0].result_original_file_id='foreign'
 expect((await HEAD(req('original'),ctx)).status).toBe(404)
})
it('RAW-only first version uses native filename and MIME, not a JPEG derivative',async()=>{
 st.files=[{...row('raw','raw',1),original_file_name:'PHOTO.CR3',file_name:'PHOTO.CR3'}]
 const r=await GET(req('original'),ctx)
 expect(r.status).toBe(200);expect(r.headers.get('content-disposition')).toMatch(/\.cr3$/)
 expect(r.headers.get('content-type')).toBe('application/octet-stream')
 expect(r.headers.get('x-download-resolved-branch')).toBe('raw')
 expect(await r.arrayBuffer()).toBeTruthy()
})
it('public cannot request camera original/large; unauthenticated or unauthorized management cannot read R2',async()=>{
 expect((await GET(req('original',true),ctx)).status).toBe(403)
 expect((await GET(req('large',true),ctx)).status).toBe(403)
 expect(st.read).not.toHaveBeenCalled();expect(st.send).not.toHaveBeenCalled()
 st.auth=false;expect((await GET(req('original'),ctx)).status).toBe(401)
 st.auth=true;st.access=false;expect((await GET(req('large'),ctx)).status).toBe(403)
 expect(st.send).not.toHaveBeenCalled()
})
