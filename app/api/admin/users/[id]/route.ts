import { updateAdminUser, type AdminRole } from '@/lib/auth/adminStore'
import { requireSuperAdminApiAuth } from '@/lib/auth/session'

type RouteContext = { params: Promise<{ id: string }> }

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return ''
}

function normalizeRole(value: unknown): AdminRole | undefined {
  if (value === 'super_admin') return 'super_admin'
  if (value === 'admin') return 'admin'
  return undefined
}

export async function PATCH(req: Request, context: RouteContext) {
  try {
    const auth = await requireSuperAdminApiAuth()
    if (auth instanceof Response) return auth

    const { id } = await context.params
    const body = await req.json().catch(() => ({}))
    const role = normalizeRole(body?.role)
    const isActive = typeof body?.isActive === 'boolean' ? body.isActive : undefined

    if (id === auth.id && isActive === false) {
      return Response.json({ success: false, error: 'You cannot deactivate your own account' }, { status: 400 })
    }
    if (id === auth.id && role === 'admin') {
      return Response.json({ success: false, error: 'You cannot remove your own super admin role' }, { status: 400 })
    }

    const user = await updateAdminUser(id, { role, isActive }, auth.id)
    if (!user) {
      return Response.json({ success: false, error: 'User not found' }, { status: 404 })
    }

    return Response.json({ success: true, data: user })
  } catch (error) {
    const message = getErrorMessage(error)
    if (message.includes('LAST_SUPER_ADMIN')) {
      return Response.json({ success: false, error: 'Cannot remove the last super admin account' }, { status: 409 })
    }
    if (message.includes('CANNOT_DEACTIVATE_SELF')) {
      return Response.json({ success: false, error: 'You cannot deactivate your own account' }, { status: 400 })
    }
    if (message.includes('CANNOT_REMOVE_OWN_SUPER_ADMIN')) {
      return Response.json({ success: false, error: 'You cannot remove your own super admin role' }, { status: 400 })
    }
    if (message.includes('ACCOUNT_DELETION_REQUESTED')) {
      return Response.json(
        { success: false, error: 'Account deletion has been requested; this account cannot be modified' },
        { status: 409 },
      )
    }
    return Response.json({ success: false, error: message || 'Server error' }, { status: 500 })
  }
}
