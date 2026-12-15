import { getAccountServiceClient } from '@/lib/account/accountAdminClient'
import { getAuthenticatedAdminUser } from '@/lib/auth/session'

export async function GET() {
  const auth = await getAuthenticatedAdminUser()
  if (!auth) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  const client = getAccountServiceClient()
  if (!client) {
    return Response.json({ success: false, error: 'Account deletion is not configured on this server' }, { status: 503 })
  }

  try {
    const { data, error } = await client.rpc('get_admin_account_deletion_impact', {
      input_admin_user_id: auth.id,
    })
    if (error) {
      return Response.json({ success: false, error: error.message }, { status: 500 })
    }
    const row = Array.isArray(data) ? data[0] : data
    return Response.json({
      success: true,
      data: {
        ownedProjects: Number(row?.owned_projects) || 0,
        assignedProjects: Number(row?.assigned_projects) || 0,
        activeSuperAdmins: Number(row?.active_super_admins) || 0,
        policy: { projectsRetained: true, photosRetained: true },
      },
    })
  } catch {
    return Response.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
