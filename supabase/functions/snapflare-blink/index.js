import { createClient } from '@supabase/supabase-js'
import { verifyCommand } from './verify.ts'
import { executeBlink } from './ops.ts'

const db = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } })

// Only the canonical production origin is trusted, never a request header or a supplied key.
let trust
async function siteKey() {
  if (!trust || trust.until < Date.now()) {
    const key = fetch('https://snapflare.filmstein.com/api/ai/blink/key', {
      redirect:'error', signal:AbortSignal.timeout(5000)
    }).then(async res => {
      if (!res.ok) throw Error('Site unavailable')
      const pem = await res.text()
      if (!/^-----BEGIN PUBLIC KEY-----\s+MCowBQYDK2VwAyEA[A-Za-z0-9+/=]+\s+-----END PUBLIC KEY-----\s*$/.test(pem))
        throw Error('Invalid public key')
      return pem
    })
    trust = {key, until:Date.now()+60000}
    key.catch(() => { if (trust?.key === key) trust = undefined })
  }
  return trust.key
}

Deno.serve(async req => {
  const fail = status => new Response(null, {status})
  if (req.method !== 'POST') return fail(405)
  const sig = req.headers.get('x-snapflare-signature')
  if (!sig || !/^[a-zA-Z0-9+/]{86}==$/.test(sig)) return fail(401)
  const length = Number(req.headers.get('content-length'))
  if (!length || length > 196608) return fail(413)
  try {
    const body = await req.text()
    if (body.length > 196608) return fail(413)
    const command = verifyCommand(body, sig, await siteKey())
    if (!command) return fail(401)
    const data = await executeBlink(db, command)
    return Response.json({data}, {headers:{'Cache-Control':'private, no-store'}})
  } catch {
    return fail(503)
  }
})
