import {createHash} from 'node:crypto'
import {constants} from 'node:fs'
import {open} from 'node:fs/promises'
/** Standalone candidate verifier. The integration may pass the writer's
 * verified-file attestation instead, avoiding a second hash on disk. */
export async function verifyLocalOriginal(file:string,bytes:number,expected:string,signal:AbortSignal){
  const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW)
  try{
    const before=await fd.stat()
    if(!before.isFile()||before.nlink!==1||before.size!==bytes||(before.mode&0o077)!==0||(process.getuid && before.uid!==process.getuid()))throw Error('Unsafe local original')
    const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(128*1024)
    let offset=0
    for(;;){
      signal.throwIfAborted()
      const {bytesRead}=await fd.read(buffer,0,buffer.length,offset)
      if(!bytesRead)break
      offset+=bytesRead
      if(offset>bytes)throw Error('Original verification size exceeded')
      hash.update(buffer.subarray(0,bytesRead))
    }
    if(offset!==bytes||hash.digest('hex')!==expected)throw Error('Original verification mismatch')
    const after=await fd.stat()
    if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('Local original changed')
  }finally{await fd.close()}
}

/** R2 owns the original already. A missing/mismatched provider checksum or
 * ETag is a failed attempt, never an invitation to overwrite/re-upload. */
export async function confirmCanonicalOriginal(spec:{key:string;bytes:number;checksumSha256:string;sourceEtag?:string},
 head:()=>Promise<{bytes:number|undefined;sha256?:string;etag?:string}>,verifyLocal:()=>Promise<void>,signal:AbortSignal){
 if(!/^[a-f0-9]{64}$/.test(spec.checksumSha256)||!Number.isSafeInteger(spec.bytes)||spec.bytes<=0||
   !spec.sourceEtag||!/^"[a-fA-F0-9]{32}"$/.test(spec.sourceEtag))throw Error('Canonical original verification unavailable')
 signal.throwIfAborted()
 await verifyLocal()
 const current=await head()
 if(current.bytes!==spec.bytes||current.sha256!==Buffer.from(spec.checksumSha256,'hex').toString('base64')||current.etag!==spec.sourceEtag)
   throw Error('Canonical original identity mismatch')
 signal.throwIfAborted()
 return {key:spec.key,bytes:spec.bytes,checksumSha256:spec.checksumSha256}
}
