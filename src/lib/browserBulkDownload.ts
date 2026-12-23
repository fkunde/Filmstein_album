import { MAX_BULK_FILES, planZip, readableChunks, zipChunks, type ZipEntry } from './streamingZip'
export type BulkRequest = {photoIds:string[];clientSafe?:boolean;includeWatermark?:boolean;variant?:'preview'|'full'|'original'}
type PlanItem=ZipEntry&{photoId:string;fileId:string}
type DownloadPlan={entries:PlanItem[];directAvailable:boolean;totalBytes:number}
type LinkItem=PlanItem&{url:string}
type SaveHandle={createWritable:()=>Promise<WritableStream<Uint8Array>>}
type SavePicker=(options:{suggestedName:string;types:{description:string;accept:Record<string,string[]>}[]})=>Promise<SaveHandle>
const endpoint='/api/photos/download-zip'
class DirectUnavailable extends Error {}
function validatePlan(payload:unknown):DownloadPlan {
  const b=payload as DownloadPlan|null
  if(!b||!Array.isArray(b.entries)||!b.entries.length||b.entries.length>MAX_BULK_FILES||
    b.entries.some(x=>typeof x.photoId!=='string'||typeof x.fileId!=='string'||typeof x.name!=='string'||!Number.isSafeInteger(x.size)||x.size<=0)||
    typeof b.directAvailable!=='boolean'||!Number.isSafeInteger(b.totalBytes)||b.totalBytes<=0) throw new Error('Invalid download manifest')
  return b
}
async function waitForPreparation(ms:number,signal:AbortSignal){
  signal.throwIfAborted()
  await new Promise<void>((resolve,reject)=>{
    const done=()=>{signal.removeEventListener('abort',cancel);resolve()}
    const timer=setTimeout(done,ms)
    const cancel=()=>{clearTimeout(timer);signal.removeEventListener('abort',cancel);reject(signal.reason)}
    signal.addEventListener('abort',cancel,{once:true})
  })
  signal.throwIfAborted()
}
async function postJson(request:BulkRequest,mode:'plan'|'links',signal:AbortSignal) {
  // At most six automatic polls, increasingly spaced. Large ZIP planning
  // queues only selected photos and cannot silently turn into a raw download.
  const waits=[5000,8000,13000,20000,30000,30000]
  for(let attempt=0;;attempt++){
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...request,mode}),credentials:'same-origin',cache:'no-store',signal})
    const body=await response.json().catch(()=>null)
    if(mode==='plan'&&!request.clientSafe&&request.variant==='full'&&request.includeWatermark&&response.status===409&&body?.state==='preparing_large_watermarks'&&attempt<waits.length){
      await waitForPreparation(waits[attempt],signal)
      continue
    }
    if(!response.ok||!body?.success)throw new Error(body?.error||'Download unavailable')
    return body
  }
}
/** Browser download manager owns the disk file and supports cancellation;
 * no XHR/fetch blob. POST keeps selection metadata outside a long URL. */
export function nativeZipDownload(request:BulkRequest, expectedFiles:readonly PlanItem[]) {
  const form=document.createElement('form')
  form.method='POST'
  form.action=endpoint
  form.target='_self'
  form.style.display='none'
  const field=document.createElement('input')
  field.type='hidden';field.name='request';field.value=JSON.stringify({...request,mode:'zip',expectedFiles:expectedFiles.map(({photoId,fileId,size})=>({photoId,fileId,size}))})
  form.append(field)
  document.body.append(form)
  try{form.submit()}finally{setTimeout(()=>form.remove(),0)}
}
/** Chrome/Edge secure contexts can write direct R2 content to a selected disk
 * file. Safari/Firefox/iOS use the native streamed server ZIP, never a Blob.
 * Signed URLs are fetched in small batches as needed, and checked against the
 * earlier plan; a changed photo version aborts rather than silently substitutes. */
export async function downloadPhotoZip(request:BulkRequest, signal:AbortSignal):Promise<'saved'|'started'> {
  if(!request.photoIds.length||request.photoIds.length>MAX_BULK_FILES)throw new Error('Select 1–1000 photos')
  signal.throwIfAborted()
  const pick=(window as unknown as {showSaveFilePicker?:SavePicker}).showSaveFilePicker
  const filename=`photos-${request.variant||'preview'}.zip`
  // The chooser must run synchronously in the initiating user gesture.
  let handle:SaveHandle|null=null
  if(typeof pick==='function'){
    try{handle=await pick.call(window,{suggestedName:filename,types:[{description:'ZIP archive',accept:{'application/zip':['.zip']}}]})}catch(error){
      if(!(error instanceof DOMException)||!['SecurityError','NotAllowedError'].includes(error.name))throw error
    }
  }
  signal.throwIfAborted()
  const plan=validatePlan(await postJson(request,'plan',signal))
  if(plan.entries.length!==new Set(request.photoIds).size || new Set(plan.entries.map(x=>x.photoId)).size!==plan.entries.length || plan.entries.some(x=>!request.photoIds.includes(x.photoId)))throw new Error('The selected files changed')
  const expectedFiles=plan.entries.map(({photoId,fileId,size})=>({photoId,fileId,size}))
  if(!handle){nativeZipDownload(request, plan.entries);return 'started'}
  const zip=planZip(plan.entries)
  if(zip.length!==plan.totalBytes)throw new Error('Download manifest changed')
  const writer=(await handle.createWritable()).getWriter()
  let written=0
  let closed=false
  const abortWriter=()=>{void writer.abort(signal.reason).catch(()=>undefined)}
  signal.addEventListener('abort',abortWriter,{once:true})
  const write=async(chunk:Uint8Array)=>{signal.throwIfAborted();await writer.write(chunk);written+=chunk.byteLength}
  async function serverFallback() {
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...request,mode:'zip',expectedFiles}),credentials:'same-origin',cache:'no-store',signal})
    if(!response.ok||!response.body){const err=await response.json().catch(()=>null);throw new Error(err?.error||'Download unavailable')}
    const length=Number(response.headers.get('content-length'))
    // An updated authorized file must not be silently substituted mid-plan.
    if(length!==plan.totalBytes){await response.body.cancel();throw new Error('The selected files changed, please retry')}
    for await(const chunk of readableChunks(response.body,signal)) await write(chunk)
  }
  async function directDownload() {
    const links=new Map<string,LinkItem>()
    const index=new Map(plan.entries.map((entry,i)=>[entry.photoId,i]))
    async function open(entry:PlanItem,signal:AbortSignal) {
      let link=links.get(entry.photoId)
      if(!link) {
        const start=index.get(entry.photoId)!
        const batch:PlanItem[]=[]
        let size=0
        for(const item of plan.entries.slice(start,start+20)){
          if(batch.length && size+item.size>512*1024*1024)break
          batch.push(item);size+=item.size
        }
        let payload:{entries?:unknown}
        try{payload=await postJson({...request,photoIds:batch.map(x=>x.photoId)},'links',signal)}catch(error){throw new DirectUnavailable(error instanceof Error?error.message:'Direct download unavailable')}
        if(!Array.isArray(payload.entries)||payload.entries.length!==batch.length)throw new DirectUnavailable('Direct download manifest changed')
        for(const row of payload.entries as LinkItem[]){
          const expected=batch.find(x=>x.photoId===row.photoId)
          if(!expected||expected.fileId!==row.fileId||expected.size!==row.size||typeof row.url!=='string')throw new Error('The selected files changed')
          const url=new URL(row.url)
          if(url.protocol!=='https:'||!url.hostname.endsWith('.r2.cloudflarestorage.com')||url.username||url.password)throw new DirectUnavailable('Direct source unavailable')
          links.set(row.photoId,row)
        }
        link=links.get(entry.photoId)
      }
      if(!link)throw new DirectUnavailable('Direct source unavailable')
      links.delete(entry.photoId)
      let response:Response
      try{
        response=await fetch(link.url,{credentials:'omit',cache:'no-store',redirect:'error',signal})
      }catch{throw new DirectUnavailable('Direct storage access unavailable')}
      if(!response.ok||!response.body||Number(response.headers.get('content-length'))!==entry.size) {
        await response.body?.cancel().catch(()=>undefined)
        throw new DirectUnavailable('Direct storage access unavailable')
      }
      return readableChunks(response.body,signal)
    }
    for await(const chunk of zipChunks(zip,open,signal))await write(chunk)
  }
  try {
    signal.throwIfAborted()
    if(plan.directAvailable){
      try{await directDownload()}catch(error){
        // CORS or unsupported direct R2 before the FIRST byte: fallback
        // without corrupting chosen file. Never silently restart after writes.
        if(!(error instanceof DirectUnavailable)||written!==0||signal.aborted)throw error
        await serverFallback()
      }
    }else await serverFallback()
    if(written!==plan.totalBytes)throw new Error('Download ended before expected archive size')
    await writer.close();closed=true
    return 'saved'
  } finally {
    signal.removeEventListener('abort',abortWriter)
    if(!closed)await writer.abort().catch(()=>undefined)
    writer.releaseLock()
  }
}
