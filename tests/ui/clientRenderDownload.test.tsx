import {afterEach,expect,it,vi} from 'vitest'
import {checkClientRenderDownload} from '../../src/lib/clientRenderDownload'
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()})
const pending=()=>new Response(null,{status:503,headers:{'X-Large-Render-State':'pending'}})
it('a user action prepares once and checks HEAD no more than three retries',async()=>{
 vi.useFakeTimers()
 const fetcher=vi.fn().mockImplementationOnce(pending).mockResolvedValueOnce(new Response(null,{status:202})).mockImplementation(pending)
 vi.stubGlobal('fetch',fetcher)
 const result=checkClientRenderDownload('/api/photo?mode=download',true)
 await vi.runAllTimersAsync()
 expect(await result).toBe('pending');expect(fetcher).toHaveBeenCalledTimes(5)
 expect(fetcher.mock.calls[1][0]).toBe('/api/photo?mode=download&prepare=1')
 expect(fetcher.mock.calls.filter(call=>call[1]?.method==='HEAD').length).toBe(4)
})
it('ready HEAD returns without preparing another derivative',async()=>{
 const fetcher=vi.fn().mockResolvedValue(new Response(null,{status:200}));vi.stubGlobal('fetch',fetcher)
 expect(await checkClientRenderDownload('/api/photo',true)).toBe('ready');expect(fetcher).toHaveBeenCalledTimes(1)
})
it('permanently unsupported large image gives explicit result without polling loops',async()=>{
 const fetcher=vi.fn().mockImplementationOnce(pending).mockResolvedValueOnce(new Response(null,{status:503,headers:{'X-Large-Render-State':'unsupported'}}))
 vi.stubGlobal('fetch',fetcher)
 expect(await checkClientRenderDownload('/api/photo',true)).toBe('unsupported')
 expect(fetcher).toHaveBeenCalledTimes(2)
})
