import { createHmac, timingSafeEqual } from 'node:crypto'

export type SessionTokenPayload = {
  sub: string
  usr: string
  exp: number
  // Optional display-name snapshot signed into the session token. It is not an
  // authorization claim; it lets session responses avoid public by-ID profile reads.
  dn?: string | null
}

function encodeBase64Url(value: string) {
  return Buffer.from(value, 'utf8').toString('base64url')
}

function decodeBase64Url(value: string) {
  return Buffer.from(value, 'base64url').toString('utf8')
}

function sign(value: string, secret: string) {
  return createHmac('sha256', secret).update(value).digest('base64url')
}

export function createSessionToken(payload: SessionTokenPayload, secret: string) {
  if (!secret) throw new Error('Session secret is required')
  const payloadPart = encodeBase64Url(JSON.stringify(payload))
  return `${payloadPart}.${sign(payloadPart, secret)}`
}

export function parseSessionToken(
  token: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SessionTokenPayload | null {
  if (!token || !secret) return null

  const [payloadPart, signaturePart] = token.split('.')
  if (!payloadPart || !signaturePart) return null

  const expectedSignature = Buffer.from(sign(payloadPart, secret))
  const providedSignature = Buffer.from(signaturePart)
  if (providedSignature.length !== expectedSignature.length) return null
  if (!timingSafeEqual(providedSignature, expectedSignature)) return null

  try {
    const payload = JSON.parse(decodeBase64Url(payloadPart)) as SessionTokenPayload
    if (!payload?.sub || !payload?.usr || !payload?.exp) return null
    if (!Number.isFinite(payload.exp) || payload.exp <= nowSeconds) return null
    return payload
  } catch {
    return null
  }
}

export function readBearerTokenFromHeaderValue(headerValue: string | null | undefined) {
  if (!headerValue) return null
  const match = headerValue.match(/^Bearer\s+(.+)$/i)
  const token = match?.[1]?.trim()
  return token || null
}
