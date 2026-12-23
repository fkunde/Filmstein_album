/** Camera wall timestamps stay wall timestamps, independent of server timezone.
 * Compare explicitly offset-aware EXIF separately from unknown-offset clocks. */
export type CaptureOrder =
  | { clock: 'absolute' | 'wall'; timestamp: number }
  | { clock: 'unknown'; timestamp: null }
export const UNKNOWN_CAPTURE: CaptureOrder = {clock:'unknown',timestamp:null}
const record=(o:unknown)=>o && typeof o==='object' && !Array.isArray(o) ? o as Record<string,unknown> : {}
export function captureOrderFromExif(exif:unknown):CaptureOrder {
  const x=record(exif), capture=record(x.capture)
  const date=typeof capture.time==='string'?capture.time:typeof x.captured_at==='string'?x.captured_at:''
  const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})?$/.exec(date)
  if(!m)return UNKNOWN_CAPTURE
  const [year,month,day,hour,minute,second]=m.slice(1,7).map(Number)
  if(year<1900||year>2200||month<1||month>12||day<1||day>31||hour>23||minute>59||second>59)return UNKNOWN_CAPTURE
  const millis=Date.UTC(year,month-1,day,hour,minute,second)
  const check=new Date(millis)
  if(check.getUTCFullYear()!==year||check.getUTCMonth()!==month-1||check.getUTCDate()!==day)return UNKNOWN_CAPTURE
  const fraction=m[7]??(typeof capture.fraction==='string' && /^\d{1,9}$/.test(capture.fraction)?capture.fraction:'')
  const offset=m[8]??(typeof capture.offset==='string'?capture.offset:'')
  let seconds=millis/1000+(fraction?Number('0.'+fraction):0)
  if(offset==='Z')return {clock:'absolute',timestamp:seconds}
  if(offset){
    const tz=/^([+-])(\d{2}):(\d{2})$/.exec(offset)
    if(!tz||Number(tz[2])>14||Number(tz[3])>59||(Number(tz[2])===14&&Number(tz[3])!==0))return UNKNOWN_CAPTURE
    seconds-=(tz[1]==='-'?-1:1)*(Number(tz[2])*60+Number(tz[3]))*60
    return {clock:'absolute',timestamp:seconds}
  }
  return {clock:'wall',timestamp:seconds}
}
export function compareCaptureOrder<T extends {captureOrder?:CaptureOrder;photoId:string;queuedAt:number}>(a:T,b:T){
  // Only called within a single clock domain (queue stream).
  const ta=a.captureOrder?.timestamp,tb=b.captureOrder?.timestamp
  const tie=a.photoId<b.photoId?-1:a.photoId>b.photoId?1:0
  if(typeof ta==='number'&&typeof tb==='number')return ta-tb || tie
  if(a.captureOrder?.clock==='unknown'&&b.captureOrder?.clock==='unknown')return tie
  return a.queuedAt-b.queuedAt || tie
}
