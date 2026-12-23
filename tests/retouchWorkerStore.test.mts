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

test('retouch capacity caps FIFO pages and excludes active leases; cull bursts stay at fourteen', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-worker-capacity-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const queue=new PhotoJobQueue(dir)
  const t0 = Date.now()
  const items = Array.from({length:20},(_,i)=>({projectId:'capacity',folderId:null,
    photoId:'photo-'+i,originalId:'o-'+i,displayId:'d-'+i,retouch:true,cull:false}))
  for (const [i,item] of items.entries()) await queue.add(item,t0+i)
  const ids=(jobs: {photoId:string}[])=>jobs.map(j=>j.photoId)
  assert.deepEqual(ids(queue.batch(t0+100)),ids(items.slice(0,3)))
  assert.deepEqual(ids(queue.batch(t0+100,undefined,1)),ids(items.slice(0,1)))
  assert.deepEqual(ids(queue.batch(t0+100,undefined,100)),ids(items.slice(0,3)))
  const first=await queue.claimBatch(undefined,t0+100,12)
  assert.deepEqual(ids(first),ids(items.slice(0,12)))
  const lease=createWorkerLease(first,'capacity',t0+100)
  try {
    assert.equal(lease.expiresAt, t0 + 100 + 480_000)
    assert.deepEqual(ids(await queue.claimBatch(getLeasedPhotoKeys(t0+101),t0+101,12)),ids(items.slice(12)))
  } finally {releaseWorkerLease(lease.leaseId)}
  await queue.acknowledgeBatch(items.map((j,i)=>({...j,queuedAt:t0+i,attempts:0,retryAt:0})),{done:new Set(ids(items))})
  const culls=items.map((j,i)=>({...j,photoId:'cull-'+i,cull:true}))
  for(const [i,item] of culls.entries()) await queue.add(item,t0+i)
  const cullBatch=await queue.claimBatch(undefined,t0+100,1)
  assert.deepEqual(ids(cullBatch),ids(culls.slice(0,14)))
  const cullLease=createWorkerLease(cullBatch,'capacity',t0+100)
  try {
    assert.deepEqual(await queue.claimBatch(getLeasedPhotoKeys(t0+101),t0+101,12),[])
  } finally {releaseWorkerLease(cullLease.leaseId)}
})

test('manual retouch selection keeps its own stream and capacity', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sf-worker-manual-capacity-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const queue=new PhotoJobQueue(dir)
  const targets=Array.from({length:15},(_,i)=>({photoId:'manual-'+i,folderId:null,originalId:'o'+i,displayId:'d'+i}))
  await queue.addManual({projectId:'manual',cull:false,retouch:true,config:{} as never,forceRetouch:false},targets)
  const batch=await queue.claimBatch(undefined,Date.now(),12)
  assert.deepEqual(batch.map(x=>x.photoId),targets.slice(0,12).map(x=>x.photoId))
})
