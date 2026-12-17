import sharp from 'sharp'

export const COVER_TARGET_WIDTH = 500
export const COVER_TARGET_HEIGHT = 500
export const COVER_INPUT_MAX_BYTES = 25 * 1024 * 1024
export const COVER_OUTPUT_MAX_BYTES = 1024 * 1024

export const BANNER_TARGET_WIDTH = 1500
export const BANNER_TARGET_HEIGHT = 844
export const BANNER_MAX_WIDTH = 1800
export const BANNER_MAX_HEIGHT = 1200
export const BANNER_OUTPUT_MAX_BYTES = 2.8 * 1024 * 1024

export const SPLASH_TARGET_WIDTH = 1500
export const SPLASH_TARGET_HEIGHT = 2668
export const SPLASH_MAX_WIDTH = 1600
export const SPLASH_MAX_HEIGHT = 2668
export const SPLASH_OUTPUT_MAX_BYTES = 4.5 * 1024 * 1024

export type AlbumPickableAssetType = 'cover' | 'banner' | 'splash_poster'

export interface NormalizedCropRect {
  /** Normalized left offset in [0, 1) relative to oriented image width */
  x: number
  /** Normalized top offset in [0, 1) relative to oriented image height */
  y: number
  /** Normalized width in (0, 1] relative to oriented image width */
  width: number
  /** Normalized height in (0, 1] relative to oriented image height */
  height: number
}

export function parseCropRect(raw: unknown): NormalizedCropRect | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const x = Number(record.x)
  const y = Number(record.y)
  const width = Number(record.width)
  const height = Number(record.height)
  if (![x, y, width, height].every(Number.isFinite)) return null
  if (width <= 0 || height <= 0) return null

  const clampedW = Math.min(1, Math.max(0.02, width))
  const clampedH = Math.min(1, Math.max(0.02, height))
  const clampedX = Math.min(1 - clampedW, Math.max(0, x))
  const clampedY = Math.min(1 - clampedH, Math.max(0, y))

  return {
    x: clampedX,
    y: clampedY,
    width: clampedW,
    height: clampedH,
  }
}

export function computeExtractRegion(
  srcWidth: number,
  srcHeight: number,
  crop: NormalizedCropRect,
): { left: number; top: number; width: number; height: number } {
  const safeW = Math.max(1, Math.round(srcWidth))
  const safeH = Math.max(1, Math.round(srcHeight))
  const width = Math.max(1, Math.min(safeW, Math.round(crop.width * safeW)))
  const height = Math.max(1, Math.min(safeH, Math.round(crop.height * safeH)))
  const left = Math.max(0, Math.min(safeW - width, Math.round(crop.x * safeW)))
  const top = Math.max(0, Math.min(safeH - height, Math.round(crop.y * safeH)))
  return { left, top, width, height }
}

async function extractAndResizeToTarget(params: {
  input: Buffer
  crop: NormalizedCropRect
  targetWidth: number
  targetHeight: number
  maxBytes: number
  initialQuality: number
  minQuality: number
}): Promise<{ buffer: Buffer; width: number; height: number; mimeType: 'image/jpeg' }> {
  // Materialize EXIF-oriented pixels first so extract coordinates match browser orientation.
  const oriented = await sharp(params.input)
    .rotate()
    .toBuffer({ resolveWithObject: true })

  const region = computeExtractRegion(oriented.info.width, oriented.info.height, params.crop)

  let quality = params.initialQuality
  let buffer = await sharp(oriented.data)
    .extract(region)
    .resize(params.targetWidth, params.targetHeight, {
      fit: 'cover',
      position: 'centre',
    })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer()

  while (buffer.length > params.maxBytes && quality > params.minQuality) {
    quality -= 8
    buffer = await sharp(oriented.data)
      .extract(region)
      .resize(params.targetWidth, params.targetHeight, {
        fit: 'cover',
        position: 'centre',
      })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer()
  }

  return {
    buffer,
    width: params.targetWidth,
    height: params.targetHeight,
    mimeType: 'image/jpeg',
  }
}

/**
 * Normalizes any uploaded cover image or existing album photo into the standard
 * 500x500 square JPEG cover asset (EXIF-rotated, optional user crop or saliency
 * cropped, guaranteed <= 1 MB).
 */
export async function buildCompressedCoverBuffer(
  input: Buffer,
  crop?: NormalizedCropRect | null,
): Promise<{
  buffer: Buffer
  width: number
  height: number
  mimeType: 'image/jpeg'
}> {
  if (crop) {
    return extractAndResizeToTarget({
      input,
      crop,
      targetWidth: COVER_TARGET_WIDTH,
      targetHeight: COVER_TARGET_HEIGHT,
      maxBytes: COVER_OUTPUT_MAX_BYTES,
      initialQuality: 86,
      minQuality: 50,
    })
  }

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

/**
 * Normalizes an album photo or uploaded image for a project branding asset
 * (`cover`, `banner`, or `splash_poster`). When a user crop rectangle is
 * provided, extracts that exact region and outputs the target asset ratio;
 * otherwise preserves natural aspect ratio for banner/splash and 500x500 for cover.
 */
export async function buildAlbumAssetBuffer(
  input: Buffer,
  assetType: AlbumPickableAssetType,
  crop?: NormalizedCropRect | null,
): Promise<{
  buffer: Buffer
  width: number
  height: number
  mimeType: 'image/jpeg'
}> {
  if (assetType === 'cover') {
    return buildCompressedCoverBuffer(input, crop)
  }

  if (crop) {
    return extractAndResizeToTarget({
      input,
      crop,
      targetWidth: assetType === 'banner' ? BANNER_TARGET_WIDTH : SPLASH_TARGET_WIDTH,
      targetHeight: assetType === 'banner' ? BANNER_TARGET_HEIGHT : SPLASH_TARGET_HEIGHT,
      maxBytes: assetType === 'banner' ? BANNER_OUTPUT_MAX_BYTES : SPLASH_OUTPUT_MAX_BYTES,
      initialQuality: 88,
      minQuality: 56,
    })
  }

  const maxWidth = assetType === 'banner' ? BANNER_MAX_WIDTH : SPLASH_MAX_WIDTH
  const maxHeight = assetType === 'banner' ? BANNER_MAX_HEIGHT : SPLASH_MAX_HEIGHT
  const maxBytes = assetType === 'banner' ? BANNER_OUTPUT_MAX_BYTES : SPLASH_OUTPUT_MAX_BYTES

  let quality = 88
  let result = await sharp(input)
    .rotate()
    .resize(maxWidth, maxHeight, {
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer({ resolveWithObject: true })

  while (result.data.length > maxBytes && quality > 56) {
    quality -= 8
    result = await sharp(input)
      .rotate()
      .resize(maxWidth, maxHeight, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer({ resolveWithObject: true })
  }

  return {
    buffer: result.data,
    width: result.info.width,
    height: result.info.height,
    mimeType: 'image/jpeg',
  }
}
