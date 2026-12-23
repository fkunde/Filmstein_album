"use client"

import {useTranslator} from "@/i18n/client"
import {hasLargeImage} from "@/lib/displayPolicy"
import type {Photo, PhotoSize} from "@/data/mockData"

export function sizeLabel(size?: PhotoSize, bytes = true) {
  if (!size) return ""
  const edge = Math.max(size.width || 0, size.height || 0)
  return [edge ? edge + " px" : "", bytes && size.bytes
    ? (size.bytes >= 1048576 ? (size.bytes / 1048576).toFixed(1) + " MB" : Math.ceil(size.bytes / 1024) + " KB")
    : ""].filter(Boolean).join(" · ")
}

type Variant = "current" | "retouched-original" | "original" | "client-display" | "client-original"
export default function PhotoDownloads({photo, client, download}: {
  photo: Photo; client: boolean; download: (variant: Variant) => Promise<void>
}) {
  const tr = useTranslator()
  const sizes = photo.sizes
  const full = photo.hasLargeImage ?? hasLargeImage(sizes)
  const edited = photo.retouchedOriginalUrl && photo.retouchedOriginalUrl !== photo.originalUrl
  const option = (variant: Variant, label: string, size?: PhotoSize) => {
    const details = sizeLabel(size, !client)
    return <button type="button" className="block min-h-10 w-full cursor-pointer rounded-sm px-2.5 py-2 text-left text-[13px] leading-5 hover:bg-gallery-paper-deep"
      onClick={event => {event.stopPropagation(); void download(variant)}}>
      {tr(label)}
      {details && <span className="block text-xs tabular-nums text-gallery-stone">{details}</span>}
    </button>
  }
  return <>
    {option(client ? "client-display" : "current", "Download HD", sizes?.display)}
    {client ? (full && option("client-original", "Download large image", sizes?.full))
      : <>
        {full && edited && option("retouched-original", "Download large edit", sizes?.full)}
        {option("original", "Download camera original", sizes?.source)}
      </>}
  </>
}
