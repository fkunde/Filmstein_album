/** Synthetic local benchmark only. No DB/R2/network access. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import sharp from 'sharp'
import { buildWatermarkedClientPreviewStream } from '../../src/lib/clientPreviewAsset.ts'
import { WatermarkOverlayCache } from '../../src/lib/watermarkOverlayCache.ts'

sharp.concurrency(1)
sharp.cache(false)
const D=await mkdtemp(join(tmpdir(),'snapflare-watermark-bench-'))
try {
 const width=1920,height=1080,source=join(D,'display.jpg')
 // Deterministic non-uniform RGB source, varied gradients and texture.
 const display=Buffer.alloc(width*height*3)
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const k=(y*width+x)*3,n=((x*137+y*59)^(x*y))&31
  display[k]=(x/8+y/6+n)&255;display[k+1]=(y/7+n)&255;display[k+2]=(x/5+n)&255
 }
 await sharp(display,{raw:{width,height,channels:3}}).jpeg({quality:90}).toFile(source)
 const lw=1300,lh=800,rawLogo=Buffer.alloc(lw*lh*4)
 for(let y=0;y<lh;y++)for(let x=0;x<lw;x++){
  const k=(y*lw+x)*4
  rawLogo[k]=(x*13+y*7)&255;rawLogo[k+1]=(x+y*11)&255;rawLogo[k+2]=(x*5+y*3)&255
  rawLogo[k+3]=(x+y)&255
 }
 const logoBuffer=await sharp(rawLogo,{raw:{width:lw,height:lh,channels:4}}).png().toBuffer()
 const watermark={enabled:true,scale:1.6,opacity:0.65,position:'bottom-right'}
 const identity={projectId:'synthetic',revision:'g1|fixture|digest'}
 const logoMeta=await sharp(logoBuffer).metadata()
 const cache=new WatermarkOverlayCache()
 async function run(reuse:boolean,count:number){
  const start=performance.now(),cpu=process.cpuUsage()
  let checksum=''
  for(let i=0;i<count;i++){
   // Both paths retain the scratch worker's mandatory validation read.
   const meta=await sharp(source,{limitInputPixels:48_000_000}).metadata()
   const stream=await buildWatermarkedClientPreviewStream({sourceBuffer:source,logoBuffer,watermark,
    ...(reuse?{sourceDimensions:{width:meta.width!,height:meta.height!},logoAspectRatio:logoMeta.width!/logoMeta.height!,overlayReuse:{cache,identity}}:{})})
   const result=await stream.toBuffer()
   checksum=createHash('sha256').update(result).digest('hex')
  }
  const elapsed=performance.now()-start,usage=process.cpuUsage(cpu)
  return {count,wallMs:Math.round(elapsed),cpuMs:Math.round((usage.user+usage.system)/1000),checksum}
 }
 await run(false,1);await run(true,1)
 const baseline=await run(false,12),cached=await run(true,12)
 if(baseline.checksum!==cached.checksum)throw Error('output changed')
 console.log(JSON.stringify({fixture:{source:[width,height],logo:[lw,lh],logoBytes:logoBuffer.length},baseline,cached,cache:cache.stats(),wallImprovementPercent:Math.round(100*(1-cached.wallMs/baseline.wallMs)),cpuImprovementPercent:Math.round(100*(1-cached.cpuMs/baseline.cpuMs))}))
}finally{await rm(D,{recursive:true,force:true})}
