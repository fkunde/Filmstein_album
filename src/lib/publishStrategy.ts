export const strategies = ['manual', 'immediate', 'retouch', 'keepers'] as const
export type PublishStrategy = (typeof strategies)[number]

export const strategyLabels = {
  manual: 'Publish manually',
  immediate: 'Publish on upload',
  retouch: 'Publish after AI retouching',
  keepers: 'Publish after AI culling and retouching',
}
export const strategyHints = {
  manual: 'Only your team sees new photos until you publish.',
  immediate: 'New photos are visible before AI processing finishes.',
  retouch: 'New photos stay private until AI retouching succeeds.',
  keepers: 'Only AI picks are retouched and published. Others stay private.',
}

export function publishStrategy(settings: unknown): PublishStrategy {
  const s = settings as Record<string, unknown> | null
  if (s?.live_state === 'paused' || s?.auto_publish !== true) return 'manual'
  if (s.publish_strategy === undefined || s.publish_strategy === null) return 'immediate'
  return strategies.find(value => value === s.publish_strategy) ?? 'manual'
}

export function publishAfterAI(requested: PublishStrategy | undefined, current: unknown, status: unknown, qcPassed: boolean) {
  if (!qcPassed || !requested || requested !== publishStrategy(current)) return false
  if (requested === 'keepers') return status === 'SELECTED_BEST' || status === 'SELECTED_BEST_FALLBACK'
  return requested === 'retouch' && !String(status).startsWith('CULLED_')
}

// A browser batch can opt out. A change to the project policy while uploading
// must never turn a delayed request into an immediate publication.
export function webPublishPlan(category: string | null, current: PublishStrategy): PublishStrategy {
  if (category === 'publish-keepers' && current === 'keepers') return 'keepers'
  if (category === 'publish-retouch' && current === 'retouch') return 'retouch'
  if (category === 'publish-immediate' && current === 'immediate') return 'immediate'
  if (category === 'publish-new' && (current === 'manual' || current === 'immediate')) return 'immediate'
  return 'manual'
}
