import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm,realpath} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import sharp from 'sharp'
import {HD_MAX_BYTES, fitsHd, hasLargeImage,hasSelectedLargeImage} from '../src/lib/displayPolicy.ts'
import {encodeDisplayJpeg} from '../src/lib/displayJpeg.ts'
import {reuseMatchingJpeg} from '../src/lib/jpegReuse.ts'
import {renderScratchDisplay} from '../src/lib/mediaScratchRender.ts'
import {withMediaScratch, type ScratchBudget} from '../src/lib/mediaScratch.ts'

const image=(width:number,height:number)=>sharp({create:{width,height,channels:3,background:'#781122'}}).jpeg({quality:90}).toBuffer()
const dims=async(input:Buffer)=>{const m=await sharp(input).metadata();return [m.width,m.height]}

test('HD threshold is inclusive and larger resources only have one large option',()=>{
 assert.ok(fitsHd(4000,2000,HD_MAX_BYTES))
 assert.ok(fitsHd(1200,1800,1024))
 assert.equal(fitsHd(4001,2000,1),false)
 assert.equal(fitsHd(4000,2000,HD_MAX_BYTES+1),false)
 const full={width:4000,height:2000,bytes:HD_MAX_BYTES},display={width:4000,height:2000,bytes:1_000_000}
 assert.equal(hasLargeImage({full,display}),false)
 assert.equal(hasLargeImage({full:{...full,bytes:HD_MAX_BYTES+1},display}),true)
 assert.equal(hasLargeImage({full:{...full,width:6000},display}),true)
 assert.equal(hasLargeImage({full:{...full,width:4001},display:{...full,width:4001}}),false)
 // An explicitly downsized historic version still offers its truly larger source.
 assert.equal(hasLargeImage({full:{...full,width:2500},display:{...display,width:1600,height:1280}}),true)
 assert.equal(hasLargeImage({full:{},display}),false)
})
test('4000px exact and below reuse entropy; same-size oversized inputs are recompressed',async()=>{
 const input=await image(4000,500)
 // APP data/trailer is not transferred. Pad beyond the threshold synthetically
 // without expensive noisy fixtures; source byte threshold is pre-sanitization.
 const at=Buffer.concat([input,Buffer.alloc(HD_MAX_BYTES-input.length,123)])
 const over=Buffer.concat([at,Buffer.from([1])])
 const budget:ScratchBudget={reserve:async()=>true,release:async()=>true,list:async()=>[]}
 const dir=await realpath(await mkdtemp(join(tmpdir(),'sf-hd-')))
 try{
  for(const [data,n] of [[at,0],[over,1]] as const) await withMediaScratch(join(dir,'scratch'),budget,randomUUID(),data.length,128*1024*1024,async ws=>{
   const source=await ws.writeSource((async function*(){yield data})())
   const result=await renderScratchDisplay(source,data.length,'4000',ws)
   assert.equal(result.encodes,n)
   assert.deepEqual([result.width,result.height],[4000,500])
   assert.ok(result.bytes<=HD_MAX_BYTES)
   assert.deepEqual(await readFile(source),data)
   const output=await encodeDisplayJpeg(data,'4000')
   assert.deepEqual(await dims(output),[4000,500])
   assert.deepEqual(await readFile(result.path),output)
   if(n===0) assert.deepEqual(await sharp(output).raw().toBuffer(),await sharp(input).raw().toBuffer())
  })
  const small=await image(1200,800)
  assert.notEqual(await reuseMatchingJpeg(small,await sharp(small).metadata(),'4000'),null)
  const long=await image(6000,500)
  assert.equal(await reuseMatchingJpeg(long,await sharp(long).metadata(),'4000'),null)
  assert.deepEqual(await dims(await encodeDisplayJpeg(long,'4000')),[4000,333])
 }finally{await rm(dir,{recursive:true})}
})

test('bulk availability checks only selected authoritative large flags or known sizes',()=>{
 const photos=[{id:'large',hasLargeImage:true},{id:'small',hasLargeImage:false},{id:'unknown'},
  {id:'same-res-large',sizes:{full:{width:4000,height:2000,bytes:HD_MAX_BYTES+1},display:{width:4000,height:2000,bytes:1000}}}]
 assert.equal(hasSelectedLargeImage(photos,new Set(['small','unknown'])),false)
 assert.equal(hasSelectedLargeImage(photos,new Set(['small','large'])),true)
 assert.equal(hasSelectedLargeImage(photos,new Set(['small','same-res-large'])),true)
 assert.equal(hasSelectedLargeImage(photos,new Set()),false)
})
