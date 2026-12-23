import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {lstat,readFile,realpath} from 'node:fs/promises'
import {MEDIA_SCRATCH_HARD_BYTES} from './mediaScratch.ts'
import path from 'node:path'

export type ScratchObjectStore={
 put:(key:string,body:AsyncIterable<Uint8Array>,bytes:number,checksumBase64:string,signal:AbortSignal)=>Promise<void>
 head:(key:string,signal:AbortSignal)=>Promise<{bytes:number|undefined}>
 get:(key:string,signal:AbortSignal)=>Promise<AsyncIterable<Uint8Array>>
}
function validKey(s:string){return Boolean(s) && !s.startsWith('/') && !/[\x00-\x1f\\]/.test(s) && !s.split('/').some(x=>!x||x==='.'||x==='..')}
async function hashStream(stream:AsyncIterable<Uint8Array>,maxBytes:number,signal:AbortSignal){
 const hash=createHash('sha256');let bytes=0
 const abort=()=>{const readable=stream as {destroy?:(error?:Error)=>void};readable.destroy?.(new Error('Operation aborted'))}
 if(signal.aborted)throw new Error('Operation aborted')
 signal.addEventListener('abort',abort,{once:true})
 try {for await(const chunk of stream){if(signal.aborted)throw new Error('Operation aborted');bytes+=chunk.length;if(bytes>maxBytes)throw new Error('Object size exceeded');hash.update(chunk)}}
 finally {signal.removeEventListener('abort',abort)}
 return {bytes,hex:hash.digest('hex')}
}
/** Caller must supply a unique, configuration-versioned key within its authorized prefix. */
type Publication = {root:string;file:string;key:string;expectedPrefix:string;bytes:number;checksumSha256:string;store:ScratchObjectStore;signal?:AbortSignal}
export function publishScratchJpeg(args:Publication){return publishFile(args,false)}
export function publishScratchOriginal(args:Publication){return publishFile(args,true)}
async function publishFile(args:Publication, original:boolean):Promise<{key:string;bytes:number;checksumSha256:string}> {
 if(!path.isAbsolute(args.root) || !validKey(args.expectedPrefix) || !validKey(args.key) || !args.key.startsWith(args.expectedPrefix+'/') || !/^[a-f0-9]{64}$/.test(args.checksumSha256) || !Number.isSafeInteger(args.bytes) || args.bytes<=0 || args.bytes>MEDIA_SCRATCH_HARD_BYTES)throw new Error('Invalid scratch publication')
 const root=path.resolve(args.root),rootStat=await lstat(root)
 if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||(rootStat.mode&0o077)!==0||(process.getuid && rootStat.uid!==process.getuid())||await realpath(root)!==root)throw new Error('Unsafe scratch root')
 const marker=path.join(root,'.snapflare-media-scratch-v1'),markerStat=await lstat(marker),markerValue='snapflare-media-scratch-v1\n'
 if(!markerStat.isFile()||markerStat.isSymbolicLink()||(markerStat.mode&0o077)!==0||markerStat.size!==Buffer.byteLength(markerValue)||(process.getuid && markerStat.uid!==process.getuid())||await readFile(marker,'utf8')!==markerValue)throw new Error('Invalid scratch marker')
 const file=path.resolve(args.file),relative=path.relative(root,file),parts=relative.split(path.sep)
 if(parts.length!==2 || !/^job-[a-f0-9]{32}$/.test(parts[0]) || (original ? parts[1]!=='source.bin' || !/\/(original|raw)$/.test(args.expectedPrefix) : !/^output-\d+\.bin$/.test(parts[1])))throw new Error('Invalid scratch output path')
 const dir=path.join(root,parts[0]),dirStat=await lstat(dir),fileStat=await lstat(file)
 if(!dirStat.isDirectory()||dirStat.isSymbolicLink()||(dirStat.mode&0o077)!==0||!fileStat.isFile()||fileStat.isSymbolicLink()||fileStat.nlink!==1||(fileStat.mode&0o077)!==0||(process.getuid && (dirStat.uid!==process.getuid()||fileStat.uid!==process.getuid()))||fileStat.size!==args.bytes)throw new Error('Unsafe scratch output')
 const deadline=AbortSignal.timeout(300000),signal=args.signal?AbortSignal.any([deadline,args.signal]):deadline
 const actual=await hashStream(createReadStream(file,{signal}),args.bytes,signal)
 if(actual.bytes!==args.bytes || actual.hex!==args.checksumSha256)throw new Error('Scratch checksum mismatch')
 let conflict=false
 const body=createReadStream(file)
 try {await args.store.put(args.key,body,args.bytes,Buffer.from(args.checksumSha256,'hex').toString('base64'),signal)}
 catch(error){const e=error as {$metadata?:{httpStatusCode?:number}};if(e.$metadata?.httpStatusCode!==412)throw error;conflict=true}
 finally{body.destroy()}
 const head=await args.store.head(args.key,signal)
 if(head.bytes!==args.bytes)throw new Error('Stored object size mismatch')
 if(conflict){
  const stored=await hashStream(await args.store.get(args.key,signal),args.bytes,signal)
  if(stored.bytes!==args.bytes || stored.hex!==args.checksumSha256)throw new Error('Stored object conflict')
 }
 return {key:args.key,bytes:args.bytes,checksumSha256:args.checksumSha256}
}
