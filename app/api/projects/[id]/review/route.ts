import { requireAdminApiAuth } from '@/lib/auth/session'
import { getProjectPermissionContext } from '@/lib/auth/projectPermissions'
import { supabase } from '@/lib/supabase/server'
import { colors, normalizeMark } from '@/lib/bridge'

export async function PATCH(request:Request, context:{params:Promise<{id:string}>}){
  const auth=await requireAdminApiAuth()
  if(auth instanceof Response) return auth
  const {id}=await context.params
  const permission=await getProjectPermissionContext(auth,id)
  if(!permission.canManageProject) return Response.json({success:false},{status:403})
  const body=await request.json().catch(()=>null)
  const {rating,label}=normalizeMark(body)
  const ids=body?.ids
  const color=body?.color
  if(!Array.isArray(ids)||!ids.length||ids.length>50||ids.some(i=>typeof i!=="string"||i.length>100)
    ||(rating===undefined && (label===undefined || !(colors.includes(color)||color==="none"))))
    return Response.json({success:false},{status:400})
  const {data,error}=await supabase.from("photos").select("global_photo_id,metadata").eq("project_id",id).in("global_photo_id",ids)
  if(error||data.length!==ids.length||data.some(p=>p.metadata?.pending_upload)) return Response.json({success:false},{status:409})
  // Update only the review fields. Keep other photo metadata and visibility intact.
  for(let i=0;i<data.length;i+=6){
    const changes=await Promise.all(data.slice(i,i+6).map(row=>{
      const patch=rating!==undefined
        ? {star_rating:Math.max(0,rating),metadata:{...row.metadata,bridge_rejected:rating===-1}}
        : {color_label:color,metadata:{...row.metadata,bridge_label:label}}
      return supabase.from("photos").update({...patch,updated_at:new Date().toISOString()})
        .eq("project_id",id).eq("global_photo_id",row.global_photo_id).select('global_photo_id').single()
    }))
    if(changes.some(r=>r.error)) return Response.json({success:false},{status:500})
  }
  return Response.json({success:true})
}
