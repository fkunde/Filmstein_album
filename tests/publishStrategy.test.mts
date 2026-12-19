import test from 'node:test'
import assert from 'node:assert/strict'
import {publishStrategy, publishAfterAI, webPublishPlan} from '../src/lib/publishStrategy.ts'
import {extractProjectAiRetouchConfig, uploadActions} from '../src/lib/aiRetouchConfig.ts'
import {publishNewUpload} from '../src/lib/uploadPolicy.ts'

const project = (publish_strategy: string) => ({auto_publish:true, publish_strategy})

test('old projects preserve publication defaults and unknown strategies stay private', () => {
  assert.equal(publishStrategy({auto_publish:true}), 'immediate')
  assert.equal(publishStrategy({auto_publish:false}), 'manual')
  assert.equal(publishStrategy(project('manual')), 'manual')
  assert.equal(publishStrategy(project('unknown')), 'manual')
  assert.equal(publishStrategy({...project('keepers'), live_state:'paused'}), 'manual')
})

test('delayed publication enforces its required pipeline without modifying manual defaults', () => {
  const pipeline = (settings: unknown) => uploadActions(extractProjectAiRetouchConfig(settings))
  assert.deepEqual(pipeline(project('keepers')), {cull:true,retouch:true})
  assert.deepEqual(pipeline({...project('retouch'),ai_retouch:{cull_on_upload:true}}), {cull:false,retouch:true})
  assert.deepEqual(pipeline(project('immediate')), {cull:false,retouch:false})
  assert.deepEqual(pipeline({auto_publish:false,ai_retouch:{cull_on_upload:true}}), {cull:true,retouch:false})
})

test('only requested results with passing QC can publish, never a manual action or rejected photo', () => {
  const current = project('keepers')
  for (const status of ['SELECTED_BEST','SELECTED_BEST_FALLBACK']) {
    assert.equal(publishAfterAI('keepers', current, status, true), true)
    assert.equal(publishAfterAI('keepers', current, status, false), false)
    assert.equal(publishAfterAI(undefined, current, status, true), false)
    assert.equal(publishAfterAI('keepers', project('manual'), status, true), false)
    assert.equal(publishAfterAI('keepers', project('retouch'), status, true), false)
  }
  for(const status of [undefined,'CULLED_BLINK','CULLED_BLUR','CULLED_DUPLICATE','RESTORED_MANUAL'])
    assert.equal(publishAfterAI('keepers', current, status, true), false)
  assert.equal(publishAfterAI('retouch',project('retouch'),undefined,true),true)
  assert.equal(publishAfterAI('retouch',project('retouch'),'CULLED_BLINK',true),false)
})

test('web batch overrides apply only to new admin uploads', () => {
  for (const upload_category of ['publish-keepers','publish-retouch']) {
    const row = {upload_category,upload_source:'admin',target_photo_id:'a',classification:'new_original',matched_photo_id:null,upload_decision:null}
    assert.equal(publishNewUpload(row,'a'),true)
    assert.equal(publishNewUpload({...row,upload_source:'customer_qr'},'a'),false)
    assert.equal(publishNewUpload({...row,matched_photo_id:'a'},'a'),false)
  }
})

test('in-flight batches remain private if the project publishing rule changes', () => {
  for (const mode of ['keepers','retouch','immediate'] as const) {
    assert.equal(webPublishPlan('publish-' + mode, mode), mode)
    assert.equal(webPublishPlan('publish-' + mode, 'manual'), 'manual')
    assert.equal(webPublishPlan(null, mode), 'manual')
  }
  assert.equal(webPublishPlan('publish-keepers', 'immediate'), 'manual')
  assert.equal(webPublishPlan('publish-new', 'manual'), 'immediate')
})
