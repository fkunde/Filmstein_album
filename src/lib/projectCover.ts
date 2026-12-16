import sharp from 'sharp'

export const COVER_TARGET_WIDTH = 500
export const COVER_TARGET_HEIGHT = 500
export const COVER_INPUT_MAX_BYTES = 25 * 1024 * 1024
export const COVER_OUTPUT_MAX_BYTES = 1024 * 1024

/**
 * Normalizes any uploaded cover image or existing album photo into the standard
 * 500x500 square JPEG cover asset (EXIF-rotated, saliency/attention cropped,
 * guaranteed <= 1 MB).
 */
export async function buildCompressedCoverBuffer(input: Buffer): Promise<{
  buffer: Buffer
  width: number
  height: number
  mimeType: 'image/jpeg'
}> {
  let quality = 86
  let buffer = await sharp(input)
    .rotate()
    .resize(COVER_TARGET_WIDTH, COVER_TARGET_HEIGHT, {
      fit: 'cover',
      position: 'attention',
    })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer()

  while (buffer.length > COVER_OUTPUT_MAX_BYTES && quality > 50) {
    quality -= 8
    buffer = await sharp(input)
      .rotate()
      .resize(COVER_TARGET_WIDTH, COVER_TARGET_HEIGHT, {
        fit: 'cover',
        position: 'attention',
      })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer()
  }

  return {
    buffer,
    width: COVER_TARGET_WIDTH,
    height: COVER_TARGET_HEIGHT,
    mimeType: 'image/jpeg',
  }
}
