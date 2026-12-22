import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { embeddedXmp, type BridgeMark } from './bridge.ts'

const CHUNK_BYTES = 1024 * 1024
const PACKET_LIMIT = 2 * 1024 * 1024
const signature = new TextEncoder().encode('<x:xmpmeta')
const close = new TextEncoder().encode('</x:xmpmeta>')
function find(bytes: Uint8Array, needle: Uint8Array): number {
  outer: for (let i=0; i<=bytes.length-needle.length; i++) {
    for (let j=0; j<needle.length; j++) if(bytes[i+j]!==needle[j]) continue outer
    return i
  }
  return -1
}
function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const result = new Uint8Array(a.length + b.length); result.set(a); result.set(b,a.length); return result
}
/** Hash incrementally and preserve first embedded XMP packet, without reading the whole photo. */
export async function checksumFile(file: Blob): Promise<{checksumSha256:string; bridge:BridgeMark}> {
  const hash=sha256.create()
  let pending:Uint8Array=new Uint8Array(0), collecting=false, finished=false
  let bridge:BridgeMark={}
  for(let offset=0; offset<file.size; offset+=CHUNK_BYTES) {
    const chunk=new Uint8Array(await file.slice(offset,offset+CHUNK_BYTES).arrayBuffer())
    hash.update(chunk)
    if(finished) continue
    let combined=concat(pending,chunk)
    if(!collecting) {
      const start=find(combined,signature)
      if(start<0) { pending=combined.slice(Math.max(0,combined.length-signature.length+1)); continue }
      combined=combined.subarray(start); collecting=true
    }
    if(combined.length>PACKET_LIMIT) combined=combined.subarray(0,PACKET_LIMIT)
    if(find(combined,close)>=0) { bridge=embeddedXmp(combined); finished=true; pending=new Uint8Array(0) }
    else if(combined.length>=PACKET_LIMIT) { finished=true; pending=new Uint8Array(0) }
    else pending=combined.slice()
  }
  return {checksumSha256:bytesToHex(hash.digest()),bridge}
}
