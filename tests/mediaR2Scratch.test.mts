import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {mkdtemp,readFile,realpath,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {withR2MediaScratch} from '../src/lib/mediaR2Scratch.ts'
import type {ScratchBudget,ScratchReservation} from '../src/lib/mediaScratch.ts'
class Budget implements ScratchBudget {
 rows:ScratchReservation[]=[]
 async reserve(r:ScratchReservation){this.rows.push(r);return true}
 async release(id:string,token:string){const i=this.rows.findIndex(x=>x.jobId===id&&x.token===token);if(i<0)return false;this.rows.splice(i,1);return true}
 async list(){return this.rows}
}
const stream=async function*(){yield Buffer.from('ab');yield Buffer.from('cd')}
test('background R2 stream validates size and preserves unrelated files',async()=>{
 const parent=await realpath(await mkdtemp(path.join(tmpdir(),'snapflare-r2-test-'))),root=path.join(parent,'scratch'),budget=new Budget()
 try {const value=await withR2MediaScratch({root,budget,jobId:randomUUID(),bucket:'test',key:'uploads/project/object',sourceBytes:4,outputBytes:4,read:async()=>({contentLength:4,body:stream()}),process:async(file,ws)=>{assert.equal(await readFile(file,'utf8'),'abcd');const out=await ws.writeOutput((async function*(){yield Buffer.from('ok')})());return readFile(out,'utf8')}});assert.equal(value,'ok');assert.equal(budget.rows.length,0);assert.deepEqual(await readdir(root),['.snapflare-media-scratch-v1'])}finally{await rm(parent,{recursive:true})}
})
test('mismatched size, traversal, and abort fail closed and release quota',async()=>{
 const parent=await realpath(await mkdtemp(path.join(tmpdir(),'snapflare-r2-test-'))),root=path.join(parent,'scratch'),budget=new Budget();let reads=0
 const base={root,budget,jobId:randomUUID(),bucket:'test',key:'a/b',sourceBytes:4,outputBytes:0,read:async()=>{reads++;return {contentLength:3,body:stream()}},process:async()=>{throw Error('must not process')}}
 try {await assert.rejects(withR2MediaScratch(base),/size/);assert.equal(budget.rows.length,0);await assert.rejects(withR2MediaScratch({...base,key:'../other'}),/reference/);assert.equal(reads,1);const controller=new AbortController();controller.abort();await assert.rejects(withR2MediaScratch({...base,signal:controller.signal,read:async()=>({contentLength:4,body:stream()})}));assert.equal(budget.rows.length,0)}finally{await rm(parent,{recursive:true})}
})
