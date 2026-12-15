import { invalidateAdminUserCache } from '@/lib/auth/adminStore'
import { getAuthenticatedAdminUser } from '@/lib/auth/session'
import { validateDisplayNameInput } from '@/lib/account/accountProfile'
import { supabase } from '@/lib/supabase/server'

function mapProfileError(error: unknown): { status: 400 | 401 | 500 | 503; error: string } {
  let message = ''
  if (error instanceof Error) {
    message = error.message
  } else if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    message = (error as { message: string }).message
  } else {
    message = String(error ?? '')
  }
  if (message.includes('INVALID_DISPLAY_NAME')) {
    return { status: 400, error: 'Display name must be between 1 and 80 characters' }
  }
  if (message.includes('ACCOUNT_UNAVAILABLE')) {
    return { status: 401, error: 'Unauthorized' }
  }
  if (
    message.includes('PGRST202')
    || message.includes('42883')
    || message.includes('Could not find the function')
    || message.includes('does not exist')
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
  const parsed = validateDisplayNameInput(body)
  if (!parsed.ok) {
    return Response.json({ success: false, error: parsed.error }, { status: parsed.status })
  }

  try {
    // Only update the signed-in account: auth.id comes from the verified session, never
    // from the request body. username/short_id/password/role are never touched.
    const { data, error } = await supabase.rpc('update_own_admin_display_name', {
      input_admin_user_id: auth.id,
      input_display_name: parsed.displayName,
    })
    if (error) {
      const mapped = mapProfileError(error)
      return Response.json({ success: false, error: mapped.error }, { status: mapped.status })
    }
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null
    if (!row) {
      return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
    }

    invalidateAdminUserCache(auth.id)

    return Response.json({
      success: true,
      data: {
        user: {
          id: String(row.id ?? auth.id),
          shortId: String(row.short_id ?? auth.shortId),
          username: String(row.username ?? auth.username),
          display_name: typeof row.display_name === 'string' && row.display_name.trim() ? row.display_name : null,
          role: row.role === 'super_admin' ? 'super_admin' : 'admin',
        },
      },
    })
  } catch {
    return Response.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
