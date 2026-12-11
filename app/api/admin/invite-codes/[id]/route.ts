import { setAdminInviteCodeActive } from '@/lib/auth/adminStore'
import { requireSuperAdminApiAuth } from '@/lib/auth/session'

type RouteContext = { params: Promise<{ id: string }> }

function getErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return 'Invite code data is unavailable'
}

export async function PATCH(req: Request, context: RouteContext) {
  try {
    const auth = await requireSuperAdminApiAuth()
    if (auth instanceof Response) return auth

    const { id } = await context.params
    const body = await req.json().catch(() => ({}))
    const isActive = typeof body?.isActive === 'boolean' ? body.isActive : null

    if (isActive === null) {
      return Response.json({ success: false, error: 'isActive (boolean) is required' }, { status: 400 })
    }

    const inviteCode = await setAdminInviteCodeActive(id, isActive, auth.id)
    if (!inviteCode) {
      return Response.json({ success: false, error: 'Invite code not found' }, { status: 404 })
    }

    return Response.json({ success: true, data: inviteCode })
  } catch (error) {
    const message = getErrorMessage(error)
    if (message.includes('CODE_EXHAUSTED')) {
      return Response.json({ success: false, error: 'Invite code has no uses left' }, { status: 409 })
    }
    return Response.json({ success: false, error: message }, { status: 500 })
  }
}
