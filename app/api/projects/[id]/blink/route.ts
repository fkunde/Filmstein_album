import {randomBytes,randomUUID} from 'node:crypto'
import {requireAdminApiAuth} from '@/lib/auth/session'
import {getProjectPermissionContext} from '@/lib/auth/projectPermissions'
import {supabase,hasSupabaseServiceRoleKey} from '@/lib/supabase/server'
import {configured,hashKey,type Check} from '@/lib/blink'

type Context={params:Promise<{id:string}>}
const reply=(status:number,data:unknown={})=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}})

async function access(context:Context){
  const auth=await requireAdminApiAuth()
  if(auth instanceof Response)return auth
  if(!hasSupabaseServiceRoleKey)return reply(503)
  const {id}=await context.params
  const p=await getProjectPermissionContext(auth,id)
  if(!p.canManageProject)return reply(403)
  return {id,owner:p.isOwner||p.isSuperAdmin}
}

export async function GET(request:Request,context:Context){
  const scope=await access(context)
  if(scope instanceof Response)return scope
  const {id,owner}=scope
  const {data,error}=await supabase.from('blink_projects').select('last_seen,revision').eq('project_id',id).maybeSingle()
  if(error)return reply(503)
  if(!data)return reply(200,{enabled:false,owner,checks:[]})
  const summary={enabled:true,owner,revision:data.revision,online:Date.parse(data.last_seen)>Date.now()-120000}
  if(new URL(request.url).searchParams.get('revision')===data.revision)return reply(200,summary)
  const checks:Check[]=[]
  for(let start=0;;start+=500){
    const page=await supabase.from('blink_checks').select('file_id,state,boxes,source')
      .eq('project_id',id).order('file_id').range(start,start+499)
    if(page.error)return reply(503)
    checks.push(...page.data)
    if(page.data.length<500)break
  }
  return reply(200,{...summary,checks})
}

export async function POST(request:Request,context:Context){
  const scope=await access(context)
  if(scope instanceof Response)return scope
  if(!scope.owner)return reply(403)
  if(request.headers.get('content-type')!=='application/json'||request.headers.get('sec-fetch-site')==='cross-site')return reply(403)
  const {id}=scope
  const body=await request.json().catch(()=>null)
  if(body?.action==='pair'){
    if(!configured())return reply(503)
    const token='sfblink_'+randomBytes(32).toString('hex')
    const {error}=await supabase.from('blink_projects').upsert({project_id:id,token_hash:hashKey(token),last_seen:null,scanned_at:null,revision:randomUUID()})
    return error?reply(503):reply(200,{token})
  }
  if(body?.action==='stop'){
    const {error}=await supabase.from('blink_projects').delete().eq('project_id',id)
    return reply(error?503:200)
  }
  if(body?.action==='retry'){
    const {error}=await supabase.from('blink_checks').update({state:'queued',attempts:0,available_at:new Date().toISOString()})
      .eq('project_id',id).eq('state','failed')
    if(error)return reply(503)
    const refresh=await supabase.from('blink_projects').update({revision:randomUUID()}).eq('project_id',id)
    return reply(refresh.error?503:200)
  }
  return reply(400)
}
