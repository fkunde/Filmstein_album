import { completeWorkerBatch } from '@/lib/automaticRetouch'
import type { RetouchServicePayload, WorkerCullDecision } from '@/lib/aiRetouch'
import { extractWorkerKeyFromRequest, verifyWorkerKey } from '@/lib/retouchWorkerStore'

export async function POST(req: Request) {
  const rawKey = extractWorkerKeyFromRequest(req)
  if (!(await verifyWorkerKey(rawKey))) {
    return Response.json({ success: false, error: 'Unauthorized worker key' }, { status: 401 })
  }

  try {
    // Bound the bytes read, even when Content-Length is missing or dishonest.
    const reader = req.body?.getReader()
    if (!reader) return Response.json({ success: false, error: 'Missing body' }, { status: 400 })
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 512 * 1024) {
        await reader.cancel().catch(() => {})
        return Response.json({ success: false, error: 'Worker metadata too large' }, { status: 413 })
      }
      chunks.push(value)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      leaseId?: string
      workerName?: string
      engineVersion?: string
      cullDecisions?: WorkerCullDecision[]
      retouchedPhotos?: Array<{ photoId: string; payload: RetouchServicePayload }>
      failedPhotoIds?: string[]
    }
    if (body.retouchedPhotos?.some(p => typeof p.payload?.image_base64 === 'string')) return Response.json({ success: false, error: 'Base64 image results are disabled' }, { status: 415 })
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
