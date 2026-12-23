// Synthetic 45MP noisy portrait; no real media, credentials or network.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {createWriteStream} from 'node:fs'
import {pipeline} from 'node:stream/promises'
import sharp from 'sharp'
import {buildLargeWatermarkStream} from '../../src/lib/clientPreviewAsset.ts'
sharp.cache(false);sharp.concurrency(1)
const [mode,dir]=process.argv.slice(2)
if(!dir||!['prepare','render'].includes(mode))throw Error('Usage: prepare|render TEMP_DIR')
const source=join(dir,'synthetic-45mp-portrait.jpg')
const width=8192,height=5464
if(mode==='prepare'){
 const data=Buffer.allocUnsafe(width*height*3)
 let seed=32819
 for(let i=0;i<data.length;i+=3){
  seed=(Math.imul(seed,1664525)+1013904223)|0
  const noise=seed>>>24
  data[i]=((i/3%width)>>5)+noise/3
  data[i+1]=((i/3/width)>>4)+noise/4
  data[i+2]=noise/3+64
 }
 await sharp(data,{raw:{width,height,channels:3}})
  .withMetadata({orientation:6,exif:{IFD0:{Artist:'private-fixture-marker'}}})
  .jpeg({quality:90,progressive:false,optimiseCoding:false}).toFile(source)
 console.log('Prepared synthetic source')
}else{
 // Representative worker module/encoded overlay/raw-logo cache overhead;
 // these instances have fixture configuration and make no network calls.
 const {S3Client}=await import('@aws-sdk/client-s3')
 const {Client}=await import('pg')
 const store=new S3Client({region:'auto',endpoint:'https://fixture.invalid',credentials:{accessKeyId:'fixture',secretAccessKey:'fixture'}})
 const db=new Client({host:'fixture.invalid'})
 const overhead=Buffer.alloc(32*1024*1024,0x55)
 const logoBuffer=await sharp({create:{width:1600,height:800,channels:4,background:{r:255,g:255,b:255,alpha:1}}}).png().toBuffer()
 const output=join(dir,'watermarked-large.jpg')
 const start=performance.now()
 const image=await buildLargeWatermarkStream({sourceBuffer:source,logoBuffer,logoAspectRatio:2,watermark:{opacity:.3,scale:1,position:'top-left'}})
 await pipeline(image,createWriteStream(output,{flags:'wx',mode:0o600}))
 const meta=await sharp(output).metadata()
 assert.equal(meta.width,width);assert.equal(meta.height,height);assert.equal(meta.orientation,6)
 assert.equal(meta.autoOrient.width,height);assert.equal(meta.autoOrient.height,width)
 assert.ok(!meta.isProgressive)
 assert.ok(!meta.exif?.includes(Buffer.from('private-fixture-marker')))
 assert.equal(overhead[overhead.length-1],0x55)
 store.destroy()
 // db was never connected; no end() needed.
 assert.equal(db.host,'fixture.invalid')
 console.log('PASS 45MP exact orientation and dimensions, baseline JPEG, no original EXIF, worker modules+32MiB ballast',{elapsedMs:Math.round(performance.now()-start),rssMiB:Math.round(process.memoryUsage().rss/1048576)})
}
