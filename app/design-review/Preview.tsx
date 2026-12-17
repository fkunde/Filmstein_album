"use client"

import {useEffect,useState} from "react"
import ProjectsHomePage from "@/components/ProjectsHomePage"
import ProjectDetailView from "@/components/ProjectDetailView"

const pictures=["conferences.webp","brands.webp","studios.webp","weddings.webp","parties.webp","galleries.webp","prints.webp","teams.webp"].map(f=>"/landing/gallery/"+f)
const projects=["Berlin Design Week","Sommerfest","Studio Sessions","Messe Berlin","Open Air"].map((name,i)=>({
  id:"demo-"+i, name, clientName:"Studio",type:"Event",date:"2026-12-0"+(9-i),created_at:"2026-12-0"+(9-i),
  cover_url:pictures[i], photoCount:12,publishedCount:8,storage_used_bytes:86402654,
  visual_settings:{auto_publish:false},permissions:{canDelete:false},clientSelectionEnabled:false
}))

// Development-only read-only preview. Block every application request in this
// tab except local annotations. No user session, album records or signed URLs.
export default function Preview(){
  const [page,setPage]=useState("")
  useEffect(()=>{
    const selected=new URLSearchParams(location.search).get("page")??"demo-0"
    const project=projects.find(p=>p.id===selected)??projects[0]
    const photos=Array.from({length:12},(_,i)=>{
      const url=pictures[(i+projects.indexOf(project))%pictures.length]
      return {id:"test-"+i,projectId:project.id,displayFileId:"display-"+i,
        fileName:"DSC_"+(8120+i)+".jpg",url,thumbUrl:url,displayUrl:url,file_url:url,
        uploadedAt:new Date(Date.UTC(2026,11,9,13,0,60-i)).toISOString(),
        versionCount:1,isPublished:i<8,rating:i%4,uploadSource:"admin",adminColorTags:[],selected:false}
    })
    const original=window.fetch
    window.fetch=async (input,init)=>{
      const url=new URL(input instanceof Request?input.url:input.toString(),location.href)
      const path=url.pathname
      if(url.origin!==location.origin)return new Response(null,{status:403})
      if(!path.startsWith("/api/")||path==="/api/design-notes")return original(input,init)
      if((init?.method??(input instanceof Request?input.method:"GET"))!=="GET")return Response.json({success:false,error:"Preview"},{status:403})
      if(path==="/api/admin/me")return Response.json({success:true,data:{id:"review",username:"Studio",role:"admin"}})
      if(path==="/api/projects")return Response.json({success:true,data:projects})
      if(path.endsWith("/live"))return Response.json({revision:"12/1"})
      if(path.endsWith("/selections"))return Response.json({lists:[]})
      if(path.endsWith("/blink"))return Response.json({enabled:false,available:false,owner:true,checks:[]})
      if(path.endsWith("/folders"))return Response.json({success:true,data:[]})
      if(path==="/api/projects/"+project.id)return Response.json({success:true,data:{project,photos}})
      return Response.json({success:false},{status:404})
    }
    function follow(e:MouseEvent){
      const a=e.target instanceof Element?e.target.closest("a"):null
      if(!a)return
      e.preventDefault();e.stopPropagation()
      const id=a.pathname.split("/")[2]
      if(a.pathname==="/dashboard")location.assign("/design-review?page=list")
      else if(a.pathname==="/projects/"+id)location.assign("/design-review?page="+encodeURIComponent(id))
    }
    document.addEventListener("click",follow,true)
    const timer=setTimeout(()=>setPage(selected==="list"?"list":project.id),0)
    return ()=>{clearTimeout(timer);window.fetch=original;document.removeEventListener("click",follow,true)}
  },[])
  if(!page)return null
  return page==="list"?<ProjectsHomePage/>:<ProjectDetailView projectId={page}/>
}
