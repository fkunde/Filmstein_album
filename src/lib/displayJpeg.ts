import {reuseMatchingJpeg,type DisplayPreset} from './jpegReuse.ts'
import sharp from 'sharp'

/** Explicit heuristics; historical encoder qualities were not recorded. */
export function selectDisplayQuality(preset: DisplayPreset,sourceBytes:number,width:number,height:number):number {
  const edge=Math.max(width,height),maxEdge=preset==='original'?edge:Number(preset)
  const scale=Math.min(1,maxEdge/edge)
  const sourceDensity=sourceBytes/Math.max(1,width*height)
  const targetDensity=sourceBytes/Math.max(1,width*height*scale*scale)
  return preset==='original'?84:targetDensity>1.5?78:sourceDensity<0.25?82:80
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
  return first.length <= 1024 * 1024 ? first : encode(Math.max(50, quality - 12))
}
