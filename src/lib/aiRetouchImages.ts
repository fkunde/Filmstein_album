import sharp from 'sharp'

type Size = { width: number; height: number }

export async function buildRetouchImages(original: Buffer, source: Size, preset: unknown) {
  const meta = await sharp(original).metadata()
  // Camera dimensions can precede EXIF rotation. Compare both edges regardless of orientation.
  if (meta.format !== 'jpeg' ||
      Math.max(meta.width, meta.height) !== Math.max(source.width, source.height) ||
      Math.min(meta.width, meta.height) !== Math.min(source.width, source.height)) {
    throw new Error('Expected a full-resolution retouched JPEG. Check the original and update the retouch worker.')
  }
  const displayPreset = preset === 'original' || preset === '6000' ? preset : '4000'
  const edge = Number(displayPreset)
  const display = displayPreset === 'original' || Math.max(meta.width, meta.height) <= edge
    ? original
    : await sharp(original)
      .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer()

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
