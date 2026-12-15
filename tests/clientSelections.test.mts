import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parsePicks,pickCounts} from '../src/lib/clientSelections.ts'
const item={id:'GP-1234567890AB',note:'修一下背景',done:true}
test('only the photographer can complete a retouch',()=>{
  assert.equal(parsePicks([item])?.[0].done,false)
  assert.equal(parsePicks([item],[item])?.[0].done,true)
  assert.equal(parsePicks([{...item,note:'Bitte wärmer'}],[item])?.[0].done,false)
})
test('reject invalid, oversized and duplicate picks',()=>{
  for(const v of [[],[item,item],[{...item,note:'a'.repeat(501)}],[{...item,id:'../'}],Array(1001).fill(item),null])assert.equal(parsePicks(v),null)
})
test('each submitted list counts once per selected photo',()=>{
  const list={id:'one',revision:'a',client_name:'A',submitted_at:'',items:[item]}
  const counts=pickCounts([list,{...list,id:'two',items:[item,{...item,id:'B'}]}])
  assert.equal(counts.get(item.id),2)
  assert.equal(counts.get('B'),1)
})
