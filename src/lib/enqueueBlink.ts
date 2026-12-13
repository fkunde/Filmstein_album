import {hasSupabaseServiceRoleKey,supabase} from '@/lib/supabase/server'

// Best effort only. Periodic worker reconciliation recovers interrupted requests.
export function enqueueBlink(projectId:string,fileId:string|null){
  if(!fileId||!hasSupabaseServiceRoleKey)return
  void Promise.resolve(supabase.rpc('blink_enqueue',{p_project:projectId,p_file:fileId}))
    .then(({error})=>{if(error)console.warn('[blink] enqueue deferred',error.code)})
    .catch(()=>console.warn('[blink] enqueue deferred'))
}
