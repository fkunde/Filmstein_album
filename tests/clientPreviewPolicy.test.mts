import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {canUsePersistedClientPreview} from '../src/lib/clientPreviewPolicy.ts'
import {getClientWatermarkConfig} from '../src/lib/clientWatermark.ts'
test('current enabled signature is required; change or disable never reuses old watermark',()=>{
 assert.equal(canUsePersistedClientPreview(true,'v2','v2'),true)
 assert.equal(canUsePersistedClientPreview(true,'v2','v1'),false)
 assert.equal(canUsePersistedClientPreview(false,'v2','v2'),false)
 assert.equal(canUsePersistedClientPreview(true,'',''),false)
 assert.equal(canUsePersistedClientPreview(true,'v2',undefined),false)
})

test('enabled watermark remains enabled when the logo is missing',()=>{
 const project={visual_settings:{watermark:{enabled:true}},project_assets:{}}
 assert.equal(getClientWatermarkConfig(project as never).enabled,true)
})
