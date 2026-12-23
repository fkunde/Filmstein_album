import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeRenderProgress} from '../src/lib/photoProcessingEta.ts';
import {combineProcessingProgress,observeWatermarkProgress,watermarkEtaMinutes,type WatermarkCounts} from '../src/lib/unifiedProcessingEta.ts';
const p=(id:string, processingState?:string, displayFileId?:string)=>({id,projectId:'a',processingState,displayFileId});
const counts=(patch:Partial<WatermarkCounts>={}):WatermarkCounts=>({generation:'g1',enabled:true,total:10,completed:0,waiting:0,queued:10,processing:0,failed:0,...patch});
test('waiting-source duplicate overlap and still-transferring source are not double-counted',()=>{
 const normal=observeRenderProgress(undefined,'a',[p('1','uploaded'),p('2','processing'),p('3','uploading'),p('4','uploaded','old-display'),p('f','failed')],0);
 const wm=observeWatermarkProgress(undefined,counts({waiting:3,queued:4,processing:1,failed:2}),0);
 const result=combineProcessingProgress(normal,wm,0,false,true);
 assert.equal(result.remaining,8); // 3 normal + 3 waiting + 5 watermark ready - 3 overlap
 assert.equal(result.failed,true);assert.equal(result.minutes,undefined);
});
test('measures real generation completion deltas and never fabricates initial or stalled ETA',()=>{
 const a=observeWatermarkProgress(undefined,counts({completed:5,queued:5}),0);
 assert.equal(watermarkEtaMinutes(a,0),undefined);
 const b=observeWatermarkProgress(a,counts({total:20,completed:7,queued:13}),10_000);
 assert.deepEqual(b.samples,[{at:10000,completed:2}]);assert.equal(watermarkEtaMinutes(b,10000),2);
 assert.equal(watermarkEtaMinutes(b,70000),undefined);
 assert.equal(watermarkEtaMinutes(observeWatermarkProgress(b,counts({generation:'g2',total:100,completed:70,queued:30}),20000),20000),undefined);
 assert.equal(watermarkEtaMinutes(observeWatermarkProgress(b,counts({completed:2,queued:8}),20000),20000),undefined);
 assert.equal(watermarkEtaMinutes(observeWatermarkProgress(b,counts({enabled:false,queued:0}),20000),20000),undefined);
});
test('mixed ETA waits for measured progress from both outstanding queues',()=>{
 const a=observeRenderProgress(undefined,'a',[p('1','uploaded'),p('2','processing'),p('3','uploaded')],0);
 const b=observeRenderProgress(a,'a',[p('1'),p('2'),p('3','processing')],10_000);
 const wa=observeWatermarkProgress(undefined,counts(),0);
 assert.equal(combineProcessingProgress(b,wa,10_000,false,true).minutes,undefined);
 const wb=observeWatermarkProgress(wa,counts({completed:2,queued:8}),10_000);
 assert.equal(combineProcessingProgress(b,wb,10_000,false,true).minutes,1);
 assert.equal(combineProcessingProgress(b,wb,10_000,true,true).minutes,undefined);
 assert.equal(combineProcessingProgress(b,undefined,10_000,false,false).minutes,undefined);
 assert.equal(combineProcessingProgress(b,undefined,10_000,false,true).minutes,1);
});

test('explicit album projection preserves legacy compatibility and rejects mismatched scope', async()=>{
 const {albumWatermarkCounts}=await import('../src/lib/unifiedProcessingEta.ts');
 const full=counts({queued:1,total:1});const album=counts({queued:0,total:0});
 assert.deepEqual(albumWatermarkCounts(full),full);
 assert.deepEqual(albumWatermarkCounts({...full,album}),album);
 assert.equal(albumWatermarkCounts({...full,album:{...album,generation:'g2'}}),undefined);
 assert.equal(albumWatermarkCounts({...full,album:{...album,queued:-1}}),undefined);
});
