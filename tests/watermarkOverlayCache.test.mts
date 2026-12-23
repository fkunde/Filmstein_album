import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { WatermarkOverlayCache } from '../src/lib/watermarkOverlayCache.ts'
import { buildWatermarkedClientPreviewStream, prepareWatermarkOverlay } from '../src/lib/clientPreviewAsset.ts'

const v1={projectId:'project',revision:'generation1|signature1|sha256a'}
const v2={projectId:'project',revision:'generation2|signature2|sha256b'}

test('width, opacity, project, generation/signature and digest isolate exact prepared overlays',async()=>{
 const cache=new WatermarkOverlayCache(10,100)
 let builds=0
 const prepare=async()=>Buffer.from([++builds])
 const get=(identity=v1,width=100,opacity=1)=>cache.getOrPrepare(identity,width,opacity,prepare)
 assert.deepEqual(await get(),await get())
 await get(v1,80);await get(v1,100,0.5)
 await get({projectId:'other',revision:v1.revision})
 assert.equal(builds,4)
 assert.deepEqual(cache.stats(),{entries:4,bytes:4,pending:0})
 const fresh=await get(v2)
 assert.equal(builds,5)
 assert.deepEqual(await get(v2),fresh)
 // Old generation released immediately; unrelated project retained.
 assert.deepEqual(cache.stats(),{entries:2,bytes:2,pending:0})
 await get({projectId:'project',revision:'generation2|signature2|sha256NEW'})
 assert.equal(builds,6)
 assert.deepEqual(cache.stats(),{entries:2,bytes:2,pending:0})
})

test('byte and entry bounds, oversized/failed overlays, TTL and concurrent dedup',async()=>{
 const cache=new WatermarkOverlayCache(2,8,2_000)
 let builds=0
 const make=()=>{builds++;return Promise.resolve(Buffer.alloc(4))}
 const results=await Promise.all(Array.from({length:6},()=>cache.getOrPrepare(v1,100,1,make)))
 assert.equal(builds,1);assert.ok(results.every(b=>b===results[0]))
 await cache.getOrPrepare(v1,101,1,make)
 await cache.getOrPrepare(v1,102,1,make)
 assert.deepEqual(cache.stats(),{entries:2,bytes:8,pending:0})
 await cache.getOrPrepare(v1,100,1,make)
 assert.equal(builds,4)
 await cache.getOrPrepare(v1,200,1,async()=>Buffer.alloc(10))
 assert.deepEqual(cache.stats(),{entries:2,bytes:8,pending:0})
 await assert.rejects(cache.getOrPrepare(v1,201,1,async()=>{throw Error('invalid logo')}),/invalid logo/)
 assert.equal(cache.stats().pending,0)
 await cache.getOrPrepare(v1,201,1,make)
 assert.equal(cache.stats().bytes,8)
 const instant=new WatermarkOverlayCache(2,8,0)
 await instant.getOrPrepare(v1,100,1,make)
 assert.equal(instant.stats().entries,0)
})

test('older generation finishing late cannot reinsert obsolete prepared pixels',async()=>{
 const cache=new WatermarkOverlayCache(4,32)
 let finish!:(buf:Buffer)=>void
 const old=cache.getOrPrepare(v1,100,1,()=>new Promise(resolve=>{finish=resolve}))
 await Promise.resolve()
 const latest=await cache.getOrPrepare(v2,100,1,async()=>Buffer.from('new'))
 finish(Buffer.from('old'));assert.equal((await old).toString(),'old')
 assert.deepEqual(cache.stats(),{entries:1,bytes:3,pending:0})
 assert.equal(await cache.getOrPrepare(v2,100,1,async()=>{throw Error('must cache')}),latest)
})

test('cached JPEG output is byte-identical to uncached rendering across RGB/alpha/SVG logos and per-photo position',async()=>{
 const opaque=await sharp({create:{width:720,height:200,channels:3,background:{r:230,g:60,b:30}}}).png().toBuffer()
 const transparent=await sharp({create:{width:720,height:200,channels:4,background:{r:70,g:30,b:230,alpha:0.6}}}).png().toBuffer()
 const svg=Buffer.from('<svg width="720" height="200" xmlns="http://www.w3.org/2000/svg"><rect x="20" y="0" width="600" height="200" fill="#33cc88" fill-opacity="0.7"/></svg>')
 const sources=await Promise.all([[720,480],[480,720]].map(async([width,height])=>({
   width,height,buffer:await sharp({create:{width,height,channels:3,background:{r:70,g:100,b:130}}}).jpeg().toBuffer()
 })))
 const cache=new WatermarkOverlayCache()
 for(const [index,logoBuffer] of [opaque,transparent,svg].entries()){
   const identity={projectId:'fixture',revision:'generation-'+index}
   const meta=await sharp(logoBuffer).metadata()
   for(const [x,source] of sources.entries()){
     const watermark={enabled:true,scale:1.3,opacity:0.45,position:x?'top-left':'bottom-right'}
     const original=await (await buildWatermarkedClientPreviewStream({sourceBuffer:source.buffer,logoBuffer,watermark})).toBuffer()
     const cached=await (await buildWatermarkedClientPreviewStream({sourceBuffer:source.buffer,logoBuffer,watermark,
       sourceDimensions:{width:source.width,height:source.height},logoAspectRatio:meta.width!/meta.height!,
       overlayReuse:{cache,identity}})).toBuffer()
     assert.deepEqual(cached,original)
     // Ensure a watermark actually exists; never substitute unwatermarked source.
     const unmarked=await sharp(source.buffer).rotate().jpeg({quality:84,mozjpeg:true}).toBuffer()
     assert.notDeepEqual(cached,unmarked)
   }
   assert.equal(cache.stats().entries,1,'same short edge and opacity reuse same prepared overlay')
 }
})

test('RGBA alpha is multiplied by opacity, preserving holes, edges, and RGB',async()=>{
 const pixels=Buffer.from([220,80,30,255,220,80,30,128,220,80,30,0])
 const png=await sharp(pixels,{raw:{width:3,height:1,channels:4}}).png().toBuffer()
 for(const opacity of [0,0.3,1]){
  const fixed=await prepareWatermarkOverlay(png,3,opacity)
  const {data,info}=await sharp(fixed).raw().toBuffer({resolveWithObject:true})
  assert.equal(info.channels,4)
  assert.deepEqual([data[3],data[7],data[11]],[255,128,0].map(x=>Math.round(x*opacity)))
  assert.deepEqual(data.subarray(0,3),pixels.subarray(0,3))
 }
 const rgb=await sharp({create:{width:3,height:1,channels:3,background:{r:255,g:0,b:0}}}).png().toBuffer()
 assert.equal((await sharp(await prepareWatermarkOverlay(rgb,3,0.3)).raw().toBuffer())[3],77)
 const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red" fill-opacity="0.5"/></svg>')
 const svgOpacity=(await sharp(await prepareWatermarkOverlay(svg,10,0.3)).raw().toBuffer())[3]
 assert.ok(svgOpacity>=37&&svgOpacity<=39)
})

test('inline preview and large download composite use same opacity on an actual JPEG',async()=>{
 const logo=await sharp({create:{width:400,height:200,channels:4,background:{r:255,g:255,b:255,alpha:1}}}).png().toBuffer()
 const source=await sharp({create:{width:400,height:300,channels:3,background:{r:0,g:0,b:0}}}).jpeg().toBuffer()
 const watermark={enabled:true,scale:1,opacity:0.3,position:'top-left'}
 for(const mode of ['preview','download'] as const){
  const rendered=await (await buildWatermarkedClientPreviewStream({sourceBuffer:source,logoBuffer:logo,watermark,mode})).toBuffer()
  const rgb=await sharp(rendered).extract({left:35,top:25,width:1,height:1}).raw().toBuffer()
  // Black source + white logo * 0.30 ~= 76.5, not opaque white.
  for(const sample of rgb) assert.ok(sample>=72&&sample<=82,`unexpected ${mode} channel ${sample}`)
 }
})

test('large baseline EXIF orientation 1–8 places visible logo correctly without preserving source EXIF',async()=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path')
 const {buildLargeWatermarkStream}=await import('../src/lib/clientPreviewAsset.ts')
 const root=await mkdtemp(join(tmpdir(),'sf-orientation-'))
 try{
  // asymmetrical white/red logo detects rotation or mirror mistakes
  const pixels=Buffer.alloc(80*40*4)
  for(let y=0;y<40;y++)for(let x=0;x<80;x++){
   const i=(y*80+x)*4;pixels[i]=255;pixels[i+1]=pixels[i+2]=x<40?255:0;pixels[i+3]=255
  }
  const logoBuffer=await sharp(pixels,{raw:{width:80,height:40,channels:4}}).png().toBuffer()
  for(let orientation=1;orientation<=8;orientation++){
   const file=join(root,orientation+'.jpg')
   await sharp({create:{width:320,height:240,channels:3,background:'#000'}}).withMetadata({orientation,exif:{IFD0:{Artist:'private-fixture-marker'}}}).jpeg().toFile(file)
   const chunks:Buffer[]=[]
   for await(const chunk of await buildLargeWatermarkStream({sourceBuffer:file,logoBuffer,logoAspectRatio:2,watermark:{opacity:.3,scale:1,position:'top-left'}}))chunks.push(Buffer.from(chunk))
   const output=Buffer.concat(chunks),meta=await sharp(output).metadata()
   assert.equal(meta.orientation??1,orientation)
   assert.equal(meta.width,320);assert.equal(meta.height,240)
   assert.ok(!meta.exif?.includes(Buffer.from('private-fixture-marker')))
   // Sharp's displayed auto-orientation matches browser display convention.
   const {data,info}=await sharp(output).rotate().raw().toBuffer({resolveWithObject:true})
   const pixel=(x:number,y:number)=>[...data.subarray((y*info.width+x)*3,(y*info.width+x)*3+3)]
   const [r1,g1,b1]=pixel(20,21),[r2,g2,b2]=pixel(42,21)
   assert.ok([r1,g1,b1].every(v=>v>=65&&v<=86),`white left orientation ${orientation}: ${pixel(20,21)}`)
   assert.ok(r2>=65&&r2<=86&&g2<=12&&b2<=12,`red right orientation ${orientation}: ${pixel(42,21)}`)
  }
 }finally{await rm(root,{recursive:true})}
})
