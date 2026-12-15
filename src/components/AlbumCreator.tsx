"use client";
import { useState } from "react";
import { useTranslator } from "@/i18n/client";
import type { ProjectType } from "@/data/mockData";
import { Button } from "./ui/button";

const suggestions: Record<ProjectType, string[]> = {
  Event: ["Event highlights","Guest portraits","Booth before opening","Crowd scenes","Hands-on demos","Registration","Keynote speeches","Product displays","Networking","Media interviews","Team portraits","Behind the scenes"],
  Wedding: ["Getting ready","Wedding ceremony","Couple portraits","Family portraits","Guest portraits","Reception","First dance","Wedding details"],
  Campaign: ["Product displays","Brand environment","Hands-on demos","Team portraits","Behind the scenes","Press photos"],
};

export type AlbumOption = { id:string; name:string; parent_id?:string|null };
export function albumPath(folder:AlbumOption, folders:AlbumOption[]){
  const names = [folder.name];
  const seen = new Set([folder.id]);
  let parent = folder.parent_id;
  while(parent && !seen.has(parent)){
    const row = folders.find(item=>item.id===parent);
    if(!row) break;
    seen.add(parent);
    names.unshift(row.name);
    parent=row.parent_id;
  }
  return names.join(" / ");
}

export default function AlbumCreator({projectId,type,folders,parentId,onCreated,onCancel}:{
  projectId:string; type:ProjectType; folders:AlbumOption[]; parentId?:string;
  onCreated:(album:AlbumOption)=>void; onCancel:()=>void;
}){
  const tr=useTranslator();
  const [name,setName]=useState("");
  const [saving,setSaving]=useState(false);
  const [failed,setFailed]=useState(false);
  const parent=folders.find(f=>f.id===parentId);
  const siblings=folders.filter(f=>(f.parent_id||"")===(parentId||""));
  const taken=(value:string)=>siblings.some(f=>f.name.trim().toLowerCase()===value.trim().toLowerCase());
  const choices=suggestions[type].map(tr).filter(s=>!taken(s));
  const duplicate=taken(name);
  return <form className="space-y-3 rounded-xl border bg-card p-3 text-sm" onSubmit={async e=>{
    e.preventDefault();
    if(saving||duplicate||!name.trim()) return;
    setSaving(true);
    setFailed(false);
    try {
      const res=await fetch(`/api/projects/${projectId}/folders`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:name.trim(),parentId:parentId||null})});
      const result=await res.json();
      if(!res.ok||!result.success||!result.data?.id) throw new Error();
      onCreated(result.data);
    } catch {setFailed(true);setSaving(false)}
  }}>
    <div className="font-semibold">{tr("New album")}</div>
    {parent && <p className="break-words text-xs text-muted-foreground">{tr("Parent album")} · {albumPath(parent,folders)}</p>}
    <input autoFocus aria-label={tr("Album name")} disabled={saving} value={name} onChange={e=>setName(e.target.value)}
      onKeyDown={e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();onCancel()}}}
      placeholder={tr("Album name")} className="h-10 w-full rounded-lg border bg-background px-3"/>
    {choices.length>0 && <div>
      <p className="mb-2 text-xs text-muted-foreground">{tr(type)} · {tr("Suggested names")}</p>
      <div className="flex flex-wrap gap-1.5">{choices.map(label=>
        <button key={label} type="button" disabled={saving} aria-pressed={name===label} onClick={()=>setName(label)}
          className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted aria-pressed:border-primary aria-pressed:text-primary">{label}</button>)}</div>
    </div>}
    {(duplicate||failed) && <p role="alert" className="text-xs text-destructive">{tr(duplicate?"That album already exists.":"Could not create album. Please try again.")}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>{tr("Cancel")}</Button>
      <Button type="submit" size="sm" disabled={saving||duplicate||!name.trim()}>{tr(saving?"Saving…":"Create")}</Button>
    </div>
  </form>
}
