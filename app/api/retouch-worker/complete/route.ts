import { completeWorkerBatch } from '@/lib/automaticRetouch'
import type { RetouchServicePayload, WorkerCullDecision } from '@/lib/aiRetouch'
import { extractWorkerKeyFromRequest, verifyWorkerKey } from '@/lib/retouchWorkerStore'

export async function POST(req: Request) {
  const rawKey = extractWorkerKeyFromRequest(req)
  if (!(await verifyWorkerKey(rawKey))) {
    return Response.json({ success: false, error: 'Unauthorized worker key' }, { status: 401 })
  }

  try {
    const body = (await req.json()) as {
      leaseId?: string
      workerName?: string
      engineVersion?: string
      cullDecisions?: WorkerCullDecision[]
      retouchedPhotos?: Array<{ photoId: string; payload: RetouchServicePayload }>
      failedPhotoIds?: string[]
    }
    if (!body?.leaseId || typeof body.leaseId !== 'string') {
      return Response.json({ success: false, error: 'Missing leaseId' }, { status: 400 })
    }

    const result = await completeWorkerBatch({
      leaseId: body.leaseId,
      workerName: body.workerName,
      engineVersion: body.engineVersion,
      cullDecisions: body.cullDecisions,
      retouchedPhotos: body.retouchedPhotos,
      failedPhotoIds: body.failedPhotoIds,
    })

    return Response.json(
      { success: true, ...result },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Complete failed'
    const status = message.includes('Lease expired') ? 409 : 500
    return Response.json({ success: false, error: message }, { status })
  }
}
