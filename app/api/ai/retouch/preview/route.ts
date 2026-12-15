import { requireAdminApiAuth } from '@/lib/auth/session'
import {
  checkRetouchServiceHealth,
  getRetouchServiceBaseUrl,
  getRetouchServiceHeaders,
} from '@/lib/aiRetouch'

/**
 * Lightweight authenticated proxy for iOS / Admin single-photo instant AI retouch preview
 * (does NOT write to R2 or Postgres; ideal for previewing a local photo before uploading).
 *
 * Auth: Admin cookie OR `Authorization: Bearer <app_token>` OR `X-Snapflare-App-Token`.
 * Accepts:
 *   - Raw binary JPEG (`Content-Type: image/jpeg`) + optional query params:
 *       preset (default: clean_tech_cool), intensity (1.0 | 1.35), enable_crop_2a (true/false),
 *       enable_screen_moire (true/false), max_edge (default: 1920), return_mode (jpeg | json_b64)
 *   - OR JSON body (`Content-Type: application/json`) with `image_base64` + options.
 */
export async function POST(req: Request) {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    const health = await checkRetouchServiceHealth()
    if (health.disabled) {
      return Response.json(
        { success: false, error: 'AI retouch processing is paused on this server.' },
        { status: 503 },
      )
    }
    if (!health.online) {
      return Response.json(
        { success: false, error: `AI retouch service offline (${health.baseUrl})` },
        { status: 503 },
      )
    }

    const url = new URL(req.url)
    const contentType = req.headers.get('content-type') || 'image/jpeg'
    const upstreamUrl = `${getRetouchServiceBaseUrl()}/v1/retouch${url.search}`
    const bodyBuf = Buffer.from(await req.arrayBuffer())
    if (bodyBuf.length === 0 || bodyBuf.length > 35 * 1024 * 1024) {
      return Response.json({ success: false, error: 'Invalid payload size (max 35MB)' }, { status: 400 })
    }

    const upstream = await fetch(upstreamUrl, {
      method: 'POST',
      headers: getRetouchServiceHeaders({ 'Content-Type': contentType }),
      body: bodyBuf,
      cache: 'no-store',
    })

    const resContentType = upstream.headers.get('content-type') || 'application/json'
    const resBuf = Buffer.from(await upstream.arrayBuffer())
    const headers = new Headers({
      'Content-Type': resContentType,
      'Cache-Control': 'private, no-store',
    })
    for (const h of ['x-snapflare-engine', 'x-snapflare-timing-ms', 'x-snapflare-qc-passed']) {
      const val = upstream.headers.get(h)
      if (val) headers.set(h, val)
    }
    return new Response(resBuf, { status: upstream.status, headers })
  } catch (err) {
    return Response.json(
      { success: false, error: err instanceof Error ? err.message : 'Preview retouch failed' },
      { status: 500 },
    )
  }
}
