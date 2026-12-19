import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { PhotoJobQueue } from '../src/lib/photoJobQueue.ts'
import {
  createWorkerLease,
  getLeasedPhotoKeys,
  getPullWorkerStatus,
  recordWorkerHeartbeat,
  releaseWorkerLease,
  revokeWorkerKey,
  rotateWorkerKey,
  verifyWorkerKey,
} from '../src/lib/retouchWorkerStore.ts'

test('worker key rotates securely as hash-only, verifies, and revokes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-worker-key-'))
  const prevDir = process.env.SNAPFLARE_PHOTO_JOBS_DIR
  const prevEnvKey = process.env.SNAPFLARE_WORKER_KEY
  process.env.SNAPFLARE_PHOTO_JOBS_DIR = dir
  delete process.env.SNAPFLARE_WORKER_KEY
  try {
    const { plainKey, record } = await rotateWorkerKey('yuki')
    assert.ok(plainKey.startsWith('sfwk_'))
    assert.equal(record.createdBy, 'yuki')

    const onDisk = await readFile(join(dir, 'worker-auth.json'), 'utf8')
    assert.ok(!onDisk.includes(plainKey), 'plaintext key must never be stored on disk')
    assert.ok(onDisk.includes(record.hash))

    assert.equal(await verifyWorkerKey(plainKey), true)
    assert.equal(await verifyWorkerKey('sfwk_wrong'), false)
    assert.equal(await verifyWorkerKey(''), false)

    // PhotoJobQueue must cleanly ignore worker-auth.json in the same directory
    const queue = new PhotoJobQueue(dir)
    await queue.load()
    assert.equal(queue.pending().length, 0)

    await revokeWorkerKey()
    assert.equal(await verifyWorkerKey(plainKey), false)
  } finally {
    if (prevDir === undefined) delete process.env.SNAPFLARE_PHOTO_JOBS_DIR
    else process.env.SNAPFLARE_PHOTO_JOBS_DIR = prevDir
    if (prevEnvKey !== undefined) process.env.SNAPFLARE_WORKER_KEY = prevEnvKey
    await rm(dir, { recursive: true, force: true })
  }
})

test('pull worker heartbeat tracks online window and leases exclude claimed jobs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-worker-lease-'))
  try {
    const t0 = 1_700_000_000_000
    recordWorkerHeartbeat('Yuki-M4-Max', 'v5.1.2', t0)
    assert.equal(getPullWorkerStatus(t0 + 5_000).online, true)
    assert.equal(getPullWorkerStatus(t0 + 5_000).workerName, 'Yuki-M4-Max')
    assert.equal(getPullWorkerStatus(t0 + 40_000).online, false)

    const queue = new PhotoJobQueue(dir)
    await queue.add(
      {
        projectId: 'proj-1',
        photoId: 'photo-1',
        folderId: null,
        originalId: 'orig-1',
        displayId: 'disp-1',
        cull: false,
        retouch: true,
      },
      t0,
    )

    const firstClaim = await queue.claimBatch(getLeasedPhotoKeys(t0), t0)
    assert.equal(firstClaim.length, 1)
    const lease = createWorkerLease(firstClaim, 'Yuki-M4-Max', t0)

    // While leased, another worker cannot claim the same photo
    const secondClaim = await queue.claimBatch(getLeasedPhotoKeys(t0 + 1000), t0 + 1000)
    assert.equal(secondClaim.length, 0)

    const largeBatch = Array.from({ length: 14 }, (_, i) => ({ ...firstClaim[0], photoId: 'large-' + i }))
    const largeLease = createWorkerLease(largeBatch, 'Yuki-M4-Max', t0)
    assert.ok(largeLease.expiresAt > t0 + 240_000)
    assert.ok(largeLease.expiresAt <= t0 + 600_000)
    releaseWorkerLease(largeLease.leaseId)

    // Once acknowledged and lease released, queue is empty
    await queue.acknowledgeBatch(firstClaim, { done: new Set(['photo-1']) }, t0 + 2000)
    releaseWorkerLease(lease.leaseId)
    assert.equal(queue.pending().length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
