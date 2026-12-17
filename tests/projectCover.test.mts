import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'

import {
  BANNER_MAX_HEIGHT,
  BANNER_MAX_WIDTH,
  BANNER_OUTPUT_MAX_BYTES,
  buildAlbumAssetBuffer,
  buildCompressedCoverBuffer,
  COVER_OUTPUT_MAX_BYTES,
  COVER_TARGET_HEIGHT,
  COVER_TARGET_WIDTH,
  SPLASH_MAX_HEIGHT,
  SPLASH_MAX_WIDTH,
  SPLASH_OUTPUT_MAX_BYTES,
} from '../src/lib/projectCover.ts'

test('buildCompressedCoverBuffer resizes landscape and portrait images to 500x500 JPEG under 1MB', async () => {
  const landscape = await sharp({
    create: { width: 2400, height: 1600, channels: 3, background: { r: 42, g: 118, b: 210 } },
  })
    .jpeg({ quality: 95 })
    .toBuffer()

  const outLandscape = await buildCompressedCoverBuffer(landscape)
  const metaLandscape = await sharp(outLandscape.buffer).metadata()
  assert.equal(outLandscape.width, COVER_TARGET_WIDTH)
  assert.equal(outLandscape.height, COVER_TARGET_HEIGHT)
  assert.equal(outLandscape.mimeType, 'image/jpeg')
  assert.equal(metaLandscape.width, 500)
  assert.equal(metaLandscape.height, 500)
  assert.equal(metaLandscape.format, 'jpeg')
  assert.ok(outLandscape.buffer.length <= COVER_OUTPUT_MAX_BYTES)

  const portrait = await sharp({
    create: { width: 1200, height: 2100, channels: 4, background: { r: 220, g: 160, b: 95, alpha: 1 } },
  })
    .png()
    .toBuffer()

  const outPortrait = await buildCompressedCoverBuffer(portrait)
  const metaPortrait = await sharp(outPortrait.buffer).metadata()
  assert.equal(metaPortrait.width, 500)
  assert.equal(metaPortrait.height, 500)
  assert.equal(metaPortrait.format, 'jpeg')
  assert.ok(outPortrait.buffer.length <= COVER_OUTPUT_MAX_BYTES)
})

test('buildAlbumAssetBuffer preserves aspect ratio for banner and splash_poster within bounds', async () => {
  const wide = await sharp({
    create: { width: 3000, height: 2000, channels: 3, background: { r: 30, g: 60, b: 90 } },
  })
    .jpeg({ quality: 92 })
    .toBuffer()

  const banner = await buildAlbumAssetBuffer(wide, 'banner')
  assert.equal(banner.mimeType, 'image/jpeg')
  assert.ok(banner.width <= BANNER_MAX_WIDTH)
  assert.ok(banner.height <= BANNER_MAX_HEIGHT)
  assert.equal(banner.width, 1800)
  assert.equal(banner.height, 1200)
  assert.ok(banner.buffer.length <= BANNER_OUTPUT_MAX_BYTES)

  const tall = await sharp({
    create: { width: 2000, height: 3200, channels: 3, background: { r: 90, g: 60, b: 30 } },
  })
    .jpeg({ quality: 92 })
    .toBuffer()

  const splash = await buildAlbumAssetBuffer(tall, 'splash_poster')
  assert.equal(splash.mimeType, 'image/jpeg')
  assert.ok(splash.width <= SPLASH_MAX_WIDTH)
  assert.ok(splash.height <= SPLASH_MAX_HEIGHT)
  assert.ok(splash.height > splash.width)
  assert.ok(splash.buffer.length <= SPLASH_OUTPUT_MAX_BYTES)
})

test('buildAlbumAssetBuffer honors user crop coordinates accurately for cover, banner, and splash_poster', async () => {
  // Build a 1000x1000 image: top half bright red, bottom half bright blue
  const topRed = await sharp({
    create: { width: 1000, height: 500, channels: 3, background: { r: 230, g: 30, b: 30 } },
  }).raw().toBuffer()
  const bottomBlue = await sharp({
    create: { width: 1000, height: 500, channels: 3, background: { r: 20, g: 60, b: 235 } },
  }).raw().toBuffer()
  const splitImg = await sharp(Buffer.concat([topRed, bottomBlue]), {
    raw: { width: 1000, height: 1000, channels: 3 },
  }).jpeg({ quality: 95 }).toBuffer()

  // Crop strictly inside bottom blue half for banner -> output must be 1500x844 and blue-dominant
  const bannerBottom = await buildAlbumAssetBuffer(splitImg, 'banner', {
    x: 0,
    y: 0.55,
    width: 1,
    height: 0.45,
  })
  assert.equal(bannerBottom.width, 1500)
  assert.equal(bannerBottom.height, 844)
  const bannerStats = await sharp(bannerBottom.buffer).stats()
  assert.ok(bannerStats.channels[2].mean > 200, 'expected blue channel dominant')
  assert.ok(bannerStats.channels[0].mean < 60, 'expected red channel low')

  // Crop strictly inside top red half for cover -> output must be 500x500 and red-dominant
  const coverTop = await buildAlbumAssetBuffer(splitImg, 'cover', {
    x: 0.25,
    y: 0,
    width: 0.5,
    height: 0.5,
  })
  assert.equal(coverTop.width, 500)
  assert.equal(coverTop.height, 500)
  const coverStats = await sharp(coverTop.buffer).stats()
  assert.ok(coverStats.channels[0].mean > 200, 'expected red channel dominant')
  assert.ok(coverStats.channels[2].mean < 60, 'expected blue channel low')

  // Crop for splash_poster -> exact 1500x2668
  const splashCropped = await buildAlbumAssetBuffer(splitImg, 'splash_poster', {
    x: 0.2,
    y: 0,
    width: 0.56,
    height: 1,
  })
  assert.equal(splashCropped.width, 1500)
  assert.equal(splashCropped.height, 2668)
})
