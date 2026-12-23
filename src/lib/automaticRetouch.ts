import { join } from 'node:path'
import { PhotoJobQueue, RETOUCH_BATCH_DEFAULT, RETOUCH_BATCH_MAX, type ManualOptions, type PhotoJob, type PhotoTarget } from './photoJobQueue'
import { extractProjectAiRetouchConfig, nextUploadAction, uploadActions } from './aiRetouchConfig'
import {aiDB, specification, signSource, publishResults} from './aiWorkerTransport'
import {publishStrategy, webPublishPlan} from './publishStrategy'
import {invalidateProjectReadCaches} from './projectReadCache'
import { getFirstVersionFiles, type PhotoFileRow } from './photoVersions'
import {
  completeWorkerLeaseSubset,
  createWorkerLease,
  getLeasedPhotoKeys,
  recordWorkerHeartbeat,
  releaseWorkerLease,
} from './retouchWorkerStore'
import { supabase } from './supabase/server'

const runtime = globalThis as typeof globalThis & {
  photoQueue?: PhotoJobQueue
  ingesting?: Promise<void>
  photoTimer?: NodeJS.Timeout
  queueControl?: Promise<unknown>
}
// Next dev may retain a queue from before manual processing was introduced.
if (runtime.photoQueue && typeof runtime.photoQueue.addManual !== 'function') {
  clearInterval(runtime.photoTimer)
  runtime.photoTimer = undefined
  runtime.photoQueue = undefined
}
const queue = (runtime.photoQueue ??= new PhotoJobQueue(
  process.env.SNAPFLARE_PHOTO_JOBS_DIR || join(process.cwd(), 'storage', 'photo-jobs'),
))

async function settings(projectId: string) {
  const { data, error } = await supabase
    .from('projects')
    .select('visual_settings')
    .eq('id', projectId)
    .maybeSingle()
  if (error) throw error
  return extractProjectAiRetouchConfig(data?.visual_settings)
}

export async function enqueuePhoto(
  input: Pick<PhotoJob, 'projectId' | 'photoId' | 'folderId'> & {
    publishAfter?: PhotoJob["publishAfter"]
    originalId: string | null
    displayId: string | null
  },
  visualSettings?: unknown,
) {
  if (process.env.SNAPFLARE_RETOUCH_DISABLED === '1' || !input.originalId || !input.displayId) return
  const actions = uploadActions(
    visualSettings === undefined
      ? await settings(input.projectId)
      : extractProjectAiRetouchConfig(visualSettings),
  )
  if (!actions.cull && !actions.retouch) return
  await queue.add({ ...input, originalId: input.originalId, displayId: input.displayId, ...actions })
  startPhotoQueue()
}

export async function pendingPhotoIds(projectId: string) {
  await queue.load()
  return new Set(queue.pending(projectId).map((j) => j.photoId))
}

// Claims and cancellation share a process-wide lock. Upload enqueue remains
// serialized by PhotoJobQueue independently. PG leases protect restarts.
function withQueueControl<T>(fn: () => Promise<T>): Promise<T> {
  const next = (runtime.queueControl ?? Promise.resolve()).then(fn, fn)
  runtime.queueControl = next.then(() => undefined, () => undefined)
  return next
}

async function activePhotoIds(projectId: string) {
  const keys = getLeasedPhotoKeys()
  const active = new Set(queue.pending(projectId).filter(j => keys.has(`${j.projectId}:${j.photoId}:${j.originalId}`)).map(j => j.photoId))
  if (process.env.SNAPFLARE_DATABASE_MODE === 'postgres') {
    const rows = await aiDB(async db => (await db.query('SELECT pid FROM snapflare_ai.active_photos($1)',[projectId])).rows)
    for (const row of rows) active.add(row.pid)
  }
  return active
}

export async function photoQueueStatus(projectId: string, details = false) {
  if(process.env.SNAPFLARE_DATABASE_MODE==='postgres' && process.env.SNAPFLARE_RETOUCH_DISABLED!=='1')await withQueueControl(ingest)
  const pending = await pendingPhotoIds(projectId)
  const active = details && pending.size ? await activePhotoIds(projectId) : new Set<string>()
  const jobs = details ? queue.pending(projectId).sort((a,b)=>a.queuedAt-b.queuedAt).map(j=>({
    photoId:j.photoId, cull:j.cull, retouch:j.retouch, manual:!!j.runId, queuedAt:j.queuedAt, attempts:j.attempts,
    running:active.has(j.photoId)
  })) : undefined
  return { pending: pending.size, pendingIds: [...pending], runs: queue.progress(projectId), jobs }
}

export function cancelPhotoJobs(projectId: string, ids: string[] | null) {
  return withQueueControl(async () => {
    await queue.load()
    if (process.env.SNAPFLARE_DATABASE_MODE === 'postgres' && process.env.SNAPFLARE_RETOUCH_DISABLED !== '1') await ingest()
    const active = await activePhotoIds(projectId)
    return queue.cancelPending(projectId, ids ? new Set(ids) : null, active)
  })
}

export async function totalPendingQueueJobs(): Promise<number> {
  await queue.load()
  return queue.pending().length
}

function isActivelyUploading(status: unknown): boolean {
  return status === 'uploading' || status === 'uploaded' || status === 'processing'
}

// Capture the source versions when the photographer submits the selection. Only
// use database IDs belonging to this project, never file paths supplied by the UI.
export async function enqueueManual(options: ManualOptions, photoIds?: string[]) {
  const targets: (PhotoTarget & { updated: string })[] = []
  const pageSize = photoIds ? 100 : 500
  for (let offset = 0; !photoIds || offset < photoIds.length; offset += pageSize) {
    let query = supabase.from('photos')
      .select('global_photo_id,folder_id,original_file_id,retouched_file_id,updated_at,decision:metadata->ai_cull->>status,pending_status:metadata->pending_upload->>status')
      .eq('project_id', options.projectId)
      .is('metadata->>bin_id', null)
      .not('original_file_id', 'is', null)
      .not('retouched_file_id', 'is', null)
      .or('upload_source.is.null,upload_source.neq.customer_qr')
      .order('global_photo_id')
    if (photoIds) {
      query = query.in('global_photo_id', photoIds.slice(offset, offset + pageSize))
    } else {
      query = query.is(options.cull ? 'metadata->ai_cull->>status' : 'metadata->ai_retouch->>engine_version', null)
        .range(offset, offset + pageSize - 1)
    }
    const { data, error } = await query
    if (error) throw error
    for (const row of data) {
      if (isActivelyUploading(row.pending_status)) continue
      if (!photoIds && row.decision?.startsWith('CULLED_')) continue
      targets.push({
        photoId: row.global_photo_id, folderId: row.folder_id, originalId: row.original_file_id,
        displayId: row.retouched_file_id, updated: row.updated_at ?? '',
      })
    }
    if (!photoIds && data.length < pageSize) break
  }
  // Keep neighbouring frames together even when the selection spans API pages.
  targets.sort((a, b) => a.updated.localeCompare(b.updated))
  const result = await queue.addManual(options, targets.map(({photoId,folderId,originalId,displayId}) =>
    ({photoId,folderId,originalId,displayId})))
  if (result.queued) startPhotoQueue()
  return { ...result, ignored: (photoIds?.length ?? targets.length) - result.queued }
}

// Poll-driven only: never probe an HTTP renderer or read images on the web host.
export function startPhotoQueue() {
  if(process.env.SNAPFLARE_RETOUCH_DISABLED!=='1')void queue.load().catch(()=>console.warn('AI queue unavailable'))
}

function ingest(){
  return runtime.ingesting ??= drainInbox().finally(()=>{runtime.ingesting=undefined})
}

async function drainInbox(){
  const jobs=await aiDB(async db=>(await db.query('SELECT snapflare_ai.incoming() as job')).rows.map(row=>row.job))
  if(!jobs.length)return
  for(const {photoId,projectId,folderId,originalId,displayId,category,settings} of jobs){
    const publishAfter=webPublishPlan(category,publishStrategy(settings))
    await enqueuePhoto({photoId,projectId,folderId,originalId,displayId,publishAfter},settings)
  }
  await aiDB(db=>db.query('SELECT snapflare_ai.delivered($1)',[jobs.map(j=>j.id)]))
}

export type ClaimedWorkerBatch = {
  leaseId: string
  leaseExpiresAt: string
  partialRetouchComplete: boolean
  projectId: string
  runId: string | null
  sessionId: string
  cull: boolean
  retouch: boolean
  moreFrames: boolean
  forceRetouch: boolean
  config: ReturnType<typeof extractProjectAiRetouchConfig>
  items: Array<{
    photoId: string
    action: 'cull' | 'retouch'
    downloadUrl: string
    requiresWorkerAuth: boolean
    edge: string
    sourceSha256?: string
    timestamp: number
    fileName: string
  }>
}

function asRec(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function claimWorkerBatch(workerName: string, engineVersion: string, worker: string, retouchBatchSize = RETOUCH_BATCH_DEFAULT) {
  return withQueueControl(() => claimWorkerBatchLocked(workerName, engineVersion, worker, retouchBatchSize))
}

async function claimWorkerBatchLocked(
  workerName: string,
  engineVersion: string,
  worker: string,
  retouchBatchSize: number,
): Promise<ClaimedWorkerBatch | null> {
  recordWorkerHeartbeat(workerName, engineVersion)
  if (process.env.SNAPFLARE_RETOUCH_DISABLED === '1') return null

  // Durable state survives a web restart and is limited to this worker identity.
  const active = await aiDB(async db => (await db.query('SELECT * FROM snapflare_ai.worker_active($1)',[worker])).rows)
  const remainingSlots=RETOUCH_BATCH_MAX-active.length
  if(active.some(row=>row.cull) || remainingSlots<=0) return null
  const exclude=getLeasedPhotoKeys()
  for(const row of active) exclude.add(`${row.project_id}:${row.pid}:${row.original_id}`)
  await ingest()
  const batch = await queue.claimBatch(exclude, Date.now(), Math.min(retouchBatchSize,remainingSlots),active.length>0)
  if (!batch.length) return null

  const { projectId, runId } = batch[0]
  const manual = runId ? queue.manualOptions(projectId, runId) : undefined
  if (runId && !manual) {
    await queue.acknowledgeBatch(batch, { done: new Set(batch.map((j) => j.photoId)) })
    return null
  }

  const config = manual?.config ?? (await settings(projectId))
  const enabled = manual ?? uploadActions(config)
  const cull = batch[0].cull && enabled.cull
  const retouch = batch[0].retouch && enabled.retouch
  const done = new Set(batch.map((j) => j.photoId))
  const skipped = new Set<string>()
  if (!cull && !retouch) {
    await queue.acknowledgeBatch(batch, { done })
    return null
  }

  const photoIds = batch.map((j) => j.photoId)
  const [{ data: photoRows, error: photoErr }, { data: fileRows, error: filesErr }] = await Promise.all([
    supabase
      .from('photos')
      .select('global_photo_id, original_file_id, retouched_file_id, upload_source, metadata, updated_at')
      .eq('project_id', projectId)
      .in('global_photo_id', photoIds),
    supabase
      .from('photo_files')
      .select(
        'id, photo_id, branch_type, version_no, width, height, checksum_sha256, file_name, original_file_name, object_key, storage_provider, bucket_name, created_at, exif, processing_meta',
      )
      .in('photo_id', photoIds)
      .is('processing_meta->>bin_id', null),
  ])
  if (photoErr || filesErr) throw photoErr || filesErr

  type InputFile=PhotoFileRow & {checksum_sha256?:string|null}
  const filesByPhoto = new Map<string, InputFile[]>()
  for (const row of (fileRows ?? []) as PhotoFileRow[]) {
    const list = filesByPhoto.get(row.photo_id) ?? []
    list.push(row)
    filesByPhoto.set(row.photo_id, list)
  }

  const activeJobs: PhotoJob[] = []
  const items: ClaimedWorkerBatch['items'] = []
  const candidates: Array<{job:PhotoJob;spec:ReturnType<typeof specification>;item:ClaimedWorkerBatch['items'][number]}>=[]
  const failures:PhotoJob[]=[]
  // Signing occurs before durable reservation, so also bound the advertised
  // deadline by the earliest possible source URL expiry.
  let earliestSourceExpiry = Infinity

  for (const job of batch) {
    const row = (photoRows ?? []).find((r) => r.global_photo_id === job.photoId)
    let action: 'cull' | 'retouch' | 'skip' = 'skip'
    if (manual) {
      const meta = asRec(row?.metadata)
      if (asRec(meta?.ai_retouch)?.run_id === runId) continue
      if (
        !row ||
        row.upload_source === 'customer_qr' ||
        meta?.bin_id ||
        isActivelyUploading(asRec(meta?.pending_upload)?.status) ||
        row.original_file_id !== job.originalId ||
        row.retouched_file_id !== job.displayId
      ) {
        skipped.add(job.photoId)
        continue
      }
      if (cull && asRec(meta?.ai_cull)?.run_id !== runId) action = 'cull'
      else if (
        !cull ||
        (retouch &&
          String(asRec(meta?.ai_cull)?.status).startsWith('SELECTED_') &&
          (!asRec(meta?.ai_retouch)?.engine_version || manual.forceRetouch))
      ) {
        action = 'retouch'
      } else {
        continue
      }
    } else {
      action = nextUploadAction(job, row, enabled)
      if (action === 'skip') continue
    }

    const fList = filesByPhoto.get(job.photoId) ?? []
    const first = getFirstVersionFiles(fList)
    const src = retouch ? first?.byBranch.original : first?.byBranch.display ?? first?.byBranch.original
    if (!src) {
      skipped.add(job.photoId)
      continue
    }

    const cap = asRec(first?.byBranch.original?.exif)?.captured_at ?? asRec(src.exif)?.captured_at
    const tsStr = typeof cap === 'string' && cap ? cap : String(src.created_at || row?.updated_at || '')
    const ts = !Number.isNaN(Date.parse(tsStr)) ? Date.parse(tsStr) / 1000 : Date.now() / 1000

    done.delete(job.photoId)
    try {
      const spec=specification(job,action,retouch,engineVersion,config,src,asRec(first?.byBranch.display?.processing_meta)?.preset)
      const signingStartedAt = Date.now()
      const downloadUrl=await signSource(spec,src.branch_type!,600)
      earliestSourceExpiry = Math.min(earliestSourceExpiry, signingStartedAt + 599_000)
      candidates.push({job,spec,item:{photoId:job.photoId,action,downloadUrl,requiresWorkerAuth:false,
        edge:spec.edge,sourceSha256:(src as InputFile).checksum_sha256??undefined,timestamp:ts,fileName:job.photoId+'.jpg'}})
    } catch { failures.push(job) }
  }
  if(failures.length)await queue.acknowledgeBatch(failures,{done:new Set()})
  const moreFrames=cull && queue.hasFollowingFrames(batch)
  let forceFinalizeTail=false
  const lease=createWorkerLease(candidates.map(x=>x.job),workerName)
  let leaseDeadline = Math.min(lease.expiresAt, earliestSourceExpiry)
  const leaseSeconds = Math.floor((lease.expiresAt - lease.claimedAt) / 1000)
  try {
    if(candidates.length)await aiDB(async db=>{
      // Recheck capacity while holding the database's per-worker transaction
      // lock: concurrent/restarted processes cannot over-reserve the same worker.
      const current=(await db.query('SELECT * FROM snapflare_ai.worker_active($1)',[worker])).rows
      const isCull=batch[0].cull
      if(current.some(row=>row.cull) || (isCull && current.length)) return
      const slots=isCull ? 14 : Math.max(0, RETOUCH_BATCH_MAX-current.length)
      for(const {job,spec,item} of candidates.slice(0,slots)){
        const {rows}=await db.query('SELECT snapflare_ai.reserve($1,$2,$3,$4) AS state, statement_timestamp() AS started_at',
          [lease.leaseId,worker,leaseSeconds,{...spec,moreFrames,timestamp:item.timestamp}])
        switch(rows[0].state){
          case 'ok_finalize_tail':
            forceFinalizeTail=true
            // Durable per-source defer budget requests this entire lease to finalize its tail.
            // Falls through: the source has been reserved like an ordinary job.
          case 'ok': {
            // reserve() uses clock_timestamp() + leaseSeconds; its statement
            // start is a conservative lower bound on the actual durable deadline.
            const startedAt = new Date(rows[0].started_at).getTime()
            if (!Number.isFinite(startedAt)) throw new Error('Invalid lease clock')
            leaseDeadline = Math.min(leaseDeadline, startedAt + leaseSeconds * 1000)
            activeJobs.push(job);items.push(item);break
          }
          case 'busy':break
          case 'done':done.add(job.photoId);break
          case 'exhausted':failures.push(job);break
          default:skipped.add(job.photoId)
        }
      }
    })
  } catch(err){releaseWorkerLease(lease.leaseId);throw err}
  lease.jobs=activeJobs
  const exhausted=failures.filter(j=>candidates.some(c=>c.job===j))
  if(exhausted.length)await queue.acknowledgeBatch(exhausted,{done:new Set(),terminal:true})
  // Acknowledge any jobs in the batch that were already finished or skipped.
  const finishedOrSkipped = batch.filter((j) => done.has(j.photoId) || skipped.has(j.photoId))
  if (finishedOrSkipped.length) {
    await queue.acknowledgeBatch(finishedOrSkipped, { done, skipped })
  }

  if (!activeJobs.length) {releaseWorkerLease(lease.leaseId);return null}

  items.sort((a, b) => a.timestamp - b.timestamp || a.photoId.localeCompare(b.photoId))
  return {
    leaseId: lease.leaseId,
    leaseExpiresAt: new Date(leaseDeadline).toISOString(),
    partialRetouchComplete: !batch[0].cull && retouch && items.every(i=>i.action==="retouch"),
    projectId,
    runId: runId ?? null,
    sessionId: `project-${projectId}`,
    cull: items.some((i) => i.action === 'cull'),
    retouch,
    moreFrames:moreFrames&&!forceFinalizeTail,
    forceRetouch: manual?.forceRetouch === true,
    config,
    items,
  }
}

export async function completeWorkerBatch(body:Record<string,unknown>,worker:string){
  const {lease,batch,done,remaining,result}=await publishResults(body,worker)
  await withQueueControl(async()=>{
    if(batch.length)invalidateProjectReadCaches(batch[0].projectId)
    await queue.acknowledgeBatch(batch,{done})
    completeWorkerLeaseSubset(lease,new Set(batch.map(j=>j.photoId)),remaining)
  })
  return result
}
