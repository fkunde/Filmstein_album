// Resolve an origin that the Next.js server can reach ITSELF over.
//
// Why this exists: routes like /api/photos/[id]/download call our own
// /api/photos/[id]/client-render via fetch(). Using request.nextUrl.origin
// behind the reverse proxy yields https://snapflare.filmstein.com, whose DNS
// returns Cloudflare AAAA records. The app server has no global IPv6 route, so
// Node's fetch (undici) tries IPv6 first and fails with "fetch failed".
// Internal loopback avoids DNS/TLS/IPv6 entirely.
//
// Override with SNAPFLARE_INTERNAL_ORIGIN (or INTERNAL_APP_ORIGIN) when the
// app is not listening on 127.0.0.1:${PORT}.

export function resolveSelfFetchOrigin(request: Request): string {
  const configured = (process.env.SNAPFLARE_INTERNAL_ORIGIN || process.env.INTERNAL_APP_ORIGIN || '').trim()
  if (configured) return configured.replace(/\/+$/, '')

  const url = new URL(request.url)
  const hostname = url.hostname
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]') {
    return url.origin
  }

  const port = (process.env.PORT || url.port || '3000').trim()
  return `http://127.0.0.1:${port}`
}
