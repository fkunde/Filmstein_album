import { supabase } from '@/lib/supabase/server'
/** No optimistic fallback: upload must not begin without active DB guards. */
export async function uploadClaimsReady():Promise<boolean> {
  try { const {data,error}=await supabase.rpc('snapflare_upload_claims_ready'); return !error && data===true }
  catch { return false }
}
