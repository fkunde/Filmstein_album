/** Per-process bounded LRU. Expired entries are removed on access and insertion. */
export class BoundedBufferCache<T extends { buffer: Buffer; expiresAt: number }> {
  private entries = new Map<string, T>()
  private bytes = 0

  private readonly maxEntries: number
  private readonly maxBytes: number

  constructor(maxEntries: number, maxBytes: number) {
    this.maxEntries = maxEntries
    this.maxBytes = maxBytes
  }

  private remove(key: string) {
    const entry = this.entries.get(key)
    if (entry) { this.bytes -= entry.buffer.length; this.entries.delete(key) }
  }

  private prune(now: number) {
    for (const [key, entry] of this.entries) if (entry.expiresAt <= now) this.remove(key)
  }

  /** Release obsolete generations immediately instead of waiting for TTL/LRU. */
  deleteWhere(predicate: (entry: T, key: string) => boolean): void {
    this.prune(Date.now())
    for (const [key, entry] of this.entries) if (predicate(entry, key)) this.remove(key)
  }

  stats(): { entries: number; bytes: number } {
    this.prune(Date.now())
    return { entries: this.entries.size, bytes: this.bytes }
  }

  get(key: string): T | undefined {
    this.prune(Date.now())
    const entry = this.entries.get(key)
    if (entry) { this.entries.delete(key); this.entries.set(key, entry) }
    return entry
  }

  set(key: string, entry: T): void {
    this.prune(Date.now())
    this.remove(key)
    if (entry.expiresAt <= Date.now() || entry.buffer.length > this.maxBytes || this.maxEntries < 1) return
    while (this.entries.size >= this.maxEntries || this.bytes + entry.buffer.length > this.maxBytes) {
      const oldest = this.entries.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.remove(oldest)
    }
    this.entries.set(key, entry)
    this.bytes += entry.buffer.length
  }
}
