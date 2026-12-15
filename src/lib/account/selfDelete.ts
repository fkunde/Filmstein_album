export type AccountActor = {
  id: string
  username: string
  role: 'admin' | 'super_admin'
  isActive: boolean
}

export type AccountDeletionCounts = {
  releasedProjects: number
  removedAssignments: number
}

export type AccountDeletionDeps = {
  verifyActorPassword: (actor: AccountActor, password: string) => Promise<boolean>
  countActiveSuperAdmins: () => Promise<number>
  deleteAccount: (actorId: string) => Promise<AccountDeletionCounts>
}

export type AccountDeletionOutcome =
  | (AccountDeletionCounts & { ok: true; deletedAt: string })
  | { ok: false; status: 400 | 401 | 403 | 409 | 500; error: string }

export type ParsedDeletionRequest =
  | { ok: true; password: string }
  | { ok: false; status: 400; error: string }

export const DELETION_CONFIRMATION_TEXT = 'DELETE'

export function parseAccountDeletionRequest(body: unknown): ParsedDeletionRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'Password is required' }
  }
  const record = body as Record<string, unknown>
  const password = typeof record.password === 'string' ? record.password : ''
  const confirm = typeof record.confirm === 'string' ? record.confirm.trim() : ''

  if (!password) {
    return { ok: false, status: 400, error: 'Password is required' }
  }
  if (confirm !== DELETION_CONFIRMATION_TEXT) {
    return { ok: false, status: 400, error: `Confirmation text must be ${DELETION_CONFIRMATION_TEXT}` }
  }
  return { ok: true, password }
}

// Self-service account deletion (App Store 5.1.1).
// - Only the authenticated account itself is ever operated on: the caller id
//   comes from the verified session, never from the request body.
// - Re-authentication with the current password is required.
// - The last active super_admin cannot be removed (would lock out the studio).
// - Projects/photos are studio/team media: retained, ownership released.
export async function performSelfAccountDeletion(params: {
  actor: AccountActor | null
  body: unknown
  deps: AccountDeletionDeps
  now?: () => Date
}): Promise<AccountDeletionOutcome> {
  const { actor, body, deps } = params
  if (!actor || actor.isActive !== true) {
    return { ok: false, status: 401, error: 'Unauthorized' }
  }

  const parsed = parseAccountDeletionRequest(body)
  if (!parsed.ok) return parsed

  const passwordMatches = await deps.verifyActorPassword(actor, parsed.password)
  if (!passwordMatches) {
    return { ok: false, status: 403, error: 'Invalid password' }
  }

  if (actor.role === 'super_admin') {
    let activeSuperAdmins = 0
    try {
      activeSuperAdmins = await deps.countActiveSuperAdmins()
    } catch {
      activeSuperAdmins = 0
    }
    if (activeSuperAdmins <= 1) {
      return { ok: false, status: 409, error: 'Cannot delete the last super admin account' }
    }
  }

  try {
    const counts = await deps.deleteAccount(actor.id)
    const now = params.now ?? (() => new Date())
    return {
      ok: true,
      releasedProjects: Math.max(0, Number(counts.releasedProjects) || 0),
      removedAssignments: Math.max(0, Number(counts.removedAssignments) || 0),
      deletedAt: now().toISOString(),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('LAST_SUPER_ADMIN')) {
      return { ok: false, status: 409, error: 'Cannot delete the last super admin account' }
    }
    if (message.includes('ACCOUNT_NOT_FOUND')) {
      return { ok: false, status: 401, error: 'Unauthorized' }
    }
    return { ok: false, status: 500, error: 'Server error' }
  }
}
