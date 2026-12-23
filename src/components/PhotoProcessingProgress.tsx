'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslator } from '@/i18n/client';
import { observeRenderProgress, type RenderObservation, type RenderPhoto } from '@/lib/photoProcessingEta';
import { combineProcessingProgress } from '@/lib/unifiedProcessingEta';
import { useWatermarkProgress } from './useWatermarkProgress';

export default function PhotoProcessingProgress({ projectId, photos, paused, watermarkEnabled=false, watermarkSignature='' }: {
  projectId: string;
  photos: readonly RenderPhoto[];
  paused: boolean;
  watermarkEnabled?: boolean;
  watermarkSignature?: string;
}) {
  const tr = useTranslator();
  const [observation, setObservation] = useState<RenderObservation>();
  const [now, setNow] = useState(0);
  const wasPaused = useRef(paused);
  const watermark = useWatermarkProgress(projectId,watermarkEnabled,watermarkSignature);
  useEffect(() => {
    const at = Date.now();
    const reset = paused || wasPaused.current;
    wasPaused.current = paused;
    setObservation(previous => observeRenderProgress(reset ? undefined : previous, projectId, photos, at));
    setNow(at);
  }, [projectId, photos, paused]);
  const normal = observation?.projectId === projectId ? observation : undefined;
  const wm = watermark.kind === 'ready' ? watermark.observation : undefined;
  const combined = combineProcessingProgress(normal, wm, Math.max(now, wm?.observedAt ?? 0),paused,watermark.kind==='ready'||watermark.kind==='hidden');
  const active = combined.remaining > 0;
  useEffect(() => {
    if (!active) return;
    // Estimate clock only; no extra network requests or image reads.
    const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 15_000);
    return () => clearInterval(timer);
  }, [active]);
  const unavailable = watermark.kind==='unavailable';
  if (!active && !combined.failed && !unavailable) return null;
  const estimate = combined.minutes === undefined ? tr('Estimating remaining time')
    : tr('About {count} min remaining').replace('{count}', String(combined.minutes));
  return <span role="status" aria-label={tr('Album render progress')} className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-normal text-gallery-stone sm:text-sm">
    {active && <><Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-tech-blue" aria-hidden="true" />
      <span>{tr('Processing {count} photos').replace('{count}', String(combined.remaining))}</span>
      <span>· {paused && normal?.pendingIds.size ? tr('Processing status updates paused') : estimate}</span></>}
    {combined.failed && <span className="text-amber-700">{active ? '· ' : ''}{tr('Some processing tasks failed')}</span>}
    {unavailable && <span className="text-gallery-stone">{active || combined.failed ? '· ' : ''}{tr('Processing status unavailable')}</span>}
  </span>;
}
