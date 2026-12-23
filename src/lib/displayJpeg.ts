import {reuseMatchingJpeg,type DisplayPreset} from './jpegReuse.ts'
import sharp from 'sharp'
import {HD_MAX_BYTES,HD_PRESET} from './displayPolicy.ts'

/** Explicit heuristics; historical encoder qualities were not recorded. */
export function selectDisplayQuality(preset: DisplayPreset,sourceBytes:number,width:number,height:number):number {
  const edge=Math.max(width,height),maxEdge=preset==='original'?edge:Number(preset)
  const scale=Math.min(1,maxEdge/edge)
  const sourceDensity=sourceBytes/Math.max(1,width*height)
  const targetDensity=sourceBytes/Math.max(1,width*height*scale*scale)
  // HD is not a 1MiB preview. Preserve more detail while aiming below 5MiB.
  if(preset===HD_PRESET) return targetDensity>1.5?84:targetDensity>0.6?88:92
  return preset==='original'?84:targetDensity>1.5?78:sourceDensity<0.25?82:80
}

export function displayByteTarget(preset:DisplayPreset) {
  return preset===HD_PRESET?HD_MAX_BYTES:1024*1024
}
export function displayRetryQuality(quality:number,encodedBytes:number,target:number) {
  // At most one extra encode; retain dimensions even for unusually complex images.
  if(target!==HD_MAX_BYTES) return Math.max(50,quality-12)
  // Aggressive, adaptive retry avoids many iterative encodes on high-entropy
  // images. Quality floor keeps a useful image rather than failing the upload.
  return Math.max(20,Math.min(quality-12,Math.floor(quality*Math.pow(target/encodedBytes,1.1))))
}

/** Best-effort size target; preserve dimensions, at most two full encodes. */
export async function encodeDisplayJpeg(buffer: Buffer, preset: DisplayPreset) {
  const metadata = await sharp(buffer).metadata()
  const width = metadata.width ?? 0, height = metadata.height ?? 0
  if (!width || !height) throw new Error('Image dimensions unavailable')
  const reused=await reuseMatchingJpeg(buffer,metadata,preset)
  if(reused){
    const parts:Buffer[]=[]
    for await(const part of reused)parts.push(part)
    return Buffer.concat(parts)
  }
  const edge = Math.max(width, height)
  const maxEdge = preset === 'original' ? edge : Number(preset)
  const quality = selectDisplayQuality(preset, buffer.length, width, height)
  const encode = (q: number) => {
    let pipeline = sharp(buffer).rotate()
    if (preset !== 'original') pipeline = pipeline.resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
    return pipeline.jpeg({ quality: q, mozjpeg: true }).toBuffer()
  }
  const first = await encode(quality)
  const target=displayByteTarget(preset)
  return first.length <= target ? first : encode(displayRetryQuality(quality,first.length,target))
}
