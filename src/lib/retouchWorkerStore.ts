import crypto from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { PhotoJob } from './photoJobQueue'

export type StoredWorkerKeyRecord = {
  hash: string
  prefix: string
  last4: string
  createdAt: string
  createdBy: string | null
}

export type WorkerHeartbeat = {
  lastSeenAt: number
  workerName: string
  engineVersion: string
}

export type ActiveLease = {
  leaseId: string
  jobs: PhotoJob[]
  claimedAt: number
  expiresAt: number
  workerName: string
}

const WORKER_KEY_FILE = 'worker-auth.json'
const HEARTBEAT_TTL_MS = 35_000
const LEASE_TTL_MS = 4 * 60 * 1000

const runtime = globalThis as typeof globalThis & {
  retouchWorkerHeartbeat?: WorkerHeartbeat
  retouchWorkerLeases?: Map<string, ActiveLease>
  retouchWorkerCachedKey?: { loadedAt: number; record: StoredWorkerKeyRecord | null }
}

function getJobsDir(): string {
  return process.env.SNAPFLARE_PHOTO_JOBS_DIR || join(process.cwd(), 'storage', 'photo-jobs')
}

function getKeyFilePath(): string {
  return join(getJobsDir(), WORKER_KEY_FILE)
}

export function hashWorkerKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey.trim(), 'utf8').digest('hex')
}

export function generateRawWorkerKey(): string {
  return `sfwk_${crypto.randomBytes(24).toString('hex')}`
}

export function maskWorkerKey(prefix: string, last4: string): string {
  return `${prefix}••••••••${last4}`
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

export async function readStoredWorkerKey(forceReload = false): Promise<StoredWorkerKeyRecord | null> {
  const cached = runtime.retouchWorkerCachedKey
  if (!forceReload && cached && Date.now() - cached.loadedAt < 3000) {
    return cached.record
  }
  try {
    const raw = await readFile(getKeyFilePath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<StoredWorkerKeyRecord>
    const record =
      typeof parsed.hash === 'string' && parsed.hash.length === 64
        ? {
            hash: parsed.hash,
            prefix: typeof parsed.prefix === 'string' ? parsed.prefix : 'sfwk_',
            last4: typeof parsed.last4 === 'string' ? parsed.last4 : '****',
            createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
            createdBy: typeof parsed.createdBy === 'string' ? parsed.createdBy : null,
          }
        : null
    runtime.retouchWorkerCachedKey = { loadedAt: Date.now(), record }
    return record
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      runtime.retouchWorkerCachedKey = { loadedAt: Date.now(), record: null }
      return null
    }
    throw err
  }
}

export async function rotateWorkerKey(createdBy: string | null): Promise<{
  plainKey: string
  record: StoredWorkerKeyRecord
}> {
  const dir = getJobsDir()
  await mkdir(dir, { recursive: true })
  const plainKey = generateRawWorkerKey()
  const record: StoredWorkerKeyRecord = {
    hash: hashWorkerKey(plainKey),
    prefix: plainKey.slice(0, 7),
    last4: plainKey.slice(-4),
    createdAt: new Date().toISOString(),
    createdBy,
  }
  const filePath = getKeyFilePath()
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`
  await writeFile(tmpPath, JSON.stringify(record, null, 2), { mode: 0o600 })
  await chmod(tmpPath, 0o600).catch(() => {})
  await rename(tmpPath, filePath)
  runtime.retouchWorkerCachedKey = { loadedAt: Date.now(), record }
  runtime.retouchWorkerHeartbeat = undefined
  return { plainKey, record }
}

export async function revokeWorkerKey(): Promise<void> {
  await rm(getKeyFilePath(), { force: true })
  runtime.retouchWorkerCachedKey = { loadedAt: Date.now(), record: null }
  runtime.retouchWorkerHeartbeat = undefined
  getLeasesMap().clear()
}

export async function verifyWorkerKey(rawKey: string | null | undefined): Promise<boolean> {
  const trimmed = typeof rawKey === 'string' ? rawKey.trim() : ''
  if (!trimmed) return false
  const candidateHash = hashWorkerKey(trimmed)

  const envKey = (process.env.SNAPFLARE_WORKER_KEY || '').trim()
  if (envKey && safeEqualHex(candidateHash, hashWorkerKey(envKey))) {
    return true
  }

  const stored = await readStoredWorkerKey()
  if (stored && safeEqualHex(candidateHash, stored.hash)) {
    return true
  }
  return false
}

export async function isPullWorkerConfigured(): Promise<boolean> {
  if ((process.env.SNAPFLARE_WORKER_KEY || '').trim()) return true
  if ((process.env.SNAPFLARE_RETOUCH_MODE || '').trim().toLowerCase() === 'pull') return true
  const stored = await readStoredWorkerKey()
  return Boolean(stored)
}

export function extractWorkerKeyFromRequest(req: Request): string {
  const direct = (req.headers.get('x-snapflare-worker-key') || '').trim()
  if (direct) return direct
  const auth = (req.headers.get('authorization') || '').trim()
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  return ''
}

export function recordWorkerHeartbeat(workerName: string, engineVersion: string, now = Date.now()): void {
  runtime.retouchWorkerHeartbeat = {
    lastSeenAt: now,
    workerName: workerName.trim().slice(0, 80) || 'Mac Worker',
    engineVersion: engineVersion.trim().slice(0, 32) || 'v5.1.2',
  }
}

export function getPullWorkerStatus(now = Date.now()): {
  online: boolean
  workerName?: string
  engineVersion?: string
  lastSeenAt?: string
} {
  const hb = runtime.retouchWorkerHeartbeat
  if (!hb) return { online: false }
  const online = now - hb.lastSeenAt <= HEARTBEAT_TTL_MS
  return {
    online,
    workerName: hb.workerName,
    engineVersion: hb.engineVersion,
    lastSeenAt: new Date(hb.lastSeenAt).toISOString(),
  }
}

function getLeasesMap(): Map<string, ActiveLease> {
  return (runtime.retouchWorkerLeases ??= new Map<string, ActiveLease>())
}

export function pruneExpiredLeases(now = Date.now()): void {
  const map = getLeasesMap()
  for (const [id, lease] of map.entries()) {
    if (lease.expiresAt <= now) map.delete(id)
  }
}

export function getLeasedPhotoKeys(now = Date.now()): Set<string> {
  pruneExpiredLeases(now)
  const keys = new Set<string>()
  for (const lease of getLeasesMap().values()) {
    for (const j of lease.jobs) {
      keys.add(`${j.projectId}:${j.photoId}:${j.originalId}`)
    }
  }
  return keys
}

export function createWorkerLease(jobs: PhotoJob[], workerName: string, now = Date.now()): ActiveLease {
  pruneExpiredLeases(now)
  // Full-resolution batches are rendered serially. Stay within the staged upload URL lifetime.
  const retouchCount = jobs.filter(job => job.retouch).length
  const ttl = Math.max(LEASE_TTL_MS, Math.min(600_000, retouchCount * 40_000))
  const lease: ActiveLease = {
    leaseId: crypto.randomUUID(),
    jobs,
    claimedAt: now,
    expiresAt: now + ttl,
    workerName,
  }
  getLeasesMap().set(lease.leaseId, lease)
  return lease
}

export function getWorkerLease(leaseId: string, now = Date.now()): ActiveLease | null {
  pruneExpiredLeases(now)
  return getLeasesMap().get(leaseId) ?? null
}

export function releaseWorkerLease(leaseId: string): ActiveLease | null {
  const map = getLeasesMap()
  const lease = map.get(leaseId) ?? null
  map.delete(leaseId)
  return lease
}

/** Retain the uncommitted remainder for claim/cancellation exclusion. */
export function completeWorkerLeaseSubset(leaseId: string, ids: ReadonlySet<string>, remaining: number): void {
  if (!remaining) { releaseWorkerLease(leaseId); return }
  const lease=getLeasesMap().get(leaseId)
  if(lease)lease.jobs=lease.jobs.filter(job=>!ids.has(job.photoId))
}
