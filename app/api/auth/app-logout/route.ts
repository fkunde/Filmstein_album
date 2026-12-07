export async function POST() {
  // App access tokens are stateless HMAC tokens. Logging out is done by discarding
  // the token on the client (iOS Keychain). This endpoint exists so the app has a
  // single, explicit place to call and so we can add server-side revocation later.
  return Response.json({ success: true, data: { loggedOut: true } })
}
