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
      user: {
        id: session.user.id,
        shortId: session.user.shortId,
        username: session.user.username,
        display_name: session.user.displayName,
        role: session.user.role,
      },
      expiresAt: new Date(session.payload.exp * 1000).toISOString(),
      expiresInSeconds: Math.max(0, session.payload.exp - Math.floor(Date.now() / 1000)),
    },
  })
}
