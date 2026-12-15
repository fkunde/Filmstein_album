"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ImagePlus, Loader2, RotateCcw, X } from "lucide-react";
import { useTranslator } from "@/i18n/client";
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
}: {
  projectId: string;
  photos: Photo[];
  selectedIds?: string[];
  onRefresh: () => Promise<void> | void;
}) {
  const tr = useTranslator();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(false);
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
      setRuns(data.runs ?? []);
      if (progressOnly) {
        setStats(prev => prev ? { ...prev, pending: data.stats.pending } : prev);
      } else {
        setStats(data.stats);
        setConfig(data.config);
      }
      return { pending: Number(data.stats.pending), online: data.serviceHealth?.online === true };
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
        if (latest.pending || !latest.online)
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

  return (
    <>
      <button
        type="button"
        className="inline-flex h-9 items-center gap-1.5 rounded-md border px-2.5 text-sm hover:bg-muted"
        title={tr("Retouch & cull")}
        aria-label={tr("Retouch & cull")}
        onClick={() => {
          pendingCount.current = 0;
          setOpen(true);
          setHidden(false);
          setStats(null);
          setManual(null);
          setError("");
          setNotice("");
          dialog.current?.showModal();
        }}
      >
        <ImagePlus size={16} />
        <span className="hidden sm:inline">{tr("Retouch & cull")}</span>
      </button>
      <dialog
        ref={dialog}
        onClose={() => setOpen(false)}
        aria-label={tr("Retouch & cull")}
        className="m-auto max-h-[92dvh] w-[min(94vw,520px)] overflow-y-auto rounded-xl border bg-card p-0 text-sm text-foreground shadow-xl backdrop:bg-black/40"
      >
        <header className="sticky top-0 z-10 bg-card px-5 pt-4 sm:px-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">{tr("Retouch & cull")}</h2>
            <button
              type="button"
              className="sf-icon"
              aria-label={tr("Close")}
              onClick={() => dialog.current?.close()}
            >
              <X size={18} />
            </button>
          </div>
          <nav className="mt-2 flex gap-6 border-b">
            {[tr("Settings"), tr("Hidden") + " " + culled.length].map((label, i) => (
              <button
                type="button"
                key={i}
                aria-pressed={hidden === Boolean(i)}
                onClick={() => setHidden(Boolean(i))}
                className="border-b-2 border-transparent py-2.5 text-muted-foreground aria-pressed:border-foreground aria-pressed:font-medium aria-pressed:text-foreground"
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
                  {tr("Service offline. Queued photos will resume automatically.")}
                </p>
              )}
              {hidden ? (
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
                <fieldset disabled={busy} className="min-w-0">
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
                      className="rounded-md px-3 py-2 hover:bg-muted"
                      onClick={() => dialog.current?.close()}
                    >
                      {tr("Done")}
                    </button>
                    <button
                      type="button"
                      className="rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-40"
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
