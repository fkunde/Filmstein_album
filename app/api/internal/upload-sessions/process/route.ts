
function isAuthorized(req: Request) {
  const expected = process.env.WEBHOOK_SECRET || ''
  if (!expected) return false

  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || ''
  const token = req.headers.get('x-webhook-secret') || req.headers.get('x-openclaw-internal-token') || bearer
  return token === expected
}

async function run(req: Request) {
  if (!isAuthorized(req)) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  // Compatibility endpoint: no HTTP caller may cause inline decoding.
  return Response.json({ success: true, data: { claimed: false, processed: 0, results: [], mode: 'external' } }, { status: 202 })
}

export { run as GET, run as POST }
