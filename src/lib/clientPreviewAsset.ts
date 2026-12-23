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
    .jpeg({ quality: mode === 'download' ? 92 : 84, mozjpeg: true })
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
