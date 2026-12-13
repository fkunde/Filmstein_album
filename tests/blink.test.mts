import {test} from 'node:test'
import assert from 'node:assert/strict'
import {displayKey,validResult} from '../src/lib/blink.ts'

const key='album/GP-1/display/portrait.jpg'
const job={file_id:'a',lease:'b',project_id:'album',photo_id:'GP-1',bucket_name:'photos',object_key:key}
test('only sign the display path belonging to this project, photo and bucket',()=>{
  const base='https://cdn.example.org'
  for(const path of [key,'/'+key,base+'/'+key])
    assert.equal(displayKey({...job,object_key:path},'photos',[base]),key)
  for(const path of ['other/'+key,'https://other.invalid/'+key,'album/GP-2/display/a.jpg',key+'/../b',key+'%2f',key+'?x','album/GP-1/original/a.jpg'])
    assert.equal(displayKey({...job,object_key:path},'photos',[base]),null)
  assert.equal(displayKey(job,'other',[]),null)
})
test('only review states accept normalized rectangles, never images or landmarks',()=>{
  const valid=[[.1,.2,.3,.4]]
  assert.equal(validResult('closed',valid),true)
  assert.equal(validResult('none',[]),true)
  for(const value of [valid,[],null,'data:image/jpeg;base64,xxxx',[[0,0,1,1.1]],[[.8,0,.4,.4]],[[0,0,NaN,0]]]){
    if(value!==valid)assert.equal(validResult('review',value),false)
    if(!Array.isArray(value)||value.length)assert.equal(validResult('clear',value),false)
    assert.equal(validResult('running',value),false)
  }
})

import {readBatch} from '../src/lib/blink.ts'
test('batch limit, deduplication and image-free payload',()=>{
  const entry={file:'11111111-2222-4333-8444-555555555555',lease:'88888888-2222-4333-8444-555555555555',source:'local',state:'clear',boxes:[]}
  assert.deepEqual(readBatch([{...entry,photo:'not sent'}]),[entry])
  assert.equal(readBatch([entry,entry]),null)
  assert.equal(readBatch([]),null)
  const batch=Array.from({length:21},(_,n)=>({...entry,file:n.toString().padStart(8,'0')+entry.file.slice(8)}))
  assert.equal(readBatch(batch.slice(0,20))?.length,20)
  assert.equal(readBatch(batch),null)
  assert.equal(readBatch([{...entry,source:'invalid'}]),null)
})
