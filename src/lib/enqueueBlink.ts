import { blinkDb } from './blinkDb'

// Hints only. Unpaired projects incur no extra database or Edge request per upload.
// If the server restarts, the worker's periodic reconciliation covers any missed hints.
const active = new Map<string,number>()
export function rememberBlink(id:string, enabled:boolean) {
  if (enabled) active.set(id,Date.now()+30*60_000)
  else active.delete(id)
}
export function enqueueBlink(projectId:string,fileId:string|null) {
  if (!fileId || (active.get(projectId) ?? 0) <= Date.now()) return
  void blinkDb({action:'enqueue',id:projectId,file:fileId})
    .catch(()=>console.warn('[blink] enqueue deferred'))
}
