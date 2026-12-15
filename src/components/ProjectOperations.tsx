"use client";

import {liveCadence} from "@/lib/liveCadence";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  History,
  Trash2,
  ArrowLeft,
  RotateCcw,
  RefreshCw,
} from "lucide-react";
import { useTranslator, useLocale } from "@/i18n/client";
import { Button } from "./ui/button";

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
  const tr = useTranslator(),
    locale = useLocale();
  const bin = section === "bin",
    monitor = section === "monitor";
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
    const next=liveCadence(10000,60000);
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
        if (monitor) { setStats(data); signature=JSON.stringify(data); }
        else {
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
      reload((n) => n + 1);
    } catch {
      setError(true);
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
      if (page && events?.rows.length === rows.length) setPage(page - 1);
      reload((n) => n + 1);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="min-h-screen bg-muted/40 px-4 py-6 sm:px-8 sm:py-10">
      <div className="mx-auto max-w-5xl space-y-5">
        <Link
          href={"/projects/" + id}
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={16} />
          {tr("Back to project")}
        </Link>
        <h1 className="break-words text-2xl font-semibold">{name}</h1>
        <nav className="flex items-center gap-1 overflow-x-auto border-b">
          {sections.map(([key, label, Icon]) => (
            <Link
              key={key}
              href={"/projects/" + id + "/operations/" + key}
              aria-current={section === key ? "page" : undefined}
              className="flex shrink-0 items-center gap-2 border-b-2 border-transparent px-3 py-3 text-sm text-muted-foreground hover:text-foreground aria-[current=page]:border-blue-600 aria-[current=page]:text-blue-600"
            >
              <Icon size={16} />
              {tr(label)}
            </Link>
          ))}
        </nav>
        <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <p>
            {monitor
              ? tr("Refreshes every 10 seconds")
              : bin
                ? tr(
                    "Restored photos stay unpublished until you publish them again.",
                  )
                : tr("Recent project activity")}{" "}
            {monitor && updated?.toLocaleTimeString(locale)}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => reload((n) => n + 1)}
          >
            <RefreshCw size={14} />
            {tr("Refresh")}
          </Button>
        </div>
        {!monitor && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {!bin && (
              <select
                aria-label={tr("All actions")}
                disabled={busy}
                value={action}
                className="h-10 rounded-lg border bg-card px-3"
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
            )}
            <select
              aria-label={tr("Search by")}
              disabled={busy}
              value={field}
              className="h-10 rounded-lg border bg-card px-3"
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
              className="h-10 min-w-36 flex-1 rounded-lg border bg-card px-3"
              disabled={busy}
              aria-label={tr("Search…")}
              placeholder={tr("Search…")}
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            {(input || action) && (
              <button
                disabled={busy}
                className="p-2 text-muted-foreground"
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
            )}
          </div>
        )}
        {restored > 0 && (
          <p role="status" className="text-sm text-emerald-700">
            {tr("Restored")} · {restored} · {tr("Unpublished")}
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-lg bg-red-50 p-3 text-sm text-red-700"
          >
            {tr("Operation unavailable. Please refresh and try again.")}
          </p>
        )}
        {!error && !stats && !events && <p>{tr("Loading")}</p>}
        {monitor && stats && (
          <>
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
            >
              <span
                className={
                  "inline-flex items-center gap-2 font-medium " +
                  (error || stats.failed
                    ? "text-amber-700"
                    : "text-emerald-700")
                }
              >
                <span className="size-2 rounded-full bg-current" />
                {tr(
                  error
                    ? "Updates interrupted"
                    : stats.failed
                      ? "Check failed uploads"
                      : "Monitoring active",
                )}
              </span>
              <span className="text-muted-foreground">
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
                <div key={label} className="rounded-xl border bg-card p-5">
                  <dt className="text-sm text-muted-foreground">{tr(label)}</dt>
                  <dd
                    className={
                      "mt-2 text-3xl font-semibold tabular-nums " +
                      (label === "Failed uploads today" && n
                        ? "text-red-600"
                        : "")
                    }
                  >
                    {n}
                  </dd>
                </div>
              ))}
            </dl>
            <section className="divide-y rounded-xl border bg-card px-5 text-sm">
              <h2 className="py-4 font-semibold">
                {tr("Upload activity today")}
              </h2>
              <div className="grid grid-cols-[1fr_auto_1fr] gap-3 py-3 text-xs text-muted-foreground">
                <span>{tr("Account or source")}</span>
                <span>{tr("Added today")}</span>
                <span className="text-right">{tr("Last upload")}</span>
              </div>
              {stats.sources.map((s) => (
                <div
                  key={s.actor}
                  className="grid grid-cols-[1fr_auto_1fr] gap-3 py-4"
                >
                  <span className="break-all">{tr(source(s.actor))}</span>
                  <b>{s.amount}</b>
                  <span className="text-right">
                    {date(s.latest)}
                    {updated &&
                      updated.getTime() - Date.parse(s.latest) > 480000 && (
                        <span className="block text-xs text-amber-700">
                          {tr("No uploads for 8+ minutes")}
                        </span>
                      )}
                  </span>
                </div>
              ))}
              {!stats.sources.length && (
                <p className="py-8 text-center text-muted-foreground">
                  {tr("No uploads today")}
                </p>
              )}
            </section>
            {stats.failures.length > 0 && (
              <section className="divide-y rounded-xl border bg-card px-5 text-sm">
                <h2 className="py-4 font-semibold">
                  {tr("Recent failed uploads")}
                </h2>
                {stats.failures.map((f, i) => (
                  <div key={i} className="flex justify-between gap-2 py-3">
                    <span className="break-all">{f.file_name}</span>
                    {date(f.updated_at)}
                    {f.retry && (
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => void retry(f.retry!)}
                      >
                        {tr("Retry")}
                      </Button>
                    )}
                  </div>
                ))}
              </section>
            )}
          </>
        )}
        {events && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              {bin && events.rows.length > 0 && (
                <label className="inline-flex items-center gap-3">
                  <input
                    type="checkbox"
                    className="size-4"
                    disabled={busy}
                    checked={selected.length === events.rows.length}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked ? events.rows.map((r) => r.id) : [],
                      )
                    }
                  />
                  {tr("Select this page")}
                </label>
              )}
              <span className="text-muted-foreground">
                {tr("Entries")} · {events.count}
              </span>
              {bin && selected.length > 0 && (
                <Button
                  disabled={busy}
                  size="sm"
                  onClick={() =>
                    void restore(
                      events.rows.filter((r) => selected.includes(r.id)),
                    )
                  }
                >
                  <RotateCcw size={14} />
                  {tr("Restore selected")} · {selected.length}
                </Button>
              )}
            </div>
            <section className="divide-y rounded-xl border bg-card px-4">
              {!events.rows.length && (
                <p className="py-16 text-center text-muted-foreground">
                  {tr(
                    search || action
                      ? "No matching entries"
                      : bin
                        ? "Recycle bin is empty"
                        : "No activity yet",
                  )}
                </p>
              )}
              {events.rows.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-wrap items-center gap-3 py-4 text-sm"
                >
                  {bin && (
                    <input
                      type="checkbox"
                      className="size-4"
                      disabled={busy}
                      aria-label={row.file_name || row.photo_id}
                      checked={selected.includes(row.id)}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...selected, row.id]
                            : selected.filter((id) => id !== row.id),
                        )
                      }
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="break-all font-medium">
                      {row.file_name || row.photo_id || tr(labels[row.action])}{" "}
                      {row.version_no && " · v" + row.version_no}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {date(row.created_at)} · {tr(source(row.actor))}{" "}
                      {row.photo_id && " · " + tr(labels[row.action])}
                    </div>
                  </div>
                  {row.action === "trash" &&
                    (row.restored_at ? (
                      <span className="text-xs text-muted-foreground">
                        {tr("Restored")}
                      </span>
                    ) : (
                      <Button
                        disabled={busy}
                        size="sm"
                        variant="outline"
                        onClick={() => void restore([row])}
                      >
                        <RotateCcw size={14} />
                        {tr("Restore")}
                      </Button>
                    ))}
                </div>
              ))}
            </section>
            {events.count > 30 && (
              <div className="flex items-center justify-end gap-3 text-sm">
                <Button
                  variant="outline"
                  disabled={!page || busy}
                  onClick={() => {
                    setEvents(undefined);
                    setPage(page - 1);
                  }}
                >
                  {tr("Previous")}
                </Button>
                {page + 1} / {Math.ceil(events.count / 30)}
                <Button
                  variant="outline"
                  disabled={(page + 1) * 30 >= events.count || busy}
                  onClick={() => {
                    setEvents(undefined);
                    setPage(page + 1);
                  }}
                >
                  {tr("Next")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
