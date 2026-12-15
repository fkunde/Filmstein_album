import { join } from 'node:path'
import { PhotoJobQueue, type PhotoJob } from './photoJobQueue'
import { extractProjectAiRetouchConfig, nextUploadAction, uploadActions } from './aiRetouchConfig'
import { checkRetouchServiceHealth, cullAndRetouchProjectPhotos, retouchSinglePhoto } from './aiRetouch'
import { supabase } from './supabase/server'

const runtime = globalThis as typeof globalThis & {
  photoQueue?: PhotoJobQueue
  photoTimer?: NodeJS.Timeout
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

async function processBatch(jobs: PhotoJob[]) {
  const { projectId } = jobs[0]
  const config = await settings(projectId)
  const enabled = uploadActions(config)
  // Never apply a newly enabled action retroactively to a waiting job.
  const cull = jobs[0].cull && enabled.cull
  const retouch = jobs[0].retouch && enabled.retouch
  const done = new Set(jobs.map((j) => j.photoId))
  if (!retouch && !cull) return done

  const { data, error } = await supabase
    .from('photos')
    .select('global_photo_id, original_file_id, retouched_file_id, upload_source, metadata')
    .eq('project_id', projectId)
    .in('global_photo_id', [...done])
  if (error) throw error
  const toCull: string[] = []
  const toRetouch: string[] = []
  for (const job of jobs) {
    const row = data.find((r) => r.global_photo_id === job.photoId)
    const action = nextUploadAction(job, row, enabled)
    if (action === 'cull') toCull.push(job.photoId)
    else if (action === 'retouch') toRetouch.push(job.photoId)
    else continue
    done.delete(job.photoId)
  }
  if ((!toCull.length && !toRetouch.length) || !(await checkRetouchServiceHealth()).online) return done
  const expectedFiles = new Map(jobs.map((job) => [job.photoId, job]))
  if (toCull.length) {
    const summary = await cullAndRetouchProjectPhotos({
      projectId,
      config,
      photoIds: toCull,
      autoRetouchWinners: retouch,
      expectedFiles,
    })
    for (const id of toCull) if (!summary.errors.some((e) => e.photoId === id)) done.add(id)
  }
  for (const photoId of toRetouch) {
    try {
      await retouchSinglePhoto({ projectId, photoId, config, expectedFile: expectedFiles.get(photoId) })
      done.add(photoId)
    } catch (error) {
      console.warn(
        '[photo queue] retrying',
        photoId,
        error instanceof Error ? error.message : 'retouch failed',
      )
    }
  }
  return done
}

export function startPhotoQueue() {
  if (runtime.photoTimer) return
  const tick = () => void queue.drain(processBatch).catch((error) => console.error('[photo queue]', error))
  runtime.photoTimer = setInterval(tick, 1000)
  runtime.photoTimer.unref()
}
