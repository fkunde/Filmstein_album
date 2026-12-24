import {hasLargeImage, type ImageSize} from './displayPolicy.ts'
import {resolvePhotoPublicUrl} from './resolvePhotoPublicUrl.ts'
import type {PhotoFileRow, VersionBundle} from './photoVersions'

// Management-only opt-in metadata. This uses already-authorized/live file rows;
// no signed URL issuance, raw files, extra queries or storage reads.
export type MobileRendition = {
  versionId:string
  versionNo:number
  thumbnailUrl?:string
  displayUrl:string
  downloadUrl:string
  hasLargeImage:boolean
  largeUrl?:string
}
type Choice = 'original'|'manual'|'ai'|'current'
export type MobileRenditions = Partial<Record<Choice,MobileRendition>> & {preferred?:Choice}
function meta(file?:PhotoFileRow) {
  const value=file?.processing_meta
  return value && typeof value==='object' ? value as Record<string,unknown> : {}
}
function isAI(file?:PhotoFileRow){
  return meta(file).derived_from==='ai_retouch'
}
function size(file?:PhotoFileRow):ImageSize{
  const f=file as (PhotoFileRow & {file_size_bytes?:number|string})|undefined
  return {width:Number(f?.width)||undefined,height:Number(f?.height)||undefined,bytes:Number(f?.file_size_bytes)||undefined}
}
function url(file?:PhotoFileRow):string{
  return file?resolvePhotoPublicUrl(file as unknown as Record<string,unknown>):''
}
function rendition(bundle:VersionBundle):MobileRendition|undefined {
  const display=bundle.byBranch.display
  const full=bundle.byBranch.original // RAW is never a photographic large rendition.
  if(!display || !display.id || meta(display).bin_id)return undefined
  const displayUrl=url(display)
  if(!displayUrl)return undefined
  const thumb=bundle.byBranch.thumb
  // Ambiguous mixed-source versions must not pair assets from different edits.
  const sameSource=(other?:PhotoFileRow)=>!!other&&!meta(other).bin_id && isAI(other)===isAI(display) &&
    meta(other).session_id===meta(display).session_id &&
    (!isAI(display) || meta(other).run_id===meta(display).run_id)
  const largeUrl=sameSource(full) && hasLargeImage({display:size(display),full:size(full)}) ? url(full) : ''
  const distinct=Boolean(largeUrl && largeUrl!==displayUrl)
  return {versionId:display.id,versionNo:bundle.versionNo,displayUrl,downloadUrl:displayUrl,
    ...(sameSource(thumb)&&url(thumb)?{thumbnailUrl:url(thumb)}:{}),
    hasLargeImage:distinct,...(distinct?{largeUrl}:{})}
}
/** A version without a proof of provenance remains current/unclassified. We
 * only treat later non-AI photographic revisions as manual when the initial
 * original still exists; overwritten/deleted first versions remain ambiguous.
 */
export function mobilePhotoRenditions(versions:readonly VersionBundle[]): MobileRenditions {
  const result:MobileRenditions={}
  const sorted=[...versions].sort((a,b)=>a.versionNo-b.versionNo)
  for(const bundle of sorted){
    const value=rendition(bundle)
    if(!value)continue
    result.current=value
    const d=bundle.byBranch.display
    if(isAI(d)){result.ai=value;continue}
    const source=bundle.byBranch.original??bundle.byBranch.raw
    if(bundle.versionNo===1 && source && !meta(source).bin_id && !isAI(source)){
      result.original=value
    }else if(bundle.versionNo>1 && result.original)result.manual=value
  }
  if(result.current){
    // If latest is a provenance-ambiguous edit, never pretend a prior one is
    // the current photograph. Otherwise preserve management manual > AI > original.
    const classified=[result.manual,result.ai,result.original].some(v=>v?.versionId===result.current?.versionId)
    result.preferred=!classified?'current':result.manual?'manual':result.ai?'ai':result.original?'original':'current'
  }
  return result
}
