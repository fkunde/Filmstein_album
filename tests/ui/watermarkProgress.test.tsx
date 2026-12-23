import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import React from 'react'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), permission: vi.fn(), read: vi.fn() }))
vi.mock('@/lib/auth/session', () => ({ requireAdminApiAuth: mocks.auth }))
vi.mock('@/lib/auth/projectPermissions', () => ({ getProjectPermissionContext: mocks.permission }))
vi.mock('@/lib/watermarkProgressPg', () => ({ readWatermarkProgress: mocks.read }))
vi.mock('@/i18n/client', () => ({ useTranslator: () => (s: string) => s }))
import { GET } from '../../app/api/projects/[id]/watermark-progress/route'
import PhotoProcessingProgress from '@/components/PhotoProcessingProgress'
const id='00000000-0000-4000-8000-000000000001'
const context = { params: Promise.resolve({ id }) }
const progress = {generation:'g1',enabled:true,total:500,completed:123,failed:2,waiting:1,queued:373,processing:1}

describe('watermark progress', () => {
 beforeEach(() => { vi.clearAllMocks(); mocks.auth.mockResolvedValue({username:'admin'}); mocks.permission.mockResolvedValue({canManageProject:true}); mocks.read.mockResolvedValue(progress); process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED='true' })
 afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED })
 it('requires project management permission before database access', async () => {
   mocks.permission.mockResolvedValue({canManageProject:false})
   expect((await GET(new Request('http://localhost'),context)).status).toBe(403)
   expect(mocks.read).not.toHaveBeenCalled()
 })
 it('exposes current-generation counts without caching, and fails closed', async () => {
   const res=await GET(new Request('http://localhost'),context)
   expect(res.headers.get('cache-control')).toBe('no-store')
   expect((await res.json()).progress).toEqual(progress)
   mocks.read.mockRejectedValue(new Error('private data'))
   const failure=await GET(new Request('http://localhost'),context)
   expect(failure.status).toBe(503); expect(await failure.text()).not.toContain('private data')
 })
 it('shows unified generic status, no progress bar or fabricated estimate', async () => {
   vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({enabled:true,progress}), {status:200,headers:{'Content-Type':'application/json'}})))
   render(<PhotoProcessingProgress projectId={id} photos={[]} paused={false} watermarkEnabled watermarkSignature="v1"/>)
   await waitFor(()=>expect(screen.getByText('Processing 375 photos')).toBeTruthy())
   expect(screen.queryByRole('progressbar')).toBeNull()
   expect(screen.getByText(/Estimating remaining time/)).toBeTruthy()
   expect(screen.getByText(/Some processing tasks failed/)).toBeTruthy()
 })
})

import { act } from '@testing-library/react'

it('polls active every 5s, idle at 30s and suspends in hidden tabs; reloads on config change', async()=>{
 vi.useFakeTimers();
 let hidden=false;
 const hiddenSpy=vi.spyOn(document,'hidden','get').mockImplementation(()=>hidden);
 let result=progress;
 const fetchSpy=vi.fn(async()=>new Response(JSON.stringify({enabled:true,progress:result}),{status:200}));
 vi.stubGlobal('fetch',fetchSpy);
 const props={projectId:id,photos:[],paused:false,watermarkEnabled:true};
 try {
  const {rerender}=render(<PhotoProcessingProgress {...props} watermarkSignature="v1"/>);
  await act(async()=>{});expect(fetchSpy).toHaveBeenCalledTimes(1);
  result={...progress,completed:500,failed:0,waiting:0,queued:0,processing:0};
  await act(async()=>{await vi.advanceTimersByTimeAsync(5000)});expect(fetchSpy).toHaveBeenCalledTimes(2);
  await act(async()=>{await vi.advanceTimersByTimeAsync(29_000)});expect(fetchSpy).toHaveBeenCalledTimes(2);
  hidden=true;await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
  await act(async()=>{await vi.advanceTimersByTimeAsync(60_000)});expect(fetchSpy).toHaveBeenCalledTimes(2);
  hidden=false;await act(async()=>document.dispatchEvent(new Event('visibilitychange')));expect(fetchSpy).toHaveBeenCalledTimes(3);
  result={...progress,generation:'g2'};
  rerender(<PhotoProcessingProgress {...props} watermarkSignature="v2"/>);await act(async()=>{});expect(fetchSpy).toHaveBeenCalledTimes(4);
  expect(screen.getByText(/Estimating remaining time/)).toBeTruthy();
  rerender(<PhotoProcessingProgress {...props} watermarkEnabled={false} watermarkSignature="v3"/>);
  await act(async()=>{await vi.advanceTimersByTimeAsync(60_000)});expect(fetchSpy).toHaveBeenCalledTimes(4);
 } finally {cleanup();hiddenSpy.mockRestore();vi.useRealTimers();vi.unstubAllGlobals()}
});

it('never polls when initially disabled or when endpoint reports disabled',async()=>{
 vi.useFakeTimers();
 const fetchSpy=vi.fn(async()=>new Response(JSON.stringify({enabled:false}),{status:200}));vi.stubGlobal('fetch',fetchSpy);
 try {
  const {rerender}=render(<PhotoProcessingProgress projectId={id} photos={[]} paused={false} watermarkEnabled={false} watermarkSignature="v1"/>);
  await act(async()=>{await vi.advanceTimersByTimeAsync(60_000)});expect(fetchSpy).not.toHaveBeenCalled();
  rerender(<PhotoProcessingProgress projectId={id} photos={[]} paused={false} watermarkEnabled watermarkSignature="v2"/>);await act(async()=>{});expect(fetchSpy).toHaveBeenCalledTimes(1);
  await act(async()=>{await vi.advanceTimersByTimeAsync(60_000)});expect(fetchSpy).toHaveBeenCalledTimes(1);
 } finally {cleanup();vi.useRealTimers();vi.unstubAllGlobals()}
});

it('renders one compact combined count for both queues and removes waiting-source overlap',async()=>{
 const p={...progress,total:10,completed:0,waiting:2,queued:7,processing:1,failed:0};
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({enabled:true,progress:p}),{status:200})));
 render(<PhotoProcessingProgress projectId={id} paused={false} watermarkEnabled watermarkSignature="v1" photos={[
  {id:'1',projectId:id,processingState:'uploaded'},
  {id:'2',projectId:id,processingState:'processing'},
  {id:'3',projectId:id,processingState:'processing',displayFileId:'existing-display'},
 ]}/>);
 await waitFor(()=>expect(screen.getByText('Processing 11 photos')).toBeTruthy());
 expect(screen.getAllByRole('status')).toHaveLength(1);
 expect(screen.queryByRole('progressbar')).toBeNull();
 expect(screen.queryByText(/Watermark processing/)).toBeNull();
 cleanup();vi.unstubAllGlobals();
});

it('forwards explicit album projection and hides AI-only per-photo work from inline progress', async()=>{
 const all={...progress,failed:0,total:1,completed:0,waiting:0,queued:1,processing:0};
 const album={...all,total:0,queued:0};let current={...all,album};
 mocks.auth.mockResolvedValue({username:'admin'});mocks.permission.mockResolvedValue({canManageProject:true});
 mocks.read.mockResolvedValue(current);process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED='true';
 const response=await GET(new Request('http://localhost'),context);
 expect((await response.json()).progress.album).toEqual(album);
 vi.useFakeTimers();const fetchSpy=vi.fn(async()=>new Response(JSON.stringify({enabled:true,progress:current}),{status:200}));vi.stubGlobal('fetch',fetchSpy);
 try {
  const {rerender}=render(<PhotoProcessingProgress projectId={id} photos={[]} paused={false} watermarkEnabled watermarkSignature="v1"/>);
  await act(async()=>{});expect(fetchSpy).toHaveBeenCalledTimes(1);expect(screen.queryByRole('status')).toBeNull();
  await act(async()=>{await vi.advanceTimersByTimeAsync(5000)});expect(fetchSpy).toHaveBeenCalledTimes(1);
  // New album generation from explicit settings change must be visible even on an AI-derived source.
  current={...all,generation:'new',album:{...all,generation:'new'}};
  rerender(<PhotoProcessingProgress projectId={id} photos={[]} paused={false} watermarkEnabled watermarkSignature="v2"/>);await act(async()=>{});
  expect(screen.getByText('Processing 1 photos')).toBeTruthy();expect(screen.getByText(/Estimating remaining time/)).toBeTruthy();
  // Actual normal upload remains represented while an incidental AI watermark runs.
  current={...all,album};rerender(<PhotoProcessingProgress projectId={id} paused={false} watermarkEnabled watermarkSignature="v3" photos={[{id:'p',projectId:id,processingState:'uploaded'}]}/>);await act(async()=>{});
  expect(screen.getByText('Processing 1 photos')).toBeTruthy();expect(screen.queryByText('Processing 2 photos')).toBeNull();
 } finally {cleanup();vi.useRealTimers();vi.unstubAllGlobals();delete process.env.SNAPFLARE_WATERMARK_QUEUE_ENABLED;}
});
