import {completeWorkerBatch} from '@/lib/automaticRetouch'
import {identity,prepareWorker} from '@/lib/aiWorkerTransport'
import { extractWorkerKeyFromRequest, recordWorkerHeartbeat, verifyWorkerKey } from '@/lib/retouchWorkerStore'

export async function workerRequest(req: Request, prepare:boolean) {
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
      if (size > 64 * 1024) {
        await reader.cancel().catch(() => {})
        return Response.json({ success: false, error: 'Worker metadata too large' }, { status: 413 })
      }
      chunks.push(value)
    }
    const json=Buffer.concat(chunks).toString('utf8')
    if(/image_base64|staged_object_key/i.test(json))return Response.json({success:false},{status:415})
    if(req.headers.get('x-snapflare-protocol')!=='r2-v2')return Response.json({success:false},{status:426})
    const body=JSON.parse(json)
    const worker=identity(rawKey,body.workerName,body.engineVersion)
    const result=prepare?{uploads:await prepareWorker(body,worker)}:await completeWorkerBatch(body,worker)
    // A worker processing a long lease may not claim again for minutes;
    // validated prepare/completion traffic is an actual heartbeat, no polling.
    recordWorkerHeartbeat(body.workerName,body.engineVersion)
    return Response.json({success:true,...result},{headers:{'Cache-Control':'private, no-store'}})
  } catch {
    return Response.json({success:false,error:'Invalid or expired lease, asset or result'},{status:409})
  }
}
