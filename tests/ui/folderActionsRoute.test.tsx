import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest'
const m=vi.hoisted(()=>({auth:true,manage:true,exists:true,move:vi.fn(),remove:vi.fn(),rpc:vi.fn(),invalidate:vi.fn()}))
vi.mock('@/lib/auth/session',()=>({requireAdminApiAuth:async()=>m.auth?{id:'owner'}:Response.json({}, {status:401})}))
vi.mock('@/lib/auth/projectPermissions',()=>({getProjectPermissionContext:async()=>({exists:m.exists,canManageProject:m.manage})}))
vi.mock('@/lib/photoActionDirect',()=>({reparentFolderDirect:m.move,deleteFoldersDirect:m.remove}))
vi.mock('@/lib/supabase/server',()=>({supabase:{rpc:m.rpc}}))
vi.mock('@/lib/projectReadCache',()=>({invalidateProjectReadCaches:m.invalidate}))
import {PATCH,DELETE} from '../../app/api/projects/[id]/folders/route'
const P='10000000-0000-4000-8000-000000000001', F='10000000-0000-4000-8000-000000000002', G='10000000-0000-4000-8000-000000000003'
const ctx={params:Promise.resolve({id:P})}
const req=(method:string,body:unknown)=>new Request('http://localhost/api/projects/'+P+'/folders',{method,body:JSON.stringify(body)})
beforeEach(()=>{vi.clearAllMocks();m.auth=true;m.manage=true;m.exists=true;vi.stubEnv('SNAPFLARE_DATABASE_MODE','postgres');m.move.mockResolvedValue({id:F,name:'Sample',parent_id:G,access_mode:'public'});m.remove.mockResolvedValue([F]);m.rpc.mockResolvedValue({data:[F],error:null})})
afterEach(()=>vi.unstubAllEnvs())
describe('folder actions private bridge',()=>{
 it('authenticated manager reparent uses dedicated action, not RPC',async()=>{expect((await PATCH(req('PATCH',{folderId:F,parentId:G}),ctx)).status).toBe(200);expect(m.move).toHaveBeenCalledWith(P,F,G);expect(m.rpc).not.toHaveBeenCalled();expect(m.invalidate).toHaveBeenCalledWith(P)})
 it('root move explicitly accepts null',async()=>{expect((await PATCH(req('PATCH',{folderId:F,parentId:null}),ctx)).status).toBe(200);expect(m.move).toHaveBeenCalledWith(P,F,null)})
 it('authenticated delete uses dedicated action and deduplicates',async()=>{const r=await DELETE(req('DELETE',{folderIds:[F,F]}),ctx);expect(r.status).toBe(200);expect(await r.json()).toEqual({success:true,deletedFolderIds:[F]});expect(m.remove).toHaveBeenCalledWith(P,[F]);expect(m.rpc).not.toHaveBeenCalled()})
 it('non-manager cannot call either private action',async()=>{m.manage=false;expect((await PATCH(req('PATCH',{folderId:F,parentId:G}),ctx)).status).toBe(403);expect((await DELETE(req('DELETE',{folderId:F}),ctx)).status).toBe(403);expect(m.move).not.toHaveBeenCalled();expect(m.remove).not.toHaveBeenCalled()})
 it('anonymous cannot call',async()=>{m.auth=false;expect((await DELETE(req('DELETE',{folderId:F}),ctx)).status).toBe(401);expect(m.remove).not.toHaveBeenCalled()})
 it('bad id and mixed access change rejected',async()=>{expect((await PATCH(req('PATCH',{folderId:F,parentId:'bad'}),ctx)).status).toBe(400);expect((await PATCH(req('PATCH',{folderId:F,parentId:G,accessMode:'public'}),ctx)).status).toBe(400);expect(m.move).not.toHaveBeenCalled()})
 it('protected album error returns conflict without public-RPC fallback',async()=>{m.remove.mockRejectedValueOnce({code:'P0010',message:'private'});const r=await DELETE(req('DELETE',{folderId:F}),ctx);expect(r.status).toBe(409);expect((await r.json()).code).toBe('protected_album_has_photos');expect(m.rpc).not.toHaveBeenCalled()})
 it('legacy still uses its existing RPC',async()=>{vi.stubEnv('SNAPFLARE_DATABASE_MODE','legacy');expect((await DELETE(req('DELETE',{folderId:F}),ctx)).status).toBe(200);expect(m.rpc).toHaveBeenCalledWith('delete_project_folders',{p_project:P,p_folders:[F]});expect(m.remove).not.toHaveBeenCalled()})
})
