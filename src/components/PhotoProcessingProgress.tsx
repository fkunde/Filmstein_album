'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslator } from '@/i18n/client';
import { observeRenderProgress, renderEtaMinutes, type RenderObservation, type RenderPhoto } from '@/lib/photoProcessingEta';

export default function PhotoProcessingProgress({ projectId, photos, paused }: {
  projectId: string;
  photos: readonly RenderPhoto[];
  paused: boolean;
}) {
  const tr = useTranslator();
  const [observation, setObservation] = useState<RenderObservation>();
  const [now, setNow] = useState(0);
  const wasPaused = useRef(paused);
  useEffect(() => {
    const at = Date.now();
    const reset = paused || wasPaused.current;
    wasPaused.current = paused;
    setObservation(previous => observeRenderProgress(reset ? undefined : previous, projectId, photos, at));
    setNow(at);
  }, [projectId, photos, paused]);
  const active = observation?.projectId === projectId && observation.pendingIds.size > 0;
  useEffect(() => {
    if (!active || paused) return;
    // Only refresh the estimate clock; no network, image or database work.
    const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 15_000);
    return () => clearInterval(timer);
  }, [active, paused]);
  if (!active || !observation) return null;
  const minutes = paused ? undefined : renderEtaMinutes(observation, Math.max(now, observation.observedAt));
  const estimate = paused ? tr('Processing status updates paused') : minutes === undefined
    ? tr('Estimating remaining time')
    : tr('About {count} min remaining').replace('{count}', String(minutes));
  return <section role="status" aria-label={tr('Album render progress')} className="flex items-center gap-2 rounded-md border border-gallery-line bg-gallery-surface px-3 py-2 text-sm text-gallery-stone">
    {!paused && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-tech-blue" aria-hidden="true" />}
    <span className="font-medium text-gallery-ink">{tr('{count} photos remaining').replace('{count}', String(observation.pendingIds.size))}</span>
    <span>· {tr('{count} processing').replace('{count}', String(observation.processing))}</span>
    <span>· {estimate}</span>
  </section>;
}
