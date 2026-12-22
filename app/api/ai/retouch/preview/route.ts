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

  // Legacy preview uploaded raw/Base64 images through the web process. Fail closed.
  return Response.json({ success: false, error: 'Direct worker preview is not available; update the client.' }, { status: 503 })
}
