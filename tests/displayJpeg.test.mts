import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import sharp from 'sharp'
import { encodeDisplayJpeg } from '../src/lib/displayJpeg.ts'
test('synthetic image keeps orientation and never enlarges; source remains untouched', async () => {
  const input = await sharp({create:{width:1200,height:800,channels:3,background:'#5480aa'}}).jpeg().toBuffer()
  const before=Buffer.from(input)
  const output=await encodeDisplayJpeg(input,'4000')
  const meta=await sharp(output).metadata()
  assert.equal(meta.width,1200);assert.equal(meta.height,800);assert.deepEqual(input,before);assert.equal(meta.format,'jpeg')
})
test('rejects invalid image before encoding', async () => {
  await assert.rejects(encodeDisplayJpeg(Buffer.from('not image'),'6000'))
})
test('honors EXIF orientation without retaining orientation metadata', async () => {
  const input=await sharp({create:{width:1200,height:800,channels:3,background:'#345678'}}).jpeg().withMetadata({orientation:6}).toBuffer()
  const out=await encodeDisplayJpeg(input,'4000');const m=await sharp(out).metadata()
  assert.equal(m.width,800);assert.equal(m.height,1200);assert.ok(!m.orientation || m.orientation===1)
})
