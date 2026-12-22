import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { runUploadSlots } from '../src/lib/uploadSlots.ts'
for (const n of [100, 200]) test(`${n} uploads stay within five slots, serialize conflicts and continue on failure`, async () => {
  const items = Array.from({length: n}, (_, id) => ({id, key: `photo-${id % 17}`}))
  let active=0, peak=0
  const inFlight = new Set<string>(); const order = new Map<string, number>()
  const count = await runUploadSlots(items, x => [x.key], async x => {
    assert.ok(!inFlight.has(x.key)); assert.ok((order.get(x.key) ?? -1) < x.id)
    inFlight.add(x.key); active++; peak=Math.max(peak,active); order.set(x.key,x.id)
    await new Promise(resolve => setTimeout(resolve, 1))
    active--; inFlight.delete(x.key)
    if (x.id === 3) throw new Error('injected')
    return true
  }, () => false, 5, 0)
  assert.equal(count,n-1); assert.ok(peak>1 && peak<=5); assert.equal(order.size,17)
})
test('shared keys do not allow newer tasks to bypass blocked earlier tasks', async () => {
  const seq: number[]=[]
  await runUploadSlots([{i:0,k:['a']},{i:1,k:['a','b']},{i:2,k:['b']}], x=>x.k, async x=>{seq.push(x.i);await new Promise(r=>setTimeout(r,2));return true},()=>false,5,0)
  assert.deepEqual(seq,[0,1,2])
})
