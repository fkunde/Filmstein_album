import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {analyzeUploadBatch} from '../src/lib/analyzeUploadBatch.ts'
test('100 items preserve order, limit concurrency and isolate per-item errors',async()=>{
 let active=0,peak=0
 const result=await analyzeUploadBatch(Array.from({length:100},(_,i)=>i),async i=>{
  active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,1));active--
  if(i===17)throw new Error('private error');return i*2
 })
 assert.ok(peak<=3);assert.equal(result.length,100);assert.deepEqual(result[17],{ok:false,error:'Analysis unavailable'})
 for(let i=0;i<100;i++)if(i!==17)assert.deepEqual(result[i],{ok:true,value:i*2})
})
