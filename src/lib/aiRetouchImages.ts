import sharp from 'sharp'
import {encodeDisplayJpeg} from './displayJpeg.ts'

type Size = { width: number; height: number }

export async function buildRetouchImages(original: Buffer, source: Size, preset: unknown) {
  const meta = await sharp(original).metadata()
  // Camera dimensions can precede EXIF rotation. Compare both edges regardless of orientation.
  if (meta.format !== 'jpeg' ||
      Math.max(meta.width, meta.height) !== Math.max(source.width, source.height) ||
      Math.min(meta.width, meta.height) !== Math.min(source.width, source.height)) {
    throw new Error('Expected a full-resolution retouched JPEG. Check the original and update the retouch worker.')
  }
  // Explicit historic worker lease size remains valid; all newly issued leases are HD.
  const displayPreset = preset === 'original' || preset === '6000' || preset === '1600' ? preset : '4000'
  const display = await encodeDisplayJpeg(original,displayPreset)

  let quality = 82
  let thumb: Buffer
  do {
    thumb = await sharp(display)
      .resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer()
    quality -= 8
  } while (thumb.length > 100 * 1024 && quality >= 40)
  return { original, display, thumb, displayPreset }
}
