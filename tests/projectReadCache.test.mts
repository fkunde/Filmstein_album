import {test} from 'node:test'
import assert from 'node:assert/strict'
import {invalidateProjectReadCaches,projectReadCache,versionOf} from '../src/lib/projectReadCache.ts'

test('15 unchanged admin polls in a minute read one library, expiry is absolute', async()=>{
  let t=0,loads=0,checks=0
  const read=projectReadCache(60_000,()=>t)
  const photos=Array.from({length:209},()=>({updated_at:'2026-12-14T20:00:00+00:00'}))
  const get=()=>read('a',async()=>{checks++;return versionOf(photos)},async()=>{loads++;return {photos}})
  for(;t<60_000;t+=4000)await get()
  assert.equal(loads,1)
  assert.equal(checks,14)
  await get()
  assert.equal(loads,2)
})

test('loads are coalesced per project, count and timestamp changes bypass cached rows',async()=>{
  let loads=0
  const read=projectReadCache()
  const photos=[{updated_at:'2026-12-14T20:00:00.001001+00:00'}]
  const get=(id='a',fresh=false)=>read(id,async()=>versionOf(photos),async()=>{loads++;return {photos:structuredClone(photos)}},fresh)
  await Promise.all([get(),get(),get('b')])
  assert.equal(loads,2)
  photos[0].updated_at='2026-12-14T20:00:00.001002+00:00'
  await get()
  assert.equal(loads,3)
  photos.push({...photos[0]})
  assert.equal((await get()).photos.length,2)
  await get('a',true)
  assert.equal(loads,5)
})

test('never answer from stale data when the database version check fails',async()=>{
  const read=projectReadCache()
  const load=async()=>({photos:[]})
  const fail=async()=>{throw Error('offline')}
  await assert.rejects(read('a',fail,fail))
  await read('a',fail,load)
  await assert.rejects(read('a',fail,load))
})

test('invalidateProjectReadCaches forces next read to reload even when photo version is unchanged', async()=>{
  let loads=0
  const read=projectReadCache(60_000,()=>0)
  const photos=[{updated_at:'2026-12-14T20:00:00+00:00'}]
  const get=()=>read('proj-1',async()=>versionOf(photos),async()=>{loads++;return {photos}})
  await get()
  await get()
  assert.equal(loads,1)
  invalidateProjectReadCaches('proj-1')
  await get()
  assert.equal(loads,2)
})
