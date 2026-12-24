import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mobilePhotoRenditions} from '../src/lib/mobilePhotoRenditions.ts'
import {readFileSync} from 'node:fs'
const f=(branch:string,v:number,bytes:number,width:number,metadata:Record<string,unknown>={})=>({
  id:branch+v,photo_id:'p',branch_type:branch,version_no:v,object_key:`p/${v}/${branch}.jpg`,
  width,height:Math.round(width*2/3),file_size_bytes:bytes,processing_meta:metadata
})
const b=(v:number,files:ReturnType<typeof f>[])=>({versionNo:v,files,
  byBranch:Object.fromEntries(files.map(row=>[row.branch_type,row]))})
test('real original/AI/manual version sizes stay independent; equal edge large due to bytes',()=>{
  const orig=b(1,[f('original',1,9_000_000,4000),f('display',1,2_000_000,4000),f('thumb',1,60000,400)])
  const ai={derived_from:'ai_retouch'}
  const edit=b(2,[f('original',2,2_000_000,4000,ai),f('display',2,2_000_000,4000,ai),f('thumb',2,60000,400,ai)])
  const manual=b(3,[f('original',3,6_000_000,6000),f('display',3,1_000_000,4000)])
  const r=mobilePhotoRenditions([orig,edit,manual])
  assert.equal(r.original?.displayUrl.endsWith('/1/display.jpg'),true)
  assert.equal(r.original?.largeUrl?.endsWith('/1/original.jpg'),true)
  assert.equal(r.ai?.versionNo,2);assert.equal(r.ai?.hasLargeImage,false)
  assert.equal(r.manual?.largeUrl?.endsWith('/3/original.jpg'),true)
  assert.equal(r.current?.versionNo,3);assert.equal(r.preferred,'manual')
})
test('never substitute RAW, prior source, binned source, or mixed AI original as photographic large',()=>{
  const edit=b(2,[f('original',2,10_000_000,6000),f('display',2,1_000_000,4000,{derived_from:'ai_retouch'})])
  const raw=b(1,[f('raw',1,45_000_000,6000),f('display',1,1_000_000,4000)])
  const retired=b(1,[f('original',1,10_000_000,6000,{bin_id:'retired'}),f('display',1,1_000_000,4000)])
  assert.equal(mobilePhotoRenditions([raw,edit]).ai?.hasLargeImage,false)
  assert.equal(mobilePhotoRenditions([raw]).original?.largeUrl,undefined)
  assert.equal(mobilePhotoRenditions([retired]).original?.largeUrl,undefined)
  // Actual worker metadata fields: same session ID or AI run ID required.
  const mixedSession=b(1,[f('original',1,10_000_000,6000,{session_id:'s1'}),f('display',1,1_000_000,4000,{session_id:'s2'})])
  assert.equal(mobilePhotoRenditions([mixedSession]).original?.largeUrl,undefined)
  const mixedRun=b(2,[f('original',2,10_000_000,6000,{derived_from:'ai_retouch',run_id:'r1'}),f('display',2,1_000_000,4000,{derived_from:'ai_retouch',run_id:'r2'})])
  assert.equal(mobilePhotoRenditions([mixedRun]).ai?.largeUrl,undefined)
  assert.deepEqual(mobilePhotoRenditions([b(1,[f('raw',1,45_000_000,6000)])]),{})
  const ambiguous=mobilePhotoRenditions([b(4,[f('display',4,1_000_000,4000)])])
  assert.equal(ambiguous.current?.versionNo,4);assert.equal(ambiguous.preferred,'current');assert.equal(ambiguous.original,undefined);assert.equal(ambiguous.manual,undefined)
})
test('route gates new metadata behind management authorization, absent from published responses',()=>{
  const route=readFileSync(new URL('../app/api/projects/[id]/route.ts',import.meta.url),'utf8')
  assert.match(route,/const mobileRenditions = !publishedOnly && url\.searchParams\.get\("mobileRenditions"\) === "1"/)
  assert.ok(route.indexOf('if (!permission.canAccessProject)')<route.indexOf('retouchRenditions:mobilePhotoRenditions'))
  assert.match(route,/return publishedOnly\?mapped:\{\.\.\.mapped,capture:[\s\S]*?mobileRenditions\?\{retouchRenditions:mobilePhotoRenditions/)
})
