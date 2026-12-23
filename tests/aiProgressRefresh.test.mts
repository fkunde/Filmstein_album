import test from 'node:test'
import assert from 'node:assert/strict'
import { idsLeavingAiQueue, mergeAiPhotoSubset, AI_SCOPED_REFRESH_LIMIT } from '../src/lib/aiProgressRefresh.ts'

test('queue deltas deduplicate, even if a simultaneous enqueue masks the count change', () => {
  assert.deepEqual(idsLeavingAiQueue(['first','first','second','third'],['second','third','new']), ['first'])
  assert.deepEqual(idsLeavingAiQueue(['first'],['first']), [])
  assert.equal(AI_SCOPED_REFRESH_LIMIT,100)
})

test('scoped photo refresh uses authoritative rows and preserves position and unrelated photos', () => {
  const initial=[{id:'one',edited:false},{id:'two',edited:false},{id:'three',edited:false},{id:'four',edited:false}]
  const restored=mergeAiPhotoSubset(initial,['one','two','three'],[
    {id:'three',edited:false}, // still unedited, e.g. cancelled/skipped
    {id:'one',edited:true}, // confirmed edited by server
    {id:'four',edited:true}, // unrequested row cannot update
  ])
  assert.deepEqual(restored,[{id:'one',edited:true},initial[1],initial[2],initial[3]])
  assert.equal(restored[1],initial[1]) // omitted row unchanged
  assert.equal(restored[3],initial[3])
})
