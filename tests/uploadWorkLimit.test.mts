import test from 'node:test'
import assert from 'node:assert/strict'
import { createUploadWorkLimit } from '../src/lib/uploadWorkLimit.ts'

test('all concurrent album and direct triggers share one process permit before claiming', async () => {
  const limiter = createUploadWorkLimit()
  let release!: () => void
  const pause = new Promise<void>(resolve => { release = resolve })
  let starts = 0
  const first = limiter.tryRun(async () => { starts++; await pause; return 'first' })
  const others = await Promise.all(Array.from({ length: 10 }, () => limiter.tryRun(async () => { starts++ })))
  assert.deepEqual(others, Array.from({ length: 10 }, () => ({ ran: false })))
  assert.equal(starts, 1)
  release()
  await limiter.whenIdle()
  assert.deepEqual(await first, { ran: true, value: 'first' })
  assert.deepEqual(await limiter.tryRun(async () => 'next'), { ran: true, value: 'next' })
})
test('failed work releases the permit for recovery', async () => {
  const limiter = createUploadWorkLimit()
  await assert.rejects(limiter.tryRun(async () => { throw Error('temporary database timeout') }))
  await limiter.whenIdle()
  assert.deepEqual(await limiter.tryRun(async () => 1), { ran: true, value: 1 })
})
