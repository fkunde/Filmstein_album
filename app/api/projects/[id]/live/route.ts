import {supabase} from "@/lib/supabase/server"
import {requireAdminApiAuth} from "@/lib/auth/session"
import {getProjectPermissionContext} from "@/lib/auth/projectPermissions"
import {canPublish} from "@/lib/liveGallery"
import {shortCache} from "@/lib/photoPolling"

const headers = {"Cache-Control":"private, no-store"}
const digest = shortCache<string>(4000)
const monitors = shortCache<Record<string,unknown>>(6000)

export async function GET(req:Request,context:{params:Promise<{id:string}>}){
  const auth=await requireAdminApiAuth()
  if(auth instanceof Response)return auth
  const {id}=await context.params
  if(!(await getProjectPermissionContext(auth,id)).canManageProject)return Response.json({}, {status:403})
  const params=new URL(req.url).searchParams
  try {
    // The library only needs a change hint. Never run the extended monitor
    // (uploader joins, failure history, viewer counts) on this path.
    if(params.get("digest")==="1"){
      const revision=await digest(id,async()=>{
        const {data,count,error}=await supabase.from("photos")
          .select("updated_at",{count:"exact"}).eq("project_id",id)
          .is("metadata->>bin_id",null).order("updated_at",{ascending:false}).limit(1)
        if(error||count===null)throw Error()
        return [count,data[0]?.updated_at].join("/")
      })
      return Response.json({revision},{headers})
    }
    const day=Date.parse(params.get("day")??"")
    if(!Number.isFinite(day))return Response.json({}, {status:400})
    const expanded=params.get("expanded")==="1"
    const stats=await monitors(JSON.stringify([id,day,expanded]),async()=>{
      const [monitor,project]=await Promise.all([
        supabase.rpc(expanded?"project_monitor":"gallery_live_stats",{p_project:id,p_day:new Date(day).toISOString()}),
        supabase.from("projects").select("auto_publish:visual_settings->auto_publish,live_state:visual_settings->>live_state").eq("id",id).single()
      ])
      if(monitor.error||project.error)throw Error()
      const settings={auto_publish:project.data.auto_publish===true,live_state:project.data.live_state}
      if(Math.random()<0.1){
        await supabase.from("live_viewers").delete().eq("project_id",id).lt("last_seen",new Date(Date.now()-120000).toISOString())
      }
      return {...monitor.data,auto:canPublish(settings)}
    })
    return Response.json(stats,{headers})
  }catch{return Response.json({}, {status:503,headers})}
}
