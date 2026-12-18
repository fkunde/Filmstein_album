type AssetMap = Record<string, unknown>

export class ProjectAssetMutationError extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

export function asAssetMap(value: unknown): AssetMap {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as AssetMap : {}
}

export function parseSplashPosterDuration(value: unknown) {
  const body = asAssetMap(value)
  if (Object.keys(body).length !== 2 || body.assetType !== 'splash_poster'
    || typeof body.durationSeconds !== 'number' || !Number.isFinite(body.durationSeconds)
    || body.durationSeconds < 1 || body.durationSeconds > 60) {
    throw new ProjectAssetMutationError(400, 'Poster display duration must be between 1 and 60 seconds')
  }
  return body.durationSeconds
}

export function mergeSplashPosterDuration(assets: AssetMap, durationSeconds: number) {
  const poster = asAssetMap(assets.splash_poster)
  if (typeof poster.url !== 'string' || !poster.url.trim()) {
    throw new ProjectAssetMutationError(409, 'Upload a splash poster before setting its display duration')
  }
  if (poster.duration_seconds === durationSeconds) return assets
  return { ...assets, splash_poster: { ...poster, duration_seconds: durationSeconds } }
}

/** Reapply a narrow change on a fresh snapshot after a concurrent JSONB write. */
export async function modifyProjectAssets(
  read: () => Promise<{ project_assets: unknown } | null>,
  compareAndSwap: (previous: unknown, next: AssetMap) => Promise<boolean>,
  change: (previous: AssetMap) => AssetMap,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await read()
    if (!row) throw new ProjectAssetMutationError(404, 'Project not found')
    const previous = asAssetMap(row.project_assets)
    const next = change(previous)
    if (next === previous || await compareAndSwap(row.project_assets, next)) return
  }
  throw new ProjectAssetMutationError(409, 'Project assets changed. Refresh and retry.')
}
