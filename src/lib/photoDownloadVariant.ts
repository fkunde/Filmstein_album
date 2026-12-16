export type DownloadVariant = 'original' | 'retouched-original' | 'current' | 'client-original'

export type DownloadFileCandidate = {
  id: string
  photo_id?: string | null
  branch_type?: string | null
  version_no?: number | null
  file_name?: string | null
  original_file_name?: string | null
  object_key?: string | null
  storage_provider?: string | null
  bucket_name?: string | null
  mime_type?: string | null
  file_size_bytes?: number | null
  created_at?: string | null
}

export type StrictDownloadResolution<T extends DownloadFileCandidate = DownloadFileCandidate> = {
  file: T
  versionNo: number
  branch: string
}

function normalizeVersionNo(row: DownloadFileCandidate): number {
  const n = Number(row.version_no)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1
}

function pickNewestByCreatedAt<T extends DownloadFileCandidate>(rows: T[]): T | null {
  if (!rows.length) return null
  return [...rows].sort((a, b) => {
    const ta = a.created_at ? Date.parse(a.created_at) : 0
    const tb = b.created_at ? Date.parse(b.created_at) : 0
    return tb - ta
  })[0]
}

/**
 * Strictly selects the requested file variant without silently falling back to
 * another version or branch (e.g. never returns v2 AI display when v1 original
 * was requested, and never returns v1 original when retouched-original was requested).
 */
export function selectStrictDownloadFile<T extends DownloadFileCandidate>(
  rows: T[],
  variant: DownloadVariant,
): StrictDownloadResolution<T> | null {
  if (!rows.length) return null

  const byVersion = new Map<number, T[]>()
  for (const row of rows) {
    const v = normalizeVersionNo(row)
    const list = byVersion.get(v) ?? []
    list.push(row)
    byVersion.set(v, list)
  }

  const versions = Array.from(byVersion.keys()).sort((a, b) => a - b)
  const firstVersionNo = versions[0]
  const latestVersionNo = versions[versions.length - 1]
  const firstRows = byVersion.get(firstVersionNo) ?? []
  const latestRows = byVersion.get(latestVersionNo) ?? []

  const firstOriginal = pickNewestByCreatedAt(
    firstRows.filter((r) => r.branch_type === 'original' || r.branch_type === 'raw'),
  )
  const latestOriginal = pickNewestByCreatedAt(
    latestRows.filter((r) => r.branch_type === 'original' || r.branch_type === 'raw'),
  )
  const latestDisplay = pickNewestByCreatedAt(
    latestRows.filter((r) => r.branch_type === 'display'),
  )

  if (variant === 'original') {
    if (!firstOriginal) return null
    return { file: firstOriginal, versionNo: firstVersionNo, branch: firstOriginal.branch_type || 'original' }
  }

  if (variant === 'current') {
    if (!latestDisplay) return null
    return { file: latestDisplay, versionNo: latestVersionNo, branch: 'display' }
  }

  if (variant === 'retouched-original') {
    if (latestVersionNo <= firstVersionNo || !latestOriginal) return null
    return { file: latestOriginal, versionNo: latestVersionNo, branch: latestOriginal.branch_type || 'original' }
  }

  // client-original
  const clientOrig = latestOriginal ?? firstOriginal
  if (!clientOrig) return null
  return {
    file: clientOrig,
    versionNo: normalizeVersionNo(clientOrig),
    branch: clientOrig.branch_type || 'original',
  }
}
