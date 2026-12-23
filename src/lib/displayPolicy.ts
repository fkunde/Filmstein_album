/** HD policy shared by all new uploads and AI leases. Legacy size presets
 * remain readable for already-bound upload sessions/worker leases. */
export const HD_MAX_EDGE = 4000
export const HD_MAX_BYTES = 5 * 1024 * 1024
export const HD_PRESET = '4000' as const

export function fitsHd(width: number, height: number, bytes: number) {
  return [width, height, bytes].every(n => Number.isSafeInteger(n) && n > 0) &&
    Math.max(width, height) <= HD_MAX_EDGE && bytes <= HD_MAX_BYTES
}

export type ImageSize = { width?: number; height?: number; bytes?: number }
function edge(size?: ImageSize) {
  return size?.width && size.height ? Math.max(size.width, size.height) : 0
}

/** Separate large rendition only when it was actually needed. Historic
 * deliberately reduced display sizes remain reachable even below 4000px. */
export function hasLargeImage(sizes?: {display: ImageSize; full: ImageSize}): boolean {
  const full = sizes?.full, display = sizes?.display
  if (!full || !display || !edge(full) || !edge(display)) return false
  if (edge(full) > edge(display)) return true
  return ((full.bytes ?? 0) > HD_MAX_BYTES || edge(full) > HD_MAX_EDGE)
    && (full.bytes ?? 0) !== (display.bytes ?? 0) && Boolean(display.bytes)
}

/** Batch options are based on selected photos only, never unselected album
 * contents. Older responses without the authoritative flag use size metadata. */
export function hasSelectedLargeImage(photos:readonly {id:string;hasLargeImage?:boolean;sizes?:{display:ImageSize;full:ImageSize}}[],selectedIds:ReadonlySet<string>){
  return photos.some(photo=>selectedIds.has(photo.id)&&(photo.hasLargeImage??hasLargeImage(photo.sizes)))
}
