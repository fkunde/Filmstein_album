import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { buildRetouchImages } from '../src/lib/aiRetouchImages.ts'
import { selectStrictDownloadFile } from '../src/lib/photoDownloadVariant.ts'

const sample = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#a48271' } }).jpeg().toBuffer()

async function dimensions(buffer: Buffer) {
  const { width, height } = await sharp(buffer).metadata()
  return [width, height]
}

test('AI derivatives respect upload size, EXIF rotation and the native resolution', async () => {
  const input = await sample(1024, 8192)
  for (const [preset, edge] of [['4000', 4000], ['6000', 6000], ['original', 8192], [undefined, 4000]] as const) {
    const images = await buildRetouchImages(input, { width: 8192, height: 1024 }, preset)
    assert.equal(images.original, input)
    assert.deepEqual(await dimensions(images.display), [edge / 8, edge])
    assert.deepEqual(await dimensions(images.thumb), [50, 400])
  }
})

test('AI derivatives never enlarge small originals or accept a downscaled worker result', async () => {
  const input = await sample(1920, 1280)
  const images = await buildRetouchImages(input, { width: 1920, height: 1280 }, '4000')
  assert.deepEqual(await sharp(images.display).raw().toBuffer(),await sharp(input).raw().toBuffer())
  assert.equal(images.original,input)
  await assert.rejects(buildRetouchImages(input, { width: 8192, height: 5464 }, '4000'), /full-resolution/)
})

test('AI full size, HD and untouched source resolve independently across retouches and revert', () => {
  const files = [1, 2, 3].flatMap(version_no => ['original', 'display', 'thumb'].map(branch_type =>
    ({ id: version_no + '-' + branch_type, version_no, branch_type })))
  assert.equal(selectStrictDownloadFile(files, 'original')?.file.id, '1-original')
  assert.equal(selectStrictDownloadFile(files, 'current')?.file.id, '3-display')
  assert.equal(selectStrictDownloadFile(files, 'retouched-original')?.file.id, '3-original')
  assert.equal(selectStrictDownloadFile(files, 'client-original')?.file.id, '3-original')
  const reverted = files.filter(row => row.version_no === 1)
  assert.equal(selectStrictDownloadFile(reverted, 'client-original')?.file.id, '1-original')
  assert.equal(selectStrictDownloadFile(reverted, 'current')?.file.id, '1-display')
})
