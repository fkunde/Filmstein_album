import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {tmpdir} from 'node:os'
import {mkdtemp,readFile,rm,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import sharp from 'sharp'
import {reuseMatchingJpeg} from '../src/lib/jpegReuse.ts'
import {encodeDisplayJpeg} from '../src/lib/displayJpeg.ts'
import {withMediaScratch,type ScratchBudget} from '../src/lib/mediaScratch.ts'
import {renderScratchDisplay} from '../src/lib/mediaScratchRender.ts'

test('matching noisy JPEG over 1 MiB: zero display encodes; strip comments at chunk boundary, EXIF and trailer',async()=>{
 const raw=randomBytes(1600*1000*3)
 const input=await sharp(raw,{raw:{width:1600,height:1000,channels:3}})
   .withExif({IFD0:{Artist:'private-data'}}).jpeg({quality:96}).toBuffer()
 const comment=Buffer.alloc(65529,65)
 comment.write('private-data')
 const source=Buffer.concat([input.subarray(0,2),Buffer.from([255,254,255,251]),comment,input.subarray(2),Buffer.from('private-data')])
 const dir=await realpath(await mkdtemp(join(tmpdir(),'sf-reuse-')))
 const budget:ScratchBudget={reserve:async()=>true,release:async()=>true,list:async()=>[]}
 try{
  await withMediaScratch(join(dir,'scratch'),budget,randomUUID(),source.length,source.length,async ws=>{
    const file=await ws.writeSource((async function*(){yield source})())
    const image=await renderScratchDisplay(file,source.length,'1600',ws)
    assert.equal(image.encodes,0)
    assert.ok(image.bytes>1024*1024)
    const result=await readFile(image.path)
    assert.equal(result.includes('private-data'),false)
    assert.deepEqual(await sharp(result).raw().toBuffer(),await sharp(input).raw().toBuffer())
    assert.deepEqual(await readFile(file),source)
    assert.deepEqual(await encodeDisplayJpeg(source,'1600'),result)
  })
 }finally{await rm(dir,{recursive:true})}
})
test('reject ICC, wrong edge, original preset, ambiguous APP14 and invalid/truncated scan',async()=>{
 const image=()=>sharp({create:{width:1600,height:600,channels:3,background:'red'}})
 const icc=await image().withIccProfile('srgb').jpeg().toBuffer()
 assert.equal(await reuseMatchingJpeg(icc,await sharp(icc).metadata(),'1600'),null)
 const clean=await image().jpeg().toBuffer(),meta=await sharp(clean).metadata()
 for(const preset of ['6000','original'] as const)assert.equal(await reuseMatchingJpeg(clean,meta,preset),null)
 assert.notEqual(await reuseMatchingJpeg(clean,meta,'4000'),null)
 for(const input of [clean.subarray(0,-2),Buffer.concat([clean.subarray(0,2),Buffer.from([255,238,0,2]),clean.subarray(2)])])
    assert.equal(await reuseMatchingJpeg(input,meta,'1600'),null)
})
