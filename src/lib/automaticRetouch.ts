import { join } from 'node:path'
import { PhotoJobQueue, type ManualOptions, type PhotoJob, type PhotoTarget } from './photoJobQueue'
import { extractProjectAiRetouchConfig, nextUploadAction, uploadActions } from './aiRetouchConfig'
import {
  checkRetouchServiceHealth,
  createWorkerStagedUpload,
  cullAndRetouchProjectPhotos,
  persistRetouchedPhotoResult,
  persistWorkerCullDecisions,
  resolveOriginalDownloadForWorker,
  retouchSinglePhoto,
  type RetouchServicePayload,
  type WorkerCullDecision,
} from './aiRetouch'
import { getFirstVersionFiles, type PhotoFileRow } from './photoVersions'
import {
  createWorkerLease,
  getLeasedPhotoKeys,
  getPullWorkerStatus,
  getWorkerLease,
  isPullWorkerConfigured,
  recordWorkerHeartbeat,
  releaseWorkerLease,
} from './retouchWorkerStore'
import { supabase } from './supabase/server'

const runtime = globalThis as typeof globalThis & {
  photoQueue?: PhotoJobQueue
  photoTimer?: NodeJS.Timeout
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

export async function photoQueueStatus(projectId: string) {
  const pending = await pendingPhotoIds(projectId)
  return { pending: pending.size, pendingIds: [...pending], runs: queue.progress(projectId) }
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

async function processBatch(jobs: PhotoJob[]) {
  if ((await isPullWorkerConfigured()) && !process.env.SNAPFLARE_RETOUCH_URL) {
    return { done: new Set<string>(), offline: true }
  }
  const { projectId, runId } = jobs[0]
  const manual = runId ? queue.manualOptions(projectId, runId) : undefined
  if (runId && !manual) throw new Error('Missing manual batch settings')
  const config = manual?.config ?? await settings(projectId)
  const enabled = manual ?? uploadActions(config)
  const cull = jobs[0].cull && enabled.cull
  const retouch = jobs[0].retouch && enabled.retouch
  const done = new Set(jobs.map(j => j.photoId))
  const skipped = new Set<string>()
  if (!retouch && !cull) return done
  if (manual && !(await checkRetouchServiceHealth()).online)
    return { done: new Set<string>(), offline: true }

  const { data, error } = await supabase.from('photos')
    .select('global_photo_id, original_file_id, retouched_file_id, upload_source, metadata')
    .eq('project_id', projectId).in('global_photo_id', [...done])
  if (error) throw error
  const toCull: string[] = []
  const toRetouch: string[] = []
  for (const job of jobs) {
    const row = data.find(r => r.global_photo_id === job.photoId)
    if (manual) {
      const meta = row?.metadata
      // The server may have restarted after writing the photo but before the
      // batch checkpoint. Resume a winner's edit without screening it alone.
      if (meta?.ai_retouch?.run_id === runId) continue
      if (!row || row.upload_source === 'customer_qr' || meta?.bin_id || isActivelyUploading(asRec(meta?.pending_upload)?.status) ||
          row.original_file_id !== job.originalId || row.retouched_file_id !== job.displayId) {
        skipped.add(job.photoId)
        continue
      }
      if (cull && meta?.ai_cull?.run_id !== runId) toCull.push(job.photoId)
      else if (!cull || (retouch && String(meta?.ai_cull?.status).startsWith('SELECTED_') &&
        (!meta?.ai_retouch?.engine_version || manual.forceRetouch))) toRetouch.push(job.photoId)
      else continue
    } else {
      const action = nextUploadAction(job, row, enabled)
      if (action === 'cull') toCull.push(job.photoId)
      else if (action === 'retouch') toRetouch.push(job.photoId)
      else continue
    }
    done.delete(job.photoId)
  }
  if (!toCull.length && !toRetouch.length) return { done, skipped }
  if (!manual && !(await checkRetouchServiceHealth()).online) return { done, offline: true }
  const expectedFiles = new Map(jobs.map(job => [job.photoId, job]))
  if (toCull.length) {
    const summary = await cullAndRetouchProjectPhotos({
      projectId, config, photoIds: toCull, autoRetouchWinners: retouch,
      expectedFiles, runId, forceRetouch: manual?.forceRetouch,
    })
    for (const id of toCull) if (!summary.errors.some(e => e.photoId === id)) done.add(id)
  }
  for (const photoId of toRetouch) {
    try {
      await retouchSinglePhoto({ projectId, photoId, config, expectedFile: expectedFiles.get(photoId), runId })
      done.add(photoId)
    } catch (error) {
      console.warn('[photo queue] retrying', photoId, error instanceof Error ? error.message : 'retouch failed')
    }
  }
  return { done, skipped }
}

export function startPhotoQueue() {
  if (process.env.SNAPFLARE_RETOUCH_DISABLED === '1' || runtime.photoTimer) return
  const tick = () => {
    // When Mac pull worker is online or configured without an explicit HTTP worker URL,
    // let the Mac worker pull jobs directly instead of probing localhost:8787.
    if (getPullWorkerStatus().online) return
    void queue.drain(processBatch).catch((error) => console.error('[photo queue]', error))
  }
  runtime.photoTimer = setInterval(tick, 1000)
  runtime.photoTimer.unref()
}

export type ClaimedWorkerBatch = {
  leaseId: string
  projectId: string
  runId: string | null
  sessionId: string
  cull: boolean
  retouch: boolean
  forceRetouch: boolean
  config: ReturnType<typeof extractProjectAiRetouchConfig>
  items: Array<{
    photoId: string
    action: 'cull' | 'retouch'
    downloadUrl: string
    requiresWorkerAuth: boolean
    uploadUrl?: string
    stagedObjectKey?: string
    timestamp: number
    fileName: string
  }>
}

function asRec(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export async function claimWorkerBatch(
  workerName: string,
  engineVersion: string,
): Promise<ClaimedWorkerBatch | null> {
  recordWorkerHeartbeat(workerName, engineVersion)
  if (process.env.SNAPFLARE_RETOUCH_DISABLED === '1') return null

  const batch = await queue.claimBatch(getLeasedPhotoKeys())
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
        'id, photo_id, branch_type, version_no, file_name, original_file_name, object_key, storage_provider, bucket_name, created_at, exif, processing_meta',
      )
      .in('photo_id', photoIds)
      .is('processing_meta->>bin_id', null),
  ])
  if (photoErr || filesErr) throw photoErr || filesErr

  const filesByPhoto = new Map<string, PhotoFileRow[]>()
  for (const row of (fileRows ?? []) as PhotoFileRow[]) {
    const list = filesByPhoto.get(row.photo_id) ?? []
    list.push(row)
    filesByPhoto.set(row.photo_id, list)
  }

  const activeJobs: PhotoJob[] = []
  const items: ClaimedWorkerBatch['items'] = []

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

    const dl = await resolveOriginalDownloadForWorker(
      src,
      projectId,
      job.photoId,
      !retouch,
    )
    const cap = asRec(first?.byBranch.original?.exif)?.captured_at ?? asRec(src.exif)?.captured_at
    const tsStr = typeof cap === 'string' && cap ? cap : String(src.created_at || row?.updated_at || '')
    const ts = !Number.isNaN(Date.parse(tsStr)) ? Date.parse(tsStr) / 1000 : Date.now() / 1000

    done.delete(job.photoId)
    activeJobs.push(job)
    items.push({
      photoId: job.photoId,
      action,
      downloadUrl: dl.url,
      requiresWorkerAuth: dl.requiresWorkerAuth,
      timestamp: ts,
      fileName: String(src.original_file_name || src.file_name || `${job.photoId}.jpg`),
    })
  }

  // Acknowledge any jobs in the batch that were already finished or skipped.
  const finishedOrSkipped = batch.filter((j) => done.has(j.photoId) || skipped.has(j.photoId))
  if (finishedOrSkipped.length) {
    await queue.acknowledgeBatch(finishedOrSkipped, { done, skipped })
  }

  if (!activeJobs.length) return null

  items.sort((a, b) => a.timestamp - b.timestamp || a.photoId.localeCompare(b.photoId))
  const lease = createWorkerLease(activeJobs, workerName)
  if (retouch) {
    await Promise.all(
      items.map(async (item) => {
        const staged = await createWorkerStagedUpload(projectId, item.photoId, lease.leaseId)
        if (staged) {
          item.uploadUrl = staged.uploadUrl
          item.stagedObjectKey = staged.stagedObjectKey
        }
      }),
    )
  }
  return {
    leaseId: lease.leaseId,
    projectId,
    runId: runId ?? null,
    sessionId: `project-${projectId}`,
    cull: items.some((i) => i.action === 'cull'),
    retouch,
    forceRetouch: manual?.forceRetouch === true,
    config,
    items,
  }
}

export async function completeWorkerBatch(params: {
  leaseId: string
  workerName?: string
  engineVersion?: string
  cullDecisions?: WorkerCullDecision[]
  retouchedPhotos?: Array<{
    photoId: string
    payload: RetouchServicePayload
  }>
  failedPhotoIds?: string[]
}): Promise<{
  persistedRetouched: number
  persistedCulled: number
  failed: number
  errors: Array<{ photoId: string; error: string }>
}> {
  if (params.workerName || params.engineVersion) {
    recordWorkerHeartbeat(params.workerName || 'Mac Worker', params.engineVersion || 'v5.1.2')
  }

  const lease = getWorkerLease(params.leaseId)
  if (!lease) throw new Error('Lease expired or not found')
  releaseWorkerLease(params.leaseId)

  const batch = lease.jobs
  const { projectId, runId } = batch[0]
  const manual = runId ? queue.manualOptions(projectId, runId) : undefined
  const config = manual?.config ?? (await settings(projectId))
  const expectedFiles = new Map(batch.map((j) => [j.photoId, j]))
  const done = new Set<string>()
  const errors: Array<{ photoId: string; error: string }> = []
  let persistedCulled = 0
  let persistedRetouched = 0

  const cullDecisions = Array.isArray(params.cullDecisions) ? params.cullDecisions : []
  const retouchedPhotos = Array.isArray(params.retouchedPhotos) ? params.retouchedPhotos : []
  const retouchedMap = new Map(retouchedPhotos.map((r) => [r.photoId, r.payload]))
  const failedSet = new Set(Array.isArray(params.failedPhotoIds) ? params.failedPhotoIds : [])

  const rejected = new Set<string>()
  if (cullDecisions.length) {
    const cullRes = await persistWorkerCullDecisions({
      projectId,
      decisions: cullDecisions,
      runId,
      expectedFiles,
    })
    errors.push(...cullRes.errors)
    for (const dec of cullDecisions) {
      if (!cullRes.savedIds.has(dec.photo_id)) {
        failedSet.add(dec.photo_id)
        continue
      }
      persistedCulled += 1
      const isSelected = dec.status === 'SELECTED_BEST' || dec.status === 'SELECTED_BEST_FALLBACK'
      if (!isSelected) rejected.add(dec.photo_id)
      // Culled photos (or selected photos when retouch is disabled) are complete now.
      if (!isSelected || (!retouchedMap.has(dec.photo_id) && !failedSet.has(dec.photo_id))) {
        done.add(dec.photo_id)
      }
    }
  }

  for (const [photoId, payload] of retouchedMap.entries()) {
    if (!expectedFiles.get(photoId)?.retouch || failedSet.has(photoId) || rejected.has(photoId)) continue
    try {
      await persistRetouchedPhotoResult({
        projectId,
        photoId,
        config,
        payload,
        runId,
        expectedFile: expectedFiles.get(photoId),
      })
      persistedRetouched += 1
      done.add(photoId)
    } catch (err) {
      errors.push({ photoId, error: err instanceof Error ? err.message : 'Persist failed' })
    }
  }

  for (const pid of failedSet) {
    done.delete(pid)
  }

  await queue.acknowledgeBatch(batch, { done })

  return {
    persistedRetouched,
    persistedCulled,
    failed: batch.length - done.size,
    errors,
  }
}
