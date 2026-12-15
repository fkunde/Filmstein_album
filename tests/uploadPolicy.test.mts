import {test} from 'node:test'
import assert from 'node:assert/strict'
import { publishNewUpload, assignUploadMode } from '../src/lib/uploadPolicy.ts'

const fresh = {upload_source:'admin',upload_category:'publish-new',target_photo_id:'a',matched_photo_id:null,classification:'new_original',upload_decision:null}
test('only explicitly requested new photos publish after processing',()=>{
  assert.equal(publishNewUpload(fresh,'a'),true)
  for(const patch of [{upload_category:null},{matched_photo_id:'a'},{upload_source:'customer_qr'},{classification:'retouch_upload'},{upload_decision:'overwrite'},{target_photo_id:'b'}]){
    assert.equal(publishNewUpload({...fresh,...patch},'a'),false)
  }
})
test('same name requires an explicit choice and a version needs one identified original',()=>{
  const file={classification:'duplicate_original',checksumSha256:'test'}
  assert.equal(assignUploadMode(file),'review')
  assert.equal(assignUploadMode({...file,nameDecision:'separate'}),'new')
  assert.equal(assignUploadMode({...file,nameDecision:'version'}),'review')
  assert.equal(assignUploadMode({...file,nameDecision:'version',matchedPhotoId:'a'}),'version')
})
test('unverified files stay out of both queues',()=>{
  assert.equal(assignUploadMode({classification:'new_original'}),'review')
  assert.equal(assignUploadMode({classification:'invalid_retouch_reference',checksumSha256:'test'}),'review')
})

import {planUploads} from '../src/lib/uploadPolicy.ts'
const photo={id:"a",fileName:"IMG.jpg",status:"Pending",checksumSha256:"hash",classification:"new_original"}
const conflict={...photo,id:"b",classification:"duplicate_original",reason:"matched existing original filename",matchedPhotoId:"existing"}
test("identical content with the same or different names is skipped across local folders",()=>{
  const items=[{...photo,path:"a"},{...photo,path:"b",id:"b"},{...photo,id:"c",fileName:"renamed.jpg"}]
  const plan=planUploads(items,"new")
  assert.equal(plan.ready.length,1)
  assert.deepEqual([...plan.duplicates],["b","c"])
})
test("exact project matches never become versions even with a name decision",()=>{
  const item={...conflict,reason:"exact checksum duplicate",uploadDecision:"skip",nameDecision:"version" as const}
  for(const mode of ["new","version"] as const){
    const plan=planUploads([item],mode)
    assert.equal(plan.ready.length,0)
    assert.equal(plan.duplicates.size,1)
  }
})
test("same batch name collision needs a decision, then a separate photo can upload",()=>{
  const second={...photo,id:"b",checksumSha256:"different"}
  assert.equal(planUploads([photo,second],"new").unresolved,1)
  assert.equal(planUploads([photo,{...second,nameDecision:"separate"}],"new").ready.length,2)
  assert.equal(planUploads([photo,{...second,nameDecision:"skip"}],"new").skipped.size,1)
  assert.equal(planUploads([second],"new").ready.length,1)
})
test("only uniquely matched versions join a mixed batch",()=>{
  const original={...photo,fileName:"other.jpg",checksumSha256:"other"}
  const version={...conflict,nameDecision:"version" as const}
  assert.equal(planUploads([original,version],"new").ready.length,2)
  assert.equal(planUploads([{...version,matchedPhotoId:null}],"new").unresolved,1)
  assert.equal(planUploads([{...conflict,nameDecision:"skip"}],"new").ready.length,0)
})
