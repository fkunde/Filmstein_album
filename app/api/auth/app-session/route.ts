import { getAdminUserFromSessionToken, readAppAccessTokenFromRequest } from '@/lib/auth/session'

export async function GET(req: Request) {
  const token = readAppAccessTokenFromRequest(req)
  if (!token) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  const session = await getAdminUserFromSessionToken(token)
  if (!session) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  return Response.json({
    success: true,
    data: {
      user: session.user,
      expiresAt: new Date(session.payload.exp * 1000).toISOString(),
      expiresInSeconds: Math.max(0, session.payload.exp - Math.floor(Date.now() / 1000)),
    },
  })
}
