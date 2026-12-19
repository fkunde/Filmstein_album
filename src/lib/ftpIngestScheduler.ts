import { supabase } from '@/lib/supabase/server'
import { runProjectFtpIngest } from '@/lib/ftpIngest'

const SCHEDULER_TICK_MS = 5_000
const SCHEDULER_IDLE_MAX_MS = 60_000
const projectLastRunAt = new Map<string, number>()
// Instrumentation and the admin route can load separate bundles in one process.
const runtime = globalThis as typeof globalThis & { snapflareFtpStarted?: boolean }
let timer: NodeJS.Timeout | null = null
let syncRoundRunning = false
let consecutiveIdleRounds = 0

async function runFtpIngestSyncForEnabledProjectsOnce(origin: string): Promise<number> {
  const { data: projects, error } = await supabase
    .from('projects')
    .select('id, ftp_ingest')
    .eq('ftp_ingest->>enabled', 'true')

  if (error) {
    console.error('[ftp-ingest:auto] failed to load projects:', error.message)
    return 0
  }

  const enabledProjects = (projects ?? []).filter((project) => (project.ftp_ingest as { enabled?: boolean } | null)?.enabled === true)
  if (enabledProjects.length === 0) {
    return 0
  }
  console.log(`[ftp-ingest:auto] scanning ${enabledProjects.length} enabled project(s)`)

  for (const project of enabledProjects) {
    const ftpIngest = (project.ftp_ingest ?? {}) as { enabled?: boolean; buffer_api_base_url?: string; project_code?: string; last_sync_at?: string | null; auto_sync_interval_seconds?: number }
    const intervalSeconds = Math.max(1, Number(ftpIngest.auto_sync_interval_seconds) || 15)
    const lastRunAt = projectLastRunAt.get(project.id) ?? (ftpIngest.last_sync_at ? new Date(ftpIngest.last_sync_at).getTime() : 0)
    const now = Date.now()
    if (lastRunAt && now - lastRunAt < intervalSeconds * 1000) {
      continue
    }

    try {
      console.log(`[ftp-ingest:auto] running real ingest for project=${project.id}`)
      const summary = await runProjectFtpIngest({
        projectId: project.id,
        ftpIngest,
        uploadBaseUrl: origin,
        supabaseAdmin: supabase,
      })

      const syncedAt = new Date().toISOString()
      await supabase
        .from('projects')
        .update({ ftp_ingest: { ...ftpIngest, last_sync_at: syncedAt, auto_sync_interval_seconds: intervalSeconds } })
        .eq('id', project.id)
        // Do not undo a disable or configuration edit while an import was running.
        .eq('ftp_ingest', JSON.stringify(ftpIngest))
      projectLastRunAt.set(project.id, new Date(syncedAt).getTime())

      console.log(`[ftp-ingest:auto] project=${project.id} interval=${intervalSeconds}s found=${summary.foundJobs} imported=${summary.importedSuccess} failed=${summary.failedCount} confirmFailed=${summary.confirmFailedCount}`)
    } catch (error) {
      console.error(`[ftp-ingest:auto] project=${project.id} failed:`, error instanceof Error ? error.message : String(error))
    }
  }
  return enabledProjects.length
}

function scheduleNextFtpIngestRound(origin: string) {
  const delay = consecutiveIdleRounds === 0
    ? SCHEDULER_TICK_MS
    : Math.min(SCHEDULER_IDLE_MAX_MS, SCHEDULER_TICK_MS * 2 ** Math.min(4, consecutiveIdleRounds))
  timer = setTimeout(() => {
    if (syncRoundRunning) {
      scheduleNextFtpIngestRound(origin)
      return
    }
    syncRoundRunning = true
    void runFtpIngestSyncForEnabledProjectsOnce(origin)
      .then((enabledCount) => {
        consecutiveIdleRounds = enabledCount > 0 ? 0 : Math.min(4, consecutiveIdleRounds + 1)
      })
      .finally(() => {
        syncRoundRunning = false
        scheduleNextFtpIngestRound(origin)
      })
  }, delay)
  timer.unref?.()
}

export function ensureFtpIngestAutoSync(origin: string) {
  if (runtime.snapflareFtpStarted) return
  runtime.snapflareFtpStarted = true

  syncRoundRunning = true
  void runFtpIngestSyncForEnabledProjectsOnce(origin)
    .then((enabledCount) => {
      consecutiveIdleRounds = enabledCount > 0 ? 0 : 1
    })
    .finally(() => {
      syncRoundRunning = false
      scheduleNextFtpIngestRound(origin)
    })

  console.log(`[ftp-ingest:auto] scheduler started, activeTick=${SCHEDULER_TICK_MS}ms, idleMax=${SCHEDULER_IDLE_MAX_MS}ms`)
}

export function getFtpIngestAutoSyncIntervalMs() {
  return SCHEDULER_TICK_MS
}
