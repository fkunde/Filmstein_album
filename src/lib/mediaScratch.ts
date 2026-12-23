import {createHash,randomUUID} from 'node:crypto'
import {createWriteStream,fstatSync,type BigIntStats} from 'node:fs'
import {lstat, mkdir, open, readFile, readlink, realpath, rm, statfs} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {Readable, Transform} from 'node:stream'
import {pipeline} from 'node:stream/promises'

export const MEDIA_SCRATCH_SOFT_BYTES=500*1024*1024
export const MEDIA_SCRATCH_HARD_BYTES=1024*1024*1024
export const MEDIA_SCRATCH_FREE_FLOOR=256*1024*1024
const PER_JOB_OVERHEAD=1024*1024
const MAX_OUTPUT_FILES=16
const MARKER='.snapflare-media-scratch-v1'
const MARKER_VALUE='snapflare-media-scratch-v1\n'
export type ScratchReservation={jobId:string;token:string;pid:number;namespace:string;workspace:string;sourceBytes:number;outputBytes:number}
export interface ScratchBudget {
  reserve(r:ScratchReservation):Promise<boolean>
  release(jobId:string,token:string):Promise<boolean>
  list():Promise<ScratchReservation[]>
}
// Attestations are created only by the active scratch writer, never from DB or
// request metadata. A descriptor identity/version mismatch fails closed. The
// record is bounded to the live workspace and discarded on cleanup.
const sourceAttestations=new Map<string,{stat:BigIntStats;sha256:string}>()
export function sameScratchFile(a:BigIntStats,b:BigIntStats){
 return a.dev===b.dev && a.ino===b.ino && a.size===b.size && a.mode===b.mode &&
  a.uid===b.uid && a.nlink===BigInt(1) && b.nlink===BigInt(1) && a.mtimeNs===b.mtimeNs && a.ctimeNs===b.ctimeNs
}
export function scratchSourceChecksum(file:string,stat:BigIntStats):string|undefined {
 const attested=sourceAttestations.get(file)
 if(!attested)return undefined
 if(!sameScratchFile(attested.stat,stat))throw new Error('Scratch source identity changed')
 return attested.sha256
}
/** Confirm the stream hash before expensive image decode. */
export async function verifyScratchSource(file:string,expected:string){
 const actual=scratchSourceChecksum(file,await lstat(file,{bigint:true}))
 if(!actual || actual!==expected)throw new Error('Scratch source checksum mismatch')
}
function validBytes(n:number){return Number.isSafeInteger(n)&&n>=0}
async function directory(root:string):Promise<string> {
  if(!path.isAbsolute(root)) throw new Error('Scratch root must be absolute')
  const canonical=path.resolve(root)
  let created=false
  try {await mkdir(canonical,{mode:0o700});created=true} catch(e) {if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
  const info=await lstat(canonical)
  if(!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077)!==0 || (process.getuid && info.uid!==process.getuid()) || await realpath(canonical)!==canonical) throw new Error('Unsafe scratch root')
  const marker=path.join(canonical,MARKER)
  if(created) {const f=await open(marker,'wx',0o600);try{await f.writeFile(MARKER_VALUE)}finally{await f.close()}}
  const m=await lstat(marker)
  if(!m.isFile() || m.isSymbolicLink() || m.size!==Buffer.byteLength(MARKER_VALUE) || (m.mode & 0o077)!==0 || (process.getuid && m.uid!==process.getuid()) || await readFile(marker,'utf8')!==MARKER_VALUE) throw new Error('Scratch root marker invalid')
  return canonical
}
async function freeBytes(root:string){const s=await statfs(root);return Number(s.bavail)*Number(s.bsize)}
async function pidNamespace():Promise<string> {
  if(process.platform==='linux') {const ns=await readlink('/proc/self/ns/pid');if(!/^pid:\[\d+\]$/.test(ns))throw new Error('Cannot verify PID namespace');return ns}
  if(process.platform==='darwin')return `darwin:${os.hostname()}`
  throw new Error('Unsupported PID namespace')
}
function isAlive(pid:number):boolean {
  try {process.kill(pid,0);return true} catch(e) {return (e as NodeJS.ErrnoException).code!=='ESRCH'}
}
function workspacePath(root:string,name:string){
  if(!/^job-[a-f0-9]{32}$/.test(name))throw new Error('Invalid scratch workspace')
  return path.join(root,name)
}
/** Remove only reservations whose owner PID is definitely gone. No child process may outlive its owner. */
export async function recoverMediaScratch(rootPath:string,budget:ScratchBudget):Promise<number>{
  const root=await directory(rootPath), namespace=await pidNamespace();let recovered=0
  for(const entry of await budget.list()) {
    if(entry.namespace!==namespace||!Number.isInteger(entry.pid)||entry.pid<=0||isAlive(entry.pid))continue
    const workspace=workspacePath(root,entry.workspace)
    let exists=true
    try {const info=await lstat(workspace);if(!info.isDirectory() || info.isSymbolicLink() || (process.getuid && info.uid!==process.getuid()) || (info.mode&0o077)!==0)continue}
    catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')exists=false;else throw e}
    if(exists) await rm(workspace,{recursive:true})
    if(await budget.release(entry.jobId,entry.token))recovered++
  }
  return recovered
}
export type ScratchWorkspace={writeSource:(input:AsyncIterable<Uint8Array>,signal?:AbortSignal)=>Promise<string>;writeOutput:(input:AsyncIterable<Uint8Array>,signal?:AbortSignal)=>Promise<string>}
/** Caller must not let child processes or file handles outlive the callback. */
export async function withMediaScratch<T>(rootPath:string,budget:ScratchBudget,jobId:string,sourceLimit:number,outputLimit:number,fn:(ws:ScratchWorkspace)=>Promise<T>):Promise<T>{
  if(!validBytes(sourceLimit)||sourceLimit===0||!validBytes(outputLimit)||sourceLimit+outputLimit+PER_JOB_OVERHEAD>MEDIA_SCRATCH_HARD_BYTES)throw new Error('Invalid scratch limits')
  const root=await directory(rootPath),namespace=await pidNamespace(),workspace=`job-${randomUUID().replaceAll('-','')}`,token=randomUUID(),dir=workspacePath(root,workspace)
  const reserve=sourceLimit+outputLimit+PER_JOB_OVERHEAD
  if(await freeBytes(root)<reserve+MEDIA_SCRATCH_FREE_FLOOR)throw new Error('Insufficient free disk for scratch reservation')
  if(!await budget.reserve({jobId,token,pid:process.pid,namespace,workspace,sourceBytes:sourceLimit,outputBytes:outputLimit}))throw new Error('Scratch capacity unavailable')
  let created=false, writing=false, poisoned=false, sourceWritten=false, outputUsed=0, outputIndex=0
  let activeWrite:Promise<string>|undefined, callbackSucceeded=false
  const lifetime=new AbortController()
  try {
    await mkdir(dir,{mode:0o700});created=true
    const launch=(input:AsyncIterable<Uint8Array>,name:string,limit:number,isSource:boolean,signal?:AbortSignal):Promise<string>=>{
      if(writing||poisoned){poisoned=true;return Promise.reject(new Error('Scratch write unavailable'))}
      writing=true
      const task=(async()=>{
        let bytes=0,nextDiskCheck=8*1024*1024
        const hash=isSource?createHash('sha256'):undefined
        try {
          if(await freeBytes(root)<MEDIA_SCRATCH_FREE_FLOOR)throw new Error('Insufficient free disk')
          const counter=new Transform({transform(chunk:Buffer,_enc,callback){
            bytes+=chunk.length
            if(bytes>limit){callback(new Error('Scratch byte limit exceeded'));return}
            hash?.update(chunk)
            if(bytes>=nextDiskCheck){
              nextDiskCheck=bytes+8*1024*1024
              void freeBytes(root).then(free=>free<MEDIA_SCRATCH_FREE_FLOOR?callback(new Error('Insufficient free disk')):callback(null,chunk),error=>callback(error))
            } else callback(null,chunk)
          }})
          const file=path.join(dir,name)
          const combined=signal?AbortSignal.any([lifetime.signal,signal]):lifetime.signal
          const writer=createWriteStream(file,{flags:'wx',mode:0o600})
          let writtenStat:BigIntStats|undefined
          if(isSource){
            let descriptor:number|undefined
            writer.once('open',fd=>{descriptor=fd})
            writer.once('finish',()=>{
              // Capture the actual write descriptor before the stream closes.
              try{if(descriptor!==undefined)writtenStat=fstatSync(descriptor,{bigint:true})}catch{}
            })
          }
          await pipeline(Readable.from(input),counter,writer,{signal:combined})
          if(isSource){
            if(bytes!==sourceLimit)throw new Error('Source size mismatch')
            if(!writtenStat || !hash || writtenStat.size!==BigInt(bytes) ||
              !sameScratchFile(writtenStat,await lstat(file,{bigint:true})))throw new Error('Scratch source identity changed')
            sourceAttestations.set(file,{stat:writtenStat,sha256:hash.digest('hex')})
          } else outputUsed+=bytes
          return file
        } catch(error) {poisoned=true;throw error}
      })()
      activeWrite=task
      void task.then(()=>{writing=false;activeWrite=undefined},()=>{writing=false;activeWrite=undefined})
      return task
    }
    const result=await fn({
      writeSource:(input,signal)=>{if(sourceWritten){poisoned=true;return Promise.reject(new Error('Source already written'))}sourceWritten=true;return launch(input,'source.bin',sourceLimit,true,signal)},
      writeOutput:(input,signal)=>{if(outputIndex>=MAX_OUTPUT_FILES){poisoned=true;return Promise.reject(new Error('Scratch output count exceeded'))}return launch(input,`output-${outputIndex++}.bin`,outputLimit-outputUsed,false,signal)},
    })
    callbackSucceeded=true
    return result
  } finally {
    const unfinished=activeWrite
    lifetime.abort()
    if(unfinished)await unfinished.catch(()=>undefined)
    sourceAttestations.delete(path.join(dir,'source.bin'))
    if(created) await rm(dir,{recursive:true})
    if(!await budget.release(jobId,token))throw new Error('Scratch reservation release failed')
    if(unfinished)throw new Error('Unfinished scratch write was canceled')
    if(callbackSucceeded && poisoned)throw new Error('Scratch job contained a failed write')
  }
}
