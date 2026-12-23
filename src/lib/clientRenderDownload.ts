/** A single explicit download action can prepare one large derivative and
 * check its metadata a bounded number of times. No background polling. */
export async function checkClientRenderDownload(url:string,client:boolean):Promise<'ready'|'pending'|'failed'|'unsupported'>{
 let check=await fetch(url,{method:'HEAD'})
 if(check.ok)return 'ready'
 if(!client||check.headers.get('x-large-render-state')!=='pending')return 'failed'
 const prep=await fetch(url+(url.includes('?')?'&':'?')+'prepare=1')
 if(prep.status===200){const verified=await fetch(url,{method:'HEAD'});return verified.ok?'ready':'pending'}
 if(prep.status!==202){const state=prep.headers.get('x-large-render-state');return state==='busy'?'pending':state==='unsupported'?'unsupported':'failed'}
 for(const ms of [3000,5000,8000]){
  await new Promise(resolve=>setTimeout(resolve,ms))
  check=await fetch(url,{method:'HEAD'})
  if(check.ok)return 'ready'
  if(check.headers.get('x-large-render-state')!=='pending')return 'failed'
 }
 return 'pending'
}
