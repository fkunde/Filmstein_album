import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, open, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { planZip, zipChunks, zipDataDescriptor, zipLocalHeader, zipCentralHeader, zipTrailer } from '../src/lib/streamingZip.ts'
const signal=new AbortController().signal
const u32=(b:Uint8Array,o:number)=>new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(o,true)
const u64=(b:Uint8Array,o:number)=>u32(b,o)+u32(b,o+4)*2**32
test('streamed ZIP STORE works with independent Python unzip, UTF-8 filenames and collision-safe flat paths',async()=>{
  const sources=[Buffer.from('abc'),Buffer.from('123456789'),Buffer.from('hello!')]
  const plan=planZip([{id:0,name:'../人像.jpg',size:sources[0].length},{id:1,name:'same.jpg',size:sources[1].length},{id:2,name:'SAME.jpg',size:sources[2].length}])
  let maxOpen=0,active=0
  const parts:Uint8Array[]=[]
  for await(const b of zipChunks(plan,async entry=>(async function*(){active++;maxOpen=Math.max(maxOpen,active);try{yield sources[entry.id].subarray(0,2);yield sources[entry.id].subarray(2)}finally{active--}})(),signal))parts.push(b)
  const archive=Buffer.concat(parts)
  assert.equal(archive.length,plan.length)
  assert.equal(maxOpen,1)
  assert.equal(active,0)
  const dir=await mkdtemp(path.join(os.tmpdir(),'snapflare-zip-test-'))
  try{
    const file=path.join(dir,'archive.zip');await writeFile(file,archive)
    const result=execFileSync('python3',['-c','import zipfile,sys,json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps({n:z.read(n).decode() for n in z.namelist()}))',file],{encoding:'utf8'})
    const contents=JSON.parse(result)
    assert.equal(Object.values(contents).length,3)
    assert.deepEqual(Object.values(contents),sources.map(x=>x.toString()))
    assert.equal(Object.keys(contents).some(x=>x.includes('/')||x.includes('\\')),false)
    assert.equal(Object.keys(contents).some(x=>x.includes('(2)')),true)
  }finally{await rm(dir,{recursive:true,force:true})}
})
test('10GiB logical archive uses 64-bit local sizes, descriptor, central offsets and EOF without allocating its contents',()=>{
  const GiB=1024**3
  const plan=planZip([{name:'large-one.raw',size:5*GiB},{name:'large-two.raw',size:5*GiB}])
  assert.equal(plan.entries[0].largeSize,true);assert.equal(plan.entries[1].largeOffset,true)
  const first=zipLocalHeader(plan.entries[0]),second=zipCentralHeader(plan.entries[1],0x12345678)
  assert.equal(u32(first,18),0xffffffff)
  const firstExtra=30+plan.entries[0].name.length
  assert.equal(u64(first,firstExtra+4),5*GiB)
  assert.equal(u64(zipDataDescriptor(123,5*GiB,true),8),5*GiB)
  assert.equal(u32(second,42),0xffffffff)
  const secondExtra=46+plan.entries[1].name.length
  assert.equal(u64(second,secondExtra+20),plan.entries[1].offset)
  const tail=zipTrailer(plan)
  assert.equal(u32(tail,0),0x06064b50)
  assert.equal(u64(tail,48),plan.centralOffset)
  assert.equal(u64(tail,64),plan.centralOffset+plan.centralSize)
  assert.equal(plan.length,plan.centralOffset+plan.centralSize+tail.length)
  assert.ok(plan.length>10*GiB && plan.length<10*GiB+2048)
  const many=planZip(Array.from({length:500},(_,i)=>({name:`frame-${i}.jpg`,size:24*1024**2})))
  assert.equal(many.entries.some(x=>x.largeSize),false)
  assert.equal(many.entries.some(x=>x.largeOffset),true)
  assert.equal(many.zip64,true)
})
test('stream cancellation closes current source, never opens later sources or writes final directory',async()=>{
 const plan=planZip([{name:'one',size:100_000},{name:'two',size:1}])
 const cancel=new AbortController();let opened=0,closed=0
 const it=zipChunks(plan,async()=>(async function*(){opened++;try{yield new Uint8Array(100_000)}finally{closed++}})(),cancel.signal)
 assert.equal(u32((await it.next()).value as Uint8Array,0),0x04034b50)
 assert.ok(((await it.next()).value as Uint8Array).byteLength<=64*1024)
 cancel.abort()
 await assert.rejects(it.next())
 assert.equal(opened,1);assert.equal(closed,1)
})
test('truncated or oversized source errors, never claims valid ZIP',async()=>{
 for(const size of [1,3]){
  const it=zipChunks(planZip([{name:'test',size:2}]),async()=>(async function*(){yield new Uint8Array(size)})(),signal)
  await assert.rejects(async()=>{for await(const _ of it){}},/size/)
 }
 assert.throws(()=>planZip(Array.from({length:1001},(_,i)=>({name:String(i),size:1}))),/count/)
})

test('independent ZIP reader recognizes sparse logical 10GiB ZIP64 sizes and offsets, without storing image data',async()=>{
  const plan=planZip([{name:'large-one.raw',size:5*1024**3},{name:'large-two.raw',size:5*1024**3}])
  const dir=await mkdtemp(path.join(os.tmpdir(),'snapflare-zip64-metadata-'))
  const file=path.join(dir,'logical.zip')
  try {
    const fd=await open(file,'wx')
    try{
      let central=plan.centralOffset
      for(const entry of plan.entries){
        const header=zipLocalHeader(entry)
        await fd.write(header,0,header.length,entry.offset)
        const descriptor=zipDataDescriptor(0,entry.entry.size,true)
        await fd.write(descriptor,0,descriptor.length,entry.offset+header.length+entry.entry.size)
        const row=zipCentralHeader(entry,0)
        await fd.write(row,0,row.length,central)
        central+=row.length
      }
      const trailer=zipTrailer(plan);await fd.write(trailer,0,trailer.length,central)
    }finally{await fd.close()}
    const st=await stat(file);assert.equal(st.size,plan.length);assert.ok(st.blocks*512<1024*1024)
    const result=execFileSync('python3',['-c','import zipfile,sys,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps([[i.filename,i.file_size,i.header_offset] for i in z.infolist()]))',file],{encoding:'utf8'})
    assert.deepEqual(JSON.parse(result),plan.entries.map(x=>[x.entry.name,x.entry.size,x.offset]))
  }finally{await rm(dir,{recursive:true,force:true})}
})
