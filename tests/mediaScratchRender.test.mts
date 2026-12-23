import {strict as assert} from 'node:assert'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtemp,readFile,realpath,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import sharp from 'sharp'
import {withMediaScratch,type ScratchBudget,type ScratchReservation} from '../src/lib/mediaScratch.ts'
import {renderScratchDisplay,renderScratchThumb,renderScratchWatermark} from '../src/lib/mediaScratchRender.ts'
class Budget implements ScratchBudget {rows:ScratchReservation[]=[];async reserve(r:ScratchReservation){this.rows.push(r);return true};async release(id:string,token:string){const i=this.rows.findIndex(x=>x.jobId===id&&x.token===token);if(i<0)return false;this.rows.splice(i,1);return true};async list(){return this.rows}}
const chunks=async function*(input:Buffer){for(let i=0;i<input.length;i+=65536)yield input.subarray(i,i+65536)}
test('real Sharp output streams into reserved files, rotates, hashes and cleans',async()=>{
 const parent=await realpath(await mkdtemp(path.join(tmpdir(),'snapflare-render-'))),root=path.join(parent,'scratch'),budget=new Budget()
 const input=await sharp({create:{width:1200,height:800,channels:3,background:'#3971a3'}}).jpeg().withMetadata({orientation:6}).toBuffer();const sourceHash=createHash('sha256').update(input).digest('hex')
 try {
  await withMediaScratch(root,budget,randomUUID(),input.length,2*1024*1024,async ws=>{
   const src=await ws.writeSource(chunks(input)),thumb=await renderScratchThumb(src,ws),display=await renderScratchDisplay(src,input.length,'4000',ws)
   assert.equal(thumb.width,267);assert.equal(thumb.height,400);assert.equal(display.width,800);assert.equal(display.height,1200)
   assert.ok(thumb.encodes<=2&&display.encodes<=2)
   assert.equal(createHash('sha256').update(await readFile(display.path)).digest('hex'),display.checksumSha256)
   assert.equal(createHash('sha256').update(await readFile(src)).digest('hex'),sourceHash)
  });assert.equal(budget.rows.length,0);assert.deepEqual(await readdir(root),['.snapflare-media-scratch-v1'])
 } finally {await rm(parent,{recursive:true})}
})
test('output budget failure cleans local files without touching source',async()=>{
 const parent=await realpath(await mkdtemp(path.join(tmpdir(),'snapflare-render-'))),root=path.join(parent,'scratch'),budget=new Budget()
 const input=await sharp({create:{width:800,height:600,channels:3,background:'#abcdef'}}).jpeg().toBuffer(),before=Buffer.from(input)
 try {await assert.rejects(withMediaScratch(root,budget,randomUUID(),input.length,20,async ws=>{const src=await ws.writeSource(chunks(input));await renderScratchDisplay(src,input.length,'4000',ws)}),/limit/);assert.equal(budget.rows.length,0);assert.deepEqual(input,before)}finally{await rm(parent,{recursive:true})}
})

test('watermark output is persisted separately and never falls back to unwatermarked source',async()=>{
 const parent=await realpath(await mkdtemp(path.join(tmpdir(),'snapflare-watermark-'))),root=path.join(parent,'scratch'),budget=new Budget()
 const input=await sharp({create:{width:800,height:600,channels:3,background:'#dddddd'}}).jpeg().toBuffer(),before=Buffer.from(input)
 const logo=await sharp({create:{width:120,height:50,channels:4,background:{r:200,g:0,b:0,alpha:1}}}).png().toBuffer()
 try {await withMediaScratch(root,budget,randomUUID(),input.length,2*1024*1024,async ws=>{
  const src=await ws.writeSource(chunks(input)),display=await renderScratchDisplay(src,input.length,'4000',ws)
  const marked=await renderScratchWatermark(display.path,logo,{enabled:true,opacity:1,scale:1,position:'bottom-right'},ws)
  assert.notEqual(marked.checksumSha256,display.checksumSha256);assert.notEqual(marked.path,display.path)
  assert.equal((await readFile(src)).equals(before),true)
  await assert.rejects(renderScratchWatermark(display.path,Buffer.alloc(0),{enabled:true},ws),/logo/)
 });assert.equal(budget.rows.length,0);assert.deepEqual(input,before)}finally{await rm(parent,{recursive:true})}
})
