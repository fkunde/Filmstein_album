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
}) {
  const mode = params.mode ?? 'preview'
  const normalizedSource = sharp(params.sourceBuffer, params.sourceDimensions ? {limitInputPixels:48_000_000} : {}).rotate()
  const baseMeta = params.sourceDimensions ?? await normalizedSource.metadata()
  const width = baseMeta.width || 1600
  const height = baseMeta.height || 1200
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

  // Keep the existing two-stage PNG/ensureAlpha pipeline exactly: cached
  // overlays must not change alpha/color or persisted watermark appearance.
  const prepare = async () => {
    const resizedLogo = await sharp(params.logoBuffer)
      .resize({ width: layout.width, withoutEnlargement: true })
      .png()
      .toBuffer()
    return sharp(resizedLogo).ensureAlpha(layout.opacity).png().toBuffer()
  }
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
}) {
  const pipeline=await buildWatermarkedClientPreviewStream(params)
  return Buffer.from(await pipeline.toBuffer())
}
