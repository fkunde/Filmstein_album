export function liveChanges(current:string[],visible:string[]){
  const before=new Set(current),after=new Set(visible)
  return {added:[...after].filter(id=>!before.has(id)),removed:current.filter(id=>!after.has(id))}
}
export function canPublish(settings:{live_state?:unknown;auto_publish?:boolean}|null|undefined){
  return !!settings&&settings.live_state!=="paused"&&settings.auto_publish===true
}
