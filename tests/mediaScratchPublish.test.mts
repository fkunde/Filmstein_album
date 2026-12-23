import {strict as assert} from 'node:assert'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtemp,readFile,realpath,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {withMediaScratch,type ScratchBudget,type ScratchReservation} from '../src/lib/mediaScratch.ts'
import {publishScratchJpeg,type ScratchObjectStore} from '../src/lib/mediaScratchPublish.ts'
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
