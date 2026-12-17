"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Copy, KeyRound, Laptop, Loader2, RotateCcw, Sparkles, Trash2, X } from "lucide-react";
import { useTranslator } from "@/i18n/client";
import { useToast } from "@/components/ui/ToastProvider";
import { DEFAULT_AI_RETOUCH_CONFIG, uploadActions } from "@/lib/aiRetouchConfig";
import type { Photo, ProjectAiRetouchConfig } from "@/data/mockData";

type Stats = { total: number; retouched: number; pending: number };
type RunProgress = {
  id: string;
  total: number;
  remaining: number;
  skipped: number;
  failed: number;
  cull: boolean;
  retouch: boolean;
};
type Mode = "both" | "screen" | "edit";
type Tab = "settings" | "hidden" | "mac";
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
  onChange,
}: {
  title: string;
  hint?: string;
  checked: boolean;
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
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

export default function AiRetouchPanel({
  projectId,
  photos,
  selectedIds = [],
  onRefresh,
  openTriggerRef,
  canManageWorkerKey = false,
}: {
  projectId: string;
  photos: Photo[];
  selectedIds?: string[];
  onRefresh: () => Promise<void> | void;
  openTriggerRef?: React.MutableRefObject<(() => void) | null>;
  canManageWorkerKey?: boolean;
}) {
  const tr = useTranslator();
  const { toast } = useToast();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("settings");
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [online, setOnline] = useState(false);
  const [workerLabel, setWorkerLabel] = useState("");
  const [workerKeyInfo, setWorkerKeyInfo] = useState<WorkerKeyInfo | null>(null);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [copiedField, setCopiedField] = useState<string>("");
  const pendingCount = useRef(0);
  const [stats, setStats] = useState<Stats | null>(null);
  const [runs, setRuns] = useState<RunProgress[]>([]);
  const [config, setConfig] = useState(DEFAULT_AI_RETOUCH_CONFIG);
  const [manual, setManual] = useState<Mode | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const endpoint = `/api/projects/${encodeURIComponent(projectId)}/ai-retouch`;
  const culled = photos.filter((p) => p.aiCull?.status?.startsWith("CULLED_"));
  const uploaded = photos.filter((p) => !p.isPlaceholder && !p.processingState).length;
  const { retouch, cull } = uploadActions(config);
  const mode = manual ?? (cull ? (retouch ? "both" : "screen") : "edit");
  const intensity = config.intensity < 0.9 ? 0.75 : config.intensity >= 1.2 ? 1.35 : 1;

  const read = useCallback(
    async (signal: AbortSignal, progressOnly = false) => {
      const res = await fetch(progressOnly ? endpoint + "?progress=1" : endpoint, { cache: "no-store", signal });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(tr("Unable to load settings."));
      if (signal?.aborted) return;
      setOnline(data.serviceHealth?.online === true);
      setPaused(data.serviceHealth?.disabled === true);
      setWorkerLabel(
        data.serviceHealth?.online === true && data.serviceHealth?.workerName
          ? `${data.serviceHealth.workerName}${data.serviceHealth.engineVersion ? ` · ${data.serviceHealth.engineVersion}` : ""}`
          : "",
      );
      setRuns(data.runs ?? []);
      if (progressOnly) {
        setStats(prev => prev ? { ...prev, pending: data.stats.pending } : prev);
      } else {
        setStats(data.stats);
        setConfig(data.config);
      }
      return { pending: Number(data.stats.pending), online: data.serviceHealth?.online === true, paused: data.serviceHealth?.disabled === true };
    },
    [endpoint, tr],
  );

  useEffect(() => {
    if (!open || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function sync(progressOnly = false) {
      try {
        const latest = await read(controller.signal, progressOnly);
        if (!latest) return;
        if (latest.pending < pendingCount.current && !latest.pending) {
          void onRefresh();
          if (progressOnly) await read(controller.signal);
        }
        if (controller.signal.aborted) return;
        pendingCount.current = latest.pending;
        if (!latest.paused && (latest.pending || !latest.online))
          timer = setTimeout(() => void sync(true), latest.online ? 3000 : 10000);
      } catch {
        if (!controller.signal.aborted) {
          setError(tr("Unable to load settings."));
          setStats(null);
        }
      }
    }
    void sync();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [open, busy, read, uploaded, onRefresh, tr]);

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
          res.status === 409
            ? tr("Some photos are already queued.")
            : action === "save_config"
              ? tr("Settings could not be saved.")
              : tr("Processing failed. Please try again."),
        );
      }
      if (action === "save_config") {
        setConfig(data.config);
        setNotice(tr("Saved"));
        return;
      }
      if (typeof data.queued === "number") {
        pendingCount.current += data.queued;
        if (!data.queued) setNotice(tr("No new photos to queue."));
        else if (data.ignored) setNotice(tr("Skipped {count} photos").replace("{count}", String(data.ignored)));
        return;
      }
      if (action === "restore_culled") setNotice(tr("Published again"));
      else if (action === "revert_photos") setNotice(tr("Restored") + " " + data.revertedCount);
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

  const openModal = useCallback(() => {
    pendingCount.current = 0;
    setOpen(true);
    setTab("settings");
    setFreshKey(null);
    setStats(null);
    setManual(null);
    setError("");
    setNotice("");
    dialog.current?.showModal();
  }, []);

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
      <button
        type="button"
        className="studio-tool !border-tech-blue/30 !bg-tech-blue-soft !text-tech-blue hover:!bg-tech-blue-soft/80"
        title={tr("Retouch & cull")}
        aria-label={tr("Retouch & cull")}
        onClick={openModal}
      >
        <Sparkles size={15} aria-hidden="true" />
        <span className="hidden sm:inline">{tr("Retouch & cull")}</span>
        {selectedIds.length > 0 && (
          <span className="rounded-sm bg-tech-blue px-1.5 py-0.5 text-[11px] font-semibold leading-none tabular-nums text-gallery-surface">
            {selectedIds.length}
          </span>
        )}
        {online && (
          <span className="ml-0.5 hidden items-center gap-1.5 border-l border-tech-blue/20 pl-2 text-xs font-normal text-gallery-stone md:inline-flex">
            <span className="size-1.5 rounded-full bg-status-online" aria-hidden="true" />
            {tr("Mac Worker")}
          </span>
        )}
      </button>
      <dialog
        ref={dialog}
        onClose={() => setOpen(false)}
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current?.close();
        }}
        aria-label={tr("Retouch & cull")}
        className="sf-dialog-in m-auto max-h-[92dvh] w-[min(94vw,540px)] overflow-y-auto rounded-lg border border-gallery-line bg-gallery-surface p-0 text-sm text-gallery-ink shadow-float backdrop:bg-gallery-night/45 backdrop:backdrop-blur-[2px]"
      >
        <header className="sticky top-0 z-10 bg-gallery-surface px-5 pt-5 sm:px-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg font-semibold tracking-[-0.02em] text-gallery-ink">{tr("Retouch & cull")}</h2>
              {online && (
                <span className="inline-flex items-center gap-1.5 rounded-sm bg-status-online/15 px-2 py-0.5 text-xs font-medium text-emerald-800">
                  <span className="size-1.5 rounded-full bg-status-online" aria-hidden="true" />
                  {workerLabel || tr("Online")}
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
          <nav className="mt-3 flex gap-6 border-b border-gallery-line" role="tablist">
            {(
              [
                ["settings", tr("Settings")],
                ["hidden", tr("Hidden") + " " + culled.length],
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
          </nav>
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
                  {tr("Photos")} {stats.total}　{tr("Photos retouched")} {stats.retouched}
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
                    {(run.skipped > 0 || run.failed > 0) && (
                      <p className="flex gap-3 text-muted-foreground">
                        {run.skipped > 0 && <span>{tr("Skipped {count} photos").replace("{count}", String(run.skipped))}</span>}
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
              {tab === "mac" && canManageWorkerKey ? (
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
                <fieldset disabled={busy || paused} className="min-w-0">
                  <div className="mt-4 border-b pb-2">
                    <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                      {tr("New uploads · workspace and FTP")}
                    </h3>
                    <Toggle
                      title={tr("Auto retouch")}
                      hint={tr("Save a new version and keep the original.")}
                      checked={retouch}
                      onChange={(value) => save({ enabled: value, auto_on_upload: value })}
                    />
                    <Toggle
                      title={tr("Auto cull")}
                      hint={tr("Hide closed eyes, blurry shots and burst duplicates from viewers.")}
                      checked={cull}
                      onChange={(value) => save({ cull_on_upload: value })}
                    />
                    {cull && retouch && (
                      <p className="pb-2 text-xs text-muted-foreground">
                        {tr("Only keepers will be retouched.")}
                      </p>
                    )}
                  </div>
                  <div className="border-b py-4">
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
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
                    <div>
                      <h3 className="font-medium">
                        {selectedIds.length
                          ? tr("Selected photos") + " " + selectedIds.length
                          : tr("Unprocessed photos")}
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {tr("Processing continues after you close this page.")}
                      </p>
                    </div>
                    <select
                      aria-label={tr("Process now")}
                      value={mode}
                      onChange={(e) => setManual(e.target.value as Mode)}
                      className="max-w-full rounded-md border bg-background px-2 py-2 text-sm"
                    >
                      <option value="edit">{tr("Retouch only")}</option>
                      <option value="screen">{tr("Cull only")}</option>
                      <option value="both">{tr("Cull, then retouch")}</option>
                    </select>
                  </div>
                  <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
                    {selectedIds.length > 0 && (
                      <button
                        type="button"
                        className="mr-auto inline-flex items-center gap-1 text-xs text-muted-foreground"
                        onClick={() => void submit("revert_photos", { photoIds: selectedIds })}
                      >
                        <RotateCcw size={14} />
                        {tr("Restore originals")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="landing-button-ghost landing-button-sm"
                      onClick={() => dialog.current?.close()}
                    >
                      {tr("Done")}
                    </button>
                    <button
                      type="button"
                      className="landing-button landing-button-sm"
                      onClick={() =>
                        void submit(mode === "edit" ? "retouch_photos" : "cull_and_retouch", {
                          background: true,
                          autoRetouchWinners: mode === "both",
                          ...(selectedIds.length ? { photoIds: selectedIds } : {}),
                        })
                      }
                    >
                      {tr(online ? "Process now" : "Add to queue")}
                    </button>
                  </div>
                </fieldset>
              )}
            </>
          )}
        </div>
      </dialog>
    </>
  );
}
