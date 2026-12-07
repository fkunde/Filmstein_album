import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createSessionToken,
  parseSessionToken,
  readBearerTokenFromHeaderValue,
} from '../src/lib/auth/sessionToken.ts'

const SECRET = 'test-secret-value'

function payload(overrides = {}) {
  return { sub: 'user-1', usr: 'photo-admin', exp: 2_000_000_000, ...overrides }
}

test('round-trips a valid token', () => {
  const token = createSessionToken(payload(), SECRET)
  const parsed = parseSessionToken(token, SECRET, 1_900_000_000)
  assert.equal(parsed?.sub, 'user-1')
  assert.equal(parsed?.usr, 'photo-admin')
})

test('rejects a token signed with a different secret', () => {
  const token = createSessionToken(payload(), SECRET)
  assert.equal(parseSessionToken(token, 'other-secret', 1_900_000_000), null)
})

test('rejects a tampered payload', () => {
  const token = createSessionToken(payload(), SECRET)
  const [payloadPart, signaturePart] = token.split('.')
  const forgedPayload = Buffer.from(JSON.stringify(payload({ sub: 'attacker' })), 'utf8').toString('base64url')
  assert.equal(parseSessionToken(`${forgedPayload}.${signaturePart}`, SECRET, 1_900_000_000), null)
  assert.ok(payloadPart)
})

test('rejects an expired token', () => {
  const token = createSessionToken(payload({ exp: 1_000 }), SECRET)
  assert.equal(parseSessionToken(token, SECRET, 1_001), null)
})

test('rejects malformed tokens', () => {
  assert.equal(parseSessionToken('', SECRET), null)
  assert.equal(parseSessionToken('no-dot', SECRET), null)
  assert.equal(parseSessionToken('a.b.c', SECRET), null)
})

test('long lived app tokens stay valid for the configured window', () => {
  const now = 1_800_000_000
  const ttl = 180 * 24 * 60 * 60
  const token = createSessionToken(payload({ exp: now + ttl }), SECRET)
  assert.ok(parseSessionToken(token, SECRET, now))
  assert.equal(parseSessionToken(token, SECRET, now + ttl + 1), null)
})

test('reads bearer tokens case-insensitively', () => {
  assert.equal(readBearerTokenFromHeaderValue('Bearer abc.def'), 'abc.def')
  assert.equal(readBearerTokenFromHeaderValue('bearer   abc.def  '), 'abc.def')
  assert.equal(readBearerTokenFromHeaderValue('Basic abc'), null)
  assert.equal(readBearerTokenFromHeaderValue(null), null)
})
