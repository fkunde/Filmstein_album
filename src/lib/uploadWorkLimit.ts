/** Small process-local cap: do not claim a database row while waiting for a worker. */
export function createUploadWorkLimit() {
  let active = false
  let idle = Promise.resolve()
  let markIdle: (() => void) | undefined
  return {
    whenIdle() { return idle },
    async tryRun<T>(work: () => Promise<T>): Promise<{ ran: false } | { ran: true; value: T }> {
      if (active) return { ran: false }
      active = true
      idle = new Promise<void>((resolve) => { markIdle = resolve })
      try {
        return { ran: true, value: await work() }
      } finally {
        active = false
        markIdle?.()
      }
    },
  }
}
