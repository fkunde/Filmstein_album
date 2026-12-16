export type RegistrationConsentPolicy = {
  termsVersion: string | null
  privacyVersion: string | null
  termsUrl: string | null
  privacyUrl: string | null
  published: boolean
  legacyRegistrationAllowed: boolean
}

export type RegistrationConsentErrorCode =
  | 'CONSENT_REQUIRED'
  | 'CONSENT_NOT_ACCEPTED'
  | 'CONSENT_VERSION_EXPIRED'
  | 'CONSENT_POLICY_UNAVAILABLE'
  | 'CONSENT_CLIENT_TIME_FORBIDDEN'
  | 'CONSENT_INVALID'

export type RegistrationConsentEvaluation =
  | { ok: true; mode: 'legacy' }
  | { ok: true; mode: 'consent'; termsVersion: string; privacyVersion: string }
  | { ok: false; code: RegistrationConsentErrorCode; status: number; error: string }

function envValue(name: string): string | null {
  const value = process.env[name]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export const DEFAULT_TERMS_URL = 'https://filmstein.com/app-terms/'
export const DEFAULT_PRIVACY_URL = 'https://filmstein.com/app-privacy/'

export function getRegistrationConsentPolicy(): RegistrationConsentPolicy {
  const termsVersion = envValue('SNAPFLARE_TERMS_VERSION')
  const privacyVersion = envValue('SNAPFLARE_PRIVACY_VERSION')
  const legacyFlag = (envValue('SNAPFLARE_REGISTRATION_LEGACY_ALLOWED') || '1').toLowerCase()
  return {
    termsVersion,
    privacyVersion,
    termsUrl: envValue('SNAPFLARE_TERMS_URL') || DEFAULT_TERMS_URL,
    privacyUrl: envValue('SNAPFLARE_PRIVACY_URL') || DEFAULT_PRIVACY_URL,
    published: Boolean(termsVersion && privacyVersion),
    legacyRegistrationAllowed: !['0', 'false', 'off', 'no'].includes(legacyFlag),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

const CONSENT_PROTOCOL_KEYS = [
  'consent',
  'termsVersion',
  'privacyVersion',
  'acceptedTerms',
  'acceptedPrivacy',
  'termsAccepted',
  'privacyAccepted',
  'acceptedAt',
  'accepted_at',
  'email',
] as const

export function hasRegistrationConsentFields(body: Record<string, unknown>): boolean {
  return CONSENT_PROTOCOL_KEYS.some((key) => hasOwn(body, key))
}

export function evaluateRegistrationConsent(
  body: Record<string, unknown>,
  policy: RegistrationConsentPolicy = getRegistrationConsentPolicy(),
): RegistrationConsentEvaluation {
  if (!hasRegistrationConsentFields(body)) {
    if (policy.legacyRegistrationAllowed) return { ok: true, mode: 'legacy' }
    return {
      ok: false,
      code: 'CONSENT_REQUIRED',
      status: 400,
      error: 'Terms and privacy consent is required',
    }
  }

  if (hasOwn(body, 'acceptedAt') || hasOwn(body, 'accepted_at')) {
    return {
      ok: false,
      code: 'CONSENT_CLIENT_TIME_FORBIDDEN',
      status: 400,
      error: 'Consent timestamp is recorded by the server',
    }
  }

  const consent = body.consent
  if (!isRecord(consent)) {
    return {
      ok: false,
      code: 'CONSENT_REQUIRED',
      status: 400,
      error: 'Terms and privacy consent is required',
    }
  }

  if (hasOwn(consent, 'acceptedAt') || hasOwn(consent, 'accepted_at')) {
    return {
      ok: false,
      code: 'CONSENT_CLIENT_TIME_FORBIDDEN',
      status: 400,
      error: 'Consent timestamp is recorded by the server',
    }
  }

  const acceptedTerms = consent.acceptedTerms ?? consent.termsAccepted
  const acceptedPrivacy = consent.acceptedPrivacy ?? consent.privacyAccepted
  if (acceptedTerms !== true || acceptedPrivacy !== true) {
    return {
      ok: false,
      code: 'CONSENT_NOT_ACCEPTED',
      status: 400,
      error: 'Both terms and privacy consent must be accepted',
    }
  }

  const termsVersion = typeof consent.termsVersion === 'string' ? consent.termsVersion.trim() : ''
  const privacyVersion = typeof consent.privacyVersion === 'string' ? consent.privacyVersion.trim() : ''
  if (!termsVersion || !privacyVersion) {
    return {
      ok: false,
      code: 'CONSENT_REQUIRED',
      status: 400,
      error: 'Terms and privacy versions are required',
    }
  }

  if (!policy.published || !policy.termsVersion || !policy.privacyVersion) {
    return {
      ok: false,
      code: 'CONSENT_POLICY_UNAVAILABLE',
      status: 503,
      error: 'Registration consent policy is not configured',
    }
  }

  if (termsVersion !== policy.termsVersion || privacyVersion !== policy.privacyVersion) {
    return {
      ok: false,
      code: 'CONSENT_VERSION_EXPIRED',
      status: 409,
      error: 'Terms or privacy policy version is outdated',
    }
  }

  return { ok: true, mode: 'consent', termsVersion: policy.termsVersion, privacyVersion: policy.privacyVersion }
}

export function registrationConsentPublicData(policy = getRegistrationConsentPolicy()) {
  return {
    termsVersion: policy.published ? policy.termsVersion : null,
    privacyVersion: policy.published ? policy.privacyVersion : null,
    termsUrl: policy.termsUrl,
    privacyUrl: policy.privacyUrl,
    published: policy.published,
    legacyRegistrationAllowed: policy.legacyRegistrationAllowed,
  }
}
