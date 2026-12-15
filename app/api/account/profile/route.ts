import { invalidateAdminUserCache } from '@/lib/auth/adminStore'
import {
  buildAdminAccessToken,
  createAdminSession,
  getAppAccessTokenTtlSeconds,
  getAuthenticatedAdminUser,
} from '@/lib/auth/session'
import { parseAccountProfileUpdate } from '@/lib/account/accountProfile'
import { supabase } from '@/lib/supabase/server'

function mapProfileError(error: unknown): { status: 403 | 500 | 503; error: string } {
  let message = ''
  if (error instanceof Error) {
    message = error.message
  } else if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    message = (error as { message: string }).message
  } else {
    message = String(error ?? '')
  }
  if (message.includes('INVALID_DISPLAY_NAME')) {
    return { status: 403, error: 'Invalid password' }
  }
  if (message.includes('INVALID_CREDENTIALS')) {
    return { status: 403, error: 'Invalid password' }
  }
  if (
    message.includes('PGRST202')
    || message.includes('42883')
    || message.includes('Could not find the function')
    || message.includes('does not exist')
    || message.includes('ACCOUNT_PROFILE_RPC_OUTDATED')
  ) {
    return { status: 503, error: 'Profile update is not available on this server' }
  }
  return { status: 500, error: 'Server error' }
}

export async function PATCH(req: Request) {
  const auth = await getAuthenticatedAdminUser()
  if (!auth) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json().catch(() => null)
  const parsed = parseAccountProfileUpdate(body)
  if (!parsed.ok) {
    return Response.json({ success: false, error: parsed.error }, { status: parsed.status })
  }

  try {
    // The database RPC verifies the account's own username + current password (with
    // DB-side failed-attempt throttling) and updates only display_name. No target id is
    // sent; auth.username comes from the verified session, never from the request body.
    const { data, error } = await supabase.rpc('update_own_admin_display_name', {
      input_username: auth.username,
      input_password: parsed.password,
      input_display_name: parsed.displayName,
    })
    if (error) {
      const mapped = mapProfileError(error)
      return Response.json({ success: false, error: mapped.error }, { status: mapped.status })
    }
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null
    if (!row) {
      throw new Error('ACCOUNT_PROFILE_RPC_OUTDATED')
    }
    const outcome = typeof row.outcome === 'string' ? row.outcome : ''
    if (!outcome) throw new Error('ACCOUNT_PROFILE_RPC_OUTDATED')
    if (outcome === 'invalid_credentials') {
      return Response.json({ success: false, error: 'Invalid password' }, { status: 403 })
    }
    if (outcome !== 'ok') {
      return Response.json({ success: false, error: 'Display name must be between 1 and 80 characters' }, { status: 400 })
    }

    const updatedUser = {
      id: String(row.id ?? auth.id),
      shortId: String(row.short_id ?? auth.shortId),
      username: String(row.username ?? auth.username),
      displayName: typeof row.display_name === 'string' && row.display_name.trim() ? row.display_name : null,
      role: row.role === 'super_admin' ? 'super_admin' as const : 'admin' as const,
    }
    invalidateAdminUserCache(auth.id)

    // Session responses read display_name from the signed session-token snapshot (no
    // public by-ID profile read), so refresh the token/cookie with the new name.
    const ttlSeconds = getAppAccessTokenTtlSeconds()
    const token = buildAdminAccessToken(updatedUser, ttlSeconds)
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString()
    try {
      await createAdminSession(updatedUser)
    } catch {
      // Bearer-token clients (iOS) use the returned token; no cookie is needed.
    }

    return Response.json({
      success: true,
      data: {
        user: {
          id: updatedUser.id,
          shortId: updatedUser.shortId,
          username: updatedUser.username,
          display_name: updatedUser.displayName,
          role: updatedUser.role,
        },
        token,
        tokenType: 'Bearer',
        expiresAt,
        ttlSeconds,
      },
    })
  } catch (error) {
    const mapped = mapProfileError(error)
    return Response.json({ success: false, error: mapped.error }, { status: mapped.status })
  }
}
