/** Runs independent uploads concurrently while preserving FIFO for every shared key.
 * Callers must still provide server-side cross-client idempotency and deduplication.
 */
export async function runUploadSlots<T>(
  items: readonly T[], keys: (item: T) => readonly string[],
  upload: (item: T) => Promise<boolean>, shouldStop: () => boolean,
  concurrency = 5, staggerMs = 100,
): Promise<number> {
  const pending = items.map(item => ({ item, keys: [...new Set(keys(item))] }))
  const active = new Set<string>()
  const running = new Set<Promise<void>>()
  let completed = 0
  let nextStart = 0
  const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
  while ((pending.length && !shouldStop()) || running.size) {
    let index = -1
    if (!shouldStop() && running.size < concurrency) {
      index = pending.findIndex((entry, pos) => entry.keys.every(k => !active.has(k)) &&
        !pending.slice(0, pos).some(previous => previous.keys.some(k => entry.keys.includes(k))))
    }
    if (index >= 0) {
      const wait = Math.max(0, nextStart - Date.now())
      if (wait) await delay(wait)
      if (shouldStop()) continue
      const [entry] = pending.splice(index, 1)
      entry.keys.forEach(k => active.add(k))
      nextStart = Date.now() + staggerMs
      const task = Promise.resolve().then(() => upload(entry.item)).then(ok => { if (ok) completed++ }, () => {})
        .finally(() => { entry.keys.forEach(k => active.delete(k)); running.delete(task) })
      running.add(task)
    } else if (running.size) await Promise.race(running)
    else break
  }
  return completed
}
