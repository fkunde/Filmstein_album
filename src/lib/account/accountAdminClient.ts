import { createClient } from '@supabase/supabase-js'

// Dedicated service-role client for the App Store 5.1.1 self-service deletion
// endpoints. The migration only grants the deletion RPCs to service_role, so
// these endpoints stay disabled (503) unless SUPABASE_SERVICE_ROLE_KEY is set
// on the server.
export function getAccountServiceClient() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false } })
}
