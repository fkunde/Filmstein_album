"use client"

import {useEffect,useEffectEvent,useState} from "react"
import {liveCadence} from "@/lib/liveCadence"
import {liveChanges} from "@/lib/liveGallery"
import type {Photo} from "@/data/mockData"

export function useLiveGallery(id:string|undefined,photos:Photo[],remove:(ids:string[])=>void,locked:(paused:boolean)=>void,countViewer:boolean){
  const [added,setAdded]=useState<string[]>([])
  const [offline,setOffline]=useState(false)
  const processUpdate=useEffectEvent((ids:string[])=>{
    setOffline(false)
    const diff=liveChanges(photos.map(p=>p.id),ids)
    if(diff.removed.length)remove(diff.removed)
    setAdded(diff.added)
  })
  const revoke=useEffectEvent(locked)
  useEffect(()=>{
    if(!id)return
    const controller=new AbortController()
    const next=liveCadence(10000,30000)
    let stopped=false
    let timer:number
    let running=false
    let heartbeat=0
    let token=""
    const key="snapflare:live:"+id
    async function poll(){
      if(stopped||running)return
      clearTimeout(timer)
      let revision:string|undefined
      running=true
      try{
        if(document.hidden)return
        const send=countViewer&&Date.now()-heartbeat>20000
        if(send&&!token){
          try{token=localStorage.getItem(key)||crypto.randomUUID();localStorage.setItem(key,token)}
          catch{token=crypto.randomUUID()}
        }
        const res=await fetch("/api/projects/"+id+"?publishedOnly=true&liveCheck=1",{
          cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]),headers:send?{"x-gallery-viewer":token}:{}
        })
        const body=await res.json()
        if(stopped)return
        if(body.paused||body.data?.access?.projectUnlocked===false){stopped=true;revoke(!!body.paused);return}
        if(!res.ok||!Array.isArray(body.ids))throw Error()
        if(send)heartbeat=Date.now()
        revision=JSON.stringify(body.ids)
        processUpdate(body.ids)
      }catch{if(!stopped)setOffline(true)}
      finally{
        running=false
        if(!stopped&&!document.hidden)timer=window.setTimeout(poll,next(revision))
      }
    }
    const resume=()=>{if(!document.hidden)void poll()}
    document.addEventListener("visibilitychange",resume)
    window.addEventListener("online",resume)
    void poll()
    return ()=>{stopped=true;controller.abort();clearTimeout(timer);document.removeEventListener("visibilitychange",resume);window.removeEventListener("online",resume)}
  },[id,countViewer])
  const known=new Set(photos.map(p=>p.id))
  const fresh=added.filter(id=>!known.has(id))
  return {offline,count:fresh.length,fresh}
}
