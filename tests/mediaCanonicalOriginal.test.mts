import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {canonicalOriginalKey,isCanonicalOriginalSource} from '../src/lib/r2CanonicalOriginal.ts'
import {confirmCanonicalOriginal,verifyLocalOriginal} from '../src/lib/mediaCanonicalOriginal.ts'
const p='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002',photo='GP-FIXTURE',file='test.jpg'
const key=canonicalOriginalKey(p,photo,file,id)
const data=Buffer.from('canonical fixture'),sha=createHash('sha256').update(data).digest('hex'),b64=Buffer.from(sha,'hex').toString('base64')
const tag='"'+'a'.repeat(32)+'"'
const spec={key,bytes:data.length,checksumSha256:sha,sourceEtag:tag}
test('only exact project, photo, branch and UUID canonical path is recognized',()=>{
 assert.ok(isCanonicalOriginalSource(p,photo,file,key))
 assert.ok(isCanonicalOriginalSource(p,photo,'test.CR3',canonicalOriginalKey(p,photo,'test.CR3',id)))
 assert.equal(isCanonicalOriginalSource(p,photo,'test.CR3',key),false)
 assert.equal(isCanonicalOriginalSource(p,'different',file,key),false)
 assert.equal(isCanonicalOriginalSource(p,photo,file,key+'?x=1'),false)
 assert.equal(isCanonicalOriginalSource(p,photo,file,'uploads/'+p+'/'+id+'/test.jpg'),false)
})
test('canonical confirmation requires actual scratch hash and matching provider SHA/ETag, returns same key',async()=>{
 let verified=0,heads=0
 const signal=new AbortController().signal
 const confirm=(head:{bytes:number;etag?:string;sha256?:string})=>confirmCanonicalOriginal(spec,async()=>{heads++;return head},async()=>{verified++},signal)
 assert.deepEqual(await confirm({bytes:data.length,etag:tag,sha256:b64}),{key,bytes:data.length,checksumSha256:sha})
 assert.equal(heads,1);assert.equal(verified,1)
 await assert.rejects(confirm({bytes:data.length,etag:tag}),/identity mismatch/)
 await assert.rejects(confirm({bytes:data.length,etag:tag,sha256:'bad'}),/identity mismatch/)
 await assert.rejects(confirm({bytes:data.length,etag:'changed',sha256:b64}),/identity mismatch/)
 await assert.rejects(confirmCanonicalOriginal(spec,async()=>{throw Error('must not HEAD')},async()=>{throw Error('local SHA mismatch')},signal),/local SHA mismatch/)
})
test('local fixture verification reads actual bytes and rejects altered SHA',async()=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises')
 const {tmpdir}=await import('node:os');const {join}=await import('node:path')
 const dir=await mkdtemp(join(tmpdir(),'canonical-test-')),path=join(dir,'source.bin')
 try{await writeFile(path,data,{mode:0o600});await verifyLocalOriginal(path,data.length,sha,new AbortController().signal);await assert.rejects(verifyLocalOriginal(path,data.length,'0'.repeat(64),new AbortController().signal),/verification mismatch/)}
 finally{await rm(dir,{recursive:true,force:true})}
})
