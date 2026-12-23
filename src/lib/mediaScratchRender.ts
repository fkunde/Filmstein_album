import {reuseMatchingJpeg,type DisplayPreset} from './jpegReuse.ts'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {stat} from 'node:fs/promises'
import sharp from 'sharp'
import type {ScratchWorkspace} from './mediaScratch.ts'
import {displayByteTarget, displayRetryQuality, selectDisplayQuality} from './displayJpeg.ts'
import {buildWatermarkedClientPreviewStream,buildLargeWatermarkStream,type WatermarkSettings} from './clientPreviewAsset.ts'
import type {WatermarkOverlayReuse} from './watermarkOverlayCache.ts'

const MAX_INPUT_PIXELS=48_000_000
export type RenderedScratchImage={path:string;bytes:number;width:number;height:number;checksumSha256:string;encodes:number}
async function describe(file:string,encodes:number):Promise<RenderedScratchImage>{
 const info=await stat(file),meta=await sharp(file,{limitInputPixels:MAX_INPUT_PIXELS}).metadata(),hash=createHash('sha256')
 for await(const chunk of createReadStream(file))hash.update(chunk as Buffer)
 if(!meta.width||!meta.height)throw new Error('Rendered image dimensions unavailable')
 return {path:file,bytes:info.size,width:meta.width,height:meta.height,checksumSha256:hash.digest('hex'),encodes}
}
async function metadata(source:string){
 const meta=await sharp(source,{limitInputPixels:MAX_INPUT_PIXELS}).metadata()
 if(!meta.width||!meta.height||meta.width*meta.height>MAX_INPUT_PIXELS)throw new Error('Image exceeds worker pixel limit')
 return meta as sharp.Metadata & {width:number;height:number}
}
/** Streams outputs into the already-reserved workspace; no full output Buffer. */
export async function renderScratchDisplay(source:string,sourceBytes:number,preset:DisplayPreset,ws:ScratchWorkspace,signal?:AbortSignal):Promise<RenderedScratchImage>{
 const meta=await metadata(source),q=selectDisplayQuality(preset,sourceBytes,meta.width,meta.height),edge=preset==='original'?Math.max(meta.width,meta.height):Number(preset)
 // HD reuses only within both thresholds; legacy presets retain their bound policy.
 const reused=sourceBytes<=120*1024*1024?await reuseMatchingJpeg(source,meta,preset,signal):null
 if(reused)return describe(await ws.writeOutput(reused,signal),0)
 const encode=(quality:number)=>{
  let stream=sharp(source,{limitInputPixels:MAX_INPUT_PIXELS}).rotate()
  if(preset!=='original')stream=stream.resize({width:edge,height:edge,fit:'inside',withoutEnlargement:true})
  return stream.jpeg({quality,mozjpeg:true})
 }
 let file=await ws.writeOutput(encode(q),signal),encodes=1
 const size=(await stat(file)).size
 const target=displayByteTarget(preset)
 if(size>target){file=await ws.writeOutput(encode(displayRetryQuality(q,size,target)),signal);encodes++}
 return describe(file,encodes)
}
export async function renderScratchThumb(source:string,ws:ScratchWorkspace,signal?:AbortSignal):Promise<RenderedScratchImage>{
 await metadata(source)
 const encode=(quality:number)=>sharp(source,{limitInputPixels:MAX_INPUT_PIXELS}).rotate().resize({width:400,height:400,fit:'inside',withoutEnlargement:true}).jpeg({quality,mozjpeg:false})
 let file=await ws.writeOutput(encode(76),signal),encodes=1
 const size=(await stat(file)).size
 if(size>100*1024){file=await ws.writeOutput(encode(52),signal);encodes++}
 return describe(file,encodes)
}

/** A missing/invalid logo is an error; never substitute an unwatermarked file. */
export async function renderScratchWatermark(displayPath:string,logo:Buffer,watermark:WatermarkSettings,ws:ScratchWorkspace,signal?:AbortSignal,reuse?:{logoAspectRatio:number;overlayReuse:WatermarkOverlayReuse},mode:'preview'|'download'='preview'):Promise<RenderedScratchImage>{
 if(!watermark.enabled || !logo.length || logo.length>5*1024*1024)throw new Error('Enabled watermark and bounded logo required')
 const meta=await metadata(displayPath)
 const sourceDimensions=meta.autoOrient??meta
 const stream=mode==='download'
  ?await buildLargeWatermarkStream({sourceBuffer:displayPath,logoBuffer:logo,watermark,logoAspectRatio:reuse?.logoAspectRatio??1,overlayReuse:reuse?.overlayReuse})
  :await buildWatermarkedClientPreviewStream({sourceBuffer:displayPath,logoBuffer:logo,watermark,mode,sourceDimensions,...reuse})
 const file=await ws.writeOutput(stream,signal)
 return describe(file,1)
}
