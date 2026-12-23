import {beforeEach,expect,it,vi} from 'vitest'
const state=vi.hoisted(()=>({online:false,manage:true,enqueue:vi.fn(async()=>({queued:1})),cancel:vi.fn(async()=>({cancelled:1,running:1})),status:vi.fn(async()=>({pending:2,pendingIds:['one','two'],runs:[],jobs:[{photoId:'one',running:false},{photoId:'two',running:true}]}))}))
vi.mock('@/lib/auth/session',()=>({requireAdminApiAuth:async()=>({username:'fixture'})}))
vi.mock('@/lib/auth/projectPermissions',()=>({getProjectPermissionContext:async()=>({exists:true,canAccessProject:true,canManageProject:state.manage,projectRow:{visual_settings:{}}})}))
vi.mock('@/lib/automaticRetouch',()=>({enqueueManual:state.enqueue,pendingPhotoIds:async()=>new Set(),photoQueueStatus:state.status,cancelPhotoJobs:state.cancel}))
vi.mock('@/lib/aiRetouch',()=>({checkRetouchServiceHealth:async()=>({online:state.online}),extractProjectAiRetouchConfig:()=>({}),revertPhotoAiRetouch:vi.fn()}))
vi.mock('@/lib/projectReadCache',()=>({invalidateProjectReadCaches:()=>{}}))
vi.mock('@/lib/supabase/server',()=>({supabase:{}}))
import {GET,POST} from '../../app/api/projects/[id]/ai-retouch/route'
const context={params:Promise.resolve({id:'album'})}
const post=async(body:unknown)=>{const res=await POST(new Request('http://local',{method:'POST',body:JSON.stringify(body)}),context);if(!res)throw Error('Missing response');return res}
beforeEach(()=>{state.online=false;state.manage=true;vi.clearAllMocks();vi.stubEnv('SNAPFLARE_RETOUCH_DISABLED','0')})
it('refuses manual retouch and culling when Mac is offline even through API',async()=>{
 for(const action of ['retouch_photos','cull_and_retouch']){
  const res=await post({action,photoIds:['one']})
  expect(res.status).toBe(503);expect((await res.json()).code).toBe('AI_WORKER_OFFLINE')
 }
 expect(state.enqueue).not.toHaveBeenCalled()
 state.online=true
 expect((await post({action:'retouch_photos',photoIds:['one']})).status).toBe(202)
 expect(state.enqueue).toHaveBeenCalledOnce()
})
it('shows actual queue details and allows cancelling waiting work even offline',async()=>{
 const res=await GET(new Request('http://local?progress=1&queue=1'),context)
 expect((await res.json()).jobs).toEqual([{photoId:'one',running:false},{photoId:'two',running:true}])
 expect(state.status).toHaveBeenCalledWith('album',true)
 expect((await post({action:'cancel_pending',photoIds:[]})).status).toBe(400)
 expect((await post({action:'clear_pending',photoIds:['one']})).status).toBe(400)
 expect(state.cancel).not.toHaveBeenCalled()
 expect((await post({action:'cancel_pending',photoIds:['one']})).status).toBe(200)
 expect(state.cancel).toHaveBeenLastCalledWith('album',['one'])
 expect((await post({action:'clear_pending'})).status).toBe(200)
 expect(state.cancel).toHaveBeenLastCalledWith('album',null)
 state.manage=false
 expect((await post({action:'clear_pending'})).status).toBe(403)
 expect(state.cancel).toHaveBeenCalledTimes(2)
})
