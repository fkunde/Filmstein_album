import { join } from 'node:path'
import { PhotoJobQueue, type ManualOptions, type PhotoJob, type PhotoTarget } from './photoJobQueue'
import { extractProjectAiRetouchConfig, nextUploadAction, uploadActions } from './aiRetouchConfig'
import { checkRetouchServiceHealth, cullAndRetouchProjectPhotos, retouchSinglePhoto } from './aiRetouch'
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
const queue = (runtime.photoQueue ??= new PhotoJobQueue(join(process.cwd(), 'storage', 'photo-jobs')))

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
    originalId: string | null
    displayId: string | null
  },
  visualSettings?: unknown,
) {
  if (!input.originalId || !input.displayId) return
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
  return { pending: pending.size, runs: queue.progress(projectId) }
}

// Capture the source versions when the photographer submits the selection. Only
// use database IDs belonging to this project, never file paths supplied by the UI.
export async function enqueueManual(options: ManualOptions, photoIds?: string[]) {
  const targets: (PhotoTarget & { updated: string })[] = []
  const pageSize = photoIds ? 100 : 500
  for (let offset = 0; !photoIds || offset < photoIds.length; offset += pageSize) {
    let query = supabase.from('photos')
      .select('global_photo_id,folder_id,original_file_id,retouched_file_id,updated_at,decision:metadata->ai_cull->>status')
      .eq('project_id', options.projectId)
      .is('metadata->>bin_id', null)
      .is('metadata->pending_upload->>status', null)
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
      if (!row || row.upload_source === 'customer_qr' || meta?.bin_id || meta?.pending_upload ||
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
  if (runtime.photoTimer) return
  const tick = () => void queue.drain(processBatch).catch((error) => console.error('[photo queue]', error))
  runtime.photoTimer = setInterval(tick, 1000)
  runtime.photoTimer.unref()
}
