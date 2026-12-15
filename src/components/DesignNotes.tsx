"use client"

import {useEffect, useRef, useState} from "react"
import {ScanLine, X, Check} from "lucide-react"

type Box={left:number;top:number;width:number;height:number}
function hit(x:number,y:number) {
  const el=document.elementsFromPoint(x,y).find(n=>!n.closest("[data-design-notes]")&&n instanceof HTMLElement)
  return el?.closest("button, a, label, summary, [role=button], h1, h2, h3, p, input, select") ?? el
}
function describe(element:Element) {
  const path=[]
  for(let n:Element|null=element; n&&path.length<7; n=n.parentElement){
    const same=Array.from(n.parentElement?.children??[]).filter(s=>s.tagName===n?.tagName)
    path.unshift(n.localName+(same.length>1?":nth-of-type("+(same.indexOf(n)+1)+")":""))
  }
  // No form values, URLs, image data or account information in annotations.
  return path.join(" > ")
}
export default function DesignNotes(){
  const [visible,show]=useState(false)
  const [active,arm]=useState(false)
  const [box,setBox]=useState<Box>()
  const [target,setTarget]=useState("")
  const [note,setNote]=useState("")
  const [message,setMessage]=useState("")
  const [busy,setBusy]=useState(false)
  const start=useRef<[number,number]|null>(null)
  const overlay=useRef<HTMLDialogElement>(null)
  function reset(){
    start.current=null;setBox(undefined);setTarget("");setNote("");arm(false)
  }
  useEffect(()=>{
    if(!["localhost","127.0.0.1"].includes(location.hostname))return
    function key(e:KeyboardEvent){
      if(e.altKey&&e.shiftKey&&e.code==="KeyM"){
        e.preventDefault();show(true);arm(true);setMessage("")
      }
    }
    const timer=setTimeout(()=>show(location.pathname==="/design-review"||new URLSearchParams(location.search).has("review")),0)
    window.addEventListener("keydown",key)
    return ()=>{clearTimeout(timer);window.removeEventListener("keydown",key)}
  },[])
  useEffect(()=>{
    const el=overlay.current
    if(active)el?.showModal()
    return ()=>el?.close()
  },[active])
  async function save(){
    if(!box||!target||!note.trim()||busy)return
    setBusy(true)
    try{
      const screen=location.pathname==="/design-review" ? "preview/"+(new URLSearchParams(location.search).get("page")==="list"?"list":"library")
        : location.pathname.replace(/\/(projects|upload|share)\/[^/]+/,"/$1/:id")
      const res=await fetch("/api/design-notes",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({screen,target,rect:[box.left,box.top+scrollY,box.width,box.height,innerWidth,innerHeight].map(Math.round),note})})
      if(!res.ok)throw Error()
      reset();setMessage("已保存")
    }catch{setMessage("保存失败，请重试")}finally{setBusy(false)}
  }
  if(!visible)return null
  return <>
    <div data-design-notes className="fixed bottom-5 right-5 z-[9999] flex items-center rounded-full bg-slate-950 text-white shadow-lg">
      <button className="flex items-center gap-2 py-2.5 pl-4 pr-3 text-sm" title="Option + Shift + M" onClick={()=>{arm(true);setMessage("")}}>
        <ScanLine size={17}/>{message?message+" · 继续框选":"框选批注"}</button>
      <button aria-label="隐藏批注工具" className="py-2 pl-1 pr-3" onClick={()=>show(false)}><X size={15}/></button>
    </div>
    <dialog data-design-notes ref={overlay} onCancel={reset}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden bg-transparent text-foreground backdrop:bg-transparent">
      <div className="absolute inset-0 touch-none cursor-crosshair"
        onPointerDown={e=>{
          if(busy||!e.isPrimary||e.button!==0)return
          start.current=[e.clientX,e.clientY];e.currentTarget.setPointerCapture(e.pointerId)
          setBox(undefined);setTarget("")
        }}
        onPointerMove={e=>{
          if(!start.current||!e.isPrimary)return
          const [x,y]=start.current
          setBox({left:Math.min(x,e.clientX),top:Math.min(y,e.clientY),width:Math.abs(e.clientX-x),height:Math.abs(e.clientY-y)})
        }}
        onPointerCancel={reset}
        onPointerUp={e=>{
          if(!start.current||!e.isPrimary)return
          const [x,y]=start.current
          start.current=null
          overlay.current?.close(); const el=hit((x+e.clientX)/2,(y+e.clientY)/2)
          overlay.current?.showModal(); const small=Math.abs(e.clientX-x)<6&&Math.abs(e.clientY-y)<6
          const r=small&&el?el.getBoundingClientRect():{left:Math.min(x,e.clientX),top:Math.min(y,e.clientY),width:Math.max(4,Math.abs(e.clientX-x)),height:Math.max(4,Math.abs(e.clientY-y))}
          setBox({left:r.left,top:r.top,width:r.width,height:r.height})
          setTarget(el?describe(el):"区域")
        }}/>
      {box&&<div className="pointer-events-none absolute rounded border-2 border-blue-600 bg-blue-500/10 shadow-[0_0_0_9999px_rgba(15,23,42,.16)]" style={box}/>}
      {target&&box?<form className="absolute w-[min(300px,94vw)] rounded-xl border bg-white p-3 shadow-xl" onSubmit={e=>{e.preventDefault();void save()}}
        style={{left:Math.max(5,Math.min(innerWidth-310,box.left)),top:Math.max(6,Math.min(innerHeight-161,box.top+box.height+166<innerHeight?box.top+box.height+8:box.top-158))}}>
        <textarea autoFocus aria-label="修改意见" maxLength={500} className="h-[72px] w-full resize-none rounded-md border p-2 text-sm" placeholder="这里怎么改？" value={note} onChange={e=>setNote(e.target.value)}/>
        <div className="mt-1 flex items-center justify-between text-sm">
          <button type="button" onClick={reset}>取消</button>
          {message&&<span role="alert">{message}</span>}
          <button disabled={busy||!note.trim()} className="flex items-center gap-1 rounded-md bg-primary px-3 py-2 text-white disabled:opacity-50"><Check size={15}/>保存批注</button>
        </div>
      </form>:<button className="absolute right-4 top-4 flex gap-2 rounded-full bg-slate-950 px-4 py-2 text-sm text-white" onClick={reset}>点击或拖框 <X size={17}/></button>}
    </dialog>
  </>
}
