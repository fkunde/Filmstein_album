import { authenticateAdminUser } from '@/lib/auth/adminStore'
import { verifyPassword } from '@/lib/auth/password'
import { buildAdminAccessToken, getAppAccessTokenTtlSeconds } from '@/lib/auth/session'

type AttemptRecord = { count: number; resetAt: number }

const WINDOW_MS = 10 * 60 * 1000
const MAX_ATTEMPTS = 8
const attempts = new Map<string, AttemptRecord>()

function getClientKey(req: Request) {
  const forwarded = req.headers.get('x-forwarded-for') || ''
  const ip = forwarded.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown'
  return ip
}

function checkRateLimit(key: string) {
  const now = Date.now()
  const record = attempts.get(key)
  if (!record || record.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS })
    return { allowed: true as const, retryAfterSeconds: 0 }
  }
  if (record.count >= MAX_ATTEMPTS) {
    return { allowed: false as const, retryAfterSeconds: Math.ceil((record.resetAt - now) / 1000) }
  }
  record.count += 1
  return { allowed: true as const, retryAfterSeconds: 0 }
}

export async function POST(req: Request) {
  try {
    const clientKey = getClientKey(req)
    const rateLimit = checkRateLimit(clientKey)
    if (!rateLimit.allowed) {
      return Response.json(
        { success: false, error: 'Too many attempts. Try again later.' },
        { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } },
      )
    }

    const body = await req.json().catch(() => ({}))
    const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : ''
    const password = typeof body?.password === 'string' ? body.password : ''

    if (!username || !password) {
      return Response.json({ success: false, error: 'Username and password are required' }, { status: 400 })
    }

    const adminUser = await authenticateAdminUser(username, password)
    // New hash-free RPC only returns a row after verifying the password in the DB;
    // legacy fallback still returns a hash we verify here.
    const passwordMatches = adminUser?.password ? await verifyPassword(password, adminUser.password) : true

    if (!adminUser || adminUser.is_active !== true || !passwordMatches) {
      return Response.json({ success: false, error: 'Invalid username or password' }, { status: 401 })
    }

    const ttlSeconds = getAppAccessTokenTtlSeconds()
    const token = buildAdminAccessToken(
      {
        id: adminUser.id,
        shortId: adminUser.short_id,
        username: typeof adminUser.username === 'string' ? adminUser.username : username,
        displayName: adminUser.display_name,
        role: adminUser.role,
      },
      ttlSeconds,
    )
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString()

    attempts.delete(clientKey)

    return Response.json({
      success: true,
      data: {
        token,
        tokenType: 'Bearer',
        expiresAt,
        ttlSeconds,
        user: {
          id: adminUser.id,
          shortId: adminUser.short_id,
          username: typeof adminUser.username === 'string' ? adminUser.username : username,
          display_name: adminUser.display_name,
          role: adminUser.role,
        },
      },
    })
  } catch {
    return Response.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
