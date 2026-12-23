import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {captureOrderFromExif,UNKNOWN_CAPTURE,type CaptureOrder} from '../src/lib/captureOrdering.ts'
import {PhotoJobQueue} from '../src/lib/photoJobQueue.ts'
const base={projectId:'p',folderId:'f',cull:true,retouch:true}
const at=(i:number,clock:'absolute'|'wall'='wall'):CaptureOrder=>({clock,timestamp:1000+i*.1})
const item=(i:number,captureOrder?:CaptureOrder)=>({...base,photoId:'p'+String(i).padStart(3,'0'),originalId:'o'+i,displayId:'d'+i,captureOrder})
async function queue(t:any){const dir=await mkdtemp(join(tmpdir(),'sf-capture-'));t.after(()=>rm(dir,{recursive:true,force:true}));return {dir,q:new PhotoJobQueue(dir)}}
test('EXIF wall time, fraction, explicit offset and absence are distinct',()=>{
 const wall=captureOrderFromExif({capture:{time:'2026-12-23T12:10:01',fraction:'123456'}})
 assert.equal(wall.clock,'wall');assert.ok(Math.abs((wall.timestamp??0)-(Date.UTC(2026,11,23,12,10,1)/1000+.123456))<1e-6)
 const z=captureOrderFromExif({capture:{time:'2026-12-23T12:10:01',fraction:'123456',offset:'+01:00'}})
 assert.equal(z.clock,'absolute');assert.ok(Math.abs((z.timestamp??0)-(wall.timestamp??0)+3600)<1e-6)
 assert.equal(captureOrderFromExif({captured_at:'2026-12-23T11:10:01.123456Z'}).timestamp,z.timestamp)
 for(const x of [{created_at:'2026-12-23T12:10:01'}, {}, {captured_at:'garbage'}, {captured_at:'2026-02-31T12:00:00'}, {capture:{time:'2026-12-23T12:10:01',offset:'+25:00'}}])
   assert.deepEqual(captureOrderFromExif(x),UNKNOWN_CAPTURE)
})
test('chronological page cut occurs before selecting fourteen from out-of-order arrivals',async t=>{
 const {q}=await queue(t);const now=Date.now()-20000
 for(let i=39;i>=0;i--)await q.add(item(i,at(i)),now+(39-i)*100)
 const first=q.batch(Date.now())
 assert.deepEqual(first.map(j=>j.photoId),Array.from({length:14},(_,i)=>item(i).photoId))
 assert.equal(q.hasFollowingFrames(first),true)
 await q.acknowledgeBatch(first,{done:new Set(first.map(j=>j.photoId))})
 const second=q.batch(Date.now())
 assert.deepEqual(second.map(j=>j.photoId),Array.from({length:14},(_,i)=>item(i+14).photoId))
})
test('clock domains do not mix, unknown batches only with explicit worker capability',async t=>{
 const {q}=await queue(t);const now=Date.now()-20000
 for(const x of [item(0,UNKNOWN_CAPTURE),item(1,UNKNOWN_CAPTURE),item(2,at(2,'absolute')),item(3,at(3,'wall'))])
   await q.add(x,now)
 const legacy=q.batch(Date.now());assert.equal(legacy.length,1);assert.equal(legacy[0].captureOrder?.clock,'unknown')
 const modern=q.batch(Date.now(),undefined,12,false,true)
 assert.equal(modern.length,2);assert.ok(modern.every(x=>x.captureOrder?.clock==='unknown'))
 assert.equal(q.hasFollowingFrames(modern),false)
 await q.acknowledgeBatch(modern,{done:new Set(modern.map(j=>j.photoId))})
 assert.equal(q.batch(Date.now()).length,1)
})
test('deferred continuation only if next capture can satisfy time gap',async t=>{
 const {q}=await queue(t);const now=Date.now()-20000
 for(let i=0;i<14;i++)await q.add(item(i,at(i)),now)
 await q.add(item(99,at(99)),now)
 assert.equal(q.hasFollowingFrames(q.batch(Date.now())),false)
})
test('legacy queue capture metadata hydrate persists; earlier failure cannot leapfrog capture page',async t=>{
 const {dir,q}=await queue(t);const now=Date.now()-20000
 await q.add(item(1),now);await q.add(item(0),now+10)
 await q.hydrateCaptureOrders(new Map([['o0',at(0)],['o1',at(1)]]))
 const restarted=new PhotoJobQueue(dir);await restarted.load()
 const first=restarted.batch(Date.now());assert.deepEqual(first.map(x=>x.photoId),['p000','p001'])
 await restarted.acknowledgeBatch([first[0]],{done:new Set()})
 assert.equal(restarted.batch(Date.now()).length,0)
 assert.deepEqual(restarted.batch(Date.now()+61000).map(x=>x.photoId),['p000','p001'])
})
