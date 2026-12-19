/** Only a newly created placeholder may inherit a web batch's publish choice. */
export function publishNewUpload(session: {
  upload_source: string
  upload_category: string | null
  target_photo_id: string | null
  matched_photo_id: string | null
  classification: string
  upload_decision: string | null
}, photoId: string | null) {
  return Boolean(photoId && session.target_photo_id === photoId &&
    session.upload_source === 'admin' && ['publish-new', 'publish-immediate', 'publish-keepers', 'publish-retouch'].includes(session.upload_category ?? '') &&
    session.classification === 'new_original' && !session.matched_photo_id && !session.upload_decision)
}

export function assignUploadMode(file: {
  classification?: string
  nameDecision?: "separate" | "version"
  checksumSha256?: string
  matchedPhotoId?: string | null
}) {
  if (!file.checksumSha256) return "review"
  if (file.classification === "new_original") return "new"
  if (file.classification === "retouch_upload" && file.matchedPhotoId) return "version"
  if (file.classification === "duplicate_original") {
    if (file.nameDecision === "separate") return "new"
    if (file.nameDecision === "version" && file.matchedPhotoId) return "version"
  }
  return "review"
}

export type NameDecision = "separate" | "version" | "skip"
type QueueItem = {
  id:string
  fileName:string
  status:string
  checksumSha256?:string
  uploadDecision?:string|null
  nameDecision?:NameDecision
  classification?:string
  matchedPhotoId?:string|null
  reason?:string
}

export function planUploads<T extends QueueItem>(files:T[],mode:"new"|"version"){
  const hashes=new Set<string>()
  const names=new Set<string>()
  const duplicates=new Set<string>()
  const conflicts=new Set<string>()
  const skipped=new Set<string>()
  const ready:T[]=[], problems:T[]=[]
  for(const file of files){
    const {id,checksumSha256:hash,status,nameDecision}=file
    if(status==="Failed"){problems.push(file);continue}
    if(file.uploadDecision==="skip" || (hash && hashes.has(hash))){
      duplicates.add(id)
      continue
    }
    const name=file.fileName.trim().normalize("NFC")
    const conflict=file.reason==="matched existing original filename" ||
      (file.classification==="new_original" && names.has(name))
    if(status==="Pending" && conflict){
      conflicts.add(id)
      if(nameDecision==="skip"){skipped.add(id);continue}
    }
    if(!hash || file.classification==="unknown" || file.classification==="invalid_retouch_reference"){
      if(status==="Pending")problems.push(file)
      continue
    }
    hashes.add(hash)
    names.add(name)
    if(status!=="Pending")continue
    if(conflict){
      if(nameDecision==="separate" || (nameDecision==="version" && file.matchedPhotoId))ready.push(file)
      else problems.push(file)
    }else if(assignUploadMode({...file,nameDecision:undefined})===mode)ready.push(file)
    else problems.push(file)
  }
  return {ready,problems,duplicates,conflicts,skipped,
    unresolved:problems.filter(f=>conflicts.has(f.id)).length}
}
