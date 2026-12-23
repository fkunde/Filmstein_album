const uuid='[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
const uuidPattern=new RegExp('^'+uuid+'$')
const raw=/\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef|srw)$/i
export function originalBranch(fileName:string){return raw.test(fileName)?'raw':'original'}
export function canonicalOriginalKey(projectId:string,photoId:string,fileName:string,originalId:string){
 return `${projectId}/${photoId}/${originalBranch(fileName)}/${originalId}.bin`
}
/** A shape check only. The worker's exact lease+ledger validation is mandatory. */
export function isCanonicalOriginalSource(projectId:string,photoId:string|null,fileName:string,key:string|null){
 if(!uuidPattern.test(projectId)||!photoId||!/^[A-Za-z0-9_-]+$/.test(photoId)||!key)return false
 const prefix=`${projectId}/${photoId}/${originalBranch(fileName)}/`
 return key.startsWith(prefix)&&new RegExp('^'+uuid+'[.]bin$').test(key.slice(prefix.length))
}
