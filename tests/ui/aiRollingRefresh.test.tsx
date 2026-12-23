import {afterEach,expect,it,vi} from 'vitest'
import {act,cleanup,render} from '@testing-library/react'
const mocks=vi.hoisted(()=>({translate:(s:string)=>s,toast:vi.fn()}))
vi.mock('@/i18n/client',()=>({useTranslator:()=>mocks.translate}))
vi.mock('@/components/ui/ToastProvider',()=>({useToast:()=>({toast:mocks.toast})}))
import AiRetouchPanel from '../../src/components/AiRetouchPanel'

afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals()})

it('visible active polling refreshes only up to 100 departed IDs per cycle, keeps unfinished ids and pauses hidden',async()=>{
 vi.useFakeTimers()
 let hidden=false
 const originalHidden=Object.getOwnPropertyDescriptor(document,'hidden')
 Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden})
 const ids=Array.from({length:102},(_,i)=>'photo-'+i)
 const last=ids[101]
 const response=(pendingIds:string[])=>new Response(JSON.stringify({
   success:true,serviceHealth:{online:true},stats:{total:102,retouched:0,pending:pendingIds.length},runs:[],pendingIds
 }),{headers:{'content-type':'application/json'}})
 const fetcher=vi.fn().mockImplementationOnce(async()=>response(ids))
   .mockImplementationOnce(async()=>response([last]))
   .mockImplementationOnce(async()=>response([last]))
   .mockImplementation(async()=>response([]))
 vi.stubGlobal('fetch',fetcher)
 const refresh=vi.fn(async(_ids?:string[],_signal?:AbortSignal)=>{})
 const pending=vi.fn()
 try{
  await act(async()=>{render(<AiRetouchPanel projectId="album" photos={[]} visibleIds={[]} strategy="manual" groupName="album"
    onPending={pending} onRefresh={refresh}/>)})
  expect(fetcher).toHaveBeenCalledTimes(1)
  await act(async()=>{await vi.advanceTimersByTimeAsync(5000)})
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(refresh.mock.calls[0][0]).toEqual(ids.slice(0,100))
  expect(pending).toHaveBeenLastCalledWith([last])
  await act(async()=>{await vi.advanceTimersByTimeAsync(5000)})
  expect(refresh.mock.calls[1][0]).toEqual([ids[100]])
  hidden=true
  await act(async()=>{await vi.advanceTimersByTimeAsync(5000)})
  expect(fetcher).toHaveBeenCalledTimes(3)
  hidden=false
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'))})
  expect(refresh.mock.calls[2][0]).toEqual([last])
  expect(refresh).toHaveBeenCalledTimes(3)
  expect(pending).toHaveBeenLastCalledWith([])
 }finally{
  if(originalHidden)Object.defineProperty(document,'hidden',originalHidden)
  else Reflect.deleteProperty(document,'hidden')
 }
})
