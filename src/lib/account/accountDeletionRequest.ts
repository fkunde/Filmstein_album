export type AccountActor = {
  id: string
  username: string
  role: 'admin' | 'super_admin'
  isActive: boolean
}

export type AccountDeletionRequestRow = {
  requestId: string
  status: string
  requestedAt: string
  deletionDueAt: string
  alreadyRequested: boolean
}

export type AccountDeletionRequestDeps = {
  verifyActorPassword: (actor: AccountActor, password: string) => Promise<boolean>
  submitRequest: (actor: AccountActor, password: string) => Promise<AccountDeletionRequestRow>
}

export type AccountDeletionRequestOutcome =
  | { ok: true; request: AccountDeletionRequestRow }
  | { ok: false; status: 400 | 401 | 403 | 409 | 500 | 503; error: string }

export const DELETION_REQUEST_CONFIRMATION_TEXT = 'DELETE'

export function parseAccountDeletionRequestBody(body: unknown):
  | { ok: true; password: string }
  | { ok: false; status: 400; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'Password is required' }
  }
  const record = body as Record<string, unknown>
  const password = typeof record.password === 'string' ? record.password : ''
  const confirm = typeof record.confirm === 'string' ? record.confirm.trim() : ''

  if (!password) {
    return { ok: false, status: 400, error: 'Password is required' }
  }
  if (confirm !== DELETION_REQUEST_CONFIRMATION_TEXT) {
    return { ok: false, status: 400, error: `Confirmation text must be ${DELETION_REQUEST_CONFIRMATION_TEXT}` }
  }
  // Only password + confirm are read. Any target user id / adminUser id in the body
  // is deliberately ignored: the actor always comes from the verified session.
  return { ok: true, password }
}

export function mapAccountDeletionRequestError(error: unknown): { status: 403 | 409 | 500 | 503; error: string } {
  let message = ''
  if (error instanceof Error) {
    message = error.message
  } else if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    message = (error as { message: string }).message
  } else {
    message = String(error ?? '')
  }
  if (message.includes('LAST_SUPER_ADMIN')) {
    return { status: 409, error: 'Cannot delete the last active super admin account' }
  }
  if (message.includes('INVALID_CREDENTIALS')) {
    return { status: 403, error: 'Invalid password' }
  }
  if (
    message.includes('PGRST202')
    || message.includes('42883')
    || message.includes('Could not find the function')
    || message.includes('does not exist')
  ) {
    return { status: 503, error: 'Account deletion request is not available on this server' }
  }
  return { status: 500, error: 'Server error' }
}

// Two-phase self-service account deletion request.
// Phase 1 (what this does): verify the signed-in account + current password, record a
// persistent request with a deletion due date, and deactivate the account so sessions
// fail immediately. It never edits profile fields and never touches albums/photos/R2.
// Nothing is deleted automatically; phase 2 is a manual process (out of scope here).
export async function performAccountDeletionRequest(params: {
  actor: AccountActor | null
  body: unknown
  deps: AccountDeletionRequestDeps
}): Promise<AccountDeletionRequestOutcome> {
  const { actor, body, deps } = params
  if (!actor || actor.isActive !== true) {
    return { ok: false, status: 401, error: 'Unauthorized' }
  }

  const parsed = parseAccountDeletionRequestBody(body)
  if (!parsed.ok) return parsed

  let passwordMatches = false
  try {
    passwordMatches = await deps.verifyActorPassword(actor, parsed.password)
  } catch {
    return { ok: false, status: 500, error: 'Server error' }
  }
  if (!passwordMatches) {
    return { ok: false, status: 403, error: 'Invalid password' }
  }

  try {
    const request = await deps.submitRequest(actor, parsed.password)
    return { ok: true, request }
  } catch (error) {
    const mapped = mapAccountDeletionRequestError(error)
    return { ok: false, ...mapped }
  }
}
