import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isValidRegistrationEmail,
  normalizeRegistrationEmail,
} from '../src/lib/auth/registrationEmail.ts'

test('registration email is trimmed and lowercased', () => {
  assert.equal(normalizeRegistrationEmail('  User.Name+Tag@Example.COM '), 'user.name+tag@example.com')
  assert.equal(normalizeRegistrationEmail(null), '')
  assert.equal(normalizeRegistrationEmail(123), '')
})

test('valid registration emails pass syntax and length checks', () => {
  for (const email of [
    'review@example.com',
    'a.b+tag@sub.example.co.uk',
    'USER@EXAMPLE.ORG',
  ]) {
    assert.equal(isValidRegistrationEmail(email), true, email)
  }
})

test('missing/malformed/overlong registration emails are rejected', () => {
  const local64 = 'a'.repeat(64)
  const local65 = 'a'.repeat(65)
  for (const email of [
    '',
    'plainaddress',
    '@example.com',
    'user@',
    'user@@example.com',
    'user@example',
    'user name@example.com',
    '.user@example.com',
    'user.@example.com',
    'user..name@example.com',
    'user@-example.com',
    'user@example-.com',
    'user@example.c',
    `${local65}@example.com`,
    `${local64}@${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(20)}.com`,
  ]) {
    assert.equal(isValidRegistrationEmail(email), false, email)
  }
  assert.equal(isValidRegistrationEmail(`${local64}@example.com`), true)
})
