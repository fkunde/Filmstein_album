import {Readable} from 'node:stream'
import {afterEach,expect,it,vi} from 'vitest'
const state=vi.hoisted(()=>({calls:0}))
vi.mock('@/lib/r2/client',()=>({r2:{send:async(command:any,options:any)=>{
 state.calls++;expect(command.input).toEqual({Bucket:'fixture-bucket',Key:'safe/key'});expect(options.abortSignal).toBeInstanceOf(AbortSignal)
 return {ContentLength:4,Body:Readable.from([Buffer.from('ab'),Buffer.from('cd')])}
}}}))
import {streamR2ScratchObject} from '../../src/lib/mediaR2ScratchServer'
afterEach(()=>{vi.unstubAllEnvs();state.calls=0})
it('uses a stream and refuses a different bucket before contacting R2',async()=>{
 vi.stubEnv('R2_BUCKET_NAME','fixture-bucket')
 await expect(streamR2ScratchObject('other-bucket','safe/key',new AbortController().signal)).rejects.toThrow('not authorized')
 expect(state.calls).toBe(0)
 const result=await streamR2ScratchObject('fixture-bucket','safe/key',new AbortController().signal)
 expect(result.contentLength).toBe(4)
 const parts=[];for await(const part of result.body!)parts.push(part)
 expect(Buffer.concat(parts).toString()).toBe('abcd');expect(state.calls).toBe(1)
})
