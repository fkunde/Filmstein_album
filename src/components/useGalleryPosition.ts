"use client"

import {useLayoutEffect, useRef, useState} from "react"

type Position = {y:number; photo?:string; offset?:number}
type Mode = "grid"|"masonry"|"timeline"
type Preferences = {mode:Mode; sort:"asc"|"desc"; album:string}
type Saved = Preferences & {position:Position}

export function useGalleryPosition(key:string, ready:boolean, prefs:Preferences, restore:(value:Preferences)=>string){
  const toolbar=useRef<HTMLDivElement>(null)
  const initialized=useRef("")
  const pending=useRef<Position|null>(null)
  const [showTop,setShowTop]=useState(false)
  const {mode,sort,album}=prefs

  function capture():Position {
    const y=window.scrollY
    const bar=toolbar.current
    if(!bar || bar.getBoundingClientRect().top>1)return {y}
    const top=bar.getBoundingClientRect().bottom
    const left=bar.getBoundingClientRect().left
    for(const dy of [16,64,120]){
      const card=document.elementFromPoint(left+45,top+dy)?.closest<HTMLElement>("[data-gallery-photo]")
      if(card)return {y,photo:card.dataset.galleryPhoto,offset:card.getBoundingClientRect().top-top}
    }
    return {y}
  }

  useLayoutEffect(()=>{
    const bar=toolbar.current
    if(!ready||!bar)return
    const section=bar.parentElement!
    const measure=()=>section.style.setProperty("--gallery-bar",bar.offsetHeight+"px")
    measure()
    const observer=new ResizeObserver(measure)
    observer.observe(bar)
    return ()=>observer.disconnect()
  },[ready])

  useLayoutEffect(()=>{
    const bar=toolbar.current
    if(!ready||!bar||!key)return
    if(initialized.current!==key){
      initialized.current=key
      try{
        const saved:Saved=JSON.parse(sessionStorage.getItem(key)||"null")
        if(saved&&["grid","masonry","timeline"].includes(saved.mode)&&["asc","desc"].includes(saved.sort)&&Number.isFinite(saved.position.y)){
          const selected=restore(saved)
          pending.current=selected===saved.album?saved.position:null
          if(saved.mode!==mode||saved.sort!==sort||selected!==album)return
        }
      }catch{ /* Storage may be unavailable in private browsing. */ }
    }
    const position=pending.current
    pending.current=null
    const section=bar.parentElement!
    const anchor=position?.photo?section.querySelector<HTMLElement>('[data-gallery-photo="'+CSS.escape(position.photo)+'"]'):null
    let restoring=!!position
    const align=()=>{
      if(!position||!restoring)return
      const y=anchor?window.scrollY+anchor.getBoundingClientRect().top-bar.offsetHeight-(position.offset??0):position.y
      window.scrollTo({top:y,behavior:"instant"})
    }
    const done=()=>{restoring=false}
    const update=()=>setShowTop(window.scrollY>window.innerHeight*.8)
    const save=()=>{
      const current=restoring?position:capture()
      try{sessionStorage.setItem(key,JSON.stringify({mode,sort,album,position:current}))}catch{}
    }
    let timer:number
    const scroll=()=>{update();clearTimeout(timer);timer=window.setTimeout(save,160)}
    align()
    update()
    // Lazy-loaded images can rebalance the columns. Stop aligning on user input.
    if(mode==="masonry"&&position)section.addEventListener("load",align,true)
    else done()
    const limit=window.setTimeout(()=>{if(restoring){done();save()}},2500)
    const inputs=["pointerdown","touchstart","wheel","keydown"]
    inputs.forEach(event=>window.addEventListener(event,done,{passive:true}))
    window.addEventListener("scroll",scroll,{passive:true})
    window.addEventListener("pagehide",save)
    save()
    return ()=>{
      clearTimeout(timer)
      clearTimeout(limit)
      inputs.forEach(event=>window.removeEventListener(event,done))
      section.removeEventListener("load",align,true)
      window.removeEventListener("scroll",scroll)
      window.removeEventListener("pagehide",save)
    }
  },[ready,key,mode,sort,album,restore])

  return {toolbar,showTop,remember:()=>{pending.current=capture()}}
}
