"use client";

import { useTranslator } from "@/i18n/client";
import Link from "next/link";
import {
  ArrowRightLeft,
  Camera,
  Eye,
  LockKeyhole,
  MoreHorizontal,
  Pause,
  Share2,
  Star,
  Trash2,
} from "lucide-react";
import type { Project } from "@/data/mockData";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/ToastProvider";
import { useState } from "react";

function formatStorage(bytes?: number) {
  const value = typeof bytes === "number" ? bytes : 0;
  if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(0)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`;
  return value > 0 ? `${value} B` : "0 MB";
}

function formatCreatedAt(project: Project) {
  const raw = project.created_at || project.date;
  if (!raw) return "—";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return project.date || "—";
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function getStorageLabel(project: Project) {
  const mode = project.storage_state?.location_mode === "node_local" ? "node_local" : "r2";
  if (mode === "node_local") {
    return (
      project.storage_state?.holder_node_name ||
      project.storage_state?.holder_node_key ||
      "Node local"
    );
  }
  return "R2";
}

export default function ProjectListRow({
  grid,
  recent,
  project,
  favorite,
  onFavorite,
  onShare,
  onDeleted,
  isSuperAdmin = false,
  onOpenMigration,
}: {
  favorite: boolean;
  onFavorite: (id: string) => void;
  onShare: (project: Project) => void;
  onDeleted?: (id: string) => void;
  recent: boolean;
  grid?: boolean;
  project: Project;
  isSuperAdmin?: boolean;
  onOpenMigration?: (project: Project) => void;
}) {
  const tr = useTranslator();
  const { toast } = useToast();
  const published = project.publishedCount ?? 0;
  const access = project.visual_settings?.share_access;
  const ftpEnabled = Boolean(project.ftp_ingest?.enabled);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [dangerConfirmOpen, setDangerConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const storageLabel = getStorageLabel(project);

  const isPaused = Boolean(access?.paused);
  const isLive = !isPaused && published > 0;
  const statusLabel = isPaused ? tr("Access paused") : isLive ? tr("Published") : tr("Draft");
  const statusBadgeClass = isPaused
    ? "bg-amber-600/90 text-white"
    : isLive
      ? "bg-tech-blue text-gallery-surface"
      : "bg-gallery-surface/95 text-gallery-stone ring-1 ring-black/[0.06]";

  const displayDate =
    recent && project.lastEdited
      ? new Intl.DateTimeFormat(
          typeof document !== "undefined" ? document.documentElement.lang || undefined : undefined,
          { month: "short", day: "numeric" },
        ).format(new Date(project.lastEdited))
      : formatCreatedAt(project);

  const handleDelete = async () => {
    setDeleting(true);
    try {
      const res = await fetch(`/api/projects/${project.id}`, { method: "DELETE" });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.success !== true) {
        toast({
          variant: "error",
          title: body?.error || tr("Could not delete project. Please try again."),
        });
        return;
      }
      toast({ variant: "success", title: tr("Project deleted") });
      if (onDeleted) {
        onDeleted(project.id);
      } else {
        window.location.reload();
      }
    } catch {
      toast({
        variant: "error",
        title: tr("Could not delete project. Please try again."),
      });
    } finally {
      setDeleting(false);
      setDangerConfirmOpen(false);
      setConfirmOpen(false);
    }
  };

  const renderMoreMenu = () => (
    <details
      className="relative z-10 shrink-0"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          e.currentTarget.open = false;
        }
      }}
    >
      <summary
        aria-label={`${tr("More actions")} · ${project.name}`}
        className="grid size-8 cursor-pointer list-none place-items-center rounded-sm text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink focus-visible:outline-2 focus-visible:outline-tech-blue [&::-webkit-details-marker]:hidden"
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </summary>
      <div className="sf-dialog-in absolute right-0 top-full z-30 mt-1 grid w-56 gap-0.5 rounded-md border border-gallery-line bg-gallery-surface p-1.5 text-sm text-gallery-ink shadow-float">
        <button
          type="button"
          className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left transition-colors hover:bg-gallery-paper-deep"
          onClick={(e) => {
            e.currentTarget.closest("details")?.removeAttribute("open");
            onShare(project);
          }}
        >
          <Share2 size={15} className="shrink-0 text-gallery-stone" aria-hidden="true" />
          <span>{tr("Share")}</span>
        </button>
        <Link
          className="flex min-h-9 items-center gap-2.5 rounded-sm px-2.5 py-2 transition-colors hover:bg-gallery-paper-deep"
          href={`/projects/${project.id}/preview`}
        >
          <Eye size={15} className="shrink-0 text-gallery-stone" aria-hidden="true" />
          <span>{tr("Preview")}</span>
        </Link>
        <div className="my-1 border-t border-gallery-line" />
        <div className="px-2.5 py-1.5 text-xs leading-5 text-gallery-stone tabular-nums">
          <p>
            {tr("Published")} {published.toLocaleString()} / {project.photoCount.toLocaleString()}
          </p>
          <p>
            {storageLabel} · {formatStorage(project.storage_used_bytes)} · FTP{" "}
            {tr(ftpEnabled ? "On" : "Off")}
          </p>
        </div>
        {(isSuperAdmin || project.permissions?.canDelete !== false) ? (
          <div className="my-1 border-t border-gallery-line" />
        ) : null}
        {isSuperAdmin ? (
          <button
            type="button"
            className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left transition-colors hover:bg-gallery-paper-deep"
            onClick={(e) => {
              e.currentTarget.closest("details")?.removeAttribute("open");
              onOpenMigration?.(project);
            }}
          >
            <ArrowRightLeft size={15} className="shrink-0 text-gallery-stone" aria-hidden="true" />
            <span>{tr("Migration")}</span>
          </button>
        ) : null}
        {project.permissions?.canDelete !== false ? (
          <button
            type="button"
            className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-destructive transition-colors hover:bg-destructive/10"
            onClick={(e) => {
              e.currentTarget.closest("details")?.removeAttribute("open");
              setConfirmOpen(true);
            }}
          >
            <Trash2 size={15} className="shrink-0" aria-hidden="true" />
            <span>{tr("Delete")}</span>
          </button>
        ) : null}
      </div>
    </details>
  );

  const renderDialogs = () => (
    <>
      <ConfirmDialog
        open={confirmOpen}
        destructive
        busy={deleting}
        title={tr("Delete project?")}
        description={`${project.name} · ${tr(
          "This project and all associated data will be removed. Continue to second confirmation.",
        )}`}
        confirmLabel={tr("Continue")}
        cancelLabel={tr("Cancel")}
        onConfirm={() => {
          setConfirmOpen(false);
          setDangerConfirmOpen(true);
        }}
        onCancel={() => setConfirmOpen(false)}
      />
      <ConfirmDialog
        open={dangerConfirmOpen}
        destructive
        busy={deleting}
        title={tr("Confirm permanent deletion")}
        description={`${project.name} (${project.photoCount} ${tr("photos")}) — ${tr(
          "This will delete the project, related photos, photo_files, project assets, storage objects, and associated database records.",
        )}`}
        confirmLabel={deleting ? tr("Deleting…") : tr("Delete project")}
        cancelLabel={tr("Cancel")}
        onConfirm={handleDelete}
        onCancel={() => setDangerConfirmOpen(false)}
      />
    </>
  );

  if (!grid) {
    return (
      <>
        <li className="group relative grid grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-3.5 border-b border-gallery-line py-3 transition-colors hover:bg-gallery-paper-deep/70 sm:grid-cols-[64px_minmax(0,1.6fr)_120px_minmax(0,1fr)_auto] sm:px-2">
          <div className="relative overflow-hidden rounded-sm bg-gallery-paper-deep ring-1 ring-black/[0.08]">
            {project.cover_url ? (
              <img
                src={project.cover_url}
                alt=""
                loading="lazy"
                className="aspect-square w-full object-cover object-center"
              />
            ) : (
              <div className="grid aspect-square w-full place-items-center text-gallery-stone/35">
                <Camera size={20} strokeWidth={1.5} aria-hidden="true" />
              </div>
            )}
          </div>

          <div className="min-w-0">
            <h3 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-gallery-ink">
              <Link
                href={`/projects/${project.id}`}
                className="rounded-sm after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-tech-blue"
              >
                {project.name}
              </Link>
            </h3>
            <p className="mt-0.5 truncate text-[13px] text-gallery-stone">
              {[project.clientName, project.type ? tr(project.type) : null]
                .filter(Boolean)
                .join(" · ") || `${published} / ${project.photoCount} ${tr("Published")}`}
              <span className="sm:hidden">
                {" "}
                · {project.photoCount} {tr("photos")}
              </span>
            </p>
          </div>

          <div className="hidden sm:flex sm:items-center sm:gap-1.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-xs font-medium ${statusBadgeClass}`}
            >
              {isLive ? (
                <span className="size-1.5 rounded-full bg-gallery-surface" aria-hidden="true" />
              ) : isPaused ? (
                <Pause size={11} aria-hidden="true" />
              ) : null}
              {statusLabel}
            </span>
            {access?.enabled && !isPaused ? (
              <LockKeyhole
                size={13}
                className="text-gallery-stone"
                aria-label={tr("Password required")}
              />
            ) : null}
          </div>

          <p className="hidden truncate text-[13px] text-gallery-stone tabular-nums sm:block">
            {project.photoCount.toLocaleString()} {tr("photos")} · {displayDate}
          </p>

          <div className="relative z-10 flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => onFavorite(project.id)}
              aria-pressed={favorite}
              aria-label={`${tr(favorite ? "Remove from favorites" : "Add to favorites")} · ${project.name}`}
              className={`grid size-8 cursor-pointer place-items-center rounded-sm transition-colors focus-visible:outline-2 focus-visible:outline-tech-blue ${
                favorite
                  ? "text-tech-blue"
                  : "text-gallery-stone hover:bg-gallery-paper-deep hover:text-gallery-ink"
              }`}
            >
              <Star size={16} strokeWidth={1.7} fill={favorite ? "currentColor" : "none"} aria-hidden="true" />
            </button>
            {renderMoreMenu()}
          </div>
        </li>
        {renderDialogs()}
      </>
    );
  }

  return (
    <>
      <article className="group relative min-w-0">
        <div className="relative overflow-hidden rounded-md bg-gallery-paper-deep ring-1 ring-black/[0.08] transition-shadow duration-200 group-hover:shadow-float">
          {project.cover_url ? (
            <img
              src={project.cover_url}
              alt=""
              loading="lazy"
              className="aspect-square w-full object-cover object-center transition-transform duration-300 ease-studio-out group-hover:scale-[1.03]"
            />
          ) : (
            <div className="grid aspect-square w-full place-items-center bg-gallery-paper-deep text-gallery-stone/30">
              <Camera size={32} strokeWidth={1.3} aria-hidden="true" />
            </div>
          )}

          {/* Top-left live/draft/paused badge */}
          <div className="pointer-events-none absolute top-2.5 left-2.5 flex items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-xs font-medium backdrop-blur-md ${statusBadgeClass}`}
            >
              {isLive ? (
                <span className="size-1.5 rounded-full bg-gallery-surface" aria-hidden="true" />
              ) : isPaused ? (
                <Pause size={11} aria-hidden="true" />
              ) : null}
              {statusLabel}
            </span>
            {access?.enabled && !isPaused ? (
              <span
                title={tr("Password required")}
                className="grid size-6 place-items-center rounded-sm bg-gallery-night/55 text-gallery-surface backdrop-blur-md"
              >
                <LockKeyhole size={12} aria-label={tr("Password required")} />
              </span>
            ) : null}
          </div>

          {/* Top-right favorite star */}
          <button
            type="button"
            onClick={() => onFavorite(project.id)}
            aria-pressed={favorite}
            aria-label={`${tr(favorite ? "Remove from favorites" : "Add to favorites")} · ${project.name}`}
            className={`absolute top-2.5 right-2.5 z-10 grid size-8 cursor-pointer place-items-center rounded-sm backdrop-blur-md transition-[background-color,color,transform] duration-150 active:scale-[0.95] focus-visible:outline-2 focus-visible:outline-tech-blue ${
              favorite
                ? "bg-gallery-surface text-tech-blue shadow-xs"
                : "bg-gallery-night/45 text-gallery-surface hover:bg-gallery-night/70"
            }`}
          >
            <Star size={15} strokeWidth={1.7} fill={favorite ? "currentColor" : "none"} aria-hidden="true" />
          </button>
        </div>

        <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
          <h3 className="truncate text-sm font-semibold tracking-[-0.01em] text-gallery-ink">
            <Link
              href={`/projects/${project.id}`}
              title={project.name}
              className="rounded-sm after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tech-blue"
            >
              {project.name}
            </Link>
          </h3>
          {renderMoreMenu()}
        </div>

        <div className="mt-0.5 space-y-0.5 text-xs text-gallery-stone">
          <p className="truncate">
            {[project.clientName, project.type ? tr(project.type) : null]
              .filter(Boolean)
              .join(" · ") || `${published} / ${project.photoCount} ${tr("Published")}`}
          </p>
          <p className="truncate tabular-nums text-gallery-stone/85">
            {project.photoCount.toLocaleString()} {tr("photos")} · {displayDate}
          </p>
        </div>
      </article>
      {renderDialogs()}
    </>
  );
}
