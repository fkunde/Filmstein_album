import {isRetouchBatchSize,RETOUCH_BATCH_DEFAULT,RETOUCH_BATCH_MAX} from '@/lib/photoJobQueue'
import {identity} from '@/lib/aiWorkerTransport'
import { claimWorkerBatch } from '@/lib/automaticRetouch'
import { extractWorkerKeyFromRequest, verifyWorkerKey } from '@/lib/retouchWorkerStore'

export async function POST(req: Request) {
  const rawKey = extractWorkerKeyFromRequest(req)
  if (!(await verifyWorkerKey(rawKey))) {
    return Response.json({ success: false, error: 'Unauthorized worker key' }, { status: 401 })
  }

  try {
    // Reject image payloads before parsing; Content-Length may be absent or false.
    const reader = req.body?.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    if (reader) for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 16 * 1024) {
        await reader.cancel().catch(() => {})
        return Response.json({ success: false, error: 'Worker metadata too large' }, { status: 413 })
      }
      chunks.push(value)
    }
    let body: Record<string, unknown>
    try { body = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {} }
    catch { return Response.json({ success: false, error: 'Invalid metadata' }, { status: 400 }) }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'workerName' && k !== 'engineVersion' && k !== 'retouchBatchSize' && k !== 'captureOrderingV1') ||
      (body.workerName !== undefined && (typeof body.workerName !== 'string' || body.workerName.length > 128)) ||
      (body.engineVersion !== undefined && (typeof body.engineVersion !== 'string' || body.engineVersion.length > 128)) ||
      (body.retouchBatchSize !== undefined && !isRetouchBatchSize(body.retouchBatchSize)) ||
      (body.captureOrderingV1 !== undefined && body.captureOrderingV1 !== true))
      return Response.json({ success: false, error: 'Invalid metadata' }, { status: 400 })
    const workerName = typeof body.workerName === 'string' && body.workerName.trim() ? body.workerName.trim() : 'Mac Worker'
    const engineVersion = typeof body.engineVersion === 'string' && body.engineVersion.trim() ? body.engineVersion.trim() : 'v5.1.2'

    if(req.headers.get('x-snapflare-protocol')!=='r2-v2')
      return Response.json({success:false,error:'Upgrade worker to r2-v2'},{status:426})
    const retouchBatchSize = isRetouchBatchSize(body.retouchBatchSize) ? body.retouchBatchSize : RETOUCH_BATCH_DEFAULT
    const job = await claimWorkerBatch(workerName, engineVersion,identity(rawKey,workerName,engineVersion),retouchBatchSize,body.captureOrderingV1===true)
    return Response.json(
      {
        success: true,
        capabilities: { retouchBatchSizeMax: RETOUCH_BATCH_MAX, partialRetouchComplete: true, captureOrderingV1: true },
        job,
        pollAfterMs: job ? 500 : 6000,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch {
    return Response.json(
      { success: false, error: 'Claim failed' },
      { status: 500 },
    )
  }
}
