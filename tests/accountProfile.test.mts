import assert from 'node:assert/strict'
import test from 'node:test'

import { DISPLAY_NAME_MAX_LENGTH, parseAccountProfileUpdate, validateDisplayNameInput } from '../src/lib/account/accountProfile.ts'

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

test('profile update requires current password and only reads display_name/password', () => {
  assert.deepEqual(parseAccountProfileUpdate({ display_name: 'Alice', password: 'pw' }), {
    ok: true,
    displayName: 'Alice',
    password: 'pw',
  })
  assert.deepEqual(parseAccountProfileUpdate({ display_name: 'Alice' }), {
    ok: false,
    status: 400,
    error: 'Password is required',
  })
  assert.deepEqual(parseAccountProfileUpdate({ display_name: 'Alice', password: '   ' }).ok, true)
  const parsed = parseAccountProfileUpdate({
    display_name: 'New Name',
    password: 'pw',
    username: 'hacker',
    short_id: 'HACK0001',
    id: '11111111-1111-4111-8111-111111111111',
    role: 'super_admin',
  })
  assert.deepEqual(parsed, { ok: true, displayName: 'New Name', password: 'pw' })
})
