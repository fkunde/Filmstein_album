"use client";

import { useTranslator } from "@/i18n/client";
import Link from "next/link";
import { Camera, MoreHorizontal, Eye, Star, Share2, LockKeyhole, Pause } from "lucide-react";
import type { Project } from "@/data/mockData";
import { Button } from "@/components/ui/button";
import { useState } from "react";

function formatStorage(bytes?: number) {
  const value = typeof bytes === 'number' ? bytes : 0
  if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(0)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`
  return value > 0 ? `${value} B` : '—'
}

function formatCreatedAt(project: Project) {
  const raw = project.created_at || project.date
  if (!raw) return '—'
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return project.date || '—'
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

function getStorageBadge(project: Project) {
  const mode = project.storage_state?.location_mode === 'node_local' ? 'node_local' : 'r2'
  if (mode === 'node_local') {
    return {
      label: project.storage_state?.holder_node_name || project.storage_state?.holder_node_key || 'Node local',
      className: 'bg-amber-50 text-amber-700 border border-amber-200',
    }
  }
  return {
    label: 'R2',
    className: 'bg-sky-50 text-sky-700 border border-sky-200',
  }
}

export default function ProjectListRow({
  grid, recent, project, favorite, onFavorite, onShare,
  isSuperAdmin = false,
  onOpenMigration,
}: {
  favorite: boolean
  onFavorite: (id:string)=>void
  onShare: (project:Project)=>void
  recent: boolean
  grid?: boolean
  project: Project
  isSuperAdmin?: boolean
  onOpenMigration?: (project: Project) => void
}) {
  const tr = useTranslator();
  const published = project.publishedCount ?? 0
  const access = project.visual_settings?.share_access
  const ftpEnabled = Boolean(project.ftp_ingest?.enabled)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [dangerConfirmOpen, setDangerConfirmOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const storageBadge = getStorageBadge(project)

  const handleDelete = async () => {
    setDeleting(true)
    try {
      const res = await fetch(`/api/projects/${project.id}`, { method: 'DELETE' })
      const body = await res.json().catch(() => null)
      if (!res.ok || body?.success !== true) {
        alert(body?.error || 'Delete failed')
        return
      }
      window.location.reload()
    } finally {
      setDeleting(false)
      setDangerConfirmOpen(false)
      setConfirmOpen(false)
    }
  }

  return (
    <>
      <article className={`group relative min-w-0 ${grid ? "" : "flex items-center gap-4 py-3"}`}>
        <button onClick={()=>onFavorite(project.id)} aria-pressed={favorite} aria-label={tr(favorite?"Remove from favorites":"Add to favorites")+" · "+project.name}
          className={`absolute z-10 rounded-full bg-black/50 p-2 text-white hover:bg-black/70 aria-pressed:text-amber-300 ${grid?"right-2 top-2":"left-1 top-4"}`}>
          <Star size={16} fill={favorite?"currentColor":"none"}/>
        </button>
        <Link href={`/projects/${project.id}`} aria-label={project.name} className={`block shrink-0 overflow-hidden bg-muted ${grid ? "aspect-[3/2] rounded-lg" : "h-16 w-20 rounded-md"}`}>
          {project.cover_url ? <img src={project.cover_url} alt="" className="size-full object-cover object-center" /> : <Camera className="size-full p-[22%] text-muted-foreground/30" />}
        </Link>
        <div className={`min-w-0 flex-1 ${grid ? "pt-2" : ""}`}>
          <div className="flex items-center justify-between gap-2">
            <Link href={`/projects/${project.id}`} className="truncate text-sm font-semibold hover:text-primary" title={project.name}>{project.name}</Link>
            <details className="relative shrink-0" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open=false}}>
              <summary aria-label={tr("More actions")} className="cursor-pointer list-none rounded-md p-1 hover:bg-muted"><MoreHorizontal size={18}/></summary>
              <div className="absolute right-0 z-30 grid w-44 gap-1 rounded-lg border bg-card p-2 text-sm shadow-lg">
                <button className="flex items-center gap-2 rounded p-2 hover:bg-muted" onClick={e=>{e.currentTarget.closest("details")?.removeAttribute("open");onShare(project)}}><Share2 size={15}/>{tr("Share")}</button>
                <Link className="flex items-center gap-2 rounded p-2 hover:bg-muted" href={`/projects/${project.id}/preview`}><Eye size={15}/>{tr("Preview")}</Link>
                <div className="border-t px-2 pt-2 text-xs text-muted-foreground">{tr("Published")} {published} / {project.photoCount}</div>
                <div className="px-2 py-1 text-xs text-muted-foreground">{storageBadge.label} · {formatStorage(project.storage_used_bytes)} · FTP {tr(ftpEnabled?"On":"Off")}</div>
                {isSuperAdmin && <button className="rounded p-2 text-left hover:bg-muted" onClick={()=>onOpenMigration?.(project)}>{tr("Migration")}</button>}
                {project.permissions?.canDelete !== false && <button className="rounded p-2 text-left text-destructive hover:bg-muted" onClick={()=>setConfirmOpen(true)}>{tr("Delete")}</button>}
              </div>
            </details>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
            <span>{project.photoCount} {tr("photos")}</span>
            <time>{recent && project.lastEdited ? new Date(project.lastEdited).toLocaleDateString(document.documentElement.lang) : formatCreatedAt(project)}</time>
            {access?.paused ? <span className="inline-flex items-center gap-1 text-amber-700"><Pause size={13}/>{tr("Access paused")}</span> : access?.enabled && <span title={tr("Password required")}><LockKeyhole size={13} aria-label={tr("Password required")}/></span>}
          </div>
        </div>
      </article>

      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl">
            <h3 className="text-base font-semibold text-foreground">{tr("Delete project?")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{tr("This project and all associated data will be removed. Continue to second confirmation.")}</p>
            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => setConfirmOpen(false)} disabled={deleting}>{tr("Cancel")}</Button>
              <Button type="button" variant="destructive" className="w-full sm:w-auto" onClick={() => { setConfirmOpen(false); setDangerConfirmOpen(true) }} disabled={deleting}>{tr("Continue")}</Button>
            </div>
          </div>
        </div>
      )}

      {dangerConfirmOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-2xl">
            <h3 className="text-base font-semibold text-foreground">{tr("Confirm permanent deletion")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{tr("This will delete the project, related photos, photo_files, project assets, storage objects, and associated database records.")}</p>
            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => setDangerConfirmOpen(false)} disabled={deleting}>{tr("Cancel")}</Button>
              <Button type="button" variant="destructive" className="w-full sm:w-auto" onClick={() => void handleDelete()} disabled={deleting}>{deleting ? tr("Deleting…") : tr("Delete project")}</Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
