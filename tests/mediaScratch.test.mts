import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {chmod,mkdtemp, mkdir, writeFile, readFile, readdir, realpath, rm} from 'node:fs/promises'
import {tmpdir,hostname} from 'node:os'
import {readlink} from 'node:fs/promises'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {withMediaScratch,recoverMediaScratch,type ScratchBudget,type ScratchReservation} from '../src/lib/mediaScratch.ts'
class FakeBudget implements ScratchBudget {
 rows:ScratchReservation[]=[]
 async reserve(r:ScratchReservation){this.rows.push(r);return true}
 async release(jobId:string,token:string){const i=this.rows.findIndex(r=>r.jobId===jobId&&r.token===token);if(i<0)return false;this.rows.splice(i,1);return true}
 async list(){return [...this.rows]}
}
const bytes=async function*(value:string){yield Buffer.from(value)}
async function fixture(){const parent=await realpath(await mkdtemp(path.join(tmpdir(),'snapflare-test-parent-')));return {parent,root:path.join(parent,'exclusive')}}
test('private streaming verifies size and cleans only its own workspace',async()=>{
 const {parent,root}=await fixture();const budget=new FakeBudget();await writeFile(path.join(parent,'other-service'),'untouched')
 try {
  const result=await withMediaScratch(root,budget,randomUUID(),4,5,async ws=>{const src=await ws.writeSource(bytes('data'));assert.equal(await readFile(src,'utf8'),'data');const out=await ws.writeOutput(bytes('ok'));assert.equal(await readFile(out,'utf8'),'ok');return 42})
  assert.equal(result,42);assert.equal(budget.rows.length,0);assert.deepEqual(await readdir(root),['.snapflare-media-scratch-v1']);assert.equal(await readFile(path.join(parent,'other-service'),'utf8'),'untouched')
 } finally {await rm(parent,{recursive:true})}
})
test('oversize or mismatched streams fail and clean reservations',async()=>{
 const {parent,root}=await fixture();const budget=new FakeBudget()
 try {
  await assert.rejects(withMediaScratch(root,budget,randomUUID(),2,1,async ws=>ws.writeSource(bytes('oversize'))),/limit/)
  await assert.rejects(withMediaScratch(root,budget,randomUUID(),4,1,async ws=>ws.writeSource(bytes('x'))),/size mismatch/)
  assert.equal(budget.rows.length,0);assert.deepEqual(await readdir(root),['.snapflare-media-scratch-v1'])
 } finally {await rm(parent,{recursive:true})}
})
test('failed output poisons workspace; unfinished write is canceled before release',async()=>{
 const {parent,root}=await fixture();const budget=new FakeBudget()
 try {
  await assert.rejects(withMediaScratch(root,budget,randomUUID(),1,1,async ws=>{await assert.rejects(ws.writeOutput(bytes('too long')));await assert.rejects(ws.writeOutput(bytes('x')),/unavailable/)}),/failed write/)
  await assert.rejects(withMediaScratch(root,budget,randomUUID(),1,1,async ws=>{void ws.writeSource((async function*(){await new Promise(r=>setTimeout(r,20));yield Buffer.from('x')})()).catch(()=>{});return 1}),/Unfinished scratch/)
  assert.equal(budget.rows.length,0)
 } finally {await rm(parent,{recursive:true})}
})
test('recovery only deletes workspace for a definitely dead process',async()=>{
 const {parent,root}=await fixture();const budget=new FakeBudget()
 try {
  await withMediaScratch(root,budget,randomUUID(),1,0,async()=>{})
  const namespace=process.platform==='linux'?await readlink('/proc/self/ns/pid'):`darwin:${hostname()}`
  const dead={jobId:randomUUID(),token:randomUUID(),pid:2147483647,namespace,workspace:'job-'+randomUUID().replaceAll('-',''),sourceBytes:1,outputBytes:0}
  const live={...dead,jobId:randomUUID(),token:randomUUID(),pid:process.pid,workspace:'job-'+randomUUID().replaceAll('-','')}
  const foreign={...dead,jobId:randomUUID(),token:randomUUID(),namespace:'different-pid-namespace',workspace:'job-'+randomUUID().replaceAll('-','')}
  for(const entry of [dead,live,foreign]){await mkdir(path.join(root,entry.workspace),{mode:0o700});await writeFile(path.join(root,entry.workspace,'file'),'x');budget.rows.push(entry)}
  assert.equal(await recoverMediaScratch(root,budget),1);assert.deepEqual(budget.rows.map(x=>x.jobId),[live.jobId,foreign.jobId]);assert.equal(await readFile(path.join(root,live.workspace,'file'),'utf8'),'x');assert.equal(await readFile(path.join(root,foreign.workspace,'file'),'utf8'),'x')
 } finally {await rm(parent,{recursive:true})}
})
test('unmarked existing roots and output-count overflow fail closed',async()=>{
 const {parent,root}=await fixture();const budget=new FakeBudget()
 try {
  await mkdir(root,{mode:0o700})
  await assert.rejects(withMediaScratch(root,budget,randomUUID(),1,20,async()=>{}));assert.equal(budget.rows.length,0)
  await rm(root,{recursive:true})
  await assert.rejects(withMediaScratch(root,budget,randomUUID(),1,20,async ws=>{
   for(let i=0;i<16;i++)await ws.writeOutput(bytes('x'))
   await assert.rejects(ws.writeOutput(bytes('x')),/output count/)
  }),/failed write/)
  assert.equal(budget.rows.length,0)
 } finally {await rm(parent,{recursive:true})}
})

test('cleanup failure retains quota until a verified-dead recovery',async()=>{
 const {parent,root}=await fixture();const budget=new FakeBudget();let workspace=''
 try {
  await assert.rejects(withMediaScratch(root,budget,randomUUID(),1,0,async ws=>{const file=await ws.writeSource(bytes('x'));workspace=path.dirname(file);await chmod(workspace,0)}))
  assert.equal(budget.rows.length,1);await chmod(workspace,0o700)
  budget.rows[0].pid=2147483647
  assert.equal(await recoverMediaScratch(root,budget),1);assert.equal(budget.rows.length,0)
 } finally {if(workspace)await chmod(workspace,0o700).catch(()=>{});await rm(parent,{recursive:true})}
})
