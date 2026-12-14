import { blinkPublicKey } from '@/lib/blinkSigning'

export function GET() {
  return new Response(blinkPublicKey(), {headers:{'Content-Type':'text/plain','Cache-Control':'no-store'}})
}
