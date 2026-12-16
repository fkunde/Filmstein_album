import { createAdminSession } from '@/lib/auth/session'
import {
  evaluateRegistrationConsent,
  registrationConsentPublicData,
} from '@/lib/auth/registrationConsent'
import {
  isValidRegistrationEmail,
  normalizeRegistrationEmail,
} from '@/lib/auth/registrationEmail'
import { supabase } from '@/lib/supabase/server'

function normalizeNextPath(nextPath: unknown) {
  if (typeof nextPath !== 'string' || !nextPath.startsWith('/')) return '/'
  if (nextPath.startsWith('//')) return '/'
  return nextPath
}

function errorResponse(status: number, code: string, error: string) {
  return Response.json({ success: false, code, error }, { status })
}

export async function GET() {
  return Response.json(
    { success: true, data: registrationConsentPublicData() },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}

export async function POST(req: Request) {
  try {
    const body = await req.json()
    const payload = body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {}
    const username = typeof payload.username === 'string' ? payload.username.trim() : ''
    const password = typeof payload.password === 'string' ? payload.password : ''
    const inviteCode = typeof payload.inviteCode === 'string' ? payload.inviteCode.trim() : ''
    const nextPath = normalizeNextPath(payload.next)

    if (!username || !password || !inviteCode) {
      return Response.json({ success: false, error: 'Username, password, and invite code are required' }, { status: 400 })
    }

    const consent = evaluateRegistrationConsent(payload)
    if (!consent.ok) {
      return errorResponse(consent.status, consent.code, consent.error)
    }

    let email = ''
    if (consent.mode === 'consent') {
      email = normalizeRegistrationEmail(payload.email)
      if (!email) {
        return errorResponse(400, 'EMAIL_REQUIRED', 'Email is required')
      }
      if (!isValidRegistrationEmail(email)) {
        return errorResponse(400, 'EMAIL_INVALID', 'A valid email address is required')
      }
    }

    const rpcName = consent.mode === 'consent'
      ? 'register_admin_user_with_consent'
      : 'register_admin_user'
    const rpcArgs = consent.mode === 'consent'
      ? {
          input_username: username,
          input_password: password,
          input_invite_code: inviteCode,
          input_terms_version: consent.termsVersion,
          input_privacy_version: consent.privacyVersion,
          input_email: email,
        }
      : {
          input_username: username,
          input_password: password,
          input_invite_code: inviteCode,
        }

    const { data, error } = await supabase.rpc(rpcName, rpcArgs)

    if (error) {
      const message = error.message || ''
      if (message.includes('INVITE_CODE_INVALID')) {
        return errorResponse(403, 'INVITE_CODE_INVALID', 'Invalid invite code')
      }
      if (message.includes('USERNAME_TAKEN')) {
        return errorResponse(409, 'USERNAME_TAKEN', 'Username already exists')
      }
      if (message.includes('FIELDS_REQUIRED')) {
        return errorResponse(400, 'FIELDS_REQUIRED', 'Username, password, and invite code are required')
      }
      if (message.includes('CONSENT_REQUIRED')) {
        return errorResponse(400, 'CONSENT_REQUIRED', 'Terms and privacy consent is required')
      }
      if (message.includes('EMAIL_REQUIRED')) {
        return errorResponse(400, 'EMAIL_REQUIRED', 'Email is required')
      }
      if (message.includes('EMAIL_INVALID')) {
        return errorResponse(400, 'EMAIL_INVALID', 'A valid email address is required')
      }
      if (error.code === 'PGRST202' || message.includes('register_admin_user_with_consent')) {
        return errorResponse(503, 'CONSENT_MIGRATION_REQUIRED', 'Registration consent migration is required')
      }
      return Response.json({ success: false, error: message }, { status: 500 })
    }

    const row = Array.isArray(data) ? data[0] : data
    if (!row) {
      return Response.json({ success: false, error: 'Registration failed' }, { status: 500 })
    }

    await createAdminSession({
      id: String(row.id ?? ''),
      shortId: typeof row.short_id === 'string' ? row.short_id : '',
      username: typeof row.username === 'string' ? row.username : username,
      displayName: null,
      role: row.role === 'super_admin' ? 'super_admin' : 'admin',
    })

    if (consent.mode === 'consent') {
      const acceptedAtRaw = typeof row.accepted_at === 'string' ? row.accepted_at : null
      const acceptedAt =
        acceptedAtRaw && !Number.isNaN(Date.parse(acceptedAtRaw))
          ? new Date(acceptedAtRaw).toISOString()
          : null
      return Response.json({
        success: true,
        next: nextPath,
        consent: {
          termsVersion: typeof row.terms_version === 'string' ? row.terms_version : consent.termsVersion,
          privacyVersion: typeof row.privacy_version === 'string' ? row.privacy_version : consent.privacyVersion,
          acceptedAt,
        },
      })
    }

    return Response.json({ success: true, next: nextPath })
  } catch {
    return Response.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
