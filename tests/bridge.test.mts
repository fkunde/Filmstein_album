import {test} from 'node:test'
import assert from 'node:assert/strict'
import {embeddedXmp,parseXmp,xmpSidecar,sidecarKey,markFields,labelColor,normalizeMark} from '../src/lib/bridge.ts'
test('Bridge XML attributes, escaped labels, rejected and zero ratings round trip',()=>{
  for(const rating of [-1,0,1,2,3,4,5]){
    const mark={rating,label:'A & B "优选"'};
    assert.deepEqual(parseXmp(xmpSidecar(mark)),mark);
    assert.deepEqual(embeddedXmp(Buffer.from('binary'+xmpSidecar(mark)+'tail')),mark);
  }
})
test('reads alternate XMP prefixes and child elements',()=>{
  assert.deepEqual(parseXmp('<doc xmlns:p="http://ns.adobe.com/xap/1.0/"><p:Rating>4.0</p:Rating><p:Label>Approved</p:Label></doc>'),{rating:4,label:'Approved'});
  assert.equal(labelColor('Approved'),'green');
  assert.equal(labelColor('第二选择'),'yellow');
  assert.equal(labelColor('Rot'),'red');
  assert.equal(markFields({rating:-1}).star_rating,0);
})
test('ignores malformed XMP, external entities and invalid ratings',()=>{
  assert.deepEqual(parseXmp('<!DOCTYPE doc><doc/>'),{});
  assert.deepEqual(parseXmp('<doc>'),{});
  assert.deepEqual(normalizeMark({rating:10,label:99}),{});
})
test('pair sidecars inside the same directory only',()=>{
  assert.equal(sidecarKey('A/Photo.CR3'),sidecarKey('A/Photo.xmp'));
  assert.notEqual(sidecarKey('A/Photo.CR3'),sidecarKey('B/Photo.xmp'));
})
import {reviewKey} from '../src/lib/bridge.ts'
test('Review keys separate ratings, labels and rejection from deletion',()=>{
  const base={ctrlKey:false,metaKey:false,shiftKey:false,altKey:false,isComposing:false}
  for(let n=0;n<=5;n++)assert.deepEqual(reviewKey({...base,key:String(n)}),{rating:n})
  for(const [i,color] of ['red','yellow','green','blue'].entries())
    assert.deepEqual(reviewKey({...base,key:String(6+i)}),{color})
  for(const key of ['Delete','Backspace']){
    assert.equal(reviewKey({...base,key}),undefined)
    assert.deepEqual(reviewKey({...base,key,altKey:true}),{rating:-1})
  }
  for(const mod of ['metaKey','ctrlKey','shiftKey','isComposing','altKey'])
    assert.equal(reviewKey({...base,key:'3',[mod]:true}),undefined)
})
