import {test} from 'node:test'
import assert from 'node:assert/strict'
import {swipeStep} from '../src/lib/swipe.ts'

test('fast flicks and deliberate slow swipes advance in opposite directions',()=>{
  assert.equal(swipeStep(-32,2,390,45),1)
  assert.equal(swipeStep(143,5,390,1800),-1)
  assert.equal(swipeStep(-160,8,1440,470),1)
})
test('taps, small drags and primarily vertical movements stay on the same photo',()=>{
  assert.equal(swipeStep(6,0,390,4),0)
  assert.equal(swipeStep(47,4,390,450),0)
  assert.equal(swipeStep(-150,180,390,200),0)
})

import {zoomAt,dismissPull} from '../src/lib/swipe.ts'

test('zoom anchors the touch point, clamps pan and resets to fit',()=>{
  const fit={x:0,y:0,scale:1}, frame={x:400,y:700}, image={x:400,y:300}
  const p={x:60,y:0}
  const zoom=zoomAt(fit,p,p,2,image,frame)
  assert.deepEqual(zoom,{x:-60,y:0,scale:2})
  assert.deepEqual(zoomAt(zoom,p,{x:900,y:-900},8,image,frame),{x:600,y:-250,scale:4})
  assert.deepEqual(zoomAt(zoom,p,p,.1,image,frame),fit)
})
test('pull down dismisses only on a deliberate pull or fast downward flick',()=>{
  assert.equal(dismissPull(-190,700,120),false)
  assert.equal(dismissPull(70,700,480),false)
  assert.equal(dismissPull(70,700,90),true)
  assert.equal(dismissPull(140,700,800),true)
})
