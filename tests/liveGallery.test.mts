import {test} from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import {liveChanges,canPublish} from '../src/lib/liveGallery.ts'
import {cameraDate} from '../src/lib/cameraDate.ts'

test('live counts are based on newly visible IDs, independent of order',()=>{
  assert.deepEqual(liveChanges(['a','b'],['b','c','c']),{added:['c'],removed:['a']})
  assert.deepEqual(liveChanges(['a','b'],['b','a']),{added:[],removed:[]})
})
test('auto publishing is opt-in and legacy paused projects stay manual',()=>{
  assert.equal(canPublish({live_state:'paused',auto_publish:true}),false)
  assert.equal(canPublish({live_state:'off',auto_publish:true}),true)
  assert.equal(canPublish({auto_publish:true}),true)
  assert.equal(canPublish({}),false)
})
test('camera capture date survives EXIF import, missing metadata falls back',async()=>{
  const image=sharp({create:{width:8,height:8,channels:3,background:'black'}})
  const jpg=await image.jpeg().withExif({IFD2:{DateTimeOriginal:'2026:12:13 08:15:07'}}).toBuffer()
  assert.equal(cameraDate(jpg),'2026-12-13T08:15:07')
  assert.equal(cameraDate(Buffer.from('no exif')),undefined)
})
