import {createHash} from 'node:crypto'

export function hashKey(key:string){
  return createHash('sha256').update(key).digest('hex')
}

export type Claim={file_id:string; lease:string; project_id:string; photo_id:string; bucket_name:string; object_key:string; original_file_name?:string; original_sha?:string; display_sha?:string}
export type Box=[number,number,number,number]
export type Check={file_id:string; state:'closed'|'review'|'none'|'clear'|'failed'|'queued'|'running'; boxes:Box[];source?:'local'|'r2'}

export function displayKey(job:Claim, bucket:string, bases:string[]){
  if(!bucket || job.bucket_name!==bucket || !job.object_key) return null
  let key=job.object_key
  for(const base of bases){
    const prefix=base.replace(/\/+$/,'')+'/'
    if(base && key.startsWith(prefix)){key=key.slice(prefix.length);break}
  }
  key=key.replace(/^\/+/, '')
  const folder=job.project_id+'/'+job.photo_id+'/display/'
  const name=key.slice(folder.length)
  if(!key.startsWith(folder)||!name||name==='.'||name==='..'||/[\\/?#%]/.test(name))return null
  return key
}

function isBox(b:unknown):b is Box{
  return Array.isArray(b)&&b.length===4&&b.every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1)
    &&b[2]>0&&b[3]>0&&b[0]+b[2]<=1.00001&&b[1]+b[3]<=1.00001
}
export function validResult(state:unknown,boxes:unknown){
  if(!Array.isArray(boxes)||boxes.length>80||!boxes.every(isBox))return false
  if(state==='closed'||state==='review')return boxes.length>0
  return (state==='clear'||state==='none'||state==='failed')&&boxes.length===0
}

export function configured(){
  return Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET_NAME)
}

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
export function readBatch(input:unknown){
  if(!Array.isArray(input)||input.length<1||input.length>20)return null
  const ids=new Set<string>()
  const items=[]
  for(const entry of input){
    if(!entry||typeof entry!=='object')return null
    const {file,lease,state,boxes,source}=entry
    if(typeof file!=='string'||typeof lease!=='string'||!uuid.test(file)||!uuid.test(lease)||
      ids.has(file.toLowerCase())||!validResult(state,boxes)||!['local','r2'].includes(source))return null
    ids.add(file.toLowerCase())
    items.push({file,lease,state,boxes,source})
  }
  return items
}
