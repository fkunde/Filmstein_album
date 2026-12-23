"use client";

import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { ListFilter, Check, ChevronDown, Copy, ChevronRight, KeyRound, Laptop, Loader2, RotateCcw, Sparkles, Trash2, X } from "lucide-react";
import { useTranslator } from "@/i18n/client";
import { useToast } from "@/components/ui/ToastProvider";
import { AI_SCOPED_REFRESH_LIMIT, idsLeavingAiQueue } from "@/lib/aiProgressRefresh";
import { DEFAULT_AI_RETOUCH_CONFIG, uploadActions } from "@/lib/aiRetouchConfig";
import type { Photo, ProjectAiRetouchConfig } from "@/data/mockData";

type Stats = { total: number; retouched: number; pending: number };
type RunProgress = {
  id: string;
  total: number;
  remaining: number;
  skipped: number;
  failed: number;
  cancelled?: number;
  cull: boolean;
  retouch: boolean;
};
type Mode = "screen" | "edit";
type Scope = "selected" | "visible" | "group" | "project";
type Tab = "settings" | "hidden" | "mac" | "queue";
type QueueJob = { photoId:string; cull:boolean; retouch:boolean; manual:boolean; queuedAt:number; attempts:number; running:boolean };
type WorkerKeyInfo = {
  hasKey: boolean;
  hasStoredKey: boolean;
  hasEnvKey: boolean;
  keyPreview: string | null;
  createdAt: string | null;
  createdBy: string | null;
  pendingJobs: number;
  worker: {
    online: boolean;
    workerName?: string;
    engineVersion?: string;
    lastSeenAt?: string;
  };
};
const strengths = [
  { label: "Natural", intensity: 0.75, skin: 0.4 },
  { label: "Standard", intensity: 1, skin: 0.54 },
  { label: "Strong", intensity: 1.35, skin: 0.6 },
];

function Toggle({
  title,
  hint,
  checked,
  disabled = false,
  onChange,
}: {
  title: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-5 py-2.5">
      <span>
        <span className="block font-medium">{title}</span>
        {hint && <span className="mt-1 block text-xs leading-5 text-muted-foreground">{hint}</span>}
      </span>
      <input
        className="sf-switch"
        type="checkbox"
        role="switch"
        aria-label={title}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

export default function AiRetouchPanel({
  projectId,
  photos,
  selectedIds = [],
  visibleIds, groupIds, groupName, strategy, onPending,
  onRefresh,
  openTriggerRef,
  canManageWorkerKey = false,
  onOnlineChange,
}: {
  projectId: string;
  photos: Photo[];
  selectedIds?: string[];
  visibleIds: string[];
  groupIds?: string[];
  groupName: string;
  strategy: import("@/lib/publishStrategy").PublishStrategy;
  onPending: (ids: string[]) => void;
  onRefresh: (ids?: string[], signal?: AbortSignal) => Promise<void> | void;
  openTriggerRef?: React.MutableRefObject<((mode?: Mode) => void) | null>;
  canManageWorkerKey?: boolean;
  onOnlineChange?: (online: boolean) => void;
}) {
  const tr = useTranslator();
  const { toast } = useToast();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("settings");
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [online, setOnline] = useState(false);
  const [basicAvailable,setBasicAvailable]=useState(true);
  const [workerLabel, setWorkerLabel] = useState("");
  const [workerKeyInfo, setWorkerKeyInfo] = useState<WorkerKeyInfo | null>(null);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [copiedField, setCopiedField] = useState<string>("");
  const pendingCount = useRef(0);
  const previousPending = useRef<string[]>([]);
  const pendingRefresh = useRef(new Map<string, number>());
  const [stats, setStats] = useState<Stats | null>(null);
  const [jobs, setJobs] = useState<QueueJob[]>([]);
  const [jobLimit, setJobLimit] = useState(50);
  const [runs, setRuns] = useState<RunProgress[]>([]);
  const [config, setConfig] = useState(DEFAULT_AI_RETOUCH_CONFIG);
  const [mode, setMode] = useState<Mode>("edit");
  const [onlyNew, setOnlyNew] = useState(false);
  const [scope, setScope] = useState<Scope>("selected");
  const [queuedIds, setQueuedIds] = useState<string[]>([]);
  const [pending, setPending] = useState(0);
  const [eta, setEta] = useState<number | null>(null);
  const baseline = useRef<{id: string; time: number; left: number} | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const endpoint = `/api/projects/${encodeURIComponent(projectId)}/ai-retouch`;
  const photosById = new Map(photos.map(p=>[p.id,p]));
  const culled = photos.filter((p) => p.aiCull?.status?.startsWith("CULLED_"));
  const { retouch, cull } = uploadActions(config);
  const screening = mode === "screen";
  const required = strategy === "keepers" || strategy === "retouch";
  const title = screening ? "Photo screening" : "AI Retouch";
  const reserved = new Set(queuedIds);
  const eligible = photos.filter(p => !reserved.has(p.id) && !p.isPlaceholder && !p.processingState && p.uploadSource !== "customer_qr");
  const selected = new Set(selectedIds);
  const visible = new Set(visibleIds);
  const group = new Set(groupIds);
  const options = [
    {key: "selected", label: tr("Selected photos"), items: eligible.filter(p => selected.has(p.id))},
    {key: "visible", label: tr("Current results"), items: eligible.filter(p => visible.has(p.id))},
    ...(groupIds ? [{key: "group", label: groupName, items: eligible.filter(p => group.has(p.id))}] : []),
    {key: "project", label: tr("Entire project"), items: eligible},
  ];
  const scoped = options.find(item => item.key === scope)?.items ?? [];
  const targets = onlyNew ? scoped.filter(p => screening ? !p.aiCull : !p.aiRetouch && !p.aiCull?.status.startsWith("CULLED_")) : scoped;
  const edits = scoped.filter(p => p.aiRetouch);
  const activeRun = runs.find(run => run.remaining > 0);
  const failures = runs.reduce((n, run) => n + run.failed, 0);
  const intensity = config.intensity < 0.9 ? 0.75 : config.intensity >= 1.2 ? 1.35 : 1;

  const read = useCallback(
    async (signal: AbortSignal, progressOnly = false) => {
      const params = new URLSearchParams();
      if(progressOnly) params.set("progress","1");
      if(open && tab === "queue") params.set("queue","1");
      const res = await fetch(endpoint + "?" + params, { cache: "no-store", signal });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(tr("Unable to load settings."));
      if (signal?.aborted) return;
      setOnline(data.serviceHealth?.online === true);
      setBasicAvailable(data.basicAvailable !== false);
      onOnlineChange?.(data.serviceHealth?.online === true);
      if(Array.isArray(data.jobs)) setJobs(data.jobs);
      setPaused(data.serviceHealth?.disabled === true);
      setWorkerLabel(
        data.serviceHealth?.online === true && data.serviceHealth?.workerName
          ? `${data.serviceHealth.workerName}${data.serviceHealth.engineVersion ? ` · ${data.serviceHealth.engineVersion}` : ""}`
          : "",
      );
      setRuns(data.runs ?? []);
      setPending(data.stats.pending);
      setQueuedIds(data.pendingIds ?? []);
      onPending(data.pendingIds ?? []);
      const run = (data.runs as RunProgress[] | undefined)?.find(item => item.remaining);
      const start = baseline.current;
      if (!run || run.id !== start?.id || !data.serviceHealth?.online) {
        baseline.current = run ? {id: run.id, time: Date.now(), left: run.remaining} : null;
        setEta(null);
      } else if (start.left > run.remaining) {
        setEta(Math.max(1, Math.ceil((Date.now() - start.time) * run.remaining / (start.left - run.remaining) / 60000)));
      }
      if (progressOnly) {
        setStats(prev => prev ? { ...prev, pending: data.stats.pending } : prev);
      } else {
        setStats(data.stats);
        setConfig(data.config);
      }
      return { pending: Number(data.stats.pending), pendingIds: Array.isArray(data.pendingIds) ? data.pendingIds.filter((x: unknown): x is string => typeof x === "string") as string[] : [], online: data.serviceHealth?.online === true, paused: data.serviceHealth?.disabled === true };
    },
    [endpoint, tr, onPending, onOnlineChange, open, tab],
  );

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let fetching = false;
    async function sync(progressOnly = false) {
      if (fetching || document.hidden) return;
      fetching = true;
      try {
        const latest = await read(controller.signal, progressOnly);
        if (!latest) return;
        if (controller.signal.aborted) return;
        const prior = previousPending.current;
        for (const id of latest.pendingIds) pendingRefresh.current.delete(id);
        for (const id of idsLeavingAiQueue(prior, latest.pendingIds)) {
          if (!pendingRefresh.current.has(id)) pendingRefresh.current.set(id, 0);
        }
        previousPending.current = latest.pendingIds;
        const reachedZero = latest.pending < pendingCount.current && !latest.pending;
        pendingCount.current = latest.pending;
        if (!document.hidden) {
          const batch = [...pendingRefresh.current.keys()].slice(0, AI_SCOPED_REFRESH_LIMIT);
          if (batch.length) {
            // One scoped request per visible polling cycle; no whole-album
            // reload for each result, and retry a failed metadata fetch twice.
            try {
              await onRefresh(batch, controller.signal);
              for (const id of batch) pendingRefresh.current.delete(id);
            } catch {
              if (controller.signal.aborted) return;
              for (const id of batch) {
                const attempts = (pendingRefresh.current.get(id) ?? 0) + 1;
                if (attempts >= 3) pendingRefresh.current.delete(id);
                else pendingRefresh.current.set(id, attempts);
              }
            }
          } else if (reachedZero && !prior.length) {
            // Preserve the single final fallback for a run that began and
            // ended before its pending IDs were ever visible in a poll.
            await onRefresh(undefined, controller.signal);
          }
          if (reachedZero && open && progressOnly) await read(controller.signal);
        }
        if (controller.signal.aborted) return;
        const active = latest.pending > 0 && latest.online;
        timer = setTimeout(() => void sync(true), active || pendingRefresh.current.size ? 5000 : 15000);
      } catch {
        if (!controller.signal.aborted) {
          setOnline(false);
          onOnlineChange?.(false);
          if (open) setError(tr("Unable to load settings."));
          if (open) setStats(null);
          if (open && tab === "queue") setJobs([]);
          timer = setTimeout(() => void sync(!open), 15000);
        }
      } finally {
        fetching = false;
      }
    }
    void sync(!open);
    const refresh = () => { if (!document.hidden) { clearTimeout(timer); void sync(!open); } };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("snapflare-ai-queued", refresh);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("snapflare-ai-queued", refresh);
      clearTimeout(timer);
    };
  }, [open, busy, read, onRefresh, tr, onOnlineChange]);

  async function submit(action: string, extra: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(
          data.code === "AI_WORKER_OFFLINE" ? tr("Mac engine offline") : res.status === 409
            ? tr("Some photos are already queued.")
            : action === "save_config"
              ? tr("Settings could not be saved.")
              : tr("Processing failed. Please try again."),
        );
      }
      if (action === "cancel_pending" || action === "clear_pending") {
        setNotice(tr("Cancelled {count} tasks").replace("{count}", String(data.cancelled ?? 0)) +
          (data.running ? " · " + tr("Running tasks kept") : ""));
        return;
      }
      if (action === "save_config" || action === "save_basic_screening") {
        setConfig(data.config);
        setNotice(tr("Saved"));
        return;
      }
      if (typeof data.queued === "number") {
        pendingCount.current += data.queued;
        if (data.queued) setNotice(tr("Queued") + " " + data.queued);
        if (!data.queued) setNotice(tr("No new photos to queue."));
        else if (data.ignored) setNotice(tr("Skipped {count} photos").replace("{count}", String(data.ignored)));
        return;
      }
      if (action === "restore_culled") setNotice(tr("Published again"));
      else setNotice(tr("Photos retouched") + " " + data.processed);
      await onRefresh();
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : action === "save_config"
            ? tr("Settings could not be saved.")
            : tr("Processing failed. Please try again."),
      );
    } finally {
      setBusy(false);
    }
  }
  async function restore(ids: string[]) {
    if (busy || !window.confirm(tr("Move AI edits for {count} photos to the recycle bin? These photos will be unpublished.").replace("{count}", String(ids.length)))) return;
    setBusy(true);
    setError("");
    let restored = 0;
    try {
      for (let i = 0; i < ids.length; i += 20) {
        const res = await fetch(endpoint, {method: "POST", headers: {"Content-Type": "application/json"},
          body: JSON.stringify({action: "revert_photos", photoIds: ids.slice(i, i + 20)})});
        if (!res.ok) break;
        const data = await res.json();
        restored += data.revertedCount || 0;
        setNotice(tr("Restored") + " " + restored + " / " + ids.length);
      }
    } catch {
      setError(tr("Processing failed. Please try again."));
    } finally {
      if (restored < ids.length) setError(tr("Failed") + " " + (ids.length - restored));
      setBusy(false);
      await onRefresh();
    }
  }

  function save(patch: Partial<ProjectAiRetouchConfig>) {
    void submit("save_config", { config: patch });
  }

  const loadWorkerKey = useCallback(async () => {
    if (!canManageWorkerKey) return;
    try {
      const res = await fetch("/api/admin/retouch-worker-key", { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data.success) {
        setWorkerKeyInfo(data as WorkerKeyInfo);
      }
    } catch {
      // Ignore transient read error in key tab
    }
  }, [canManageWorkerKey]);

  useEffect(() => {
    if (open && tab === "mac" && canManageWorkerKey) {
      void loadWorkerKey();
    }
  }, [open, tab, loadWorkerKey, canManageWorkerKey]);

  async function generateWorkerKey() {
    if (!canManageWorkerKey) return;
    setKeyBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/retouch-worker-key", { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || tr("Failed to generate key."));
      setFreshKey(String(data.key || ""));
      setNotice(tr("New Mac worker key generated."));
      await loadWorkerKey();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("Failed to generate key."));
    } finally {
      setKeyBusy(false);
    }
  }

  async function revokeKey() {
    if (!canManageWorkerKey) return;
    setKeyBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/retouch-worker-key", { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || tr("Failed to revoke key."));
      setFreshKey(null);
      setNotice(tr("Mac worker key revoked."));
      await loadWorkerKey();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("Failed to revoke key."));
    } finally {
      setKeyBusy(false);
    }
  }

  const openModal = useCallback((tool: Mode = "edit", initialTab: Tab = "settings") => {
    setOpen(true);
    setTab(initialTab);
    setJobLimit(50);
    setFreshKey(null);
    setStats(null);
    setMode(tool);
    setOnlyNew(!selectedIds.length);
    setScope(selectedIds.length ? "selected" : "visible");
    setError("");
    setNotice("");
    dialog.current?.showModal();
  }, [selectedIds.length]);

  useEffect(() => {
    if (!openTriggerRef) return;
    openTriggerRef.current = openModal;
    return () => {
      openTriggerRef.current = null;
    };
  }, [openModal, openTriggerRef]);

  async function copyText(field: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      toast({ variant: "success", title: tr("Copied to clipboard") });
      setTimeout(() => setCopiedField((prev) => (prev === field ? "" : prev)), 2000);
    } catch {
      toast({ variant: "error", title: tr("Could not copy to clipboard") });
    }
  }

  const serverOrigin = typeof window !== "undefined" ? window.location.origin : "https://snapflare.filmstein.com";
  const terminalCmd = freshKey
    ? `PYTHONPATH=ai-lab ai-lab/private/bench/bin/python -m retouch_service.worker --server ${serverOrigin} --key ${freshKey}`
    : `PYTHONPATH=ai-lab ai-lab/private/bench/bin/python -m retouch_service.worker --server ${serverOrigin}`;

  return (
    <>
      {(["screen", "edit"] as const).filter(tool=>tool==="screen" || (online && !paused)).map(tool => {
        const Icon = tool === "screen" ? ListFilter : Sparkles;
        return <button key={tool} type="button" aria-haspopup="dialog" onClick={() => openModal(tool)}
          className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-sm border border-gallery-line bg-gallery-surface px-3 text-left text-[13px] font-medium text-gallery-ink hover:border-gallery-ink/20">
          <Icon size={16} className="shrink-0 text-tech-blue" aria-hidden="true" />
          <span className="flex-1">{tr(tool === "screen" ? "Photo screening" : "AI Retouch")}</span>
          {selectedIds.length > 0 && <span className="text-xs tabular-nums text-tech-blue">{selectedIds.length}</span>}
          <ChevronRight size={15} className="text-gallery-stone" aria-hidden="true" />
        </button>
      })}
      {!online && <button type="button" className="flex min-h-10 items-center gap-2 rounded-sm border border-gallery-line bg-gallery-surface px-3 text-left text-xs" onClick={()=>openModal("edit","queue")}>
        <Laptop size={16}/><span className="flex-1">{tr("Mac engine offline")} · {tr("AI queue")}</span><ChevronRight size={15}/>
      </button>}
      {online && <button type="button" className="flex min-h-9 items-center gap-2 rounded-sm border border-gallery-line px-3 text-left text-xs" onClick={()=>openModal("edit","queue")}>
        <ListFilter size={15}/><span className="flex-1">{tr("AI queue")}</span><ChevronRight size={15}/>
      </button>}
      {(pending > 0 || failures > 0) && (
        <button type="button" className="space-y-1 rounded-sm bg-gallery-paper-deep p-2 text-left text-xs leading-5 text-gallery-stone"
          onClick={() => openModal(activeRun?.cull ? "screen" : "edit", "queue")}>
          {pending > 0 && <span className="block" role="status">{tr(paused ? "Paused" : !online ? "Offline · queued" : "Processing")} · {pending} {tr("remaining")}</span>}
          {activeRun && <span className="block tabular-nums">
            {tr(activeRun.cull ? "AI culling" : "AI Retouch")} {activeRun.total - activeRun.remaining} / {activeRun.total}
            <progress className="block h-1 w-full accent-tech-blue" max={activeRun.total} value={activeRun.total-activeRun.remaining}/>
            {online && eta && tr("About {count} min left").replace("{count}", String(eta))}
          </span>}
          {failures > 0 && <span className="block text-destructive">{tr("Failed")} {failures}</span>}
        </button>
      )}
      {typeof document !== "undefined" && createPortal(
      <dialog
        ref={dialog}
        onClose={() => setOpen(false)}
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current?.close();
        }}
        aria-label={tr(title)}
        className="sf-dialog-in m-auto max-h-[92dvh] w-[min(94vw,540px)] overflow-y-auto rounded-lg border border-gallery-line bg-gallery-surface p-0 text-sm text-gallery-ink shadow-float backdrop:bg-gallery-night/45 backdrop:backdrop-blur-[2px]"
      >
        <header className="sticky top-0 z-10 bg-gallery-surface px-5 pt-5 sm:px-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg font-semibold tracking-[-0.02em] text-gallery-ink">{tr(title)}</h2>
              {online && (
                <span className="inline-flex items-center gap-1.5 rounded-sm bg-status-online/15 px-2 py-0.5 text-xs font-medium text-emerald-800">
                  <span className="size-1.5 rounded-full bg-status-online" aria-hidden="true" />
                  <span className="max-w-40 truncate" title={workerLabel}>{tr("Online")}</span>
                </span>
              )}
            </div>
            <button
              type="button"
              className="sf-icon"
              aria-label={tr("Close")}
              onClick={() => dialog.current?.close()}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          {<nav className="mt-3 flex gap-6 border-b border-gallery-line" role="tablist">
            {(
              [
                ["settings", tr("Settings")],
                ["queue", tr("AI queue")],
                ...(screening ? [["hidden", tr("Hidden") + " " + culled.length]] : []),
                ...(canManageWorkerKey ? [["mac", tr("Mac Worker")]] : []),
              ] as Array<[Tab, string]>
            ).map(([key, label]) => (
              <button
                type="button"
                role="tab"
                key={key}
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={`-mb-px cursor-pointer border-b-2 py-2.5 text-sm font-medium transition-colors ${
                  tab === key
                    ? "border-tech-blue text-gallery-ink"
                    : "border-transparent text-gallery-stone hover:text-gallery-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </nav>}
        </header>
        <div className="px-5 pb-5 sm:px-6">
          <div role="alert" className="text-destructive empty:hidden pt-3 text-xs">
            {error}
          </div>
          {!stats && !error && <Loader2 className="mx-auto my-6 size-5 animate-spin" />}
          {stats && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-4 text-xs tabular-nums text-muted-foreground">
                <span>
                  {tr("Photos")} {stats.total}　{screening ? tr("Hidden") + " " + culled.length : tr("Photos retouched") + " " + stats.retouched}
                  {stats.pending > 0 && "　" + tr("Queued") + " " + stats.pending}
                </span>
                <span role="status">{busy ? tr("Working…") : notice}</span>
              </div>
              {runs.map(run => {
                const processed = run.total - run.remaining;
                const label = run.cull ? (run.retouch ? "Cull, then retouch" : "Cull only") : "Retouch only";
                return (
                  <section key={run.id} className="mt-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{tr(label)}</span>
                      <span role="status" className="tabular-nums text-muted-foreground">
                        {run.remaining ? (online ? tr("Working…") : tr("Queued")) : tr("Batch finished")}
                        {" "}{processed} / {run.total}
                      </span>
                    </div>
                    {run.remaining > 0 && (
                      <progress className="block h-1.5 w-full accent-primary" aria-label={tr(label)}
                        value={processed} max={run.total} />
                    )}
                    {(run.skipped > 0 || run.failed > 0 || (run.cancelled ?? 0) > 0) && (
                      <p className="flex gap-3 text-muted-foreground">
                        {run.skipped > 0 && <span>{tr("Skipped {count} photos").replace("{count}", String(run.skipped))}</span>}
                        {(run.cancelled ?? 0) > 0 && <span>{tr("Cancelled {count} tasks").replace("{count}",String(run.cancelled))}</span>}
                        {run.failed > 0 && <span className="text-destructive">{tr("Failed")} {run.failed}</span>}
                      </p>
                    )}
                  </section>
                );
              })}
              {!online && (
                <p className="pt-3 text-xs leading-5 text-muted-foreground">
                  {tr(paused ? "Photo processing is paused on this server." : "Service offline. Queued photos will resume automatically.")}
                </p>
              )}
              {tab === "queue" ? (
                <section className="mt-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{tr("AI queue")} · {jobs.length}</span>
                    <button type="button" disabled={busy || !jobs.some(j=>!j.running)} className="rounded border px-2 py-1 text-xs text-destructive disabled:opacity-40"
                      onClick={()=>{if(window.confirm(tr("Cancel all waiting AI tasks? Photos will not be deleted."))) void submit("clear_pending",{})}}>
                      {tr("Clear waiting tasks")}
                    </button>
                  </div>
                  {!jobs.length && <p className="py-4 text-center text-xs text-muted-foreground">{tr("No queued AI tasks")}</p>}
                  <p className="text-xs text-muted-foreground">{tr("Running tasks cannot be cancelled. Automatic tasks may be added by new uploads.")}</p>
                  <div className="max-h-72 overflow-y-auto divide-y">
                    {jobs.slice(0,jobLimit).map(j=>{const photo=photosById.get(j.photoId);return (
                      <div key={j.photoId+":"+j.queuedAt} className="flex items-center gap-2 py-2 text-xs">
                        <div className="min-w-0 flex-1">
                          <div className="truncate" title={photo?.fileName??j.photoId}>{photo?.fileName??j.photoId}</div>
                          <div className="text-muted-foreground">{tr(j.cull ? (j.retouch ? "Cull, then retouch" : "Cull only") : "Retouch only")} · {tr(j.manual?"Manual task":"Automatic task")} · {tr(j.running?"Processing":"Queued")}</div>
                        </div>
                        {!j.running && <button type="button" disabled={busy} className="rounded border px-2 py-1 text-destructive disabled:opacity-40"
                          onClick={()=>void submit("cancel_pending",{photoIds:[j.photoId]})}>{tr("Cancel task")}</button>}
                      </div>
                    )})}
                  </div>
                  {jobs.length>jobLimit && <button type="button" className="text-primary text-xs" onClick={()=>setJobLimit(n=>n+50)}>{tr("Show more")}</button>}
                </section>
              ) : tab === "mac" && canManageWorkerKey ? (
                <div className="mt-4 space-y-4">
                  <div className="rounded-lg border bg-muted/30 p-3.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                        <Laptop size={15} />
                        {tr("Local Mac Engine")}
                      </span>
                      <span
                        className={
                          workerKeyInfo?.worker?.online || online
                            ? "font-medium text-emerald-600 dark:text-emerald-400"
                            : "text-muted-foreground"
                        }
                      >
                        {workerKeyInfo?.worker?.online
                          ? `${tr("Connected")} · ${workerKeyInfo.worker.workerName || "Mac"} (${workerKeyInfo.worker.engineVersion || "v5.1.2"})`
                          : tr("Offline")}
                      </span>
                    </div>
                    <p className="mt-1.5 leading-5 text-muted-foreground">
                      {tr("Run the Python worker in your Mac Terminal. It pulls queued photos over HTTPS without needing a public IP or tunnel.")}
                    </p>
                  </div>

                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-muted-foreground">{tr("Server URL")}</span>
                      <button
                        type="button"
                        onClick={() => void copyText("url", serverOrigin)}
                        className="inline-flex items-center gap-1 text-primary hover:underline"
                      >
                        {copiedField === "url" ? <Check size={13} /> : <Copy size={13} />}
                        {copiedField === "url" ? tr("Copied") : tr("Copy")}
                      </button>
                    </div>
                    <code className="block overflow-x-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-[11px]">
                      {serverOrigin}
                    </code>
                  </div>

                  <div className="space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                        <KeyRound size={13} />
                        {tr("Worker Key")}
                      </span>
                      {workerKeyInfo?.keyPreview && !freshKey && (
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {workerKeyInfo.keyPreview}
                        </span>
                      )}
                    </div>

                    {freshKey && (
                      <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-amber-800 dark:text-amber-300">
                            {tr("Copy this key now — it will only be shown once.")}
                          </span>
                          <button
                            type="button"
                            onClick={() => void copyText("key", freshKey)}
                            className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline"
                          >
                            {copiedField === "key" ? <Check size={13} /> : <Copy size={13} />}
                            {copiedField === "key" ? tr("Copied") : tr("Copy key")}
                          </button>
                        </div>
                        <code className="block break-all rounded bg-background/80 px-2.5 py-1.5 font-mono text-[11px]">
                          {freshKey}
                        </code>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={keyBusy}
                        onClick={() => void generateWorkerKey()}
                        className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                      >
                        {keyBusy ? <Loader2 size={13} className="animate-spin" /> : <KeyRound size={13} />}
                        {workerKeyInfo?.hasStoredKey ? tr("Reset Worker Key") : tr("Generate Worker Key")}
                      </button>
                      {workerKeyInfo?.hasStoredKey && (
                        <button
                          type="button"
                          disabled={keyBusy}
                          onClick={() => void revokeKey()}
                          className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50"
                        >
                          <Trash2 size={13} />
                          {tr("Revoke")}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2 border-t pt-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-muted-foreground">{tr("Mac Terminal Command")}</span>
                      <button
                        type="button"
                        onClick={() => void copyText("cmd", terminalCmd)}
                        className="inline-flex items-center gap-1 text-primary hover:underline"
                      >
                        {copiedField === "cmd" ? <Check size={13} /> : <Copy size={13} />}
                        {copiedField === "cmd" ? tr("Copied") : tr("Copy command")}
                      </button>
                    </div>
                    <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed">
                      {terminalCmd}
                    </pre>
                  </div>
                </div>
              ) : tab === "hidden" ? (
                <div className="mt-3 divide-y">
                  {!culled.length && (
                    <p className="py-12 text-center text-muted-foreground">{tr("No hidden photos")}</p>
                  )}
                  {culled.map((p) => (
                    <div key={p.id} className="flex items-center gap-3 py-3">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={p.thumbUrl || p.url} alt="" className="size-14 rounded object-cover" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate">{p.fileName}</p>
                        <span className="text-xs text-muted-foreground">
                          {tr(
                            p.aiCull?.status === "CULLED_BLINK"
                              ? "Closed eyes"
                              : p.aiCull?.status === "CULLED_BLUR"
                                ? "Out of focus"
                                : "Burst duplicate",
                          )}
                        </span>
                      </div>
                      <div className="flex flex-col gap-2 text-xs sm:flex-row sm:gap-4">
                        <button
                          type="button"
                          disabled={busy || !online}
                          onClick={() => void submit("retouch_photos", { photoIds: [p.id] })}
                          className="disabled:opacity-40"
                        >
                          {tr("Retouch")}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void submit("restore_culled", { photoId: p.id })}
                          className="font-medium text-primary"
                        >
                          {tr("Republish")}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div>
                  {screening && <div className="mt-4 border-b pb-2">
                    <Toggle title={tr("Basic screening")} hint={tr("Server checks new thumbnails for extreme exposure and very low detail. Review suggestions only; photos remain visible.")}
                      checked={config.basic_screen_on_upload === true} disabled={busy || (!basicAvailable && config.basic_screen_on_upload !== true)}
                      onChange={(value) => void submit("save_basic_screening", { enabled:value })}/>
                  </div>}
                <fieldset disabled={busy || paused} className="min-w-0">
                  <div className="mt-4 border-b pb-2">
                    <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                      {tr("New uploads · workspace and FTP")}
                    </h3>
                    {required ? (
                      <p className="py-2 text-sm">{tr(strategy === "keepers" ? "Publishing runs AI culling, then retouches picks." : "Publishing runs AI retouching without culling.")}</p>
                    ) : !screening ? <Toggle
                      title={tr("Auto retouch")}
                      hint={tr("Save a new version and keep the original.")}
                      checked={retouch}
                      onChange={(value) => save({ enabled: value, auto_on_upload: value })}
                    />
                    : <Toggle
                      title={tr("Smart screening")}
                      hint={tr(online ? "Hide closed eyes, blurry shots and burst duplicates from viewers." : "Needs the Mac engine online.")}
                      disabled={!online}
                      checked={cull}
                      onChange={(value) => save({ cull_on_upload: value })}
                    />}
                    {!required && cull && retouch && (
                      <p className="pb-2 text-xs text-muted-foreground">
                        {tr("Only keepers will be retouched.")}
                      </p>
                    )}
                  </div>
                  {!screening && <div className="border-b py-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="font-medium">{tr("Retouch strength")}</span>
                      <div
                        role="group"
                        aria-label={tr("Retouch strength")}
                        className="flex rounded-lg bg-muted p-1"
                      >
                        {strengths.map((s) => (
                          <button
                            type="button"
                            key={s.label}
                            aria-pressed={intensity === s.intensity}
                            onClick={() => save({ intensity: s.intensity, skin_smooth_strength: s.skin })}
                            className="rounded-md px-3 py-1.5 text-xs text-muted-foreground aria-pressed:bg-card aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-sm"
                          >
                            {tr(s.label)}
                          </button>
                        ))}
                      </div>
                    </div>
                    <details className="group mt-3">
                      <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground">
                        {tr("Advanced settings")}
                        <ChevronDown className="size-3.5 group-open:rotate-180" />
                      </summary>
                      <Toggle
                        title={tr("Straighten photos")}
                        checked={config.enable_crop_2a}
                        onChange={(v) => save({ enable_crop_2a: v })}
                      />
                      <Toggle
                        title={tr("Reduce moiré on LED screens")}
                        checked={config.enable_screen_moire}
                        onChange={(v) => save({ enable_screen_moire: v })}
                      />
                    </details>
                  </div>}
                  <label className="mt-4 block font-medium">{tr("Processing scope")}
                    <select className="mt-2 block h-10 w-full rounded-md border bg-background px-2 text-sm"
                      value={scope} onChange={event => setScope(event.target.value as Scope)}>
                      {options.map(item => <option key={item.key} value={item.key} disabled={!item.items.length}>
                        {item.label} · {item.items.length}
                      </option>)}
                    </select>
                  </label>
                  <label className="mt-3 flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={onlyNew} onChange={event => setOnlyNew(event.target.checked)} className="accent-tech-blue" />
                    {tr(screening ? "Only unscreened photos" : "Only unedited photos, excluding rejects")}
                  </label>
                  <p className="mt-2 text-xs leading-5 text-muted-foreground">
                    {tr(screening ? "Rejected photos will be unpublished. Picks keep their current visibility." : "Edits are saved as new versions. Published photos update for viewers.")}
                    {" "}{tr("Processing continues after you close this page.")}
                  </p>
                  <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
                    {!screening && scope === "selected" && edits.length > 0 && <button type="button" className="mr-auto inline-flex items-center gap-1 text-xs text-destructive"
                      onClick={() => void restore(edits.map(p => p.id))}>
                      <RotateCcw size={14}/>{tr("Restore originals")} · {edits.length}
                    </button>}
                    <button type="button" className="landing-button-ghost landing-button-sm" onClick={() => dialog.current?.close()}>{tr("Close")}</button>
                    <button type="button" disabled={!online || paused || !targets.length} className="landing-button landing-button-sm disabled:opacity-40"
                      onClick={() => void submit(screening ? "cull_and_retouch" : "retouch_photos", {
                        background: true, autoRetouchWinners: false, photoIds: targets.map(p => p.id),
                      })}>
                      {tr(screening ? "Cull {count} photos" : "Retouch {count} photos").replace("{count}", String(targets.length))}
                    </button>
                  </div>
                </fieldset>
                </div>
              )}
            </>
          )}
        </div>
      </dialog>, document.body)}
    </>
  );
}
