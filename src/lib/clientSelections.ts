export type PickItem = {id:string;note:string;done:boolean}
export type Submission = {id:string;client_name:string;submitted_at:string;revision:string;items:PickItem[]}

export function parsePicks(value:unknown, previous:PickItem[]=[]):PickItem[]|null {
  if(!Array.isArray(value)||!value.length||value.length>1000)return null
  const seen=new Set<string>()
  const old=new Map(previous.map(p=>[p.id,p]))
  const items:PickItem[]=[]
  for(const item of value){
    if(typeof item?.id!=="string"||!/^[-a-zA-Z0-9_]{1,128}$/.test(item.id)||seen.has(item.id)
      ||typeof item.note!=="string"||item.note.length>500||item.note.includes("\0"))return null
    seen.add(item.id)
    const note=item.note.trim()
    const prior=old.get(item.id)
    items.push({id:item.id,note,done:!!prior&&prior.note===note&&prior.done})
  }
  return items
}

export function pickCounts(lists:Submission[]){
  const counts=new Map<string,number>()
  for(const list of lists)for(const item of list.items)counts.set(item.id,(counts.get(item.id)??0)+1)
  return counts
}
