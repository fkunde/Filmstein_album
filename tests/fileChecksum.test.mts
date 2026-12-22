import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { checksumFile } from '../src/lib/fileChecksum.ts'
test('incremental SHA-256 matches reference across chunks', async () => {
  const bytes=Buffer.alloc(3*1024*1024+53); for(let i=0;i<bytes.length;i++) bytes[i]=i%251
  const result=await checksumFile(new Blob([bytes])); assert.equal(result.checksumSha256,createHash('sha256').update(bytes).digest('hex'))
})
test('finds embedded XMP split across chunk boundary', async () => {
  const prefix=Buffer.alloc(1024*1024-4,1)
  const packet=Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="4"/></rdf:RDF></x:xmpmeta>')
  const result=await checksumFile(new Blob([prefix,packet]));assert.equal(result.bridge.rating,4)
})
test('empty file hash matches standard SHA-256',async()=>{
 const result=await checksumFile(new Blob([]));assert.equal(result.checksumSha256,createHash('sha256').digest('hex'))
})
