import {Readable} from 'node:stream'
import {afterEach,expect,it,vi} from 'vitest'
const state=vi.hoisted(()=>({commands:[] as any[]}))
vi.mock('@/lib/r2/client',()=>({r2:{send:async(command:any)=>{
 state.commands.push(command)
 if(command.constructor.name==='PutObjectCommand'){const parts=[];for await(const chunk of command.input.Body)parts.push(Buffer.from(chunk));expect(Buffer.concat(parts).toString()).toBe('jpeg');return {}}
 if(command.constructor.name==='HeadObjectCommand')return {ContentLength:4}
 if(command.constructor.name==='GetObjectCommand')return {Body:Readable.from([Buffer.from('jpeg')])}
 throw new Error('unexpected command')
}}}))
import {configuredScratchObjectStore} from '../../src/lib/mediaScratchPublishServer'
afterEach(()=>{vi.unstubAllEnvs();state.commands=[]})
it('uses conditional single-part PUT with explicit SHA-256 and scoped bucket',async()=>{
 vi.stubEnv('R2_BUCKET_NAME','fixture-bucket');const store=configuredScratchObjectStore(),signal=new AbortController().signal
 await store.put('versioned/key',Readable.from([Buffer.from('jpeg')]),4,'fictional-checksum',signal)
 expect(state.commands[0].input).toMatchObject({Bucket:'fixture-bucket',Key:'versioned/key',ContentLength:4,ContentType:'image/jpeg',ChecksumSHA256:'fictional-checksum',IfNoneMatch:'*'})
 expect(await store.head('versioned/key',signal)).toEqual({bytes:4})
 const parts=[];for await(const chunk of await store.get('versioned/key',signal))parts.push(chunk)
 expect(Buffer.concat(parts).toString()).toBe('jpeg')
})
