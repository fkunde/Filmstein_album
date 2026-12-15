import { claimWorkerBatch } from '@/lib/automaticRetouch'
import { extractWorkerKeyFromRequest, verifyWorkerKey } from '@/lib/retouchWorkerStore'

export async function POST(req: Request) {
  const rawKey = extractWorkerKeyFromRequest(req)
  if (!(await verifyWorkerKey(rawKey))) {
    return Response.json({ success: false, error: 'Unauthorized worker key' }, { status: 401 })
  }

  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const workerName = typeof body.workerName === 'string' && body.workerName.trim() ? body.workerName.trim() : 'Mac Worker'
    const engineVersion = typeof body.engineVersion === 'string' && body.engineVersion.trim() ? body.engineVersion.trim() : 'v5.1.2'

    const job = await claimWorkerBatch(workerName, engineVersion)
    return Response.json(
      {
        success: true,
        job,
        pollAfterMs: job ? 500 : 6000,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return Response.json(
      { success: false, error: err instanceof Error ? err.message : 'Claim failed' },
      { status: 500 },
    )
  }
}
