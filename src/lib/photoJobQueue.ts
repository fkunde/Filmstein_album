import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { ProjectAiRetouchConfig } from '../data/mockData.ts'
import {compareCaptureOrder,type CaptureOrder} from './captureOrdering.ts'

export type PhotoTarget = {
  folderId: string | null
  photoId: string
  originalId: string
  displayId: string
  captureOrder?: CaptureOrder
}

type Actions = { cull: boolean; retouch: boolean }
export type PhotoJob = PhotoTarget & Actions & {
  projectId: string
  publishAfter?: import('./publishStrategy.ts').PublishStrategy
  runId?: string
  queuedAt: number
  retryAt: number
  attempts: number
}

export type ManualOptions = Actions & {
  projectId: string
  config: ProjectAiRetouchConfig
  forceRetouch: boolean
}

type ManualRun = ManualOptions & {
  id: string
  total: number
  skipped: number
  failed: number
  cancelled?: number
  jobs: PhotoJob[]
}

export type BatchResult = {
  done: Set<string>
  skipped?: Set<string>
  terminal?: boolean
  offline?: boolean
}

export const RETOUCH_BATCH_DEFAULT = 3
export const RETOUCH_BATCH_MAX = 12
export function isRetouchBatchSize(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= RETOUCH_BATCH_MAX
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const key = (job: PhotoJob) => hash(JSON.stringify([job.projectId, job.photoId, job.originalId]))
const manualFile = (projectId: string) => 'manual-' + hash(projectId) + '.json'
const clock=(j:PhotoJob)=>j.cull ? j.captureOrder?.clock ?? 'legacy' : 'retouch'
const stream=(j:PhotoJob)=>JSON.stringify([j.projectId,j.folderId,j.cull,j.retouch,j.runId,clock(j)])

/** One persistent Node server. Only IDs and instructions are stored, never photo data. */
export class PhotoJobQueue {
  private jobs = new Map<string, PhotoJob>()
  private runs = new Map<string, ManualRun[]>()
  private ready?: Promise<void>
  private running = false
  private lastWasManual = false
  private writes = Promise.resolve()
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
      if (!name.endsWith('.json') || name === 'worker-auth.json') continue
      const record = JSON.parse(await readFile(join(this.directory, name), 'utf8'))
      if (name.startsWith('manual-')) {
        const runs: ManualRun[] = record
        if (runs.length && manualFile(runs[0].projectId) === name) this.runs.set(runs[0].projectId, runs)
      } else if (key(record) + '.json' === name) this.jobs.set(key(record), record)
    }
  }

  // Serialize only disk commits. Uploads can still enqueue while the engine is running.
  private commit<T>(fn: () => Promise<T>) {
    const next = this.writes.then(fn)
    this.writes = next.then(() => undefined, () => undefined)
    return next
  }

  private async write(name: string, value: unknown) {
    const file = join(this.directory, name)
    const temp = file + '.' + randomUUID() + '.tmp'
    await writeFile(temp, JSON.stringify(value), { mode: 0o600 })
    await rename(temp, file)
  }

  private async save(job: PhotoJob) {
    await this.write(key(job) + '.json', job)
    this.jobs.set(key(job), job)
  }

  private async saveRuns(projectId: string, runs: ManualRun[]) {
    await this.write(manualFile(projectId), runs)
    this.runs.set(projectId, runs)
  }

  async add(job: Omit<PhotoJob, 'queuedAt' | 'retryAt' | 'attempts' | 'runId'>, now = Date.now()) {
    if (!job.cull && !job.retouch) return
    await this.load()
    return this.commit(async () => {
      const entry = { ...job, queuedAt: now, attempts: 0, retryAt: 0 }
      if (!this.pending(job.projectId).some(j => j.photoId === job.photoId && j.originalId === job.originalId))
        await this.save(entry)
    })
  }

  // Persist the whole selection before acknowledging it, even for thousands of photos.
  async addManual(options: ManualOptions, targets: PhotoTarget[]) {
    await this.load()
    return this.commit(async () => {
      const { projectId, cull, retouch } = options
      const reserved = new Set(this.pending(projectId).map(j => j.photoId))
      const id = randomUUID()
      const queuedAt = Date.now()
      const jobs: PhotoJob[] = []
      for (const target of targets) {
        if (reserved.has(target.photoId)) continue
        reserved.add(target.photoId)
        jobs.push({ ...target, projectId, cull, retouch, runId: id, queuedAt, attempts: 0, retryAt: 0 })
      }
      if (!jobs.length) return { queued: 0, runId: null }
      const active = (this.runs.get(projectId) ?? []).filter(run => run.jobs.length)
      await this.saveRuns(projectId, [...active, { ...options, id, jobs, total: jobs.length, skipped: 0, failed: 0 }])
      return { queued: jobs.length, runId: id }
    })
  }

  progress(projectId: string) {
    return (this.runs.get(projectId) ?? []).map(({ id, total, skipped, failed, cancelled, jobs, cull, retouch }) => ({
      id, total, skipped, failed, cancelled: cancelled ?? 0, cull, retouch, remaining: jobs.length,
    }))
  }

  manualOptions(projectId: string, runId: string): ManualOptions | undefined {
    return this.runs.get(projectId)?.find(run => run.id === runId)
  }

  pending(projectId?: string) {
    const uploads = [...this.jobs.values()].filter(j => !projectId || j.projectId === projectId)
    const runs = projectId ? this.runs.get(projectId) ?? [] : [...this.runs.values()].flat()
    return uploads.concat(runs.flatMap(run => run.jobs))
  }

  /** Remove only jobs selected by the caller and not currently leased. Never
   * touch photos, R2 or publication state. The caller serializes claims with
   * cancellation and supplies the durable active photo set. */
  async cancelPending(projectId: string, ids: ReadonlySet<string> | null, active: ReadonlySet<string>) {
    await this.load()
    return this.commit(async () => {
      const matches = (j: PhotoJob) => j.projectId === projectId && (!ids || ids.has(j.photoId))
      const selected = this.pending(projectId).filter(matches)
      const removable = (j: PhotoJob) => matches(j) && !active.has(j.photoId)
      let cancelled = 0
      const runs = this.runs.get(projectId) ?? []
      const next = runs.map(run => {
        const jobs = run.jobs.filter(j => !removable(j))
        const count = run.jobs.length - jobs.length
        cancelled += count
        return count ? {...run, jobs, cancelled: (run.cancelled ?? 0) + count} : run
      })
      if (next.some((run, i) => run !== runs[i])) await this.saveRuns(projectId, next)
      for (const [k, job] of this.jobs.entries()) {
        if (!removable(job)) continue
        await rm(join(this.directory, k + '.json'), {force: true})
        this.jobs.delete(k)
        cancelled++
      }
      return {cancelled, running: selected.filter(j => active.has(j.photoId)).length}
    })
  }

  /** Upgrade only legacy pending metadata, not photo identities or queuedAt. */
  async hydrateCaptureOrders(orders: ReadonlyMap<string,CaptureOrder>) {
    if(!orders.size)return
    await this.load()
    return this.commit(async()=>{
      for(const job of this.jobs.values()){
        const captureOrder=job.cull && job.captureOrder===undefined?orders.get(job.originalId):undefined
        if(captureOrder)await this.save({...job,captureOrder})
      }
      for(const [projectId,runs] of this.runs){
        let changed=false
        const next=runs.map(run=>{
          const jobs=run.jobs.map(job=>{
            const captureOrder=job.cull && job.captureOrder===undefined?orders.get(job.originalId):undefined
            if(!captureOrder)return job
            changed=true
            return {...job,captureOrder}
          })
          return {...run,jobs}
        })
        if(changed)await this.saveRuns(projectId,next)
      }
    })
  }
  hasFollowingFrames(batch:PhotoJob[]) {
    const first=batch[0]
    if(!first?.cull||clock(first)==='unknown')return false
    const timestamps=batch.map(j=>j.captureOrder?.timestamp).filter((t):t is number=>typeof t==='number')
    const last=timestamps.length?Math.max(...timestamps):null
    return this.pending(first.projectId).some(j=>stream(j)===stream(first)&&!batch.includes(j)&&
      (last===null ? j.retryAt<=Date.now() : typeof j.captureOrder?.timestamp==='number' &&
       j.captureOrder.timestamp>=last && j.captureOrder.timestamp-last<=2.5))
  }

  // Uploads get a short window for adjacent frames. Manual selections are already complete.
  batch(now: number, excludeKeys?: ReadonlySet<string>, retouchBatchSize = RETOUCH_BATCH_DEFAULT, retouchOnly = false, allowUnknownBatch=false) {
    const retouchLimit = isRetouchBatchSize(retouchBatchSize) ? retouchBatchSize : RETOUCH_BATCH_DEFAULT
    const pending=this.pending()
    // Do not hand a later page of the same burst stream to another poller.
    const active=new Set(pending.filter(j=>j.cull && excludeKeys?.has(`${j.projectId}:${j.photoId}:${j.originalId}`)).map(stream))
    const due = pending
      .filter(
        j =>
          j.retryAt <= now && (!retouchOnly || !j.cull) && !active.has(stream(j)) &&
          (!excludeKeys || !excludeKeys.has(`${j.projectId}:${j.photoId}:${j.originalId}`)),
      )
      .sort((a, b) => a.queuedAt - b.queuedAt)
    const groups = new Map<string, PhotoJob[]>()
    for (const j of due) {
      const id = stream(j)
      const group = groups.get(id) ?? []
      group.push(j)
      groups.set(id, group)
    }
    // Alternate ready work so a large manual selection does not block live uploads.
    let fallback: PhotoJob[] = []
    for (const group of groups.values()) {
      // FIFO determines stream fairness and the upload settling window, not
      // the capture sequence of the actual leased frames.
      const first=group[0],lastQueued=group[group.length-1].queuedAt
      const limit=first.cull ? (clock(first)==='unknown'&&!allowUnknownBatch?1:14) : retouchLimit
      if(first.runId || !first.cull || group.length>=limit ||
          now-first.queuedAt>=9000 || now-lastQueued>=3500){
        let ordered=first.cull ? [...group].sort(compareCaptureOrder) : group
        if(first.cull&&(clock(first)==='absolute'||clock(first)==='wall')){
          // An earlier captured frame temporarily backing off for a genuine
          // failure must not be jumped by a later near-time burst page.
          const blocking=pending.filter(j=>stream(j)===stream(first)&&j.retryAt>now)
            .sort(compareCaptureOrder)[0]
          if(blocking)ordered=ordered.filter(j=>compareCaptureOrder(j,blocking)<0)
        }
        const page=ordered.slice(0,limit)
        if(!page.length)continue
        if(Boolean(first.runId)!==this.lastWasManual)return page
        if(!fallback.length)fallback=page
      }
    }
    return fallback
  }

  private retry(job: PhotoJob, now: number, offline?: boolean) {
    const delay = offline ? 15000 : Math.min(60000, 5000 * 2 ** Math.min(job.attempts, 4))
    return { ...job, attempts: job.attempts + (offline ? 0 : 1), retryAt: Math.max(now, Date.now()) + delay }
  }

  private async finishManual(batch: PhotoJob[], result: BatchResult, now: number) {
    const { projectId, runId } = batch[0]
    const runs = this.runs.get(projectId) ?? []
    const current = runs.find(r => r.id === runId)
    if (!current) return
    const next = { ...current, jobs: [] as PhotoJob[] }
    const ids = new Set(batch.map(j => j.photoId))
    for (const job of current.jobs) {
      if (!ids.has(job.photoId) || !batch.some(j=>j.photoId===job.photoId && j.attempts===job.attempts)) next.jobs.push(job)
      else if (result.skipped?.has(job.photoId)) next.skipped++
      else if (!result.done.has(job.photoId)) {
        if (result.terminal || (!result.offline && job.attempts >= 3)) next.failed++
        else next.jobs.push(this.retry(job, now, result.offline))
      }
    }
    // Keep active work and the most recent result for a returning photographer.
    const retained = runs.filter(r => r.id !== runId && (next.jobs.length || r.jobs.length))
    await this.saveRuns(projectId, [...retained, next])
  }

  async claimBatch(excludeKeys?: ReadonlySet<string>, now = Date.now(), retouchBatchSize = RETOUCH_BATCH_DEFAULT, retouchOnly = false, allowUnknownBatch=false): Promise<PhotoJob[]> {
    await this.load()
    const batch = this.batch(now, excludeKeys, retouchBatchSize, retouchOnly, allowUnknownBatch)
    if (batch.length) this.lastWasManual = Boolean(batch[0].runId)
    return batch
  }

  async acknowledgeBatch(batch: PhotoJob[], result: BatchResult, now = Date.now()): Promise<void> {
    if (!batch.length) return
    await this.load()
    await this.commit(async () => {
      if (batch[0].runId) return this.finishManual(batch, result, now)
      for (const job of batch) {
        const active=this.jobs.get(key(job))
        if(!active || active.queuedAt!==job.queuedAt || active.attempts!==job.attempts) continue
        const failed=result.terminal || (!result.offline && job.attempts>=3 && !result.done.has(job.photoId))
        if(failed)await this.write(key(job)+'.failed',active)
        if (failed || result.done.has(job.photoId)) {
          await rm(join(this.directory, key(job) + '.json'), { force: true })
          this.jobs.delete(key(job))
        } else await this.save(this.retry(job, now, result.offline))
      }
    })
  }

  async drain(run: (jobs: PhotoJob[]) => Promise<Set<string> | BatchResult>, now = Date.now()) {
    if (this.running) return
    this.running = true
    try {
      await this.load()
      const batch = this.batch(now)
      if (!batch.length) return
      this.lastWasManual = Boolean(batch[0].runId)
      let result: BatchResult = { done: new Set() }
      try {
        const answer = await run(batch)
        result = answer instanceof Set ? { done: answer } : answer
      } catch (error) {
        console.warn('[photo queue] retrying batch', error instanceof Error ? error.message : 'failed')
      }
      await this.commit(async () => {
        if (batch[0].runId) return this.finishManual(batch, result, now)
        for (const job of batch) {
          if (result.done.has(job.photoId)) {
            await rm(join(this.directory, key(job) + '.json'), { force: true })
            this.jobs.delete(key(job))
          } else await this.save(this.retry(job, now, result.offline))
        }
      })
    } finally {
      this.running = false
    }
  }
}
