import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import React from 'react'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), permission: vi.fn(), read: vi.fn() }))
vi.mock('@/lib/auth/session', () => ({ requireAdminApiAuth: mocks.auth }))
vi.mock('@/lib/auth/projectPermissions', () => ({ getProjectPermissionContext: mocks.permission }))
vi.mock('@/lib/watermarkProgressPg', () => ({ readWatermarkProgress: mocks.read }))
vi.mock('@/i18n/client', () => ({ useTranslator: () => (s: string) => s }))
import { GET } from '../../app/api/projects/[id]/watermark-progress/route'
import WatermarkProgress from '@/components/WatermarkProgress'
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
 it('shows persistent server counts, not a time estimate', async () => {
   vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({enabled:true,progress}), {status:200,headers:{'Content-Type':'application/json'}})))
   render(<WatermarkProgress projectId={id}/>)
   await waitFor(()=>expect(screen.getByText(/123 \/ 500/)).toBeTruthy())
   expect(screen.getByRole('progressbar').getAttribute('value')).toBe('123')
   expect(screen.getByText(/Failed.*2/)).toBeTruthy()
 })
})
