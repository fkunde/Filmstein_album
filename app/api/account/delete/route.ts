import { authenticateAdminUser, invalidateAdminUserCache } from '@/lib/auth/adminStore'
import { verifyPassword } from '@/lib/auth/password'
import { clearAdminSession, getAuthenticatedAdminUser } from '@/lib/auth/session'
import { getAccountServiceClient } from '@/lib/account/accountAdminClient'
import { performSelfAccountDeletion, type AccountActor } from '@/lib/account/selfDelete'

export async function POST(req: Request) {
  const auth = await getAuthenticatedAdminUser()
  if (!auth) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  const client = getAccountServiceClient()
  if (!client) {
    return Response.json({ success: false, error: 'Account deletion is not configured on this server' }, { status: 503 })
  }

  const body = await req.json().catch(() => null)
  const actor: AccountActor = {
    id: auth.id,
    username: auth.username,
    role: auth.role,
    isActive: true,
  }

  const outcome = await performSelfAccountDeletion({
    actor,
    body,
    deps: {
      verifyActorPassword: async (candidate, password) => {
        const adminUser = await authenticateAdminUser(candidate.username, password)
        const passwordMatches = adminUser?.password ? await verifyPassword(password, adminUser.password) : false
        return Boolean(adminUser && adminUser.id === candidate.id && adminUser.is_active === true && passwordMatches)
      },
      countActiveSuperAdmins: async () => {
        const { data, error } = await client.rpc('get_admin_account_deletion_impact', {
          input_admin_user_id: actor.id,
        })
        if (error) throw error
        const row = Array.isArray(data) ? data[0] : data
        return Number(row?.active_super_admins) || 0
      },
      deleteAccount: async (actorId) => {
        const { data, error } = await client.rpc('delete_own_admin_account', {
          input_admin_user_id: actorId,
        })
        if (error) throw new Error(error.message)
        const row = Array.isArray(data) ? data[0] : data
        return {
          releasedProjects: Number(row?.released_projects) || 0,
          removedAssignments: Number(row?.removed_assignments) || 0,
        }
      },
    },
  })

  if (!outcome.ok) {
    return Response.json({ success: false, error: outcome.error }, { status: outcome.status })
  }

  // Drop the short-lived admin-user cache entry so existing cookies/Bearer
  // tokens for the deleted account are rejected immediately (401), not after
  // the cache TTL.
  invalidateAdminUserCache(actor.id)

  try {
    await clearAdminSession()
  } catch {
    // Bearer-token clients have no cookie to clear.
  }

  return Response.json({
    success: true,
    data: {
      deleted: true,
      deletedAt: outcome.deletedAt,
      releasedProjects: outcome.releasedProjects,
      removedAssignments: outcome.removedAssignments,
      retained: { projects: true, photos: true },
    },
  })
}
