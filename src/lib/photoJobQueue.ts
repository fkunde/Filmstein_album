import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export type PhotoJob = {
  projectId: string
  folderId: string | null
  photoId: string
  originalId: string
  displayId: string
  cull: boolean
  retouch: boolean
  queuedAt: number
  retryAt: number
  attempts: number
}

const key = (job: PhotoJob) =>
  createHash('sha256')
    .update(JSON.stringify([job.projectId, job.photoId, job.originalId]))
    .digest('hex')

/** One persistent Node server. Only IDs and instructions are stored, never photo data. */
export class PhotoJobQueue {
  private jobs = new Map<string, PhotoJob>()
  private ready?: Promise<void>
  private running = false
  private readonly directory: string
  constructor(directory: string) {
    this.directory = directory
  }

  load() {
    return (this.ready ??= this.readJobs().catch((error) => {
      this.ready = undefined
      throw error
    }))
  }
  private async readJobs() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    for (const name of await readdir(this.directory)) {
      if (!name.endsWith('.json')) continue
      const job: PhotoJob = JSON.parse(await readFile(join(this.directory, name), 'utf8'))
      if (key(job) + '.json' === name) this.jobs.set(key(job), job)
    }
  }
  private async save(job: PhotoJob) {
    const file = join(this.directory, key(job) + '.json')
    const temp = file + '.' + randomUUID() + '.tmp'
    await writeFile(temp, JSON.stringify(job), { mode: 0o600 })
    await rename(temp, file)
    this.jobs.set(key(job), job)
  }
  async add(job: Omit<PhotoJob, 'queuedAt' | 'retryAt' | 'attempts'>, now = Date.now()) {
    if (!job.cull && !job.retouch) return
    await this.load()
    const entry = { ...job, queuedAt: now, attempts: 0, retryAt: 0 }
    if (!this.jobs.has(key(entry))) await this.save(entry)
  }
  pending(projectId?: string) {
    return [...this.jobs.values()].filter((j) => !projectId || j.projectId === projectId)
  }

  // Wait briefly for adjacent uploads, without starving a continuous stream.
  batch(now: number) {
    const due = this.pending()
      .filter((j) => j.retryAt <= now)
      .sort((a, b) => a.queuedAt - b.queuedAt)
    const groups = new Map<string, PhotoJob[]>()
    for (const j of due) {
      const id = JSON.stringify([j.projectId, j.folderId, j.cull, j.retouch])
      const group = groups.get(id) ?? []
      if (group.length < 14) group.push(j)
      groups.set(id, group)
    }
    for (const group of groups.values()) {
      if (
        !group[0].cull ||
        group.length === 14 ||
        now - group[0].queuedAt >= 9000 ||
        now - group[group.length - 1].queuedAt >= 3500
      )
        return group
    }
    return []
  }

  async drain(run: (jobs: PhotoJob[]) => Promise<Set<string>>, now = Date.now()) {
    if (this.running) return
    this.running = true
    try {
      await this.load()
      const batch = this.batch(now)
      if (!batch.length) return
      let done = new Set<string>()
      try {
        done = await run(batch)
      } catch (error) {
        console.warn('[photo queue] retrying batch', error instanceof Error ? error.message : 'failed')
      }
      for (const job of batch) {
        if (done.has(job.photoId)) {
          await rm(join(this.directory, key(job) + '.json'), { force: true })
          this.jobs.delete(key(job))
        } else {
          const delay = Math.min(60000, 5000 * 2 ** Math.min(job.attempts, 4))
          await this.save({ ...job, attempts: job.attempts + 1, retryAt: Math.max(now, Date.now()) + delay })
        }
      }
    } finally {
      this.running = false
    }
  }
}
