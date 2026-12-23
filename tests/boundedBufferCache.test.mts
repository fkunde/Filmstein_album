import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { BoundedBufferCache } from '../src/lib/boundedBufferCache.ts'
const entry = (bytes: number, expiresAt = Date.now() + 60_000) => ({ buffer: Buffer.alloc(bytes), expiresAt })
test('enforces LRU entry and byte caps and skips oversized items', () => {
  const c = new BoundedBufferCache(2, 5)
  c.set('a', entry(2)); c.set('b', entry(2)); assert.ok(c.get('a'))
  c.set('c', entry(2)); assert.equal(c.get('b'), undefined); assert.ok(c.get('a')); assert.ok(c.get('c'))
  c.set('huge', entry(6)); assert.equal(c.get('huge'), undefined)
  c.set('a', entry(4)); assert.equal(c.get('c'), undefined); assert.equal(c.get('a')?.buffer.length, 4)
})
test('removes expired values rather than serving them', () => {
  const c = new BoundedBufferCache(1, 10)
  c.set('old', entry(1, Date.now() - 1)); assert.equal(c.get('old'), undefined)
  c.set('new', entry(1)); assert.ok(c.get('new'))
})
