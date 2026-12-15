import { XMLParser, XMLValidator } from "fast-xml-parser";

export const colors = ["red","yellow","green","blue","purple"] as const;
export type BridgeColor = typeof colors[number];
export type BridgeMark = {rating?:number; label?:string};
export const defaultNames = ["Select","Second","Approved","Review","To Do"];
const aliases = [
  ["red","红色","红","选择","选取","rot","auswahl","auswählen"],
  ["yellow","黄色","黄","第二选择","第二","gelb","zweite wahl","zweite"],
  ["green","绿色","绿","已批准","批准","grün","genehmigt"],
  ["blue","蓝色","蓝","待审阅","审阅","蓝色标签","blau","überprüfen","überprüfung"],
  ["purple","紫色","紫","待处理","待办","待办事项","violett","lila","zu erledigen"],
];
export function labelColor(label:string, names=defaultNames):BridgeColor|undefined {
  const value=label.trim().toLowerCase();
  if(!value) return;
  const custom=names.findIndex(n=>n.trim().toLowerCase()===value);
  return colors[custom>=0?custom:aliases.findIndex((a,i)=>a.includes(value)||defaultNames[i].toLowerCase()===value)];
}
export function normalizeMark(input:unknown):BridgeMark {
  const mark:BridgeMark={};
  if(!input || typeof input!=="object") return mark;
  const {rating,label}=input as BridgeMark;
  if(typeof rating==="number" && Number.isInteger(rating) && rating>=-1 && rating<=5) mark.rating=rating;
  if(typeof label==="string" && label.length<=128 && !/[\x00-\x1f]/.test(label)) mark.label=label.trim();
  return mark;
}
export function parseXmp(xml:string):BridgeMark {
  if(!xml || xml.length>2097152 || /<!DOCTYPE|<!ENTITY/i.test(xml)) return {};
  try {
    if(XMLValidator.validate(xml)!==true) return {};
    const root=new XMLParser({ignoreAttributes:false,attributeNamePrefix:"",parseTagValue:false,processEntities:false}).parse(xml);
    const result:BridgeMark={};
    const walk=(node:Record<string,unknown>,prefixes:string[],depth:number)=>{
      if(!node || typeof node!=="object" || depth>16) return;
      const keys=Object.keys(node);
      const local=keys.filter(k=>k.startsWith("xmlns:")&&node[k]==="http://ns.adobe.com/xap/1.0/").map(k=>k.slice(6));
      const active=[...prefixes.filter(p=>!("xmlns:"+p in node)),...local];
      for(const key of keys){
        const val=node[key];
        if(typeof val==="object") walk(val as Record<string,unknown>,active,depth+1);
        if(typeof val!=="string") continue;
        const [prefix,field]=key.split(":");
        if(!active.includes(prefix)) continue;
        if(field==="Rating" && /^(-1|[0-5])(\.0+)?$/.test(val)) result.rating=Number(val);
        if(field==="Label") result.label=val.replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&");
      }
    };
    walk(root,[],0);
    return normalizeMark(result);
  }catch{return {}}
}
export function embeddedXmp(bytes:Uint8Array):BridgeMark {
  // Search for a packet before decoding so large camera files stay binary.
  const signature="<x:xmpmeta";
  let start=0;
  while((start=bytes.indexOf(60,start))!==-1){
    let i=1;
    while(i<signature.length && bytes[start+i]===signature.charCodeAt(i)) i++;
    if(i===signature.length){
      const packet=new TextDecoder().decode(bytes.subarray(start,start+2097152));
      const close=packet.indexOf("</x:xmpmeta>");
      if(close>=0) return parseXmp(packet.slice(0,close+12));
      return {};
    }
    start++;
  }
  return {};
}
export function xmpSidecar(mark:BridgeMark){
  const safe=(mark.label??"").replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;").replaceAll(">","&gt;");
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="${mark.rating??0}" xmp:Label="${safe}"/></rdf:RDF></x:xmpmeta>`;
}
export function markFields(mark:BridgeMark){
  return {star_rating:Math.max(0,mark.rating??0),color_label:labelColor(mark.label??"")??"none"};
}
export function markMeta(mark:BridgeMark){
  return {bridge_rejected:mark.rating===-1,bridge_label:mark.label??""};
}
export function sidecarKey(path:string){
  return path.replace(/\.[^./]+$/,"").toLowerCase();
}

export type ReviewChange = {rating:number}|{color:BridgeColor|"none"};
export type EditReview=(ids:string[],change:ReviewChange)=>void;
export function reviewKey(e:Pick<KeyboardEvent,"key"|"ctrlKey"|"metaKey"|"shiftKey"|"altKey"|"isComposing">):ReviewChange|undefined{
  if(e.ctrlKey||e.metaKey||e.shiftKey||e.isComposing) return;
  if(e.altKey) return ["Backspace","Delete"].includes(e.key)?{rating:-1}:undefined;
  if(/^[0-5]$/.test(e.key))return {rating:Number(e.key)};
  if(/^[6-9]$/.test(e.key))return {color:colors[Number(e.key)-6]};
}
