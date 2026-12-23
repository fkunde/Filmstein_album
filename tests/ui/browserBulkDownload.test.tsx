import {beforeEach,afterEach,expect,it,vi} from 'vitest'
import JSZip from 'jszip'
import {downloadPhotoZip} from '../../src/lib/browserBulkDownload'
import {planZip,zipChunks} from '../../src/lib/streamingZip'
const entries=[{photoId:'a',fileId:'fa',name:'a.jpg',size:3},{photoId:'b',fileId:'fb',name:'b.jpg',size:3}]
const request={photoIds:['a','b'],variant:'original' as const}
const plan=planZip(entries)
const chunks: Uint8Array[]=[]
let aborted=0,closed=0,picked=0
const pick=vi.fn(async()=>{picked++;return {createWritable:async()=>new WritableStream<Uint8Array>({write:b=>{chunks.push(b.slice())},abort:()=>{aborted++},close:()=>{closed++}})}})
function planResponse(directAvailable=true){return Response.json({success:true,entries,totalBytes:plan.length,directAvailable})}
function bodyMode(input:RequestInit|undefined){return JSON.parse(String(input?.body??'{}')).mode}
beforeEach(()=>{chunks.length=0;aborted=closed=picked=0;Object.defineProperty(window,'showSaveFilePicker',{configurable:true,value:pick});pick.mockClear()})
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();delete (window as any).showSaveFilePicker})
it('direct disk writer receives streaming STORE ZIP from sequential signed GET, links are renewed only as needed and no archive Blob',async()=>{
 const fetcher=vi.fn(async(url:unknown,init?:RequestInit)=>{
  if(url==='/api/photos/download-zip'){
   expect(picked).toBe(1)
   if(bodyMode(init)==='plan')return planResponse()
   expect(bodyMode(init)).toBe('links')
   return Response.json({success:true,entries:entries.map(x=>({...x,url:`https://a.r2.cloudflarestorage.com/${x.photoId}`}))})
  }
  expect(init?.credentials).toBe('omit')
  return new Response(new Uint8Array([5,6,7]),{headers:{'Content-Length':'3'}})
 })
 vi.stubGlobal('fetch',fetcher)
 expect(await downloadPhotoZip(request,new AbortController().signal)).toBe('saved')
 expect(closed).toBe(1);expect(aborted).toBe(0)
 expect(fetcher.mock.calls.map(x=>x[0])).toEqual(['/api/photos/download-zip','/api/photos/download-zip','https://a.r2.cloudflarestorage.com/a','https://a.r2.cloudflarestorage.com/b'])
 const zip=await JSZip.loadAsync(Buffer.concat(chunks));expect(await zip.file('a.jpg')!.async('uint8array')).toEqual(new Uint8Array([5,6,7]))
})
it('direct CORS failure before any bytes falls back to streamed server response into same disk file',async()=>{
 const parts:Uint8Array[]=[]
 for await(const b of zipChunks(plan,async()=>(async function*(){yield Uint8Array.of(1,2,3)})(),new AbortController().signal))parts.push(b)
 const fallback=Buffer.concat(parts)
 const fetcher=vi.fn(async(url:unknown,init?:RequestInit)=>{
  if(url!=='/api/photos/download-zip')throw Error('CORS')
  if(bodyMode(init)==='plan')return planResponse()
  if(bodyMode(init)==='links')return Response.json({success:true,entries:entries.map(x=>({...x,url:`https://a.r2.cloudflarestorage.com/${x.photoId}`}))})
  expect(JSON.parse(String(init?.body)).expectedFiles).toEqual(entries.map(({photoId,fileId,size})=>({photoId,fileId,size})))
  return new Response(fallback,{headers:{'Content-Length':String(plan.length)}})
 })
 vi.stubGlobal('fetch',fetcher)
 expect(await downloadPhotoZip(request,new AbortController().signal)).toBe('saved')
 expect(closed).toBe(1);expect(Buffer.concat(chunks)).toEqual(fallback)
})
it('changed version aborts before writing; no unsafe alternate file or automatic retry',async()=>{
 const fetcher=vi.fn(async(_url:unknown,init?:RequestInit)=>{
  if(bodyMode(init)==='plan')return planResponse()
  return Response.json({success:true,entries:entries.map(x=>({...x,fileId:'different',url:`https://a.r2.cloudflarestorage.com/${x.photoId}`}))})
 })
 vi.stubGlobal('fetch',fetcher)
 await expect(downloadPhotoZip(request,new AbortController().signal)).rejects.toThrow('changed')
 expect(aborted).toBe(1);expect(closed).toBe(0);expect(chunks).toHaveLength(0)
 expect(fetcher).toHaveBeenCalledTimes(2)
})
it('unsupported browser uses normal same-origin POST form download, not fetch-to-blob',async()=>{
 delete (window as any).showSaveFilePicker
 const submit=vi.spyOn(HTMLFormElement.prototype,'submit').mockImplementation(function(this:HTMLFormElement){
   expect(this.method).toBe('post');expect(this.target).toBe('_self');expect(this.action).toContain('/api/photos/download-zip')
   const body=JSON.parse((this.querySelector('input') as HTMLInputElement).value)
   expect(body.mode).toBe('zip');expect(body.expectedFiles).toHaveLength(2)
 })
 const fetcher=vi.fn(async()=>planResponse());vi.stubGlobal('fetch',fetcher)
 expect(await downloadPhotoZip(request,new AbortController().signal)).toBe('started')
 expect(fetcher).toHaveBeenCalledOnce();expect(submit).toHaveBeenCalledOnce();expect(chunks).toHaveLength(0)
})
it('abort cancels chosen file and stops opening subsequent sources',async()=>{
 const controller=new AbortController()
 const fetcher=vi.fn(async(url:unknown,init?:RequestInit)=>{
  if(url==='/api/photos/download-zip'){
    if(bodyMode(init)==='plan')return planResponse()
    return Response.json({success:true,entries:entries.map(x=>({...x,url:`https://a.r2.cloudflarestorage.com/${x.photoId}`}))})
  }
  controller.abort()
  return new Response(Uint8Array.of(1,2,3),{headers:{'Content-Length':'3'}})
 })
 vi.stubGlobal('fetch',fetcher)
 await expect(downloadPhotoZip(request,controller.signal)).rejects.toThrow()
 expect(aborted).toBe(1);expect(closed).toBe(0)
 expect(fetcher.mock.calls.some(x=>x[0]==='https://a.r2.cloudflarestorage.com/b')).toBe(false)
})
it('bounded pending large plan retries before any download and cancellation stops the wait',async()=>{
 vi.useFakeTimers()
 try{
  let calls=0
  const fetcher=vi.fn(async()=>{calls++;return calls===1?Response.json({error:'preparing',state:'preparing_large_watermarks'},{status:409}):Response.json({error:'unavailable'},{status:409})})
  vi.stubGlobal('fetch',fetcher)
  const pending=downloadPhotoZip({...request,variant:'full',includeWatermark:true},new AbortController().signal)
  const result=expect(pending).rejects.toThrow('unavailable')
  await vi.advanceTimersByTimeAsync(5000);await result
  expect(fetcher).toHaveBeenCalledTimes(2);expect(chunks).toHaveLength(0)
  const controller=new AbortController()
  fetcher.mockImplementation(async()=>Response.json({error:'preparing',state:'preparing_large_watermarks'},{status:409}))
  const cancelled=downloadPhotoZip({...request,variant:'full',includeWatermark:true},controller.signal)
  const canceledResult=expect(cancelled).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(1)
  controller.abort()
  await canceledResult
  await vi.advanceTimersByTimeAsync(30000)
  expect(fetcher).toHaveBeenCalledTimes(3)
 }finally{vi.useRealTimers()}
})
