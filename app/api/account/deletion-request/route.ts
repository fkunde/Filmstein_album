import { invalidateAdminUserCache } from '@/lib/auth/adminStore'
import { clearAdminSession, getAuthenticatedAdminUser } from '@/lib/auth/session'
import {
  performAccountDeletionRequest,
  type AccountActor,
  type AccountDeletionRequestRow,
} from '@/lib/account/accountDeletionRequest'
import { supabase } from '@/lib/supabase/server'

function toIsoString(value: unknown): string {
  if (typeof value === 'string' && value) {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
    return value
  }
  return ''
}

// Account deletion request is intentionally disabled by default until the human
// 14-day processing/follow-up workflow is ready and an operator explicitly enables it.
const ACCOUNT_DELETION_REQUEST_ENABLED = process.env.ACCOUNT_DELETION_REQUEST_ENABLED === '1'

export async function POST(req: Request) {
  if (!ACCOUNT_DELETION_REQUEST_ENABLED) {
    return Response.json(
      { success: false, error: 'Account deletion request is not available on this server' },
      { status: 503 },
    )
  }

  const auth = await getAuthenticatedAdminUser()
  if (!auth) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  const actor: AccountActor = {
    id: auth.id,
    username: auth.username,
    role: auth.role,
    isActive: true,
  }

  const body = await req.json().catch(() => null)

  const outcome = await performAccountDeletionRequest({
    actor,
    body,
    deps: {
      submitRequest: async (candidate, password) => {
        const { data, error } = await supabase.rpc('request_own_account_deletion', {
          input_username: candidate.username,
          input_password: password,
        })
        if (error) throw error
        const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null
        if (!row) throw new Error('ACCOUNT_DELETION_REQUEST_EMPTY')
        const outcome = typeof row.outcome === 'string' ? row.outcome : ''
        if (!outcome) throw new Error('ACCOUNT_DELETION_RPC_OUTDATED')
        if (outcome === 'last_super_admin') throw new Error('LAST_SUPER_ADMIN')
        if (outcome !== 'ok') throw new Error('INVALID_CREDENTIALS')
        const result: AccountDeletionRequestRow = {
          requestId: String(row.request_id ?? ''),
          status: String(row.status ?? 'pending'),
          requestedAt: toIsoString(row.requested_at),
          deletionDueAt: toIsoString(row.deletion_due_at),
          alreadyRequested: row.already_requested === true,
        }
        return result
      },
    },
  })

  if (!outcome.ok) {
    return Response.json({ success: false, error: outcome.error }, { status: outcome.status })
  }

  // The database has already set is_active=false. Drop the short-lived per-process
  // cache entry so existing cookies/Bearer tokens are rejected immediately (401)
  // instead of after the cache TTL, then clear the web cookie when present.
  invalidateAdminUserCache(actor.id)
  try {
    await clearAdminSession()
  } catch {
    // Bearer-token clients (iOS app) have no cookie to clear.
  }

  return Response.json({
    success: true,
    data: {
      requestId: outcome.request.requestId,
      status: outcome.request.status,
      requestedAt: outcome.request.requestedAt,
      deletionDueAt: outcome.request.deletionDueAt,
      alreadyRequested: outcome.request.alreadyRequested,
      // Phase 1 state only. Do not represent this as completed data deletion.
      accountDeactivated: true,
      sessionsInvalidated: true,
      personalDataDeleted: false,
      retained: { projects: true, photos: true, albums: true, collaborators: true, r2: true },
    },
  })
}
