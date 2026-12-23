import { BoundedBufferCache } from './boundedBufferCache.ts'

export type WatermarkOverlayIdentity = {
  /** Project ownership, not a user-provided URL. */
  projectId: string
  /** Exact generation, full watermark signature and authorized object identity. */
  revision: string
}

type Entry = WatermarkOverlayIdentity & { buffer: Buffer; expiresAt: number }
type Pending = WatermarkOverlayIdentity & { promise: Promise<Buffer> }

/** Holds only encoded PNG overlays, never display pixels or originals.
 * Different source orientations/dimensions may share a layout width; position
 * is calculated separately for the individual image. */
export class WatermarkOverlayCache {
  private cache: BoundedBufferCache<Entry>
  private pending = new Map<string, Pending>()
  private readonly ttlMs: number

  constructor(maxEntries = 24, maxBytes = 8 * 1024 * 1024, ttlMs = 600_000) {
    this.cache = new BoundedBufferCache(maxEntries, maxBytes)
    this.ttlMs = ttlMs
  }

  private invalidateOlder(identity: WatermarkOverlayIdentity) {
    const obsolete = (entry: WatermarkOverlayIdentity) =>
      entry.projectId === identity.projectId && entry.revision !== identity.revision
    this.cache.deleteWhere(obsolete)
    for (const [key, entry] of this.pending) if (obsolete(entry)) this.pending.delete(key)
  }

  getOrPrepare(
    identity: WatermarkOverlayIdentity,
    width: number,
    opacity: number,
    prepare: () => Promise<Buffer>,
  ): Promise<Buffer> {
    this.invalidateOlder(identity)
    const key = JSON.stringify([identity.projectId, identity.revision, width, opacity])
    const cached = this.cache.get(key)
    if (cached) return Promise.resolve(cached.buffer)
    const inFlight = this.pending.get(key)
    if (inFlight) return inFlight.promise
    // The watermark worker is intentionally single-concurrency. Bound even
    // the coordination map if reused in a parallel caller in the future.
    if (this.pending.size >= 24) return prepare()
    const promise = Promise.resolve().then(prepare).then(buffer => {
      // A newer generation may have invalidated this in-flight result.
      if (this.pending.get(key)?.promise === promise)
        this.cache.set(key, { ...identity, buffer, expiresAt: Date.now() + this.ttlMs })
      return buffer
    }).finally(() => {
      if (this.pending.get(key)?.promise === promise) this.pending.delete(key)
    })
    this.pending.set(key, { ...identity, promise })
    return promise
  }

  stats() {
    return { ...this.cache.stats(), pending: this.pending.size }
  }
}

export type WatermarkOverlayReuse = {
  cache: WatermarkOverlayCache
  identity: WatermarkOverlayIdentity
}
