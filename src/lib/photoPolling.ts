export type Snapshot = {
  global_photo_id: string;
  updated_at: string | null;
  state: string | null;
};
type Known = { id: string; revision?: string; processingState?: string };

export function changedPhotos(known: Known[], rows: Snapshot[]) {
  const before = new Map(known.map((p) => [p.id, p]));
  const changed: string[] = [];
  for (const row of rows) {
    const p = before.get(row.global_photo_id);
    if (
      !p ||
      p.revision !== (row.updated_at ?? undefined) ||
      p.processingState !== (row.state ?? undefined)
    )
      changed.push(row.global_photo_id);
    before.delete(row.global_photo_id);
  }
  return { changed, removed: new Set(before.keys()) };
}

export function nextPoll(
  start: number,
  now: number,
  attempt: number,
  errors: number,
) {
  if (now - start >= 5 * 60_000 || errors >= 4) return 0;
  return Math.min(
    30000,
    4000 * 2 ** Math.min(3, Math.floor(attempt / 3) + errors),
  );
}

// Share only short-lived status snapshots. Authorization is checked before every lookup.
export function shortCache<T>(ttl: number) {
  const entries = new Map<string, Promise<T>>();
  return (key: string, read: () => Promise<T>) => {
    const existing = entries.get(key);
    if (existing) return existing;
    const result = read();
    entries.set(key, result);
    const drop = () => {
      if (entries.get(key) === result) entries.delete(key);
    };
    result.then(() => setTimeout(drop, ttl), drop);
    return result;
  };
}
