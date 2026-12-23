import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {runDirectUpload} from '../src/lib/directUploadTransport.ts'
const reply=(status:number,data:Record<string,unknown>,ok=true)=>({ok,status,body:{success:ok,data}})
test('lost PUT response checks same session and skips second PUT after object confirmation',async()=>{
 let init=0,put=0,complete=0
 const result=await runDirectUpload({init:async()=>reply(200,++init===1?{sessionId:'same',status:'initiated',uploadUrl:'url'}:{sessionId:'same',status:'initiated',needsComplete:true}),put:async()=>{put++;throw Error('response lost')},complete:async id=>{assert.equal(id,'same');complete++;return reply(200,{status:'uploaded'})},sleep:async()=>{}})
 assert.equal(result,'queued');assert.equal(put,1);assert.equal(init,2);assert.equal(complete,1)
})
test('complete is retried finitely, same session and no repeated PUT',async()=>{
 let puts=0,attempt=0
 const result=await runDirectUpload({init:async()=>reply(200,{sessionId:'same',status:'initiated',uploadUrl:'url'}),put:async()=>{puts++},complete:async id=>{assert.equal(id,'same');if(++attempt<3)throw Error('timeout');return reply(200,{status:'processing'})},sleep:async()=>{}})
 assert.equal(result,'queued');assert.equal(puts,1);assert.equal(attempt,3)
})
test('success response without persisted ACK fails',async()=>{
 await assert.rejects(runDirectUpload({init:async()=>reply(200,{sessionId:'same',status:'initiated',needsComplete:true}),put:async()=>{throw Error('unexpected')},complete:async()=>reply(200,{status:'initiated'}),sleep:async()=>{}}))
})
test('a concurrent unconfirmed exact transfer may become a confirmed duplicate on bounded replay',async()=>{
 let tries=0
 const result=await runDirectUpload({init:async()=>({ok:false,status:409,body:{code:++tries===1?'EXACT_UPLOAD_PENDING':'EXACT_DUPLICATE'}}),put:async()=>{throw Error('unexpected PUT')},complete:async()=>{throw Error('unexpected complete')},sleep:async()=>{}})
 assert.equal(result,'duplicate');assert.equal(tries,2)
})
test('unconfirmed pending upload stays a recoverable conflict after finitely many checks',async()=>{
 let tries=0
 await assert.rejects(runDirectUpload({init:async()=>{tries++;return {ok:false,status:409,body:{code:'EXACT_UPLOAD_PENDING',error:'wait for confirmation'}}},put:async()=>{throw Error('unexpected PUT')},complete:async()=>{throw Error('unexpected complete')},sleep:async()=>{}}),/wait for confirmation/)
 assert.equal(tries,3)
})
