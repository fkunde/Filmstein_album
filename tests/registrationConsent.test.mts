import assert from 'node:assert/strict'
import test from 'node:test'

import {
  evaluateRegistrationConsent,
  getRegistrationConsentPolicy,
  registrationConsentPublicData,
} from '../src/lib/auth/registrationConsent.ts'

const policy = {
  termsVersion: 'terms-test-1',
  privacyVersion: 'privacy-test-1',
  termsUrl: 'https://example.invalid/terms',
  privacyUrl: 'https://example.invalid/privacy',
  published: true,
  legacyRegistrationAllowed: true,
}

test('legacy registration without consent fields is allowed in phase 1', () => {
  const result = evaluateRegistrationConsent({ username: 'u', password: 'p', inviteCode: 'c' }, policy)
  assert.deepEqual(result, { ok: true, mode: 'legacy' })
})

test('a request carrying email without consent is treated as new protocol and rejected', () => {
  const result = evaluateRegistrationConsent(
    { username: 'u', password: 'p', inviteCode: 'c', email: 'review@example.com' },
    policy,
  )
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'CONSENT_REQUIRED')
})

test('strict phase rejects legacy registration without consent fields', () => {
  const result = evaluateRegistrationConsent(
    { username: 'u', password: 'p', inviteCode: 'c' },
    { ...policy, legacyRegistrationAllowed: false },
  )
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.code, 'CONSENT_REQUIRED')
    assert.equal(result.status, 400)
  }
})

test('both accepted flags and exact server versions are required', () => {
  const body = (overrides: Record<string, unknown> = {}) => ({
    consent: {
      termsVersion: 'terms-test-1',
      privacyVersion: 'privacy-test-1',
      acceptedTerms: true,
      acceptedPrivacy: true,
      ...overrides,
    },
  })
  assert.deepEqual(evaluateRegistrationConsent(body(), policy), {
    ok: true,
    mode: 'consent',
    termsVersion: 'terms-test-1',
    privacyVersion: 'privacy-test-1',
  })

  for (const overrides of [
    { acceptedTerms: false },
    { acceptedPrivacy: false },
    { termsVersion: '' },
    { privacyVersion: '' },
  ]) {
    const result = evaluateRegistrationConsent(body(overrides), policy)
    assert.equal(result.ok, false)
  }

  const expired = evaluateRegistrationConsent(body({ privacyVersion: 'privacy-old' }), policy)
  assert.equal(expired.ok, false)
  if (!expired.ok) {
    assert.equal(expired.code, 'CONSENT_VERSION_EXPIRED')
    assert.equal(expired.status, 409)
  }
})

test('client-supplied consent timestamps are rejected instead of trusted', () => {
  const top = evaluateRegistrationConsent(
    { acceptedAt: '2000-01-01T00:00:00Z', consent: { termsVersion: 'terms-test-1', privacyVersion: 'privacy-test-1', acceptedTerms: true, acceptedPrivacy: true } },
    policy,
  )
  assert.equal(top.ok, false)
  if (!top.ok) assert.equal(top.code, 'CONSENT_CLIENT_TIME_FORBIDDEN')

  const nested = evaluateRegistrationConsent(
    { consent: { acceptedAt: '2000-01-01T00:00:00Z', termsVersion: 'terms-test-1', privacyVersion: 'privacy-test-1', acceptedTerms: true, acceptedPrivacy: true } },
    policy,
  )
  assert.equal(nested.ok, false)
  if (!nested.ok) assert.equal(nested.code, 'CONSENT_CLIENT_TIME_FORBIDDEN')
})

test('policy is published only when both versions are configured and URLs stay optional', () => {
  const previous = {
    t: process.env.SNAPFLARE_TERMS_VERSION,
    p: process.env.SNAPFLARE_PRIVACY_VERSION,
    tu: process.env.SNAPFLARE_TERMS_URL,
    pu: process.env.SNAPFLARE_PRIVACY_URL,
    legacy: process.env.SNAPFLARE_REGISTRATION_LEGACY_ALLOWED,
  }
  try {
    process.env.SNAPFLARE_TERMS_VERSION = 'terms-test-1'
    delete process.env.SNAPFLARE_PRIVACY_VERSION
    delete process.env.SNAPFLARE_TERMS_URL
    delete process.env.SNAPFLARE_PRIVACY_URL
    delete process.env.SNAPFLARE_REGISTRATION_LEGACY_ALLOWED
    assert.equal(getRegistrationConsentPolicy().published, false)
    assert.equal(getRegistrationConsentPolicy().legacyRegistrationAllowed, true)
    assert.equal(registrationConsentPublicData().termsVersion, null)
    assert.equal(registrationConsentPublicData().termsUrl, 'https://filmstein.com/app-terms/')
    assert.equal(registrationConsentPublicData().privacyUrl, 'https://filmstein.com/app-privacy/')

    process.env.SNAPFLARE_PRIVACY_VERSION = 'privacy-test-1'
    process.env.SNAPFLARE_REGISTRATION_LEGACY_ALLOWED = '0'
    const p = getRegistrationConsentPolicy()
    assert.equal(p.published, true)
    assert.equal(p.legacyRegistrationAllowed, false)
    assert.equal(p.termsUrl, 'https://filmstein.com/app-terms/')
    assert.equal(p.privacyUrl, 'https://filmstein.com/app-privacy/')
    assert.deepEqual(registrationConsentPublicData(p), {
      termsVersion: 'terms-test-1',
      privacyVersion: 'privacy-test-1',
      termsUrl: 'https://filmstein.com/app-terms/',
      privacyUrl: 'https://filmstein.com/app-privacy/',
      published: true,
      legacyRegistrationAllowed: false,
    })

    process.env.SNAPFLARE_TERMS_URL = 'https://example.invalid/terms-override'
    assert.equal(getRegistrationConsentPolicy().termsUrl, 'https://example.invalid/terms-override')
  } finally {
    for (const [key, value] of Object.entries({
      SNAPFLARE_TERMS_VERSION: previous.t,
      SNAPFLARE_PRIVACY_VERSION: previous.p,
      SNAPFLARE_TERMS_URL: previous.tu,
      SNAPFLARE_PRIVACY_URL: previous.pu,
      SNAPFLARE_REGISTRATION_LEGACY_ALLOWED: previous.legacy,
    })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
