/** Estimate project render time from already loaded photo metadata only. */
export const ETA_WINDOW_MS = 120_000;
export const ETA_STALL_MS = 60_000;
export type RenderPhoto = { id: string; projectId?: string; processingState?: string; isPlaceholder?: boolean; displayFileId?: string };
type Sample = { at: number; completed: number };
export type RenderObservation = {
  projectId: string;
  startedAt: number;
  observedAt: number;
  pendingIds: Set<string>;
  processing: number;
  missingSourcePending: number;
  missingSourceUploading: number;
  failed: number;
  samples: Sample[];
};

export function observeRenderProgress(
  previous: RenderObservation | undefined,
  projectId: string,
  photos: readonly RenderPhoto[],
  now: number,
): RenderObservation {
  const prior = previous?.projectId === projectId && previous.pendingIds.size &&
    now >= previous.observedAt && now - previous.observedAt <= ETA_WINDOW_MS ? previous : undefined;
  const pendingIds = new Set<string>();
  let processing = 0;
  let missingSourcePending = 0;
  let missingSourceUploading = 0;
  let failed = 0;
  let completed = 0;
  for (const photo of photos) {
    if (photo.projectId !== projectId) continue;
    if (photo.processingState === 'uploaded' || photo.processingState === 'processing') {
      if (!pendingIds.has(photo.id)) {
        if (photo.processingState === 'processing') processing++;
        if (!photo.displayFileId) missingSourcePending++;
        pendingIds.add(photo.id);
      }
    } else if (photo.processingState === 'uploading') {
      if (!photo.displayFileId) missingSourceUploading++;
    } else if (photo.processingState === 'failed') {
      failed++;
    } else if (prior?.pendingIds.has(photo.id) && !photo.processingState && !photo.isPlaceholder) {
      // Do not infer completion from a lower queue count: removed, failed, and
      // still-uploading photos are not completed renders.
      completed++;
    }
  }
  const samples = prior && pendingIds.size
    ? prior.samples.filter(sample => now - sample.at <= ETA_WINDOW_MS) : [];
  if (prior && pendingIds.size && completed) samples.push({ at: now, completed });
  return { projectId, startedAt: prior && pendingIds.size ? prior.startedAt : now, observedAt: now,
    pendingIds, processing, missingSourcePending, missingSourceUploading, failed, samples };
}

/** No ETA until two observed successful renders, enough elapsed time and
 * recent progress. New arrivals increase remaining work without distorting rate. */
export function renderEtaMinutes(observation: RenderObservation, now: number): number | undefined {
  if (!observation.pendingIds.size || now < observation.observedAt) return undefined;
  const samples = observation.samples.filter(sample => now - sample.at <= ETA_WINDOW_MS);
  const latest = samples.at(-1);
  if (!latest || now - latest.at >= ETA_STALL_MS) return undefined;
  const count = samples.reduce((sum, sample) => sum + sample.completed, 0);
  const elapsedMs = now - Math.max(observation.startedAt, now - ETA_WINDOW_MS);
  if (count < 2 || elapsedMs < 8_000) return undefined;
  return Math.max(1, Math.ceil(observation.pendingIds.size * elapsedMs / count / 60_000));
}
