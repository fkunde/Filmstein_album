import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  eligibleNewUpload,
  extractProjectAiRetouchConfig,
  nextUploadAction,
  uploadActions,
} from '../src/lib/aiRetouchConfig.ts'
import { PhotoJobQueue } from '../src/lib/photoJobQueue.ts'

const job = {
  projectId: 'p',
  folderId: 'f',
  photoId: 'one',
  originalId: 'orig',
  displayId: 'preview',
  retouch: true,
  cull: true,
}
const row = { original_file_id: 'orig', retouched_file_id: 'preview', metadata: {}, upload_source: 'admin' }
const both = { retouch: true, cull: true }

test('retouch and culling are independent opt-ins and legacy defaults do not hide photos', () => {
  for (const retouch of [false, true])
    for (const cull of [false, true]) {
      const cfg = extractProjectAiRetouchConfig({
        ai_retouch: { enabled: retouch, auto_on_upload: retouch, cull_on_upload: cull },
      })
      assert.deepEqual(uploadActions(cfg), { retouch, cull })
      assert.equal(
        nextUploadAction(job, row, uploadActions(cfg)),
        cull ? 'cull' : retouch ? 'retouch' : 'skip',
      )
    }
  for (const legacy of [
    { enabled: true, auto_on_upload: false },
    { enabled: false, auto_on_upload: true },
  ]) {
    assert.deepEqual(
      uploadActions(extractProjectAiRetouchConfig({ ai_retouch: { ...legacy, auto_cull_bursts: true } })),
      { retouch: false, cull: false },
    )
  }
})

test('fresh FTP and workspace placeholder uploads qualify, replacements and QR uploads do not', () => {
  const fresh = { source: 'admin', created: true, category: null, version: 1 }
  assert.ok(eligibleNewUpload(fresh))
  assert.ok(eligibleNewUpload({ ...fresh, source: 'ftp' }))
  assert.ok(eligibleNewUpload({ ...fresh, created: false, placeholder: true }))
  for (const patch of [
    { source: 'customer_qr' },
    { source: null },
    { version: 2 },
    { created: false },
    { category: 'retouch' },
    { category: 'overwrite-original' },
  ]) {
    assert.equal(eligibleNewUpload({ ...fresh, ...patch }), false)
  }
})

test('on retry skip changed, hidden, manually restored, deleted or finished photos and resume only keepers', () => {
  const withStatus = (status: string) => ({ ...row, metadata: { ai_cull: { status } } })
  for (const changed of [
    undefined,
    { ...row, original_file_id: 'new' },
    { ...row, retouched_file_id: 'manual' },
    { ...row, upload_source: 'customer_qr' },
    { ...row, metadata: { bin_id: 'x' } },
    { ...row, metadata: { ai_retouch: { engine_version: '5' } } },
    ...['CULLED_BLINK', 'CULLED_BLUR', 'CULLED_DUPLICATE', 'RESTORED_MANUAL'].map(withStatus),
  ]) {
    assert.equal(nextUploadAction(job, changed, both), 'skip')
  }
  for (const status of ['SELECTED_BEST', 'SELECTED_BEST_FALLBACK']) {
    assert.equal(nextUploadAction(job, withStatus(status), both), 'retouch')
    assert.equal(nextUploadAction({ ...job, retouch: false }, withStatus(status), both), 'skip')
  }
  assert.equal(nextUploadAction({ ...job, cull: false }, row, both), 'retouch')
})

test('queue persists only incomplete jobs, serializes work, backs off and resumes after restart', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'snapflare-jobs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const queue = new PhotoJobQueue(dir)
  const time = Date.now() + 10000
  await queue.add({ ...job, cull: false, retouch: false }, time)
  assert.equal(queue.pending().length, 0)
  await queue.add(job, time)
  await queue.add(job, time)
  await queue.add({ ...job, photoId: 'two' }, time + 1000)
  assert.equal(queue.pending().length, 2)
  assert.equal(queue.batch(time + 4400).length, 0)
  await queue.drain(async (jobs) => {
    assert.equal(jobs.length, 2)
    await queue.drain(async () => assert.fail('second worker started'), time + 5000)
    return new Set(['one'])
  }, time + 5000)
  const restart = new PhotoJobQueue(dir)
  await restart.load()
  assert.deepEqual(
    restart.pending('p').map((j) => j.photoId),
    ['two'],
  )
  assert.equal(restart.batch(time + 9999).length, 0)
  await restart.drain(async (jobs) => new Set(jobs.map((j) => j.photoId)), time + 10000)
  const finalQueue = new PhotoJobQueue(dir)
  await finalQueue.load()
  assert.equal(finalQueue.pending().length, 0)
})

test('bursts never mix projects, folders or processing modes and retouch-only starts immediately', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'snapflare-jobs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const queue = new PhotoJobQueue(dir)
  for (const entry of [
    job,
    { ...job, photoId: 'two', folderId: null },
    { ...job, photoId: 'three', projectId: 'other' },
    { ...job, photoId: 'four', retouch: false },
    { ...job, photoId: 'five', cull: false },
  ])
    await queue.add(entry, 0)
  assert.deepEqual(
    queue.batch(0).map((j) => j.photoId),
    ['five'],
  )
  assert.deepEqual(
    queue.batch(9000).map((j) => j.photoId),
    ['one'],
  )
})

test('cancel waiting manual and auto jobs without touching active or other project; restart retains cancellation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'snapflare-jobs-'))
  t.after(() => rm(dir, {recursive:true,force:true}))
  const queue=new PhotoJobQueue(dir)
  await queue.add({...job,photoId:'auto'})
  await queue.add({...job,photoId:'other',projectId:'other'})
  await queue.addManual({projectId:'p',config:{} as never,forceRetouch:false,cull:false,retouch:true},[
    {photoId:'first',folderId:null,originalId:'o1',displayId:'d1'},
    {photoId:'active',folderId:null,originalId:'o2',displayId:'d2'},
  ])
  assert.deepEqual(await queue.cancelPending('p',new Set(['first','active','other']),new Set(['active'])),{cancelled:1,running:1})
  assert.deepEqual(await queue.cancelPending('p',null,new Set(['active'])),{cancelled:1,running:1})
  const restored=new PhotoJobQueue(dir);await restored.load()
  assert.deepEqual(restored.pending('p').map(j=>j.photoId),['active'])
  assert.deepEqual(restored.pending('other').map(j=>j.photoId),['other'])
  assert.equal(restored.progress('p')[0].cancelled,1)
  await restored.acknowledgeBatch(restored.pending('p'),{done:new Set(['active'])})
  assert.equal(restored.pending('p').length,0)
})
