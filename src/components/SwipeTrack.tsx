"use client"

import {useEffectEvent,useLayoutEffect,useRef,type ReactNode} from "react"
import {swipeStep,zoomAt,dismissPull,type Point} from "@/lib/swipe"

type Props={
  viewer:boolean
  single:boolean
  onTap:()=>void
  onHold:()=>void
  onDismiss:()=>void
  children:ReactNode
  disabled:boolean
  photoId:string
  change:(step:number)=>void
}

export default function SwipeTrack({children,disabled,photoId,change,viewer,single,onTap,onHold,onDismiss}:Props){
  const rail=useRef<HTMLDivElement>(null)
  const tap=useEffectEvent(onTap)
  const hold=useEffectEvent(onHold)
  const dismiss=useEffectEvent(onDismiss)
  const navigate=useEffectEvent(change)
  const wheel=useRef({sum:0,last:0,locked:false})
  useLayoutEffect(()=>{
    const track=rail.current
    if(!track||disabled)return
    let start:{x:number;y:number;t:number;id:number;width:number}|null=null
    let motion:Animation|undefined
    let pending=0
    let x=0
    const translate=(px:number)=>"translate3d("+px+"px,0,0)"
    function stop(){
      if(motion){motion.onfinish=null;motion.cancel()}
      motion=undefined
      start=null
      x=0
      track!.style.transform=""
    }

    function finish(step:number,width:number){
      pending=step
      const target=-step*width
      if(!x&&!step)return
      if(matchMedia("(prefers-reduced-motion: reduce)").matches){
        stop()
        if(step)navigate(step)
        return
      }
      motion=track!.animate([{transform:translate(x)},{transform:translate(target)}],{
        duration:120+90*Math.min(1,Math.abs(target-x)/width),easing:"cubic-bezier(.2,.72,.24,1)",fill:"forwards"
      })
      motion.onfinish=()=>{
        if(step)navigate(step)
        else stop()
      }
    }
    const slide=track.querySelector<HTMLElement>('[aria-hidden="false"] > div')
    const reduced=matchMedia("(prefers-reduced-motion: reduce)")
    const fingers=new Map<number,Point>()
    const fit={x:0,y:0,scale:1}
    let view=fit, base=fit
    let origin={x:0,y:0}
    let span=1
    let mode:"waiting"|"slide"|"pull"|"pan"|"pinch"|"held"="waiting"
    let tapTimer:number|undefined,holdTimer:number|undefined
    let lastTap:Point|undefined
    function point(e:PointerEvent){
      const bounds=track!.getBoundingClientRect()
      return {x:e.clientX-bounds.left-bounds.width/2,y:e.clientY-bounds.top-bounds.height/2}
    }
    function pair(){
      const [a,b]=Array.from(fingers.values())
      return {mid:{x:(a.x+b.x)/2,y:(a.y+b.y)/2},distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))}
    }
    function paint(value:typeof fit,animate=false){
      if(!slide)return
      slide.style.transition=animate&&!reduced.matches?"transform 180ms ease-out":""
      slide.style.transform=value.scale===1&&!value.y?"":"translate3d("+value.x+"px,"+value.y+"px,0) scale("+value.scale+")"
    }
    function zoom(to:Point,scale:number,animate=false){
      const img=slide?.querySelector<HTMLImageElement>("img[data-preview]")
      if(!img?.naturalWidth)return
      view=zoomAt(base,origin,to,scale,{x:img.clientWidth,y:img.clientHeight},{x:track!.clientWidth,y:track!.clientHeight})
      paint(view,animate)
    }
    function clearTap(){
      clearTimeout(tapTimer)
      lastTap=undefined
    }
    function touched(p:Point){
      if(lastTap&&Math.hypot(lastTap.x-p.x,lastTap.y-p.y)<36){
        clearTap()
        origin=p
        base=view
        zoom(p,view.scale>1?1:2.5,true)
      }else{
        clearTap()
        lastTap=p
        tapTimer=window.setTimeout(()=>{lastTap=undefined;tap()},290)
      }
    }
    const down=(e:PointerEvent)=>{
      if(e.button!==0||(!viewer&&!e.isPrimary)||fingers.size>=2)return
      if(motion){
        const step=pending
        stop()
        if(step)navigate(step)
      }
      track.setPointerCapture(e.pointerId)
      const p=point(e)
      fingers.set(e.pointerId,p)
      base=view
      if(fingers.size===2){
        clearTimeout(holdTimer)
        clearTap()
        stop()
        paint(view)
        mode="pinch"
        const {mid,distance}=pair()
        origin=mid
        span=distance
        return
      }
      origin=p
      mode="waiting"
      start={x:e.clientX,y:e.clientY,t:e.timeStamp,id:e.pointerId,width:track.clientWidth}
      if(viewer&&e.pointerType==="touch"){
        holdTimer=window.setTimeout(()=>{clearTap();mode="held";hold()},550)
      }
    }
    const move=(e:PointerEvent)=>{
      if(!fingers.has(e.pointerId)||mode==="held")return
      const p=point(e)
      fingers.set(e.pointerId,p)
      if(mode==="pinch"){
        const {mid,distance}=pair()
        zoom(mid,base.scale*distance/span)
        return
      }
      if(!start)return
      const dx=e.clientX-start.x,dy=e.clientY-start.y
      if(mode==="waiting"){
        if(Math.hypot(dx,dy)<8)return
        clearTimeout(holdTimer)
        clearTap()
        if(view.scale>1)mode="pan"
        else if(Math.abs(dy)>Math.abs(dx))mode=viewer?"pull":"held"
        else mode=single?"held":"slide"
      }
      if(mode==="pan")zoom(p,base.scale)
      if(mode==="pull")paint({...fit,y:Math.max(0,dy)})
      if(mode==="slide"){
        x=Math.max(-start.width,Math.min(start.width,dx))
        track.style.transform=translate(x)
      }
    }
    const up=(e:PointerEvent)=>{
      if(!fingers.delete(e.pointerId))return
      clearTimeout(holdTimer)
      if(fingers.size){
        const [[id,p]]=Array.from(fingers)
        origin=p
        base=view
        mode="pan"
        start={...p,id,t:e.timeStamp,width:track.clientWidth}
        return
      }
      if(!start)return
      const {x:sx,y:sy,t,width}=start
      start=null
      const dx=e.clientX-sx,dy=e.clientY-sy,elapsed=e.timeStamp-t
      if(mode==="pull"){
        if(dismissPull(dy,track.clientHeight,elapsed))dismiss()
        else paint(fit,true)
      }else if(mode==="slide")finish(swipeStep(dx,dy,width,elapsed),width)
      else if(viewer&&mode==="waiting"&&elapsed<400&&Math.hypot(dx,dy)<8)touched(point(e))
    }
    const cancel=(e:PointerEvent)=>{
      if(!fingers.has(e.pointerId))return
      fingers.clear()
      clearTimeout(holdTimer)
      clearTap()
      stop()
      paint(view)
    }
    const scroll=(e:WheelEvent)=>{
      if(single||view.scale>1||fingers.size||e.ctrlKey||Math.abs(e.deltaX)<=Math.abs(e.deltaY)*1.25)return
      e.preventDefault()
      const w=wheel.current
      if(e.timeStamp-w.last>160){w.sum=0;w.locked=false}
      w.last=e.timeStamp
      if(w.locked||start||motion)return
      w.sum+=e.deltaX*(e.deltaMode===1?16:1)
      if(Math.abs(w.sum)<55)return
      w.locked=true
      const step=Math.sign(w.sum)
      finish(step,track.clientWidth)
    }
    track.addEventListener("pointerdown",down)
    track.addEventListener("pointermove",move)
    track.addEventListener("pointerup",up)
    track.addEventListener("pointercancel",cancel)
    track.addEventListener("lostpointercapture",cancel)
    track.addEventListener("wheel",scroll,{passive:false})
    return ()=>{
      clearTap()
      clearTimeout(holdTimer)
      paint(fit)
      stop()
      track.removeEventListener("pointerdown",down)
      track.removeEventListener("pointermove",move)
      track.removeEventListener("pointerup",up)
      track.removeEventListener("pointercancel",cancel)
      track.removeEventListener("lostpointercapture",cancel)
      track.removeEventListener("wheel",scroll)
    }
  },[disabled,photoId,viewer,single])
  return <div data-swipe-stage="" onContextMenu={e=>{if(viewer)e.preventDefault()}} onClick={e=>e.stopPropagation()} className="w-full overflow-hidden">
    <div ref={rail} className="relative h-[calc(100dvh-9rem)] select-none" style={{touchAction:disabled?"auto":viewer?"none":"pan-y pinch-zoom",WebkitTouchCallout:viewer?"none":undefined}}>
      {children}
    </div>
  </div>
}
