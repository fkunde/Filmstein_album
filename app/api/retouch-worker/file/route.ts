import { readOriginalPhotoBufferForWorker } from '@/lib/aiRetouch'
import { extractWorkerKeyFromRequest, verifyWorkerKey } from '@/lib/retouchWorkerStore'

export async function GET(req: Request) {
  const rawKey = extractWorkerKeyFromRequest(req)
  if (!(await verifyWorkerKey(rawKey))) {
    return Response.json({ success: false, error: 'Unauthorized worker key' }, { status: 401 })
  }

  try {
    const url = new URL(req.url)
    const projectId = (url.searchParams.get('projectId') || '').trim()
    const photoId = (url.searchParams.get('photoId') || '').trim()
    if (!projectId || !photoId) {
      return Response.json({ success: false, error: 'Missing projectId or photoId' }, { status: 400 })
    }

    const { buffer, mimeType } = await readOriginalPhotoBufferForWorker(projectId, photoId, url.searchParams.get('cullOnly') === '1')
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(buffer.length),
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (err) {
    return Response.json(
      { success: false, error: err instanceof Error ? err.message : 'File read failed' },
      { status: 404 },
    )
  }
}
