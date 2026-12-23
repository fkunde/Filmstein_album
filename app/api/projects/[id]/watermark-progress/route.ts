import { requireAdminApiAuth } from '@/lib/auth/session'
import { getProjectPermissionContext } from '@/lib/auth/projectPermissions'
import { readWatermarkProgress } from '@/lib/watermarkProgressPg'

type Context = { params: Promise<{ id: string }> }
export async function GET(_request: Request, { params }: Context) {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth
  const { id } = await params
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return Response.json({}, { status: 400 })
  if (!(await getProjectPermissionContext(auth, id)).canManageProject) return Response.json({}, { status: 403 })
  if (process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED !== 'true') return Response.json({ enabled: false }, { headers: { 'Cache-Control': 'no-store' } })
  try {
    const progress = await readWatermarkProgress(id)
    return Response.json({ enabled: true, progress }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return Response.json({ error: 'Watermark progress unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
}
