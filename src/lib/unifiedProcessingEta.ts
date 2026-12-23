import { ETA_STALL_MS, ETA_WINDOW_MS, renderEtaMinutes, type RenderObservation } from './photoProcessingEta.ts';

export type WatermarkCounts = { generation: string; enabled: boolean; total: number; completed: number; failed: number; waiting: number; queued: number; processing: number };
export type WatermarkObservation = {
  counts: WatermarkCounts;
  startedAt: number;
  observedAt: number;
  samples: {at: number; completed: number}[];
};
export const WATERMARK_ACTIVE_POLL_MS = 5_000;
export const WATERMARK_IDLE_POLL_MS = 30_000;
export const watermarkRemaining = (p: WatermarkCounts) => p.waiting + p.queued + p.processing;

export function isWatermarkCounts(value: unknown): value is WatermarkCounts {
  if (!value || typeof value !== 'object') return false;
  const p = value as WatermarkCounts;
  return typeof p.generation === 'string' && typeof p.enabled === 'boolean' &&
    [p.total, p.completed, p.failed, p.waiting, p.queued, p.processing].every(n => Number.isSafeInteger(n) && n >= 0);
}

/** The existing top-level aggregate remains for older consumers. Once the
 * explicit projection is present, reject malformed or mismatched scope rather
 * than silently reintroducing incidental AI tasks. */
export function albumWatermarkCounts(value: unknown): WatermarkCounts | undefined {
  if (!isWatermarkCounts(value)) return undefined;
  if (!Object.hasOwn(value, 'album')) return value; // legacy server before migration
  const album = (value as WatermarkCounts & {album?: unknown}).album;
  if (!isWatermarkCounts(album) || album.generation !== value.generation || album.enabled !== value.enabled) return undefined;
  return album;
}

/** Only positive, observed completion deltas within the same generation are samples.
 * Arrivals change total/remaining, not completed. A regression resets the baseline. */
export function observeWatermarkProgress(previous: WatermarkObservation | undefined, counts: WatermarkCounts, at: number): WatermarkObservation {
  const prior = previous && counts.enabled && previous.counts.enabled && previous.counts.generation === counts.generation &&
    at >= previous.observedAt && at - previous.observedAt <= ETA_WINDOW_MS &&
    counts.completed >= previous.counts.completed && watermarkRemaining(previous.counts) > 0 ? previous : undefined;
  const samples = prior && watermarkRemaining(counts)
    ? prior.samples.filter(sample => at - sample.at <= ETA_WINDOW_MS) : [];
  const delta = prior ? counts.completed - prior.counts.completed : 0;
  if (delta && watermarkRemaining(counts)) samples.push({at, completed:delta});
  return {counts, startedAt: prior && watermarkRemaining(counts) ? prior.startedAt : at, observedAt:at, samples};
}

export function watermarkEtaMinutes(observation: WatermarkObservation, now: number): number | undefined {
  const remaining = watermarkRemaining(observation.counts);
  if (!remaining || !observation.counts.enabled || now < observation.observedAt) return undefined;
  const samples = observation.samples.filter(sample => now - sample.at <= ETA_WINDOW_MS);
  const latest = samples.at(-1);
  if (!latest || now - latest.at >= ETA_STALL_MS) return undefined;
  const elapsed = now - Math.max(observation.startedAt, now - ETA_WINDOW_MS);
  const done = samples.reduce((sum, sample) => sum + sample.completed, 0);
  if (done < 2 || elapsed < 8_000) return undefined;
  return Math.max(1, Math.ceil(remaining * elapsed / done / 60_000));
}

export type UnifiedProgress = { remaining: number; failed: boolean; minutes?: number };
export function combineProcessingProgress(render: RenderObservation | undefined, wm: WatermarkObservation | undefined, now: number, renderPaused: boolean, watermarkKnown: boolean): UnifiedProgress {
  const normalRemaining = render?.pendingIds.size ?? 0;
  const watermark = wm?.counts.enabled ? wm.counts : undefined;
  const watermarkWork = watermark ? watermarkRemaining(watermark) : 0;
  // waiting_source jobs represent the missing display files. The same normal
  // pending photo must not be counted twice, and still-transferring files are
  // not in the rendering queue. No extra ID query is needed for this overlap.
  const overlap = Math.min(watermark?.waiting ?? 0, (render?.missingSourcePending ?? 0) + (render?.missingSourceUploading ?? 0));
  const remaining = normalRemaining + watermarkWork - overlap;
  const failed = Boolean(render?.failed || watermark?.failed);
  let minutes: number | undefined;
  if (remaining > 0 && watermarkKnown && !(normalRemaining && renderPaused) &&
      (watermark?.waiting ?? 0) <= (render?.missingSourcePending ?? 0)) {
    const renderEta = normalRemaining && render ? renderEtaMinutes(render, Math.max(now, render.observedAt)) : 0;
    const wmEta = watermarkWork && wm ? watermarkEtaMinutes(wm, Math.max(now, wm.observedAt)) : 0;
    // Both queues share a worker; each observed wall-clock rate already
    // includes competition. Never fabricate a rate for an unsampled stage.
    if (renderEta !== undefined && wmEta !== undefined) minutes = Math.max(renderEta, wmEta);
  }
  return {remaining, failed, minutes};
}
