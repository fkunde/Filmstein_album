import { hasSupabaseServiceRoleKey, supabase } from '@/lib/supabase/server'
import { executeBlink, type Action } from '../../supabase/functions/snapflare-blink/ops.ts'
import { signedCommand } from './blinkSigning.ts'
import { executeBlinkDirect } from './blinkDirect'

export async function blinkDb(command: Action) {
  if (process.env.SNAPFLARE_DATABASE_MODE === 'postgres') return executeBlinkDirect(command)
  if (hasSupabaseServiceRoleKey) return executeBlink(supabase, command)
  const {body, signature} = signedCommand(command)
  const url = new URL('/functions/v1/snapflare-blink', process.env.NEXT_PUBLIC_SUPABASE_URL)
  if (url.protocol !== 'https:') throw Error('Invalid function host')
  const res = await fetch(url, {
    method:'POST', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json','x-snapflare-signature':signature}, body
  })
  if (!res.ok) throw Error('Blink service unavailable')
  return (await res.json()).data
}
