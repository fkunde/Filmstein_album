import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { type AdminRole, findAdminUserById } from '@/lib/auth/adminStore'
import {
  createSessionToken,
  parseSessionToken,
  readBearerTokenFromHeaderValue,
  type SessionTokenPayload,
} from '@/lib/auth/sessionToken'

export const ADMIN_SESSION_COOKIE = 'snapflare_admin_session'
const ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7
const DEFAULT_APP_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 180
const LOCAL_SESSION_SECRET_PATH = path.join(process.cwd(), 'storage', 'admin-session-secret.txt')

export type AuthenticatedAdminUser = {
  id: string
  shortId: string
  username: string
  displayName: string | null
  role: AdminRole
}

function getOrCreateLocalSessionSecret() {
  if (existsSync(LOCAL_SESSION_SECRET_PATH)) {
    return readFileSync(LOCAL_SESSION_SECRET_PATH, 'utf8').trim()
  }

  mkdirSync(path.dirname(LOCAL_SESSION_SECRET_PATH), { recursive: true })
  const generated = randomBytes(32).toString('base64url')
  writeFileSync(LOCAL_SESSION_SECRET_PATH, generated, 'utf8')
  return generated
}

function getSessionSecret() {
  return process.env.ADMIN_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || getOrCreateLocalSessionSecret()
}

export function getAppAccessTokenTtlSeconds() {
  const raw = Number(process.env.SNAPFLARE_APP_TOKEN_TTL_DAYS)
  const days = Number.isFinite(raw) && raw > 0 ? Math.min(Math.floor(raw), 365) : DEFAULT_APP_TOKEN_TTL_SECONDS / (60 * 60 * 24)
  return days * 60 * 60 * 24
}

export function buildAdminAccessToken(user: AuthenticatedAdminUser, ttlSeconds = ADMIN_SESSION_TTL_SECONDS) {
  const payload: SessionTokenPayload = {
    sub: user.id,
    usr: user.username,
    exp: Math.floor(Date.now() / 1000) + Math.max(60, Math.floor(ttlSeconds)),
    dn: user.displayName ?? null,
  }

  return createSessionToken(payload, getSessionSecret())
}

export function readAppAccessTokenFromRequest(req: Request) {
  const bearer = readBearerTokenFromHeaderValue(req.headers.get('authorization'))
  if (bearer) return bearer
  const customHeader = req.headers.get('x-snapflare-app-token')
  return customHeader?.trim() || null
}

function readAppAccessTokenFromHeaders(headerStore: Headers) {
  const bearer = readBearerTokenFromHeaderValue(headerStore.get('authorization'))
  if (bearer) return bearer
  const customHeader = headerStore.get('x-snapflare-app-token')
  return customHeader?.trim() || null
}

async function readCookieSessionToken() {
  try {
    const cookieStore = await cookies()
    return cookieStore.get(ADMIN_SESSION_COOKIE)?.value || null
  } catch {
    return null
  }
}

async function readHeaderSessionToken() {
  try {
    const headerStore = await headers()
    const token = readAppAccessTokenFromHeaders(headerStore)
    if (process.env.SNAPFLARE_DEBUG_AUTH === '1') {
      console.error('[debug-auth] bearer', token ? `present len=${token.length}` : 'absent')
    }
    return token
  } catch (error) {
    if (process.env.SNAPFLARE_DEBUG_AUTH === '1') {
      console.error('[debug-auth] headers() failed', error instanceof Error ? error.message : error)
    }
    return null
  }
}

async function readSessionPayload() {
  const token = (await readCookieSessionToken()) || (await readHeaderSessionToken())
  if (!token) return null
  return parseSessionToken(token, getSessionSecret())
}

async function resolveAdminUser(payload: SessionTokenPayload): Promise<AuthenticatedAdminUser | null> {
  const adminUser = await findAdminUserById(payload.sub)
  if (!adminUser || adminUser.is_active !== true) {
    return null
  }

  const tokenDisplayName = typeof payload.dn === 'string' && payload.dn.trim() ? payload.dn : null
  return {
    id: adminUser.id,
    shortId: adminUser.short_id,
    username: typeof adminUser.username === 'string' ? adminUser.username : payload.usr,
    displayName: tokenDisplayName,
    role: adminUser.role,
  }
}

export async function getAuthenticatedAdminUser(): Promise<AuthenticatedAdminUser | null> {
  const payload = await readSessionPayload()
  if (!payload) return null
  return resolveAdminUser(payload)
}

export async function getAdminUserFromSessionToken(token: string) {
  const payload = parseSessionToken(token, getSessionSecret())
  if (!payload) return null

  const user = await resolveAdminUser(payload)
  if (!user) return null

  return { user, payload }
}

export async function createAdminSession(user: AuthenticatedAdminUser) {
  const cookieStore = await cookies()
  cookieStore.set(ADMIN_SESSION_COOKIE, buildAdminAccessToken(user, ADMIN_SESSION_TTL_SECONDS), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: ADMIN_SESSION_TTL_SECONDS,
  })
}

export async function clearAdminSession() {
  const cookieStore = await cookies()
  cookieStore.set(ADMIN_SESSION_COOKIE, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: new Date(0),
  })
}

export async function requireAdminPageAuth(nextPath: string) {
  const user = await getAuthenticatedAdminUser()
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(nextPath)}`)
  }
  return user
}

export async function requireAdminApiAuth() {
  const user = await getAuthenticatedAdminUser()
  if (!user) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }
  return user
}

export async function requireSuperAdminPageAuth(nextPath: string) {
  const user = await requireAdminPageAuth(nextPath)
  if (user.role !== 'super_admin') {
    redirect('/dashboard')
  }
  return user
}

export async function requireSuperAdminApiAuth() {
  const user = await requireAdminApiAuth()
  if (user instanceof Response) return user
  if (user.role !== 'super_admin') {
    return Response.json({ success: false, error: 'Forbidden' }, { status: 403 })
  }
  return user
}
