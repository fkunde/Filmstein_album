import {test} from 'node:test'
import assert from 'node:assert/strict'
import {liveCadence,sessionGroups} from '../src/lib/liveCadence.ts'
test('live polling backs off while idle, recovers on change and limits retries',()=>{
  const next=liveCadence(10000,60000)
  assert.deepEqual(Array.from({length:10},()=>next('a')), [10000,10000,10000,20000,20000,20000,40000,40000,40000,60000])
  assert.equal(next('b'),10000)
  assert.deepEqual(Array.from({length:5},()=>next()),[20000,40000,80000,120000,120000])
  assert.equal(next('c'),10000)
})
test('public session queries are unique and limited to 50 ids',()=>{
  const ids=Array.from({length:103},(_,i)=>'id-'+i)
  const groups=sessionGroups([...ids,...ids])
  assert.deepEqual(groups.map(g=>g.length),[50,50,3])
  assert.deepEqual(groups.flat(),ids)
  assert.deepEqual(sessionGroups([]),[])
})
