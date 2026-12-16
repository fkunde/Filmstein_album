import type { Photo } from '../data/mockData.ts'

export type AiCullFilter = 'all' | 'best' | 'blink' | 'duplicate' | 'blur'

export type AiCullBadgeKind = 'burst_pick' | 'burst_fallback' | 'blink' | 'duplicate' | 'blur'

export type AiCullBadge = {
  kind: AiCullBadgeKind
  labelKey: string
  burstSize?: number
  tone: 'emerald' | 'teal' | 'rose' | 'amber' | 'orange'
}

export function parseBurstSizeFromReason(reason?: string | null): number | undefined {
  if (!reason) return undefined
  const match = /^best_of_(\d+)/i.exec(reason.trim())
  if (!match) return undefined
  const n = Number(match[1])
  return Number.isFinite(n) && n >= 2 ? n : undefined
}

/**
 * Classifies a photo's `aiCull` metadata into a single clear badge.
 * Single normal frames (`reason === 'single_clean_shot'`) intentionally return `null`
 * so non-burst photos are not misleadingly marked as burst recommendations.
 */
export function getAiCullBadge(aiCull?: Photo['aiCull'] | null): AiCullBadge | null {
  if (!aiCull?.status) return null
  const status = aiCull.status
  const reason = (aiCull.reason || '').trim()

  if (status === 'CULLED_BLINK') {
    return { kind: 'blink', labelKey: 'Blink', tone: 'rose' }
  }
  if (status === 'CULLED_DUPLICATE') {
    return { kind: 'duplicate', labelKey: 'Duplicate', tone: 'amber' }
  }
  if (status === 'CULLED_BLUR') {
    return { kind: 'blur', labelKey: 'Blurry', tone: 'orange' }
  }
  if (status === 'SELECTED_BEST_FALLBACK') {
    return { kind: 'burst_fallback', labelKey: 'Group pick (fallback)', tone: 'teal' }
  }
  if (status === 'SELECTED_BEST') {
    if (reason === 'single_clean_shot') return null
    const burstSize = parseBurstSizeFromReason(reason)
    return { kind: 'burst_pick', labelKey: 'Group pick', burstSize, tone: 'emerald' }
  }
  return null
}

export function matchesAiCullFilter(
  photo: Pick<Photo, 'aiCull'>,
  filter: AiCullFilter,
): boolean {
  if (filter === 'all') return true
  const badge = getAiCullBadge(photo.aiCull)
  if (!badge) return false
  if (filter === 'best') return badge.kind === 'burst_pick' || badge.kind === 'burst_fallback'
  if (filter === 'blink') return badge.kind === 'blink'
  if (filter === 'duplicate') return badge.kind === 'duplicate'
  if (filter === 'blur') return badge.kind === 'blur'
  return true
}

export function countAiCullFilters(photos: ReadonlyArray<Pick<Photo, 'aiCull'>>): Record<AiCullFilter, number> {
  const counts: Record<AiCullFilter, number> = {
    all: photos.length,
    best: 0,
    blink: 0,
    duplicate: 0,
    blur: 0,
  }
  for (const photo of photos) {
    const badge = getAiCullBadge(photo.aiCull)
    if (!badge) continue
    if (badge.kind === 'burst_pick' || badge.kind === 'burst_fallback') counts.best += 1
    else if (badge.kind === 'blink') counts.blink += 1
    else if (badge.kind === 'duplicate') counts.duplicate += 1
    else if (badge.kind === 'blur') counts.blur += 1
  }
  return counts
}

export function getAiCullBadgeClass(tone: AiCullBadge['tone']): string {
  switch (tone) {
    case 'rose':
      return 'bg-rose-600/90 text-white'
    case 'amber':
      return 'bg-amber-600/90 text-white'
    case 'orange':
      return 'bg-orange-600/90 text-white'
    case 'teal':
      return 'bg-teal-600/90 text-white'
    case 'emerald':
    default:
      return 'bg-emerald-600/90 text-white'
  }
}
