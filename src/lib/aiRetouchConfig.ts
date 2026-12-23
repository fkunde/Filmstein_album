import { publishStrategy } from './publishStrategy.ts'
import type { ProjectAiRetouchConfig } from '../data/mockData.ts'

export const DEFAULT_AI_RETOUCH_CONFIG: ProjectAiRetouchConfig = {
  enabled: false,
  auto_on_upload: false,
  cull_on_upload: false,
  basic_screen_on_upload: false,
  preset: 'clean_tech_cool',
  intensity: 1.0,
  enable_crop_2a: true,
  enable_screen_moire: true,
  skin_smooth_strength: 0.54,
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function extractProjectAiRetouchConfig(visualSettings: unknown): ProjectAiRetouchConfig {
  const vs = asRecord(visualSettings)
  const raw = asRecord(vs?.ai_retouch) ?? {}
  const strategy = publishStrategy(vs)
  const required = strategy === 'retouch' || strategy === 'keepers'
  const intensity = Number(raw.intensity)
  const skinSmooth = Number(raw.skin_smooth_strength)
  return {
    enabled: required || raw.enabled === true,
    auto_on_upload: required || raw.auto_on_upload === true,
    // Legacy auto_cull_bursts defaulted to true but never enabled automatic hiding.
    cull_on_upload: required ? strategy === 'keepers' : raw.cull_on_upload === true,
    basic_screen_on_upload: raw.basic_screen_on_upload === true,
    preset:
      typeof raw.preset === 'string' && raw.preset.trim()
        ? raw.preset.trim()
        : DEFAULT_AI_RETOUCH_CONFIG.preset,
    intensity: Number.isFinite(intensity)
      ? Math.max(0.6, Math.min(1.5, intensity))
      : DEFAULT_AI_RETOUCH_CONFIG.intensity,
    enable_crop_2a: raw.enable_crop_2a !== false,
    enable_screen_moire: raw.enable_screen_moire !== false,
    skin_smooth_strength: Number.isFinite(skinSmooth)
      ? Math.max(0, Math.min(0.85, skinSmooth))
      : DEFAULT_AI_RETOUCH_CONFIG.skin_smooth_strength,
  }
}

export function uploadActions(config: ProjectAiRetouchConfig) {
  return { retouch: config.enabled && config.auto_on_upload, cull: config.cull_on_upload }
}

export function eligibleNewUpload(upload: {
  source: string | null
  created: boolean
  placeholder?: boolean
  version: number
  category: string | null
}) {
  return (
    (upload.source === 'admin' || upload.source === 'ftp') &&
    (upload.created || upload.placeholder === true) &&
    upload.version === 1 &&
    upload.category !== 'overwrite-original' &&
    upload.category !== 'retouch'
  )
}

// A waiting job belongs to one upload. A newer manual version always takes precedence.
export function nextUploadAction(
  job: { originalId: string; displayId: string; cull: boolean; retouch: boolean },
  row:
    | {
        original_file_id: string | null
        retouched_file_id: string | null
        upload_source: string | null
        metadata: unknown
      }
    | undefined,
  enabled: ReturnType<typeof uploadActions>,
) {
  if (
    !row ||
    row.upload_source === 'customer_qr' ||
    row.original_file_id !== job.originalId ||
    row.retouched_file_id !== job.displayId
  )
    return 'skip'
  const meta = asRecord(row.metadata)
  if (meta?.bin_id || asRecord(meta?.ai_retouch)?.engine_version) return 'skip'
  const status = asRecord(meta?.ai_cull)?.status
  if (status && status !== 'SELECTED_BEST' && status !== 'SELECTED_BEST_FALLBACK') return 'skip'
  if (!status && job.cull && enabled.cull) return 'cull'
  if (job.retouch && enabled.retouch) return 'retouch'
  return 'skip'
}

export function buildRetouchServiceHeaders(
  secret?: string | null,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) }
  const trimmed = typeof secret === 'string' ? secret.trim() : ''
  if (trimmed) {
    headers['X-Snapflare-Retouch-Secret'] = trimmed
  }
  return headers
}

/**
 * Resolve candidate disk paths for `storage_provider === 'local'` originals,
 * remapping old release paths (e.g. `/opt/.../releases/<old>/storage/originals/...`)
 * to the active `cwd/storage/originals` and `shared/storage/originals` directories.
 */
export function getCandidateLocalPaths(
  objectKey: string,
  cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '',
): string[] {
  const trimmed = objectKey.trim()
  if (!trimmed) return []
  const candidates = new Set<string>([trimmed])
  const marker = '/storage/originals/'
  const idx = trimmed.indexOf(marker)
  if (idx >= 0) {
    const tail = trimmed.slice(idx + marker.length).replace(/^\/+/, '')
    if (tail && !tail.includes('..')) {
      const cleanCwd = cwd.replace(/\/+$/, '')
      if (cleanCwd) {
        candidates.add(`${cleanCwd}/storage/originals/${tail}`)
      }
      const releasesIdx = trimmed.indexOf('/releases/')
      if (releasesIdx > 0) {
        const root = trimmed.slice(0, releasesIdx).replace(/\/+$/, '')
        candidates.add(`${root}/shared/storage/originals/${tail}`)
        candidates.add(`${root}/storage/originals/${tail}`)
      }
    }
  }
  return Array.from(candidates)
}
