'use client'

import { useEffect, useState } from 'react'
import { useTranslator } from '@/i18n/client'

type Progress = { generation: string; enabled: boolean; total: number; completed: number; failed: number; waiting: number; queued: number; processing: number }
type State = { kind: 'hidden' | 'loading' | 'unavailable' | 'uninitialized' } | { kind: 'ready'; progress: Progress }

/** Server counts represent only the current generation, not client-side estimates. */
export default function WatermarkProgress({ projectId }: { projectId: string }) {
  const tr = useTranslator()
  const [state, setState] = useState<State>({ kind: 'loading' })
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | undefined
    async function refresh() {
      controller = new AbortController()
      try {
        const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/watermark-progress`, { cache: 'no-store', signal: controller.signal })
        if (stopped) return
        if (response.status === 403 || response.status === 401) { setState({ kind: 'hidden' }); return }
        if (!response.ok) throw new Error('unavailable')
        const data = await response.json()
        if (stopped) return
        if (!data.enabled) { setState({ kind: 'hidden' }); return }
        const p = data.progress
        if (!p || typeof p.generation !== 'string') setState({ kind: 'uninitialized' })
        else if (![p.total, p.completed, p.failed, p.waiting, p.queued, p.processing].every((n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0)) throw new Error('invalid progress')
        else setState({ kind: 'ready', progress: p })
      } catch {
        if (!stopped) setState({ kind: 'unavailable' })
      }
      if (!stopped) timer = setTimeout(refresh, 5000)
    }
    void refresh()
    return () => { stopped = true; controller?.abort(); if (timer) clearTimeout(timer) }
  }, [projectId])
  if (state.kind === 'hidden' || state.kind === 'loading') return null
  if (state.kind === 'unavailable') return <div role="status">{tr('Watermark progress unavailable')}</div>
  if (state.kind === 'uninitialized') return <div role="status">{tr('Watermark queue not initialized')}</div>
  if (state.kind !== 'ready') return null
  const p = state.progress
  if (!p.enabled) return null
  return <section aria-label={tr('Watermark processing')} role="status" className="mx-4 my-2 rounded border border-gallery-line bg-white p-3 text-sm">
    <div>{tr('Watermark processing')}: {p.completed} / {p.total} · {tr('Failed')}: {p.failed}</div>
    <progress className="w-full" max={Math.max(p.total, 1)} value={p.completed} aria-label={tr('Watermark processing')} />
  </section>
}
