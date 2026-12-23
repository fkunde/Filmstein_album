import sharp from 'sharp'
import type { WatermarkOverlayReuse } from './watermarkOverlayCache.ts'
import { clampWatermarkOpacity, clampWatermarkScale, getWatermarkLayout } from './clientWatermark.ts'

export const BRANCH_TYPE_CLIENT_PREVIEW = 'client_preview'

export type WatermarkSettings = {
  enabled?: boolean
  position?: string
  offset_x?: number
  offset_y?: number
  scale?: number
  opacity?: number
}

export function getClientPreviewKey(params: {
  projectId: string
  photoId: string
  versionedBaseName: string
}) {
  return `${params.projectId}/${params.photoId}/client-preview/${params.versionedBaseName}.jpg`
}

export function getClientPreviewFileName(versionedBaseName: string) {
  return `${versionedBaseName}.jpg`
}

/** Resize once, then apply opacity to every existing alpha sample. ensureAlpha(x)
 * only ADDS an alpha channel if it was absent; it does not attenuate PNG/SVG
 * alpha. Multiplication preserves transparent holes and antialiased edges. */
export async function prepareWatermarkOverlay(logoBuffer: Buffer, width: number, opacity: number) {
  const { data, info } = await sharp(logoBuffer, { limitInputPixels: 8_000_000 })
    .resize({ width, withoutEnlargement: true })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  if (info.channels !== 4) throw new Error('Invalid RGBA watermark')
  const alpha = clampWatermarkOpacity(opacity)
  if (alpha !== 1) {
    for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i] * alpha)
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer()
}

export async function buildWatermarkedClientPreviewStream(params: {
  sourceBuffer: Buffer | string
  logoBuffer: Buffer
  logoAspectRatio?: number
  watermark: WatermarkSettings
  mode?: 'preview' | 'download'
  // Only for the scratch worker which has already read and validated this
  // immutable local source and logo. Never accept dimensions from a client.
  sourceDimensions?: { width: number; height: number }
  overlayReuse?: WatermarkOverlayReuse
  maxInputPixels?: number
}) {
  const mode = params.mode ?? 'preview'
  const normalizedSource = sharp(params.sourceBuffer, {limitInputPixels:params.maxInputPixels??48_000_000}).rotate()
  const meta = params.sourceDimensions ? undefined : await normalizedSource.metadata()
  const width = params.sourceDimensions?.width ?? meta?.autoOrient?.width ?? meta?.width ?? 1600
  const height = params.sourceDimensions?.height ?? meta?.autoOrient?.height ?? meta?.height ?? 1200
  const scale = clampWatermarkScale(Number(params.watermark.scale ?? 1))
  const opacity = clampWatermarkOpacity(Number(params.watermark.opacity ?? 1))
  const fallbackLogoMeta = params.logoAspectRatio && params.logoAspectRatio > 0
    ? null
    : await sharp(params.logoBuffer).metadata()
  const resolvedLogoAspectRatio = params.logoAspectRatio && params.logoAspectRatio > 0
    ? params.logoAspectRatio
    : (fallbackLogoMeta?.width || 1) / Math.max(1, fallbackLogoMeta?.height || 1)
  const layout = getWatermarkLayout({
    config: {
      enabled: true,
      position: String(params.watermark.position || 'bottom-right'),
      offsetX: Number(params.watermark.offset_x ?? 0),
      offsetY: Number(params.watermark.offset_y ?? 0),
      scale,
      opacity,
    },
    baseWidth: width,
    baseHeight: height,
    logoAspectRatio: resolvedLogoAspectRatio,
    mode: mode === 'download' ? 'download' : 'preview',
  })

  const prepare = () => prepareWatermarkOverlay(params.logoBuffer, layout.width, layout.opacity)
  const reuse = params.overlayReuse
  const logoWithOpacity = reuse
    ? await reuse.cache.getOrPrepare(reuse.identity, layout.width, layout.opacity, prepare)
    : await prepare()
  return normalizedSource
    .clone()
    .composite([
      { input: logoWithOpacity, left: layout.left, top: layout.top, blend: 'over' },
    ])
    // Full-size uses baseline JPEG, not progressive MozJPEG coefficient/
    // scan optimization. On 45MP that optimisation alone exhausted the
    // worker's memory budget. Keep quality 92 and exact dimensions, trade a
    // moderately larger temporary file for single-pass baseline encoding.
    .jpeg(mode==='download' ? {quality:92,mozjpeg:false,progressive:false,optimiseCoding:false} : {quality:84,mozjpeg:true})
}

export async function buildWatermarkedClientPreview(params: {
  sourceBuffer: Buffer
  logoBuffer: Buffer
  logoAspectRatio?: number
  watermark: WatermarkSettings
  mode?: 'preview' | 'download'
  maxInputPixels?: number
}) {
  const pipeline=await buildWatermarkedClientPreviewStream(params)
  return Buffer.from(await pipeline.toBuffer())
}

/** Inverse EXIF map for a visible overlay. Rotating a 45MP base image can
 * require a full decoded frame; transform only the small logo and keep the
 * source's native pixel order. The derivative retains only a minimal EXIF
 * orientation (never source camera/private EXIF). */
export function inverseOrientationPlacement(orientation:number, imageWidth:number,imageHeight:number,left:number,top:number,logoWidth:number,logoHeight:number) {
  switch(orientation){
    case 2:return {left:imageWidth-left-logoWidth,top,flip:'flop',rotate:0}
    case 3:return {left:imageWidth-left-logoWidth,top:imageHeight-top-logoHeight,flip:'none',rotate:180}
    case 4:return {left,top:imageHeight-top-logoHeight,flip:'flip',rotate:0}
    case 5:return {left:top,top:left,flip:'flip',rotate:90}
    case 6:return {left:top,top:imageHeight-left-logoWidth,flip:'none',rotate:270}
    case 7:return {left:imageWidth-top-logoHeight,top:imageHeight-left-logoWidth,flip:'flop',rotate:90}
    case 8:return {left:imageWidth-top-logoHeight,top:left,flip:'none',rotate:90}
    default:return {left,top,flip:'none',rotate:0}
  }
}
/** Minimal JPEG APP1/TIFF IFD0 carrying only EXIF Orientation. */
export async function* insertOrientationExif(jpeg:AsyncIterable<Uint8Array>,orientation:number){
  if(orientation===1){yield* jpeg;return}
  if(!Number.isInteger(orientation)||orientation<2||orientation>8)throw Error('Invalid EXIF orientation')
  // FF E1 (APP1), length 34, Exif\0\0, little-endian TIFF, IFD0 single
  // SHORT (0x0112 Orientation) entry, no next IFD and no other metadata.
  const app1=Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000000000000000000','hex')
  app1.writeUInt16LE(orientation,28)
  let soi=Buffer.alloc(0),started=false
  for await(const chunk of jpeg){
    if(started){yield chunk;continue}
    const data=Buffer.from(chunk.buffer,chunk.byteOffset,chunk.byteLength)
    const needed=2-soi.length
    soi=Buffer.concat([soi,data.subarray(0,needed)])
    if(soi.length<2)continue
    if(soi[0]!==0xff||soi[1]!==0xd8)throw Error('Invalid rendered JPEG')
    yield soi;yield app1
    if(data.length>needed)yield data.subarray(needed)
    started=true
  }
  if(!started)throw Error('Truncated rendered JPEG')
}
export async function buildLargeWatermarkStream(params:{
  sourceBuffer:string;logoBuffer:Buffer;logoAspectRatio:number;watermark:WatermarkSettings;overlayReuse?:WatermarkOverlayReuse
}){
  const source=sharp(params.sourceBuffer,{limitInputPixels:48_000_000,sequentialRead:true})
  const meta=await source.metadata()
  if(meta.format!=='jpeg'||!meta.width||!meta.height||meta.width*meta.height>48_000_000)throw Error('Unsupported large JPEG')
  // Progressive coefficients or uncommon four-channel sources require a
  // separate higher-memory service for a large image, never risk the shared
  // 256MiB worker. Keep the authentic original and offer HD/unwatermarked.
  if((meta.isProgressive||meta.space==='cmyk'||meta.channels!==3)&&meta.width*meta.height>16_000_000)throw Error('Large progressive or CMYK source exceeds worker memory policy')
  const orientation=meta.orientation??1
  const w=meta.autoOrient?.width??meta.width,h=meta.autoOrient?.height??meta.height
  const layout=getWatermarkLayout({
    config:{enabled:true,position:String(params.watermark.position||'bottom-right'),offsetX:Number(params.watermark.offset_x??0),offsetY:Number(params.watermark.offset_y??0),
      scale:clampWatermarkScale(Number(params.watermark.scale??1)),opacity:clampWatermarkOpacity(Number(params.watermark.opacity??1))},
    baseWidth:w,baseHeight:h,logoAspectRatio:params.logoAspectRatio,mode:'download'
  })
  const prepare=()=>prepareWatermarkOverlay(params.logoBuffer,layout.width,layout.opacity)
  let logo=params.overlayReuse
    ?await params.overlayReuse.cache.getOrPrepare(params.overlayReuse.identity,layout.width,layout.opacity,prepare)
    :await prepare()
  const md=await sharp(logo).metadata()
  if(!md.width||!md.height)throw Error('Invalid overlay dimensions')
  const placement=inverseOrientationPlacement(orientation,meta.width,meta.height,layout.left,layout.top,md.width,md.height)
  if(orientation!==1){
    const inverse=sharp(logo)
    if(placement.flip==='flip')inverse.flip()
    if(placement.flip==='flop')inverse.flop()
    if(placement.rotate)inverse.rotate(placement.rotate)
    logo=await inverse.png().toBuffer()
  }
  const jpeg=source.composite([{input:logo,left:placement.left,top:placement.top,blend:'over'}]).jpeg({quality:92,mozjpeg:false,progressive:false,optimiseCoding:false})
  return insertOrientationExif(jpeg,orientation)
}
