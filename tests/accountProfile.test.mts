import assert from 'node:assert/strict'
import test from 'node:test'

import { DISPLAY_NAME_MAX_LENGTH, validateDisplayNameInput } from '../src/lib/account/accountProfile.ts'

test('display_name is trimmed and validated', () => {
  assert.deepEqual(validateDisplayNameInput({ display_name: '  Alice Studio  ' }), { ok: true, displayName: 'Alice Studio' })
  assert.equal(DISPLAY_NAME_MAX_LENGTH, 80)
  assert.equal(validateDisplayNameInput({ display_name: '中'.repeat(80) }).ok, true)
  assert.equal(validateDisplayNameInput({ display_name: '中'.repeat(81) }).ok, false)
  assert.equal(validateDisplayNameInput({ display_name: '😀'.repeat(80) }).ok, true)
  assert.equal(validateDisplayNameInput({ display_name: '😀'.repeat(81) }).ok, false)
})

test('empty, missing and non-string display_name are rejected', () => {
  assert.deepEqual(validateDisplayNameInput(null), { ok: false, status: 400, error: 'Display name is required' })
  assert.deepEqual(validateDisplayNameInput({}), { ok: false, status: 400, error: 'Display name is required' })
  assert.deepEqual(validateDisplayNameInput({ display_name: '   ' }), { ok: false, status: 400, error: 'Display name is required' })
  assert.deepEqual(validateDisplayNameInput({ display_name: 123 }), { ok: false, status: 400, error: 'Display name is required' })
})

test('only display_name is read; identity fields are ignored', () => {
  const parsed = validateDisplayNameInput({
    display_name: 'New Name',
    username: 'hacker',
    short_id: 'HACK0001',
    id: '11111111-1111-4111-8111-111111111111',
    role: 'super_admin',
  })
  assert.deepEqual(parsed, { ok: true, displayName: 'New Name' })
})
