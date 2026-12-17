"use client";
import {useTranslator} from "@/i18n/client";
import {colors,defaultNames,xmpSidecar,type EditReview} from "@/lib/bridge";
import {colorLabelMap,type Photo} from "@/data/mockData";
import {Star} from "lucide-react";
import {useToast} from "@/components/ui/ToastProvider";

export {reviewKey,type EditReview} from "@/lib/bridge";
export function Stars({photo,edit}:{photo:Photo;edit:EditReview}){
  const tr=useTranslator();
  return <div className="flex items-center" onClick={e=>e.stopPropagation()}>
    {[1,2,3,4,5].map(n=><button type="button" className="px-px py-1 hover:text-amber-400" key={n}
      aria-label={tr("Rating")+" "+n} aria-pressed={photo.rating===n} onClick={()=>edit([photo.id],{rating:photo.rating===n?0:n})}>
      <Star size={15} className={(photo.rating??0)>=n?"fill-amber-400 text-amber-400":"text-slate-400"}/>
    </button>)}
    {photo.rating===-1 && <span className="ml-1 text-red-500" title={tr("Rejected")}>×</span>}
  </div>
}
export function LabelNames({names,save}:{names:string[];save:(names:string[])=>void}){
  const tr=useTranslator();
  const {toast}=useToast();
  return <details className="text-xs"><summary className="cursor-pointer font-medium text-gallery-stone hover:text-gallery-ink">{tr("Color label names")}</summary>
    <form className="mt-2 space-y-2" key={names.join("|")} onSubmit={e=>{
      e.preventDefault();
      const form=new FormData(e.currentTarget);
      const values=colors.map(c=>String(form.get(c)).trim());
      if(values.some(v=>!v)||new Set(values.map(v=>v.toLowerCase())).size!==5){toast({variant:"error",title:tr("Use five different label names.")});return}
      save(values);
      toast({variant:"success",title:tr("Saved")});
    }}>
      {colors.map((c,i)=><label key={c} className="flex items-center gap-2"><span className={`size-3 rounded-full ${colorLabelMap[c].bg}`}/>
        <input aria-label={tr(colorLabelMap[c].label)} required name={c} defaultValue={names[i]} maxLength={50} className="min-w-0 flex-1 rounded border p-1.5"/></label>)}
      <div className="flex justify-between"><button type="button" onClick={()=>save(defaultNames)}>{tr("Reset")}</button><button className="text-primary">{tr("Save")}</button></div>
    </form>
  </details>
}
export async function exportSidecars(photos:Photo[],names:string[]){
  const {default:JSZip}=await import("jszip");
  const zip=new JSZip();
  const used=new Set<string>();
  for(const photo of photos){
    const color=colors.findIndex(c=>photo.adminColorTags?.includes(c));
    const label=color>=0?names[color]:photo.xmpLabel??"";
    const stem=(photo.sourceName||photo.fileName).replace(/\.[^.]+$/,"").replace(/[\\/:*?"<>|]/g,"_");
    const safe=stem+".xmp";
    const path=used.has(safe.toLowerCase())?photo.id+"/"+safe:safe;
    used.add(safe.toLowerCase());
    zip.file(path,xmpSidecar({rating:photo.rating??0,label}));
  }
  const link=document.createElement("a");
  link.href=URL.createObjectURL(await zip.generateAsync({type:"blob"}));
  link.download="Snapflare-XMP.zip";
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
