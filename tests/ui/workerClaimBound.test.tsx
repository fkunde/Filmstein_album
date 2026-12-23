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
 const result = await POST(good)
 expect(result.status).toBe(200);expect(calls).toHaveBeenCalledWith('fixture','1','identity',3,false)
 expect(await result.json()).toMatchObject({success:true,job:null,capabilities:{retouchBatchSizeMax:12,partialRetouchComplete:true}})
})

it('negotiates bounded integer batch size; malformed values never reach the queue',async()=>{
 calls.mockClear()
 const request=(retouchBatchSize:unknown)=>new Request('http://local',{method:'POST',
  headers:{'x-snapflare-protocol':'r2-v2'},
  body:JSON.stringify({workerName:'fixture',engineVersion:'1',retouchBatchSize})})
 for(const size of [0,13,-1,1.5,'12',null,[],{},true]){
  expect((await POST(request(size))).status).toBe(400)
 }
 expect(calls).not.toHaveBeenCalled()
 for(const size of [1,3,12]){
  const result=await POST(request(size))
  expect(result.status).toBe(200)
  expect(calls).toHaveBeenLastCalledWith('fixture','1','identity',size,false)
  expect(await result.json()).toMatchObject({capabilities:{retouchBatchSizeMax:12,partialRetouchComplete:true}})
 }
})

it('unknown capture batching capability is explicit, never inferred',async()=>{
 calls.mockClear()
 const request=(captureOrderingV1:unknown)=>new Request('http://local',{method:'POST',
  headers:{'x-snapflare-protocol':'r2-v2'},
  body:JSON.stringify({workerName:'fixture',engineVersion:'1',captureOrderingV1})})
 for(const size of [false,null,0,'true',[]])expect((await POST(request(size))).status).toBe(400)
 expect(calls).not.toHaveBeenCalled()
 const result=await POST(request(true))
 expect(result.status).toBe(200)
 expect(calls).toHaveBeenLastCalledWith('fixture','1','identity',3,true)
 expect(await result.json()).toMatchObject({capabilities:{captureOrderingV1:true}})
})
