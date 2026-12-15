import {createHash,randomUUID} from "node:crypto"
import {requireAdminApiAuth} from "@/lib/auth/session"
import {getProjectPermissionContext} from "@/lib/auth/projectPermissions"
import {supabase} from "@/lib/supabase/server"
import {parsePicks,type PickItem} from "@/lib/clientSelections"
import {extractFolderShareAccessConfig,extractProjectShareAccessConfig,isFolderShareAccessGranted,isProjectShareAccessGranted} from "@/lib/shareAccess"

type Context={params:Promise<{id:string}>}
const fail=(status:number)=>Response.json({success:false},{status})
const fields="id,client_name,submitted_at,revision,items"
async function authorize(id:string){
  const auth=await requireAdminApiAuth()
  if(auth instanceof Response)return auth
  if(!(await getProjectPermissionContext(auth,id)).canManageProject)return fail(403)
}

export async function GET(_:Request,ctx:Context){
  const {id}=await ctx.params
  const denied=await authorize(id)
  if(denied)return denied
  const result=await supabase.from("client_selections").select(fields).eq("project_id",id).order("submitted_at",{ascending:false})
  return result.error?fail(500):Response.json({lists:result.data},{headers:{"Cache-Control":"private, no-store"}})
}

export async function PATCH(req:Request,ctx:Context){
  const {id}=await ctx.params
  const denied=await authorize(id)
  if(denied)return denied
  const body=await req.json().catch(()=>null)
  if(typeof body?.enabled==="boolean"){
    const result=await supabase.from("projects").update({client_selection_enabled:body.enabled}).eq("id",id).select("id").single()
    return result.error?fail(500):Response.json({enabled:body.enabled})
  }
  if(typeof body?.done!=="boolean"||!body.listId||!body.revision||!body.photoId)return fail(400)
  const {data}=await supabase.from("client_selections").select("items").eq("project_id",id).eq("id",body.listId).eq("revision",body.revision).maybeSingle()
  if(!data)return fail(409)
  const items=data.items as PickItem[]
  if(!items.some(item=>item.id===body.photoId))return fail(404)
  const update=await supabase.from("client_selections").update({
    items:items.map(item=>item.id===body.photoId?{...item,done:body.done}:item),revision:randomUUID()
  }).eq("project_id",id).eq("id",body.listId).eq("revision",body.revision).select(fields).maybeSingle()
  return update.data?Response.json({list:update.data}):fail(409)
}

export async function POST(req:Request,ctx:Context){
  const {id}=await ctx.params
  if(!req.headers.get("content-type")?.startsWith("application/json")||Number(req.headers.get("content-length"))>2500000)return fail(400)
  const body=await req.json().catch(()=>null)
  const name=typeof body?.name==="string"?body.name.trim():""
  if(!name||name.length>80||typeof body.token!=="string"||!/^[-a-f0-9]{36}$/.test(body.token)||!parsePicks(body.items))return fail(400)
  const {data:project}=await supabase.from("projects").select("client_selection_enabled,visual_settings").eq("id",id).maybeSingle()
  if(!project?.client_selection_enabled)return fail(403)
  const access=extractProjectShareAccessConfig(project.visual_settings)
  if(access.paused||(access.enabled&&access.password_hash&&!isProjectShareAccessGranted(req,id,access.password_hash)))return fail(403)
  const viewer_hash=createHash("sha256").update(id+body.token).digest("hex")
  const old=await supabase.from("client_selections").select("items,revision").eq("project_id",id).eq("viewer_hash",viewer_hash).maybeSingle()
  if(old.error)return fail(500)
  const items=parsePicks(body.items,old.data?.items)
  if(!items)return fail(400)
  const folders=new Set<string>()
  for(let i=0;i<items.length;i+=75){
    const ids=items.slice(i,i+75).map(item=>item.id)
    const photos=await supabase.from("photos").select("folder_id,metadata").eq("project_id",id).eq("is_published",true).in("global_photo_id",ids)
    if(photos.error||photos.data.length!==ids.length)return fail(403)
    for(const photo of photos.data){
      if(photo.metadata?.pending_upload)return fail(403)
      if(photo.folder_id)folders.add(photo.folder_id)
    }
  }
  if(folders.size){
    const rows=await supabase.from("project_folders").select("id,access_mode,password_hash").eq("project_id",id)
    if(rows.error)return fail(500)
    for(const folderId of folders){
      const row=rows.data.find(f=>f.id===folderId)
      if(!row)return fail(403)
      const folder=extractFolderShareAccessConfig(row)
      if(folder.access_mode==="hidden"||(folder.access_mode==="password_protected"&&folder.password_hash&&!isFolderShareAccessGranted(req,id,folderId,folder.password_hash)))return fail(403)
    }
  }
  const record={client_name:name,items,submitted_at:new Date().toISOString(),revision:randomUUID()}
  const table=supabase.from("client_selections")
  const result=old.data?await table.update(record).eq("project_id",id).eq("viewer_hash",viewer_hash).eq("revision",old.data.revision).select("id").single()
    :await table.insert({...record,project_id:id,viewer_hash}).select("id").single()
  return result.error?fail(409):Response.json({success:true})
}
