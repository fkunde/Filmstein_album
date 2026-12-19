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

export default function AlbumCreator({projectId,type,folders,parentId,onCreated,onCancel,sheet=false}:{
  sheet?:boolean; projectId:string; type:ProjectType; folders:AlbumOption[]; parentId?:string;
  onCreated:(album:AlbumOption)=>void; onCancel:()=>void;
}){
  const tr=useTranslator();
  const [more,setMore]=useState(false);
  const [name,setName]=useState("");
  const [saving,setSaving]=useState(false);
  const [failed,setFailed]=useState(false);
  const parent=folders.find(f=>f.id===parentId);
  const siblings=folders.filter(f=>(f.parent_id||"")===(parentId||""));
  const taken=(value:string)=>siblings.some(f=>f.name.trim().toLowerCase()===value.trim().toLowerCase());
  const choices=suggestions[type].map(tr).filter(s=>!taken(s));
  const duplicate=taken(name);
  const form = <form className="space-y-3 rounded-xl border bg-card p-3 text-sm" onSubmit={async e=>{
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
    <div className="font-semibold">{tr(parent ? "New subgroup" : "New group")}</div>
    {parent && <p className="break-words text-xs text-muted-foreground">{tr("Parent group")} · {albumPath(parent,folders)}</p>}
    <input autoFocus aria-label={tr("Group name")} disabled={saving} value={name} onChange={e=>setName(e.target.value)}
      onKeyDown={e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();onCancel()}}}
      placeholder={tr("Group name")} className="h-10 w-full rounded-lg border bg-background px-3 text-base sm:text-sm"/>
    {choices.length>0 && <div>
      <p className="mb-2 text-xs text-muted-foreground">{tr(type)} · {tr("Suggested names")}</p>
      <div className="flex flex-wrap gap-1.5">{(more ? choices : choices.slice(0,6)).map(label=>
        <button key={label} type="button" disabled={saving} aria-pressed={name===label} onClick={()=>setName(label)}
          className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted aria-pressed:border-primary aria-pressed:text-primary">{label}</button>)}
        {choices.length>6 && <button type="button" className="px-2 text-xs text-tech-blue" onClick={()=>setMore(!more)}>{tr(more ? "Show less" : "Show more")}</button>}
      </div>
    </div>}
    {(duplicate||failed) && <p role="alert" className="text-xs text-destructive">{tr(duplicate?"That album already exists.":"Could not create album. Please try again.")}</p>}
    <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 bg-card py-2">
      <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>{tr("Cancel")}</Button>
      <Button type="submit" size="sm" disabled={saving||duplicate||!name.trim()}>{tr(saving?"Saving…":"Create")}</Button>
    </div>
  </form>
  if (!sheet) return form;
  return <dialog aria-label={tr("New group")} ref={el=>{if(el && !el.open) el.showModal()}}
    onCancel={e=>{e.preventDefault(); if(!saving)onCancel()}}
    className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[85dvh] w-full max-w-none overflow-y-auto rounded-t-xl bg-card pb-[env(safe-area-inset-bottom)] backdrop:bg-black/40">
    {form}
  </dialog>
}
