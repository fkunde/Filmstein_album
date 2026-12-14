// Resolve an origin that the Next.js server can reach ITSELF over.
//
// Why this exists: routes like /api/photos/[id]/download call our own
// /api/photos/[id]/client-render via fetch(). Behind the reverse proxy,
// request.nextUrl.origin becomes https://snapflare.filmstein.com (or
// https://localhost:<port> when X-Forwarded-Proto is https). Public DNS
// resolves to Cloudflare AAAA records and this host has no global IPv6 route,
// so Node's fetch (undici) fails with "fetch failed"; and the local listener
// speaks plain HTTP only, so an https loopback attempt fails with
// ERR_SSL_WRONG_VERSION_NUMBER. Always talk plain http to 127.0.0.1.
//
// Override with SNAPFLARE_INTERNAL_ORIGIN (or INTERNAL_APP_ORIGIN).

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export function resolveSelfFetchOrigin(request: Request): string {
  const configured = (process.env.SNAPFLARE_INTERNAL_ORIGIN || process.env.INTERNAL_APP_ORIGIN || '').trim()
  if (configured) return configured.replace(/\/+$/, '')

  let port = (process.env.PORT || '').trim()
  try {
    const url = new URL(request.url)
    if (!port) port = url.port
    if (LOOPBACK_HOSTS.has(url.hostname) && !port) port = '3000'
  } catch {
    // ignore
  }
  return `http://127.0.0.1:${port || '3000'}`
}
