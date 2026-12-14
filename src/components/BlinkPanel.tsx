"use client"

import {useEffect,useRef,useState} from "react"
import {ScanFace} from "lucide-react"
import type {Photo} from "@/data/mockData"
import type {Check} from "@/lib/blink"

const copy={
  zh:{
    local:"本机原片",remote:"云端展示图",disabled:"项目所有者尚未启用检测。",
    title:"闭眼检测",offline:"等待设备连接",online:"设备在线",pair:"启用并配对",rotate:"更换密钥",stop:"关闭检测",
    explain:"仅检测本项目中管理员和 FTP 上传的 R2 展示图，包含历史照片。设备优先读取指定目录内校验一致的原片，找不到时从 R2 读取展示图。结果仅供管理员复核。",
    instructions:"在 Mac 上运行「启动云相册检测.command」，输入以下网址、密钥和可选的原片文件夹。密钥只显示一次，请保存在密码管理器中。",
    replace:"旧密钥将立即失效。要更换密钥吗？",remove:"关闭将撤销密钥并删除本项目的检测结果。原图会保留。继续吗？",
    hide:"隐藏密钥",close:"关闭",retry:"重试失败项",error:"无法同步检测状态，请检查服务配置并重试。",loading:"正在读取…",
    closed:"疑似闭眼",review:"待复核",none:"未检测到人脸",clear:"未发现闭眼",failed:"失败",pending:"等待处理",empty:"此分类暂无照片",
    done:"已处理",more:"显示更多",note:"小脸可能漏检。检测不会改变发布或打印状态。"
  },
  en:{
    local:"Local original",remote:"Cloud preview",disabled:"Detection has not been enabled by the owner.",
    title:"Blink detection",offline:"Waiting for device",online:"Device online",pair:"Enable and pair",rotate:"Replace key",stop:"Disable",
    explain:"The paired device can read current and past R2 display images from admin and FTP uploads in this project. Only admins see results.",
    instructions:"Run 启动云相册检测.command on your Mac. Enter this address, key and optional local folder. Save the key in a password manager. It appears only once.",
    replace:"Replace the key and revoke the old one?",remove:"Disable detection and erase this project’s results? Photos are preserved.",
    hide:"Hide key",close:"Close",retry:"Retry failed",error:"Could not sync. Check the service settings and try again.",loading:"Loading…",
    closed:"Possible blink",review:"Review",none:"No face found",clear:"No blink detected",failed:"Failed",pending:"Pending",empty:"No photos in this group",
    done:"Processed",more:"Show more",note:"Small faces can be missed. Publishing and printing are unchanged."
  },
  de:{
    local:"Lokales Original",remote:"Cloud-Vorschau",disabled:"Die Erkennung ist noch nicht aktiviert.",
    title:"Blinzelerkennung",offline:"Warte auf Gerät",online:"Gerät online",pair:"Aktivieren und koppeln",rotate:"Schlüssel ersetzen",stop:"Deaktivieren",
    explain:"Das gekoppelte Gerät kann bisherige und neue R2-Ansichtsbilder aus Admin- und FTP-Uploads dieses Projekts lesen. Nur Admins sehen Ergebnisse.",
    instructions:"Öffne 启动云相册检测.command auf dem Mac. Gib Adresse, Schlüssel und optional den lokalen Ordner ein. Speichere den einmal angezeigten Schlüssel im Passwortmanager.",
    replace:"Den alten Schlüssel sperren und ersetzen?",remove:"Erkennung deaktivieren und Ergebnisse löschen? Fotos bleiben erhalten.",
    hide:"Schlüssel ausblenden",close:"Schließen",retry:"Fehler erneut prüfen",error:"Synchronisierung fehlgeschlagen. Einstellungen prüfen und erneut versuchen.",loading:"Wird geladen…",
    closed:"Augen evtl. zu",review:"Prüfen",none:"Kein Gesicht",clear:"Kein Blinzeln erkannt",failed:"Fehler",pending:"Ausstehend",empty:"Keine Fotos in dieser Gruppe",
    done:"Bearbeitet",more:"Mehr anzeigen",note:"Kleine Gesichter können übersehen werden. Freigabe und Druck bleiben unverändert."
  }
}
type Status={revision?:string;owner:boolean;enabled:boolean;online?:boolean;checks:Check[]}
const groups=['closed','review','none','clear','failed','pending'] as const
const btn='rounded-lg border bg-background px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50'

export default function BlinkPanel({projectId,photos}:{projectId:string;photos:Photo[]}){
  const [locale,setLocale]=useState<keyof typeof copy>("zh")
  const t=copy[locale]
  const endpoint='/api/projects/'+encodeURIComponent(projectId)+'/blink'
  const [open,setOpen]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState(false)
  const [changeFailed,setChangeFailed]=useState(false)
  const [status,setStatus]=useState<Status>()
  const [key,setKey]=useState('')
  const [filter,setFilter]=useState<typeof groups[number]>('closed')
  const [limit,setLimit]=useState(24)
  const [selected,select]=useState('')
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    if(!open||busy)return
    let disposed=false
    let timer:number
    let revision=""
    let delay=5000
    let failures=0
    const controller=new AbortController()
    async function read(){
      if(disposed)return
      try{
        if(!document.hidden){
          const res=await fetch(endpoint+'?revision='+revision,{cache:'no-store',signal:controller.signal})
          if(!res.ok)throw Error()
          const value:Status=await res.json()
          if(!disposed){
            setStatus(old=>({...value,checks:value.checks??old?.checks??[]}))
            setError(false)
            failures=0
            delay=value.online&&value.revision!==revision?5000:Math.min(30000,delay*2)
            revision=value.revision||""
            if(!value.enabled){setKey('');return}
          }
        }
      }catch{
        if(disposed)return
        setError(true)
        if(++failures>=3)return
        delay=15000*failures
      }
      if(!disposed)timer=window.setTimeout(read,delay)
    }
    void read()
    return ()=>{disposed=true;controller.abort();clearTimeout(timer)}
  },[endpoint,open,busy])

  async function change(action:'pair'|'stop'|'retry'){
    if(action==='stop'&&!confirm(t.remove))return
    if(action==='pair'&&status?.enabled&&!confirm(t.replace))return
    setBusy(true);setChangeFailed(false)
    try{
      const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action})})
      if(!res.ok)throw Error()
      const value=await res.json()
      if(action!=='retry')setKey(value.token||'')
      if(action==='stop'){setStatus(undefined);select('')}
      setError(false)
    }catch{setChangeFailed(true)}finally{setBusy(false)}
  }
  const byFile=new Map(status?.checks.map(c=>[c.file_id,c]))
  const rows=open&&status?.enabled?photos.flatMap((p:Photo & {displayFileId?:string})=>{
    if(!p.displayFileId||!p.displayUrl||p.uploadSource==='customer_qr')return []
    const c=byFile.get(p.displayFileId)
    if(!c)return []
    const group=c.state==='queued'||c.state==='running'?'pending':c.state
    return [{p,c,group}]
  }):[]
  const shown=rows.filter(r=>r.group===filter)
  const current=rows.find(r=>r.c.file_id===selected)
  const total=rows.length
  const done=rows.filter(r=>r.group!=='pending').length
  return <section className="mb-4 rounded-xl border bg-card text-sm">
    <button className="flex w-full items-center gap-2 px-4 py-3 font-medium" aria-expanded={open} disabled={busy}
      onClick={()=>{const lang=document.documentElement.lang;setLocale(lang.startsWith("de")?"de":lang.startsWith("en")?"en":"zh");setOpen(!open);setKey('');select('')}}><ScanFace size={18}/>{t.title}
      {open&&status?.enabled&&<span className="text-xs text-muted-foreground">{status.online?t.online:t.offline}</span>}
      <span className="ml-auto">{open?'−':'+'}</span></button>
    {open&&<div className="space-y-3 border-t p-4">
      <p className="text-muted-foreground">{t.explain}</p>
      {(error||changeFailed)&&<p role="alert" className="text-destructive">{t.error}</p>}
      {!status&&!error&&<p>{t.loading}</p>}
      {status&&!status.owner&&!status.enabled&&<p>{t.disabled}</p>}
      {status?.owner&&<div className="flex flex-wrap gap-2">
        <button className={btn} disabled={busy} onClick={()=>change('pair')}>{status.enabled?t.rotate:t.pair}</button>
        {status.enabled&&<button className={btn} disabled={busy} onClick={()=>change('stop')}>{t.stop}</button>}
        {rows.some(r=>r.group==='failed')&&<button disabled={busy} className={btn} onClick={()=>change('retry')}>{t.retry}</button>}
      </div>}
      {key&&<div className="space-y-2 rounded-lg bg-muted p-3"><p>{t.instructions}</p>
        <code className="block select-all break-all">{window.location.origin}</code>
        <code className="block select-all break-all">{key}</code>
        <button className={btn} onClick={()=>setKey('')}>{t.hide}</button></div>}
      {status?.enabled&&<>
        <p aria-live="polite">{t.done} {done} / {total} · {t.local} {rows.filter(r=>r.c.source==='local').length} · {t.remote} {rows.filter(r=>r.c.source==='r2').length}</p>
        <p className="text-xs text-muted-foreground">{t.note}</p>
        <div className="flex flex-wrap gap-2">{groups.map(g=><button key={g} aria-pressed={g===filter}
          onClick={()=>{setFilter(g);setLimit(24)}} className={btn+' aria-pressed:border-primary aria-pressed:text-primary'}>
          {t[g]} {rows.filter(r=>r.group===g).length}</button>)}</div>
        {!shown.length&&<p className="text-muted-foreground">{t.empty}</p>}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {shown.slice(0,limit).map(({p,c})=><button key={c.file_id} onClick={()=>{select(c.file_id);dialog.current?.showModal()}}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="aspect-[4/3] w-full rounded-md bg-muted object-contain" loading="lazy" src={p.thumbUrl||p.displayUrl} alt=""/>
            <span className="block truncate text-xs">{p.fileName}</span></button>)}
        </div>
        {shown.length>limit&&<button className={btn} onClick={()=>setLimit(limit+24)}>{t.more}</button>}
        <dialog ref={dialog} onClose={()=>select('')} className="fixed inset-0 m-auto max-w-[96vw] rounded-xl bg-card p-3 text-foreground backdrop:bg-black/70">
          <div className="mb-2 flex items-center justify-between gap-3"><span className="truncate">{current?.p.fileName} {current?.c.source==='local'?t.local:current?.c.source==='r2'?t.remote:''}</span>
            <button autoFocus className={btn} onClick={()=>dialog.current?.close()}>{t.close}</button></div>
          {current&&<div className="relative mx-auto w-fit">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="block max-h-[76vh] w-auto max-w-[86vw]" src={current.p.displayUrl} alt={current.p.fileName}/>
            {current.c.boxes.map(([x,y,w,h],i)=><span key={i} className="absolute border-2 border-amber-400 shadow"
              style={{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'}}/>)}
          </div>}
        </dialog>
      </>}
    </div>}
  </section>
}
