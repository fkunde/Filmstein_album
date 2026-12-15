"use client"

import {useEffect,useEffectEvent,useState} from "react"
import {useTranslator} from "@/i18n/client"
import type {Project} from "@/data/mockData"
import {liveCadence} from "@/lib/liveCadence"

export default function LivePanel({project,sync,refresh}:{project:Project;sync:(auto:boolean)=>void;refresh:()=>void}){
  const tr=useTranslator()
  const auto=!!project.visual_settings?.auto_publish
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState(false)
  const [offline,setOffline]=useState(false)
  const changed=useEffectEvent(refresh)
  useEffect(()=>{
    const controller=new AbortController()
    const next=liveCadence(10000,60000)
    let previous:string|undefined
    let timer:number, running=false
    async function read(){
      if(document.hidden||controller.signal.aborted||running)return
      running=true
      let revision:string|undefined
      try{
        const res=await fetch("/api/projects/"+project.id+"/live?digest=1",{
          cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)])})
        if(!res.ok)throw Error()
        const data=await res.json()
        if(typeof data.revision!=="string")throw Error()
        if(controller.signal.aborted)return
        revision=data.revision
        if(previous!==undefined&&previous!==revision)changed()
        previous=revision
        setOffline(false)
      }catch{if(!controller.signal.aborted)setOffline(true)}
      finally{
        running=false
        if(!controller.signal.aborted&&!document.hidden)timer=window.setTimeout(read,next(revision))
      }
    }
    function resume(){clearTimeout(timer);if(!document.hidden)void read()}
    document.addEventListener("visibilitychange",resume)
    void read()
    return ()=>{controller.abort();clearTimeout(timer);document.removeEventListener("visibilitychange",resume)}
  },[project.id])
  async function change(enabled:boolean){
    setBusy(true);setError(false)
    try{
      const res=await fetch("/api/projects/"+project.id,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({visual_settings:{auto_publish:enabled}})})
      if(!res.ok)throw Error()
      sync(enabled)
    }catch{setError(true)}finally{setBusy(false)}
  }
  return <div>
    <label className="flex min-h-10 items-center justify-between gap-2 text-sm">
      {tr("Auto-publish")}
      <input type="checkbox" className="sf-switch" role="switch" checked={auto} disabled={busy} onChange={e=>void change(e.target.checked)}/>
    </label>
    {(error||offline)&&<p role="alert" className="text-xs text-red-600">{tr(error?"Could not save publishing preferences. Please try again.":"Statistics unavailable. Retrying…")}</p>}
  </div>
}
