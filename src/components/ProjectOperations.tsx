"use client";

import { liveCadence } from "@/lib/liveCadence";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  History,
  Trash2,
  ChevronLeft,
  RotateCcw,
  RefreshCw,
} from "lucide-react";
import { useTranslator, useLocale } from "@/i18n/client";
import Navbar from "@/components/Navbar";
import { Button } from "./ui/button";
import { useToast } from "./ui/ToastProvider";

export const sections = [
  ["monitor", "Live monitor", Activity],
  ["history", "Activity log", History],
  ["bin", "Recycle bin", Trash2],
] as const;

const labels = {
  retry: "Retry",
  trash: "Moved to bin",
  restore: "Restored",
  move: "Moved to another group",
  publish: "Published",
  unpublish: "Unpublished",
  upload: "Uploaded",
  settings: "Settings updated",
  watermark: "Watermark updated",
};

type Entry = {
  id: string;
  actor: string;
  action: keyof typeof labels;
  photo_id: string;
  file_name: string;
  version_no: number;
  created_at: string;
  restored_at: string | null;
};

type Stats = {
  today: number;
  total: number;
  published: number;
  pending: number;
  online: number;
  failed: number;
  latest: string | null;
  sources: { actor: string; amount: number; latest: string }[];
  failures: { retry?: string; file_name: string; updated_at: string }[];
};

const source = (actor: string) =>
  actor === "admin"
    ? "Web upload"
    : actor === "ftp"
      ? "FTP"
      : actor === "customer_qr"
        ? "Viewer upload"
        : actor;

export default function ProjectOperations({
  id,
  name,
  section,
}: {
  id: string;
  name: string;
  section: (typeof sections)[number][0];
}) {
  const tr = useTranslator();
  const locale = useLocale();
  const { toast } = useToast();
  const bin = section === "bin";
  const monitor = section === "monitor";
  const [page, setPage] = useState(0);
  const [action, setAction] = useState("");
  const [field, setField] = useState("file_name");
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [restored, setRestored] = useState(0);
  const [revision, reload] = useState(0);
  const [stats, setStats] = useState<Stats>();
  const [events, setEvents] = useState<{ rows: Entry[]; count: number }>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [updated, setUpdated] = useState<Date>();
  const base = "/api/projects/" + id;
  const currentSectionLabel = sections.find(([key]) => key === section)?.[1] ?? "Operations";

  const date = (v: string) =>
    new Date(v).toLocaleString(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });

  function resetResults() {
    setSelected([]);
    setEvents(undefined);
    setRestored(0);
    setPage(0);
  }

  useEffect(() => {
    if (input.trim() === search) return;
    const handle = setTimeout(() => {
      resetResults();
      setSearch(input.trim());
    }, 300);
    return () => clearTimeout(handle);
  }, [input, search]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const next = liveCadence(10000, 60000);
    async function read() {
      if (monitor && document.hidden) {
        timer = window.setTimeout(read, 10000);
        return;
      }
      let signature: string | undefined;
      const day = new Date();
      day.setHours(0, 0, 0, 0);
      try {
        const res = await fetch(
          base +
            (monitor
              ? "/live?expanded=1&day=" + encodeURIComponent(day.toISOString())
              : "/operations?" +
                new URLSearchParams({
                  page: String(page),
                  bin: String(Number(bin)),
                  action,
                  field,
                  search,
                })),
          {
            cache: "no-store",
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(15000),
            ]),
          },
        );
        if (!res.ok) throw Error();
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (monitor) {
          setStats(data);
          signature = JSON.stringify(data);
        } else {
          setSelected([]);
          setEvents(data);
        }
        setError(false);
        setUpdated(new Date());
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
      if (monitor && !controller.signal.aborted)
        timer = window.setTimeout(read, next(signature));
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [base, monitor, page, bin, revision, action, search, field]);

  async function retry(session: string) {
    setBusy(true);
    try {
      const res = await fetch(
        base + "/operations?retry=" + encodeURIComponent(session),
        { method: "POST" },
      );
      if (!res.ok) throw Error();
      toast({ variant: "success", title: tr("Retry queued") });
      reload((n) => n + 1);
    } catch {
      setError(true);
      toast({ variant: "error", title: tr("Operation unavailable. Please refresh and try again.") });
    } finally {
      setBusy(false);
    }
  }

  async function restore(rows: Entry[]) {
    if (!rows.length) return;
    setRestored(0);
    setBusy(true);
    try {
      const res = await fetch(base + "/operations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: rows.map((row) => ({ photo: row.photo_id, event: row.id })),
        }),
      });
      if (!res.ok) throw Error();
      setEvents(undefined);
      setSelected([]);
      setRestored(rows.length);
      toast({
        variant: "success",
        title: `${tr("Restored")} · ${rows.length}`,
        description: tr("Restored photos stay unpublished until you publish them again."),
      });
      if (page && events?.rows.length === rows.length) setPage(page - 1);
      reload((n) => n + 1);
    } catch {
      setError(true);
      toast({ variant: "error", title: tr("Operation unavailable. Please refresh and try again.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sf-work flex min-h-dvh flex-col bg-gallery-paper text-gallery-ink">
      <Navbar
        compactHeight
        breadcrumb={
          <nav className="flex min-w-0 items-center gap-1.5 text-sm" aria-label="Breadcrumb">
            <Link
              href={`/projects/${id}`}
              className="inline-flex shrink-0 items-center gap-1 rounded-sm py-1 pr-1 text-gallery-stone transition-colors hover:text-gallery-ink"
            >
              <ChevronLeft size={16} aria-hidden="true" />
              <span className="truncate max-w-[160px] sm:max-w-[240px]">{name}</span>
            </Link>
            <span className="text-gallery-line" aria-hidden="true">/</span>
            <span className="truncate font-semibold text-gallery-ink">{tr(currentSectionLabel)}</span>
          </nav>
        }
        actions={
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => reload((n) => n + 1)}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span className="hidden sm:inline">{tr("Refresh")}</span>
          </Button>
        }
      />

      <main className="mx-auto w-full max-w-5xl flex-1 space-y-5 px-4 py-6 sm:px-8 sm:py-9">
        <div>
          <h1 className="break-words text-2xl font-semibold tracking-[-0.03em] text-gallery-ink">
            {name}
          </h1>
          <p className="mt-1 text-sm text-gallery-stone">
            {monitor
              ? tr("Refreshes every 10 seconds")
              : bin
                ? tr("Restored photos stay unpublished until you publish them again.")
                : tr("Recent project activity")}
            {monitor && updated ? (
              <span className="ml-2 tabular-nums">· {updated.toLocaleTimeString(locale)}</span>
            ) : null}
          </p>
        </div>

        <nav className="flex items-center gap-6 overflow-x-auto border-b border-gallery-line" role="tablist">
          {sections.map(([key, label, Icon]) => {
            const active = section === key;
            return (
              <Link
                key={key}
                href={"/projects/" + id + "/operations/" + key}
                aria-current={active ? "page" : undefined}
                className={`-mb-px flex shrink-0 items-center gap-2 border-b-2 pb-3 text-sm font-medium transition-colors ${
                  active
                    ? "border-tech-blue text-gallery-ink"
                    : "border-transparent text-gallery-stone hover:text-gallery-ink"
                }`}
              >
                <Icon size={16} strokeWidth={1.6} aria-hidden="true" />
                {tr(label)}
              </Link>
            );
          })}
        </nav>

        {!monitor ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {!bin ? (
              <select
                aria-label={tr("All actions")}
                disabled={busy}
                value={action}
                className="studio-field !min-h-10 !w-auto"
                onChange={(e) => {
                  resetResults();
                  setAction(e.target.value);
                }}
              >
                <option value="">{tr("All actions")}</option>
                {Object.entries(labels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {tr(label)}
                  </option>
                ))}
              </select>
            ) : null}
            <select
              aria-label={tr("Search by")}
              disabled={busy}
              value={field}
              className="studio-field !min-h-10 !w-auto"
              onChange={(e) => {
                resetResults();
                setField(e.target.value);
              }}
            >
              <option value="file_name">{tr("Filename")}</option>
              <option value="actor">{tr("Operator")}</option>
            </select>
            <input
              type="search"
              maxLength={120}
              className="studio-field !min-h-10 min-w-44 flex-1"
              disabled={busy}
              aria-label={tr("Search…")}
              placeholder={tr("Search…")}
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            {input || action ? (
              <button
                type="button"
                disabled={busy}
                className="min-h-9 cursor-pointer px-2.5 text-xs font-medium text-tech-blue hover:underline"
                onClick={() => {
                  resetResults();
                  setAction("");
                  setInput("");
                  setSearch("");
                  reload((n) => n + 1);
                }}
              >
                {tr("Clear filters")}
              </button>
            ) : null}
          </div>
        ) : null}

        {restored > 0 ? (
          <p
            role="status"
            className="rounded-md border border-status-online/30 bg-status-online/10 px-3.5 py-2.5 text-sm font-medium text-emerald-900 tabular-nums"
          >
            {tr("Restored")} · {restored} · {tr("Unpublished")}
          </p>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm text-destructive"
          >
            <span>{tr("Operation unavailable. Please refresh and try again.")}</span>
            <Button size="sm" variant="outline" onClick={() => reload((n) => n + 1)}>
              {tr("Retry")}
            </Button>
          </div>
        ) : null}

        {!error && !stats && !events ? (
          <div aria-busy="true" className="grid gap-3 sm:grid-cols-3">
            {Array.from({ length: monitor ? 6 : 3 }).map((_, idx) => (
              <div key={idx} className="rounded-md border border-gallery-line bg-gallery-surface p-5">
                <div className="sf-skeleton h-3.5 w-24 rounded-sm" />
                <div className="sf-skeleton mt-3 h-8 w-16 rounded-sm" />
              </div>
            ))}
          </div>
        ) : null}

        {monitor && stats ? (
          <>
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gallery-line bg-gallery-surface px-4 py-3 text-sm"
            >
              <span
                className={
                  "inline-flex items-center gap-2 font-medium " +
                  (error || stats.failed ? "text-amber-700" : "text-emerald-700")
                }
              >
                <span
                  className={`size-2 rounded-full ${
                    error || stats.failed ? "bg-amber-500" : "bg-status-online"
                  }`}
                  aria-hidden="true"
                />
                {tr(
                  error
                    ? "Updates interrupted"
                    : stats.failed
                      ? "Check failed uploads"
                      : "Monitoring active",
                )}
              </span>
              <span className="text-xs text-gallery-stone tabular-nums">
                {tr("Last upload")} · {stats.latest ? date(stats.latest) : "—"}
              </span>
            </div>

            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {(
                [
                  ["Added today", stats.today],
                  ["Published", stats.published],
                  ["Unpublished", stats.total - stats.published],
                  ["Awaiting processing", stats.pending],
                  ["Online now", stats.online],
                  ["Failed uploads today", stats.failed],
                ] as const
              ).map(([label, n]) => (
                <div
                  key={label}
                  className="rounded-md border border-gallery-line bg-gallery-surface p-4 sm:p-5"
                >
                  <dt className="text-xs font-medium text-gallery-stone">{tr(label)}</dt>
                  <dd
                    className={`mt-2 text-2xl font-semibold tracking-[-0.02em] tabular-nums sm:text-3xl ${
                      label === "Failed uploads today" && n ? "text-destructive" : "text-gallery-ink"
                    }`}
                  >
                    {n.toLocaleString()}
                  </dd>
                </div>
              ))}
            </dl>

            <section className="divide-y divide-gallery-line rounded-md border border-gallery-line bg-gallery-surface px-5 text-sm">
              <h2 className="py-4 font-semibold text-gallery-ink">{tr("Upload activity today")}</h2>
              <div className="grid grid-cols-[1fr_auto_1fr] gap-3 py-2.5 text-xs font-medium text-gallery-stone">
                <span>{tr("Account or source")}</span>
                <span>{tr("Added today")}</span>
                <span className="text-right">{tr("Last upload")}</span>
              </div>
              {stats.sources.map((s) => (
                <div
                  key={s.actor}
                  className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 py-3.5"
                >
                  <span className="break-all font-medium text-gallery-ink">{tr(source(s.actor))}</span>
                  <b className="font-semibold tabular-nums">{s.amount}</b>
                  <span className="text-right text-gallery-stone tabular-nums">
                    {date(s.latest)}
                    {updated && updated.getTime() - Date.parse(s.latest) > 480000 ? (
                      <span className="block text-xs text-amber-700">
                        {tr("No uploads for 8+ minutes")}
                      </span>
                    ) : null}
                  </span>
                </div>
              ))}
              {!stats.sources.length ? (
                <p className="py-10 text-center text-sm text-gallery-stone">
                  {tr("No uploads today")}
                </p>
              ) : null}
            </section>

            {stats.failures.length > 0 ? (
              <section className="divide-y divide-gallery-line rounded-md border border-destructive/25 bg-gallery-surface px-5 text-sm">
                <h2 className="py-4 font-semibold text-destructive">
                  {tr("Recent failed uploads")}
                </h2>
                {stats.failures.map((f, i) => (
                  <div key={i} className="flex flex-wrap items-center justify-between gap-2 py-3.5">
                    <span className="break-all font-medium tabular-nums">{f.file_name}</span>
                    <span className="text-xs text-gallery-stone tabular-nums">
                      {date(f.updated_at)}
                    </span>
                    {f.retry ? (
                      <Button size="sm" disabled={busy} onClick={() => void retry(f.retry!)}>
                        {tr("Retry")}
                      </Button>
                    ) : null}
                  </div>
                ))}
              </section>
            ) : null}
          </>
        ) : null}

        {events ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <div className="flex items-center gap-4">
                {bin && events.rows.length > 0 ? (
                  <label className="inline-flex cursor-pointer items-center gap-2.5 text-gallery-ink">
                    <input
                      type="checkbox"
                      className="size-4 accent-tech-blue"
                      disabled={busy}
                      checked={selected.length === events.rows.length}
                      onChange={(e) =>
                        setSelected(e.target.checked ? events.rows.map((r) => r.id) : [])
                      }
                    />
                    {tr("Select this page")}
                  </label>
                ) : null}
                <span className="text-gallery-stone tabular-nums">
                  {tr("Entries")} · {events.count.toLocaleString()}
                </span>
              </div>
              {bin && selected.length > 0 ? (
                <Button
                  disabled={busy}
                  size="sm"
                  onClick={() =>
                    void restore(events.rows.filter((r) => selected.includes(r.id)))
                  }
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  {tr("Restore selected")} · {selected.length}
                </Button>
              ) : null}
            </div>

            <section className="divide-y divide-gallery-line rounded-md border border-gallery-line bg-gallery-surface px-4">
              {!events.rows.length ? (
                <p className="py-16 text-center text-sm text-gallery-stone">
                  {tr(
                    search || action
                      ? "No matching entries"
                      : bin
                        ? "Recycle bin is empty"
                        : "No activity yet",
                  )}
                </p>
              ) : null}
              {events.rows.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-wrap items-center gap-3 py-3.5 text-sm"
                >
                  {bin ? (
                    <input
                      type="checkbox"
                      className="size-4 accent-tech-blue"
                      disabled={busy}
                      aria-label={row.file_name || row.photo_id}
                      checked={selected.includes(row.id)}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...selected, row.id]
                            : selected.filter((item) => item !== row.id),
                        )
                      }
                    />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <div className="break-all font-medium text-gallery-ink tabular-nums">
                      {row.file_name || row.photo_id || tr(labels[row.action])}
                      {row.version_no ? ` · v${row.version_no}` : ""}
                    </div>
                    <div className="mt-0.5 text-xs text-gallery-stone tabular-nums">
                      {date(row.created_at)} · {tr(source(row.actor))}
                      {row.photo_id ? ` · ${tr(labels[row.action])}` : ""}
                    </div>
                  </div>
                  {row.action === "trash" ? (
                    row.restored_at ? (
                      <span className="rounded-sm bg-gallery-paper-deep px-2 py-0.5 text-xs font-medium text-gallery-stone">
                        {tr("Restored")}
                      </span>
                    ) : (
                      <Button
                        disabled={busy}
                        size="sm"
                        variant="outline"
                        onClick={() => void restore([row])}
                      >
                        <RotateCcw size={14} aria-hidden="true" />
                        {tr("Restore")}
                      </Button>
                    )
                  ) : null}
                </div>
              ))}
            </section>

            {events.count > 30 ? (
              <div className="flex items-center justify-end gap-3 text-sm tabular-nums">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!page || busy}
                  onClick={() => {
                    setEvents(undefined);
                    setPage(page - 1);
                  }}
                >
                  {tr("Previous")}
                </Button>
                <span className="text-gallery-stone">
                  {page + 1} / {Math.ceil(events.count / 30)}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={(page + 1) * 30 >= events.count || busy}
                  onClick={() => {
                    setEvents(undefined);
                    setPage(page + 1);
                  }}
                >
                  {tr("Next")}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </main>
    </div>
  );
}
