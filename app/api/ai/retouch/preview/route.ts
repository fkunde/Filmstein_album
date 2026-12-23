import { requireAdminApiAuth } from '@/lib/auth/session'
export async function POST() {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth

  // Legacy preview uploaded raw/Base64 images through the web process. Fail closed.
  return Response.json({ success: false, error: 'Direct worker preview is not available; update the client.' }, { status: 410 })
}
