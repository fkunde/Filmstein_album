'use client';

import {useEffect, useState} from 'react';
import {albumWatermarkCounts, observeWatermarkProgress, WATERMARK_ACTIVE_POLL_MS, WATERMARK_IDLE_POLL_MS, type WatermarkObservation} from '@/lib/unifiedProcessingEta';

type ProgressState = {kind: 'hidden' | 'loading' | 'unavailable'} | {kind: 'ready'; observation: WatermarkObservation};

/** Existing progress endpoint only: active every 5s, idle every 30s,
 * no polls in a hidden tab or when watermarks/endpoint permission are disabled. */
export function useWatermarkProgress(projectId: string, enabled: boolean, signature: string): ProgressState {
  const key = `${projectId}:${signature}:${enabled}`;
  const [stored, setStored] = useState<{key: string; state: ProgressState}>({key, state:{kind:'loading'}});
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let terminal = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let previous: WatermarkObservation | undefined;
    const show = (state: ProgressState) => {if (!stopped) setStored({key, state});};
    function schedule(delay: number) {
      if (timer) clearTimeout(timer);
      if (!stopped && !terminal && !document.hidden) timer = setTimeout(refresh, delay);
    }
    async function refresh() {
      if (stopped || terminal || document.hidden || controller) return;
      const request = new AbortController(); controller = request;
      let delay = WATERMARK_IDLE_POLL_MS;
      try {
        const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/watermark-progress`, {cache:'no-store', signal:request.signal});
        if (stopped || request.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {terminal=true;show({kind:'hidden'});return;}
        if (!response.ok) throw Error('unavailable');
        const data = await response.json();
        if (stopped || request.signal.aborted) return;
        if (data.enabled === false || data.progress?.enabled === false) {terminal=true;show({kind:'hidden'});return;}
        const album = albumWatermarkCounts(data.progress);
        if (!data.enabled || !album) throw Error('unavailable');
        previous = observeWatermarkProgress(previous,album,Date.now());
        show({kind:'ready',observation:previous});
        if (album.queued + album.processing > 0) delay = WATERMARK_ACTIVE_POLL_MS;
      } catch {
        if (!request.signal.aborted) {previous=undefined;show({kind:'unavailable'});}
      } finally {
        if (controller === request) controller=undefined;
        if (!request.signal.aborted) schedule(delay);
      }
    }
    function visibility() {
      if (document.hidden) {
        if(timer) clearTimeout(timer);
        controller?.abort();controller=undefined;
      } else if (!terminal) void refresh();
    }
    show({kind:'loading'});
    document.addEventListener('visibilitychange',visibility);
    if (!document.hidden) void refresh();
    return () => {stopped=true;if(timer)clearTimeout(timer);controller?.abort();document.removeEventListener('visibilitychange',visibility);};
  },[projectId,enabled,signature,key]);
  if (!enabled) return {kind:'hidden'};
  return stored.key === key ? stored.state : {kind:'loading'};
}
