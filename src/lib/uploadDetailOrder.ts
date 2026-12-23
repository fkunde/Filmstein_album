/** Active transfer rows must remain visible as earlier files finish. */
export function sortUploadDetails<T extends {status:string; uploadStartedAt?:number}>(files:readonly T[]):T[] {
 const rank=(s:string)=>s==="Uploading"?0:s==="Analyzing"?1:s==="Processing"?2:s==="Pending"?3:s==="Failed"?4:5
 return files.map((file,index)=>({file,index})).sort((a,b)=>
   rank(a.file.status)-rank(b.file.status) ||
   (b.file.uploadStartedAt??0)-(a.file.uploadStartedAt??0) || b.index-a.index
 ).map(({file})=>file)
}
