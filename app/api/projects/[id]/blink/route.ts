import {randomBytes} from 'node:crypto'
import {requireAdminApiAuth} from '@/lib/auth/session'
import {getProjectPermissionContext} from '@/lib/auth/projectPermissions'
import {blinkDb} from '@/lib/blinkDb'
import {rememberBlink} from '@/lib/enqueueBlink'
import {configured,hashKey} from '@/lib/blink'

type Context={params:Promise<{id:string}>}
const reply=(status:number,data:unknown={})=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}})

async function access(context:Context){
  const auth=await requireAdminApiAuth()
  if(auth instanceof Response)return auth
  const {id}=await context.params
  const p=await getProjectPermissionContext(auth,id)
  if(!p.canManageProject)return reply(403)
  return {id,owner:p.isOwner||p.isSuperAdmin}
}

export async function GET(request:Request,context:Context){
  const scope=await access(context)
  if(scope instanceof Response)return scope
  const {id,owner}=scope
  const revision=new URL(request.url).searchParams.get('revision')
  const data=await blinkDb({action:'status',id,revision}).catch(()=>null)
  if(!data)return reply(503)
  rememberBlink(id,data.enabled)
  return reply(200,{...data,owner})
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
    if(!await blinkDb({action:'pair',id,hash:hashKey(token)}).catch(()=>false))return reply(503)
    rememberBlink(id,true)
    return reply(200,{token})
  }
  if(body?.action==='stop'||body?.action==='retry'){
    if(!await blinkDb({action:body.action,id}).catch(()=>false))return reply(503)
    rememberBlink(id,body.action!=='stop')
    return reply(200)
  }
  return reply(400)
}
