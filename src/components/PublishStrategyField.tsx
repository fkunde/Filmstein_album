"use client"

import {useTranslator} from "@/i18n/client"
import {strategies, strategyHints, strategyLabels, type PublishStrategy} from "@/lib/publishStrategy"

export default function PublishStrategyField({value, onChange, disabled}: {
  value: PublishStrategy
  onChange: (value: PublishStrategy) => void
  disabled?: boolean
}) {
  const tr = useTranslator()
  return <label className="block min-w-0 space-y-1.5 text-xs text-gallery-stone">
    <span className="block font-medium">{tr("Publishing for new uploads")}</span>
    <select value={value} disabled={disabled} onChange={event => onChange(event.target.value as PublishStrategy)}
      className="h-10 w-full min-w-0 cursor-pointer rounded-sm border border-gallery-line bg-gallery-surface px-2 text-[13px] font-medium text-gallery-ink disabled:opacity-60">
      {strategies.map(key => <option key={key} value={key}>{tr(strategyLabels[key])}</option>)}
    </select>
    <span className="block leading-5" aria-live="polite">{tr(strategyHints[value])}</span>
  </label>
}
