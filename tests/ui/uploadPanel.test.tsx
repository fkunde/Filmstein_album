import React from 'react'
import {File as NodeFile} from 'node:buffer'
import {createHash,randomUUID,webcrypto} from 'node:crypto'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'

const state=vi.hoisted(()=>({sessions:new Map<string,any>(),objects:new Map<string,number>(),active:0,peak:0,puts:0,failed:'',lostAck:false,completes:0,ready:true,targetActive:0,targetPeak:0}))
vi.mock('@/lib/auth/session',()=>({requireAdminApiAuth:async()=>({id:'admin-test',username:'fixture'})}))
vi.mock('@/lib/auth/projectPermissions',()=>({getProjectPermissionContext:async()=>({exists:true,canManageProject:true})}))
vi.mock('@/lib/uploadClaimReadiness',()=>({uploadClaimsReady:async()=>state.ready}))
vi.mock('@/lib/folderSettings',()=>({resolveUploadFolderByPrefix:async()=>({folderId:null,matchedByPrefix:false})}))
vi.mock('@/lib/automaticRetouch',()=>({enqueuePhoto:async()=>{}}))
vi.mock('@/lib/enqueueBlink',()=>({enqueueBlink:()=>{}}))
vi.mock('@/lib/r2/client',()=>({r2:{send:async(command:any)=>{const n=state.objects.get(command.input.Key);if(n===undefined)throw Object.assign(new Error('missing'),{name:'NotFound',$metadata:{httpStatusCode:404}});return {ContentLength:n}}}}))
vi.mock('@aws-sdk/s3-request-presigner',()=>({getSignedUrl:async(_client:any,command:any)=>`https://fake.r2.invalid/${encodeURIComponent(command.input.Key)}`}))
vi.mock('@/lib/uploadDirect',()=>({
 analyzeUploadMetadata:async({fileName,checksumSha256}:any)=>({fileName,checksumSha256,classification:fileName.startsWith('version-')?'retouch_upload':'new_original',reason:'no matching rule',matchedPhotoId:fileName.startsWith('version-')?'photo-shared':null}),
 prefetchUploadChecksums:async()=>new Map(), buildR2PublicUrl:(key:string)=>`https://fake.invalid/${key}`,
 buildUploadTempKey:({projectId,sessionId,fileName}:any)=>`uploads/${projectId}/${sessionId}/${fileName}`,
 createPlaceholderPhoto:async({sessionId}:any)=>`photo-${sessionId}`,
 setPhotoPendingUploadState:async()=>{},wakeDirectUploadProcessing:()=>{},
}))
vi.mock('@/lib/supabase/server',()=>{const supabase={from:()=>{
 let op='select',filters:Array<[string,unknown]>=[],inserted:any=null,patch:any=null
 const execute=()=>{
  if(op==='insert'){
   const row={...inserted,status:'initiated'}
   if(state.sessions.has(row.id))return {data:null,error:{code:'23505'}}
   if([...state.sessions.values()].some(s=>s.project_id===row.project_id&&s.checksum_sha256===row.checksum_sha256&&['initiated','uploaded','processing'].includes(s.status)))return {data:null,error:{code:'23505'}}
   state.sessions.set(row.id,row);return {data:{id:row.id},error:null}
  }
  const row=[...state.sessions.values()].find(s=>filters.every(([k,v])=>s[k]===v))
  if(op==='update'){if(!row)return {data:null,error:null};Object.assign(row,patch);return {data:row,error:null}}
  return {data:row||null,error:null}
 }
 const builder:any={select:()=>builder,insert:(rows:any[])=>{op='insert';inserted=rows[0];return builder},update:(value:any)=>{op='update';patch=value;return builder},eq:(k:string,v:unknown)=>{filters.push([k,v]);return builder},single:async()=>execute(),maybeSingle:async()=>execute(),then:(resolve:any,reject:any)=>Promise.resolve(execute()).then(resolve,reject)}
 return builder
}};return {supabase,createScopedLegacyClaimClient:()=>supabase}})

import UploadPanel from '../../src/components/UploadPanel'
import {POST as analyze} from '../../app/api/upload/analyze-batch/route'
import {POST as init} from '../../app/api/upload/direct/init/route'
import {POST as complete} from '../../app/api/upload/direct/complete/route'
import {POST as legacy} from '../../app/api/upload/route'

class FakeXHR {
 status=0;timeout=0;upload:any={};onload:()=>void=()=>{};onerror:()=>void=()=>{};ontimeout:()=>void=()=>{};onabort:()=>void=()=>{};private url=''
 open(_method:string,url:string){this.url=url} setRequestHeader(){}
 send(file:File){
  const key=decodeURIComponent(new URL(this.url).pathname.slice(1));const session=state.sessions.get(key.split('/')[2]);const isShared=session?.matched_photo_id==='photo-shared';if(isShared){state.targetActive++;state.targetPeak=Math.max(state.targetPeak,state.targetActive)}state.active++;state.peak=Math.max(state.peak,state.active);state.puts++
  setTimeout(()=>{state.active--;if(isShared)state.targetActive--;if(key.endsWith('/image-3.jpg')){this.status=503;this.onload();return};state.objects.set(key,file.size);this.status=200;this.upload.onprogress?.({lengthComputable:true,loaded:file.size,total:file.size});this.onload()},600)
 }
}

beforeEach(()=>{
 state.sessions.clear();state.objects.clear();state.active=state.peak=state.puts=state.completes=0;state.lostAck=false;state.ready=true;state.targetActive=state.targetPeak=0
 vi.stubEnv('R2_BUCKET_NAME','fixture-bucket');vi.stubEnv('R2_PUBLIC_BASE_URL','https://fixture.invalid')
 Object.defineProperty(globalThis,'File',{value:NodeFile,configurable:true})
 Object.defineProperty(globalThis,'crypto',{value:{...webcrypto,randomUUID},configurable:true})
 Object.defineProperty(globalThis,'XMLHttpRequest',{value:FakeXHR,configurable:true})
 Object.defineProperty(URL,'createObjectURL',{value:()=> 'blob:fixture',configurable:true})
 Object.defineProperty(URL,'revokeObjectURL',{value:()=>{},configurable:true})
 HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false}
 vi.stubGlobal('fetch',async(url:string,options:RequestInit)=>{
  const req=new Request(`http://local.test${url}`,{...options,signal:undefined})
  if(url==='/api/upload/analyze-batch')return analyze(req)
  if(url==='/api/upload/direct/init')return init(req)
  if(url==='/api/upload/direct/complete'){
   state.completes++;const response=await complete(req)
   if(!state.lostAck){state.lostAck=true;throw new Error('injected lost ACK')}
   return response
  }
  throw new Error(`unexpected route ${url}`)
 })
})
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.unstubAllEnvs()})
describe('real UploadPanel through init/complete route handlers with fake DB and R2',()=>{
 it('legacy FTP handler conflicts with an already claimed direct upload before creating another photo',async()=>{
  const content='shared synthetic input';const checksum=createHash('sha256').update(content).digest('hex')
  const initReq=new Request('http://local.test/api/upload/direct/init',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:'00000000-0000-4000-8000-000000000033',projectId:'00000000-0000-4000-8000-000000000001',fileName:'same.jpg',fileSizeBytes:content.length,checksumSha256:checksum})})
  const started=await init(initReq);expect(started.status).toBe(200)
  const fields=new Map<string,unknown>([['file',new NodeFile([content],'same.jpg',{type:'image/jpeg'})],['projectId','00000000-0000-4000-8000-000000000001']])
  const req={url:'http://local.test/api/upload',headers:new Headers(),formData:async()=>({get:(key:string)=>fields.get(key)??null})} as unknown as Request
  const res=await legacy(req);expect(res.status).toBe(409);expect((await res.json()).code).toBe('UPLOAD_CONFLICT');expect(state.sessions.size).toBe(1)
 })
 it('refuses init when database safety guards are unavailable',async()=>{state.ready=false;const r=await init(new Request('http://local.test/api/upload/direct/init',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({projectId:'00000000-0000-4000-8000-000000000001',fileName:'x.jpg',fileSizeBytes:1,checksumSha256:'a'.repeat(64)})}));expect(r.status).toBe(503);expect(state.sessions.size).toBe(0)})
 it('serializes multiple versions of one photo in the real component',async()=>{
  const files=Array.from({length:8},(_,i)=>new NodeFile([`version-${i}`],`version-${i}.jpg`,{type:'image/jpeg'})) as unknown as File[]
  const done=vi.fn();render(<UploadPanel open projectId="00000000-0000-4000-8000-000000000001" projectName="Fixture" initialFiles={files} onClose={()=>{}} onUploadDone={done}/>)
  fireEvent.click(screen.getByRole('button',{name:'Retouched versions'}))
  const button=await screen.findByRole('button',{name:/Upload retouched versions · 8/},{timeout:20000})
  await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false));fireEvent.click(button)
  await waitFor(()=>expect(done).toHaveBeenCalledWith(8,''),{timeout:15000,interval:100})
  expect(state.targetPeak).toBe(1);expect(state.sessions.size).toBe(8)
 },20000)
 for(const count of [100,200])it(`${count} files use at most five PUTs, recover lost ACK and isolate failure`,async()=>{
  const files=Array.from({length:count},(_,i)=>new NodeFile([`synthetic-${i}`],`image-${i}.jpg`,{type:'image/jpeg'})) as unknown as File[]
  const done=vi.fn();const view=render(<UploadPanel open projectId="00000000-0000-4000-8000-000000000001" projectName="Fixture" initialFiles={files} onClose={()=>{}} onUploadDone={done}/>)
  const button=await screen.findByRole('button',{name:new RegExp(`Upload photos · ${count}`)},{timeout:20000})
  await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false),{timeout:4000})
  fireEvent.click(button)
  await waitFor(()=>expect(state.peak).toBeGreaterThan(1),{timeout:8000});expect(document.body.textContent).toContain('ETA')
  await waitFor(()=>expect(done).toHaveBeenCalledWith(count-1,''),{timeout:40000,interval:100})
  expect(state.peak).toBeGreaterThan(1);expect(state.peak).toBeLessThanOrEqual(5)
  expect(state.sessions.size).toBe(count);expect(state.lostAck).toBe(true);expect(state.puts).toBe(count+1)
  expect([...state.sessions.values()].filter(s=>s.status==='uploaded')).toHaveLength(count-1)
  expect(document.body.textContent).toContain('Previews are processed in the background.')
  view.unmount();expect([...state.sessions.values()].filter(s=>s.status==='uploaded')).toHaveLength(count-1)
  console.log(`synthetic files=${count} peakPUT=${state.peak} PUTs=${state.puts} durableACK=${count-1}`)
 },45000)
})

it('appends new files while transfer is active, checks hashes and skips exact duplicate without restarting slots',async()=>{
 const initial=Array.from({length:6},(_,i)=>new NodeFile([`append-original-${i}`],`append-original-${i}.jpg`,{type:'image/jpeg'})) as unknown as File[]
 const done=vi.fn()
 const view=render(<UploadPanel open projectId="00000000-0000-4000-8000-000000000001" projectName="Append fixture" initialFiles={initial} onClose={()=>{}} onUploadDone={done}/>)
 const button=await screen.findByRole('button',{name:/Upload photos · 6/},{timeout:20000})
 await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false))
 fireEvent.click(button)
 await waitFor(()=>expect(state.active).toBeGreaterThan(0))
 expect(screen.getByRole('button',{name:'Add photos'})).toBeTruthy()
 const input=view.container.querySelector('input[type=file]')!
 const additions=[
  new NodeFile(['append-new-a'],'append-new-a.jpg',{type:'image/jpeg'}),
  new NodeFile(['append-original-0'],'renamed-duplicate.jpg',{type:'image/jpeg'}),
  new NodeFile(['append-new-b'],'append-new-b.jpg',{type:'image/jpeg'}),
 ] as unknown as File[]
 fireEvent.change(input,{target:{files:additions}})
 await waitFor(()=>expect(done).toHaveBeenCalledWith(8,''),{timeout:20000})
 expect(state.peak).toBeLessThanOrEqual(5)
 expect(state.sessions.size).toBe(8)
 expect([...state.sessions.values()].some(s=>s.file_name==='renamed-duplicate.jpg')).toBe(false)
 expect(screen.queryByText(/Checked 9/)).toBeNull()
},35000)
