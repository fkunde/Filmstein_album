export type JsonReply = {ok:boolean; status:number; body: {success?:boolean; code?:string; error?:string; data?:{sessionId?:string;status?:string;uploadUrl?:string;needsComplete?:boolean;headers?:Record<string,string>}} | null}
export type UploadTransport = { init:()=>Promise<JsonReply>; put:(url:string,headers?:Record<string,string>)=>Promise<void>; complete:(sessionId:string)=>Promise<JsonReply>; sleep:(ms:number)=>Promise<void> }
const acknowledged = (status: unknown) => status === 'uploaded' || status === 'processing' || status === 'completed'

/** A bounded replay uses one stable requestId; it never creates another logical upload. */
export async function runDirectUpload(t:UploadTransport):Promise<'queued'|'duplicate'> {
  const request = async (fn:()=>Promise<JsonReply>, initializing=false) => {
    let last:JsonReply|undefined
    for(let n=0;n<3;n++) {
      try {
        last=await fn()
        const retryable=last.status>=500 || last.status===429 || (initializing && ['SESSION_INITIALIZING','EXACT_UPLOAD_PENDING'].includes(last.body?.code ?? ''))
        if(!retryable || n===2) return last
      } catch(error) { if(n===2) throw error }
      await t.sleep(250*(n+1))
    }
    if(!last) throw new Error('Request failed')
    return last
  }
  let init=await request(t.init,true)
  if(init.status===409 && init.body?.code==='EXACT_DUPLICATE') return 'duplicate'
  if(!init.ok || !init.body?.success || !init.body.data?.sessionId) throw new Error(init.body?.error || 'Upload initialization failed')
  const sessionId=init.body.data.sessionId
  if(acknowledged(init.body.data.status)) return 'queued'
  for(let n=0;n<2 && !init.body.data.needsComplete;n++) {
    const url=init.body.data.uploadUrl
    if(!url) throw new Error('Missing upload URL')
    try { await t.put(url,init.body.data.headers); break }
    catch(error) {
      if(n===1) throw error
      init=await request(t.init,true)
      if(!init.ok || !init.body?.success || init.body.data?.sessionId!==sessionId) throw new Error(init.body?.error || 'Upload recovery failed')
      if(acknowledged(init.body.data.status)) return 'queued'
    }
  }
  const result=await request(()=>t.complete(sessionId))
  if(!result.ok || !result.body?.success || !acknowledged(result.body.data?.status)) throw new Error(result.body?.error || 'Upload confirmation failed')
  return 'queued'
}
