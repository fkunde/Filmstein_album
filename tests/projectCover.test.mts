import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'

import {
  buildCompressedCoverBuffer,
  COVER_OUTPUT_MAX_BYTES,
  COVER_TARGET_HEIGHT,
  COVER_TARGET_WIDTH,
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
