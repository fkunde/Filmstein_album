import { requireSuperAdminApiAuth } from '@/lib/auth/session'
import { totalPendingQueueJobs } from '@/lib/automaticRetouch'
import {
  getPullWorkerStatus,
  maskWorkerKey,
  readStoredWorkerKey,
  revokeWorkerKey,
  rotateWorkerKey,
} from '@/lib/retouchWorkerStore'

export async function GET() {
  const auth = await requireSuperAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    const [stored, pendingJobs] = await Promise.all([
      readStoredWorkerKey(),
      totalPendingQueueJobs(),
    ])
    const worker = getPullWorkerStatus()
    const hasEnvKey = Boolean((process.env.SNAPFLARE_WORKER_KEY || '').trim())
    return Response.json(
      {
        success: true,
        hasKey: Boolean(stored) || hasEnvKey,
        hasStoredKey: Boolean(stored),
        hasEnvKey,
        keyPreview: stored ? maskWorkerKey(stored.prefix, stored.last4) : hasEnvKey ? 'ENV_KEY' : null,
        createdAt: stored?.createdAt ?? null,
        createdBy: stored?.createdBy ?? null,
        worker,
        pendingJobs,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return Response.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load worker key status' },
      { status: 500 },
    )
  }
}

export async function POST() {
  const auth = await requireSuperAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    const createdBy = auth.username || auth.displayName || auth.id
    const { plainKey, record } = await rotateWorkerKey(createdBy)
    return Response.json(
      {
        success: true,
        key: plainKey,
        keyPreview: maskWorkerKey(record.prefix, record.last4),
        createdAt: record.createdAt,
        createdBy: record.createdBy,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return Response.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to generate worker key' },
      { status: 500 },
    )
  }
}

export async function DELETE() {
  const auth = await requireSuperAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    await revokeWorkerKey()
    return Response.json({ success: true }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    return Response.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to revoke worker key' },
      { status: 500 },
    )
  }
}
