import {expect,it,vi} from 'vitest'
const calls=vi.hoisted(()=>vi.fn(async()=>null))
vi.mock('@/lib/aiWorkerTransport',()=>({identity:()=> 'identity'}))
vi.mock('@/lib/automaticRetouch',()=>({claimWorkerBatch:calls}))
vi.mock('@/lib/retouchWorkerStore',()=>({extractWorkerKeyFromRequest:()=> 'fixture',verifyWorkerKey:async()=>true}))
import {POST} from '../../app/api/retouch-worker/claim/route'
it('limits even chunked metadata before claiming and accepts ordinary worker requests',async()=>{
 const oversized=new Request('http://local',{method:'POST',body:JSON.stringify({workerName:'x'.repeat(17000)})})
 expect((await POST(oversized)).status).toBe(413);expect(calls).not.toHaveBeenCalled()
 const image=new Request('http://local',{method:'POST',body:JSON.stringify({image_base64:'AAAA'})})
 expect((await POST(image)).status).toBe(400);expect(calls).not.toHaveBeenCalled()
 const good=new Request('http://local',{method:'POST',headers:{'x-snapflare-protocol':'r2-v2'},body:JSON.stringify({workerName:'fixture',engineVersion:'1'})})
 expect((await POST(good)).status).toBe(200);expect(calls).toHaveBeenCalledWith('fixture','1','identity')
})
