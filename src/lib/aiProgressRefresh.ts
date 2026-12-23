/** A disappeared queue entry could be complete, cancelled or skipped. It is
 * only a hint to refresh authoritative photo metadata, never evidence of edit. */
export function idsLeavingAiQueue(previous: readonly string[], pending: readonly string[]): string[] {
  const active = new Set(pending)
  return [...new Set(previous)].filter(id => !active.has(id))
}

export const AI_SCOPED_REFRESH_LIMIT = 100

/** Apply only requested, authoritative rows, in the existing gallery order.
 * Omitted/deleted rows and stale queue metadata cannot fabricate an AI edit. */
export function mergeAiPhotoSubset<T extends { id: string }>(
  photos: readonly T[], requested: readonly string[], returned: readonly T[],
): T[] {
  const ids = new Set(requested)
  const updates = new Map(returned.filter(photo => ids.has(photo.id)).map(photo => [photo.id, photo]))
  return photos.map(photo => updates.get(photo.id) ?? photo)
}
