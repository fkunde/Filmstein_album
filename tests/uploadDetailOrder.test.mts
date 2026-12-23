import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sortUploadDetails} from '../src/lib/uploadDetailOrder.ts'
test('live transfers never disappear behind a page of completed files',()=>{
 const files=[...Array.from({length:300},(_,i)=>({id:i,status:'Uploaded',uploadStartedAt:i})),{id:300,status:'Uploading',uploadStartedAt:300},{id:301,status:'Uploading',uploadStartedAt:301},{id:302,status:'Pending',uploadStartedAt:0}]
 const sorted=sortUploadDetails(files)
 assert.deepEqual(sorted.slice(0,5).map(f=>f.id),[301,300,302,299,298])
 assert.equal(files[0].id,0)
})
