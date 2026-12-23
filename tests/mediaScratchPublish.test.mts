import {strict as assert} from 'node:assert'
import {createHash,randomUUID} from 'node:crypto'
import {lstat,mkdtemp,readFile,realpath,readdir,rename,rm,writeFile,utimes} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {withMediaScratch,verifyScratchSource,scratchSourceChecksum,type ScratchBudget,type ScratchReservation} from '../src/lib/mediaScratch.ts'
import {publishScratchJpeg,publishScratchOriginal,type ScratchObjectStore} from '../src/lib/mediaScratchPublish.ts'
class Budget implements ScratchBudget {rows:ScratchReservation[]=[];async reserve(r:ScratchReservation){this.rows.push(r);return true};async release(id:string,token:string){const i=this.rows.findIndex(x=>x.jobId===id&&x.token===token);if(i<0)return false;this.rows.splice(i,1);return true};async list(){return this.rows}}
const chunks=async function*(value:string){yield Buffer.from(value)}
test('publishes versioned scratch output once and verifies replay by streaming readback',async()=>{
 const parent=await realpath(await mkdtemp(path.join(tmpdir(),'snapflare-publish-'))),root=path.join(parent,'scratch'),budget=new Budget(),objects=new Map<string,Buffer>();let writes=0,reads=0
 const store:ScratchObjectStore={
  async put(key,body,bytes,checksum){if(objects.has(key))throw {$metadata:{httpStatusCode:412}};const parts=[];for await(const chunk of body)parts.push(Buffer.from(chunk));const value=Buffer.concat(parts);assert.equal(value.length,bytes);assert.equal(createHash('sha256').update(value).digest('base64'),checksum);objects.set(key,value);writes++},
  async head(key){return {bytes:objects.get(key)?.length}},
  async get(key){reads++;const value=objects.get(key)!;return (async function*(){yield value})()},
 }
 try {await withMediaScratch(root,budget,randomUUID(),1,50,async ws=>{
  const source=await ws.writeSource(chunks('x'));const output=await ws.writeOutput(chunks('image-data'))
  const data=await readFile(output),args={root,file:output,key:'project/photo/version-1/preview.jpg',expectedPrefix:'project/photo/version-1',bytes:data.length,checksumSha256:createHash('sha256').update(data).digest('hex'),store}
  assert.deepEqual(await publishScratchJpeg(args),{key:args.key,bytes:data.length,checksumSha256:args.checksumSha256})
  await publishScratchJpeg(args);assert.equal(writes,1);assert.equal(reads,1)
  objects.set(args.key,Buffer.alloc(data.length,1));await assert.rejects(publishScratchJpeg(args),/conflict/)
  await assert.rejects(publishScratchJpeg({...args,file:source}),/path/)
  await assert.rejects(publishScratchJpeg({...args,key:'project/photo/version-2/preview.jpg'}),/publication/)
 });assert.equal(budget.rows.length,0);assert.deepEqual(await readdir(root),['.snapflare-media-scratch-v1'])}finally{await rm(parent,{recursive:true})}
})

test('source stream attestation proves original SHA, survives lost ACK and rejects tampering before PUT',async()=>{
 const parent=await realpath(await mkdtemp(path.join(tmpdir(),'snapflare-original-'))),root=path.join(parent,'scratch'),budget=new Budget(),objects=new Map<string,Buffer>()
 const data=Buffer.from('original-source-content'),sha=createHash('sha256').update(data).digest('hex')
 let puts=0,reads=0,loseAck=true
 const store:ScratchObjectStore={
  async put(key,body,bytes,checksum){
   if(objects.has(key))throw {$metadata:{httpStatusCode:412}}
   const parts=[];for await(const chunk of body)parts.push(Buffer.from(chunk));const value=Buffer.concat(parts)
   assert.equal(value.length,bytes);assert.equal(createHash('sha256').update(value).digest('base64'),checksum)
   objects.set(key,value);puts++
   if(loseAck){loseAck=false;throw new Error('lost ACK')}
  },
  async head(key){return {bytes:objects.get(key)?.length}},
  async get(key){reads++;const value=objects.get(key)!;return (async function*(){yield value})()},
 }
 let oldPath=''
 try {
  await withMediaScratch(root,budget,randomUUID(),data.length,0,async ws=>{
   const file=await ws.writeSource((async function*(){yield data.subarray(0,4);yield data.subarray(4)})())
   oldPath=file
   assert.equal(scratchSourceChecksum(file,await lstat(file,{bigint:true})),sha)
   await verifyScratchSource(file,sha)
   await assert.rejects(verifyScratchSource(file,'0'.repeat(64)),/checksum/)
   const args={root,file,key:'project/photo/original/version.bin',expectedPrefix:'project/photo/original',bytes:data.length,checksumSha256:sha,store}
   await assert.rejects(publishScratchOriginal(args),/checksum|ACK/) // lost ACK after correct remote write
   assert.deepEqual(await publishScratchOriginal(args),{key:args.key,bytes:data.length,checksumSha256:sha})
   assert.equal(puts,1);assert.equal(reads,1)
   await assert.rejects(publishScratchOriginal({...args,checksumSha256:'0'.repeat(64)}),/checksum/)
   // Same size and restored mtime still changes ctime; the attestation cannot be replayed.
   const old=await lstat(file);await writeFile(file,Buffer.alloc(data.length,1));await utimes(file,old.atime,old.mtime)
   await assert.rejects(publishScratchOriginal({...args,key:'project/photo/original/other.bin'}),/identity changed/)
   assert.equal(puts,1)
  })
  assert.equal(scratchSourceChecksum(oldPath,{} as never),undefined)
  await withMediaScratch(root,budget,randomUUID(),data.length,0,async ws=>{
   const file=await ws.writeSource((async function*(){yield data})())
   await rename(file,file+'.old');await writeFile(file,data,{mode:0o600})
   await assert.rejects(verifyScratchSource(file,sha),/identity changed/)
  })
 }finally{await rm(parent,{recursive:true})}
})

test('in-flight mutation or bad remote digest never completes publication',async()=>{
 const parent=await realpath(await mkdtemp(path.join(tmpdir(),'snapflare-pin-'))),root=path.join(parent,'scratch'),budget=new Budget()
 const data=Buffer.alloc(128*1024,79),sha=createHash('sha256').update(data).digest('hex')
 let headCalls=0
 try{
  await withMediaScratch(root,budget,randomUUID(),data.length,0,async ws=>{
   const file=await ws.writeSource((async function*(){yield data})())
   const store:ScratchObjectStore={
    async put(_key,body,_bytes,checksum){
     const hash=createHash('sha256');let first=true
     for await(const chunk of body){
      hash.update(chunk)
      if(first){first=false;await writeFile(file,Buffer.alloc(data.length,80))}
     }
     if(hash.digest('base64')!==checksum)throw new Error('Remote digest invalid')
    },
    async head(){headCalls++;return {bytes:data.length}},
    async get(){throw new Error('Unexpected readback')},
   }
   await assert.rejects(publishScratchOriginal({root,file,key:'p/photo/original/version.bin',expectedPrefix:'p/photo/original',bytes:data.length,checksumSha256:sha,store}),/digest|identity changed/)
   assert.equal(headCalls,0)
  })
 }finally{await rm(parent,{recursive:true})}
})
