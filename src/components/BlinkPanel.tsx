"use client";

import { useEffect, useRef, useState } from "react";

import { ScanFace } from "lucide-react";
import type { Photo } from "@/data/mockData";
import type { Check } from "@/lib/blink";

const copy = {
  zh: {
    local: "本机原片",
    remote: "预览图",
    disabled: "项目所有者尚未启用检测。",
    title: "自动闭眼检测",
    explain:
      "自动检查本项目已有和新上传的照片，仅供管理员复核。不检查浏览者上传的照片。",
    online: "检测中",
    offline: "等待后台响应",
    unavailable: "检测服务暂不可用，稍后会自动重试。",
    remove: "关闭检测会清除检测结果，照片和发布状态不变。确定关闭吗？",
    change: "操作未完成，请重试。",
    refresh: "重新读取",
    close: "关闭",
    retry: "重试失败项",
    error: "无法同步检测状态，请检查服务配置并重试。",
    loading: "正在读取…",
    closed: "疑似闭眼",
    review: "待复核",
    none: "未检测到人脸",
    clear: "未发现闭眼",
    failed: "失败",
    pending: "等待处理",
    empty: "此分类暂无照片",
    done: "已处理",
    more: "显示更多",
    note: "小脸可能漏检。检测不会改变发布或打印状态。",
  },
  en: {
    local: "Local original",
    remote: "Cloud preview",
    disabled: "Detection has not been enabled by the owner.",
    title: "Automatic blink detection",
    explain:
      "Checks existing and new photos for admin review. Viewer uploads are excluded.",
    online: "Active",
    offline: "Waiting for service",
    unavailable: "Detection temporarily unavailable. Retrying automatically.",
    remove:
      "Turn off detection and clear results? Photos and publishing settings will stay unchanged.",
    change: "The change failed. Please try again.",
    refresh: "Refresh",
    close: "Close",
    retry: "Retry failed",
    error: "Could not sync. Check the service settings and try again.",
    loading: "Loading…",
    closed: "Possible blink",
    review: "Review",
    none: "No face found",
    clear: "No blink detected",
    failed: "Failed",
    pending: "Pending",
    empty: "No photos in this group",
    done: "Processed",
    more: "Show more",
    note: "Small faces can be missed. Publishing and printing are unchanged.",
  },
  de: {
    local: "Lokales Original",
    remote: "Cloud-Vorschau",
    disabled: "Die Erkennung ist noch nicht aktiviert.",
    title: "Automatische Blinzelerkennung",
    explain:
      "Prüft vorhandene und neue Fotos. Nur das Projektteam sieht die Ergebnisse. Besucher-Uploads sind ausgenommen.",
    online: "Aktiv",
    offline: "Warte auf den Dienst",
    unavailable:
      "Erkennung vorübergehend nicht verfügbar. Wir versuchen es erneut.",
    remove:
      "Erkennung ausschalten und Ergebnisse löschen? Fotos und Freigaben bleiben erhalten.",
    change: "Die Änderung ist fehlgeschlagen.",
    refresh: "Neu laden",
    close: "Schließen",
    retry: "Fehler erneut prüfen",
    error:
      "Synchronisierung fehlgeschlagen. Einstellungen prüfen und erneut versuchen.",
    loading: "Wird geladen…",
    closed: "Augen evtl. zu",
    review: "Prüfen",
    none: "Kein Gesicht",
    clear: "Kein Blinzeln erkannt",
    failed: "Fehler",
    pending: "Ausstehend",
    empty: "Keine Fotos in dieser Gruppe",
    done: "Bearbeitet",
    more: "Mehr anzeigen",
    note: "Kleine Gesichter können übersehen werden. Freigabe und Druck bleiben unverändert.",
  },
};
type Status = {
  available: boolean;
  revision?: string;
  owner: boolean;
  enabled: boolean;
  online?: boolean;
  checks: Check[];
};
const groups = [
  "closed",
  "review",
  "none",
  "clear",
  "failed",
  "pending",
] as const;
const btn =
  "rounded-lg border bg-background px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50";

export default function BlinkPanel({
  projectId,
  photos,
}: {
  projectId: string;
  photos: Photo[];
}) {
  const [locale, setLocale] = useState("zh");
  useEffect(() => {
    const update = () =>
      setLocale(document.documentElement.lang || navigator.language);
    const observer = new MutationObserver(update);
    update();
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["lang"],
    });
    return () => observer.disconnect();
  }, []);
  const t =
    copy[
      locale.startsWith("de") ? "de" : locale.startsWith("zh") ? "zh" : "en"
    ];
  const endpoint = "/api/projects/" + encodeURIComponent(projectId) + "/blink";
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [changeFailed, setChangeFailed] = useState(false);
  const [status, setStatus] = useState<Status>();

  const [filter, setFilter] = useState<(typeof groups)[number]>("closed");
  const [limit, setLimit] = useState(24);
  const [selected, select] = useState("");
  useEffect(() => {
    if (window.location.hash !== "#blink") return;
    setOpen(true);
    document.getElementById("blink")?.scrollIntoView();
  }, []);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (busy) return;
    let disposed = false;
    let timer: number;
    let revision = "";
    let delay = 5000;
    let failures = 0;
    let stopped = false;
    const controller = new AbortController();
    const schedule = () => {
      clearTimeout(timer);
      if (!disposed && !stopped && !document.hidden) {
        timer = window.setTimeout(read, delay);
      }
    };
    async function read() {
      if (disposed || stopped || document.hidden) return;
      try {
        const res = await fetch(endpoint + "?revision=" + revision, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) throw Error();
        const value: Status = await res.json();
        if (!disposed) {
          setStatus((old) => ({
            ...value,
            checks: value.checks ?? old?.checks ?? [],
          }));
          setError(false);
          failures = 0;
          delay =
            value.online && value.revision !== revision
              ? 5000
              : Math.min(30000, delay * 2);
          revision = value.revision || "";
          if (value.available && (!open || !value.enabled)) {
            stopped = true;
            return;
          }
        }
      } catch {
        if (disposed || controller.signal.aborted) return;
        setError(true);
        if (++failures >= 3) {
          stopped = true;
          return;
        }
        delay = 15000 * failures;
      }
      schedule();
    }
    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer);
      } else if (!stopped) {
        void read();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (!document.hidden) void read();
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [endpoint, open, busy, refresh]);

  async function change(action: "enable" | "stop" | "retry") {
    if (action === "stop" && !confirm(t.remove)) return;

    setOpen(true);
    setBusy(true);
    setChangeFailed(false);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) throw Error();
      if (action !== "retry")
        setStatus({
          ...status!,
          enabled: action === "enable",
          online: false,
          checks: [],
        });
      if (action === "stop") select("");
      setError(false);
    } catch {
      setChangeFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const byFile = new Map(status?.checks.map((c) => [c.file_id, c]));
  const rows =
    open && status?.enabled
      ? photos.flatMap((p: Photo & { displayFileId?: string }) => {
          if (
            !p.displayFileId ||
            !p.displayUrl ||
            p.uploadSource === "customer_qr"
          )
            return [];
          const c = byFile.get(p.displayFileId);
          if (!c) return [];
          const group =
            c.state === "queued" || c.state === "running" ? "pending" : c.state;
          return [{ p, c, group }];
        })
      : [];
  const shown = rows.filter((r) => r.group === filter);
  const current = rows.find((r) => r.c.file_id === selected);
  const total = rows.length;

  const done = rows.filter((r) => r.group !== "pending").length;
  return (
    <section id="blink" className="mb-4 rounded-xl border bg-card text-sm">
      <div className="flex items-center gap-3 px-4">
        <button
          className="flex min-w-0 flex-1 items-center gap-2 py-3 text-left font-medium"
          aria-expanded={open}
          disabled={busy}
          onClick={() => {
            setOpen(!open);
            select("");
          }}
        >
          <ScanFace size={18} />
          {t.title}
          {open && status?.enabled && (
            <span className="text-xs text-muted-foreground">
              {status.online ? t.online : t.offline}
            </span>
          )}
          <span className="ml-auto">{open ? "−" : "+"}</span>
        </button>
        {status?.owner && (
          <label className="flex items-center gap-3 font-medium">
            <input
              type="checkbox"
              role="switch"
              checked={status.enabled}
              disabled={busy || error || (!status.enabled && !status.available)}
              onChange={(e) =>
                void change(e.target.checked ? "enable" : "stop")
              }
              className="h-6 w-11 cursor-pointer appearance-none rounded-full bg-slate-300 p-1 transition-colors before:block before:size-4 before:rounded-full before:bg-white before:transition-transform checked:bg-blue-600 checked:before:translate-x-5 disabled:opacity-50"
            />
            <span className="sr-only">{t.title}</span>
          </label>
        )}
      </div>
      {open && (
        <div className="space-y-3 border-t p-4">
          <p className="text-muted-foreground">{t.explain}</p>
          {(error || changeFailed) && (
            <div role="alert" className="flex flex-wrap items-center gap-2">
              <span className="text-destructive">
                {error ? t.error : t.change}
              </span>
              <button
                className={btn}
                disabled={busy}
                onClick={() => {
                  setChangeFailed(false);
                  setRefresh((n) => n + 1);
                }}
              >
                {t.refresh}
              </button>
            </div>
          )}
          {!status && !error && <p>{t.loading}</p>}
          {status && !status.owner && !status.enabled && <p>{t.disabled}</p>}
          {status?.owner && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              {!status.available && !status.enabled && (
                <span role="status" className="text-muted-foreground">
                  {t.unavailable}
                </span>
              )}
              {rows.some((r) => r.group === "failed") && (
                <button
                  disabled={busy}
                  className={btn}
                  onClick={() => change("retry")}
                >
                  {t.retry}
                </button>
              )}
            </div>
          )}
          {status?.enabled && (
            <>
              <p aria-live="polite">
                {t.done} {done} / {total}
              </p>
              <p className="text-xs text-muted-foreground">{t.note}</p>
              <div className="flex flex-wrap gap-2">
                {groups.map((g) => (
                  <button
                    key={g}
                    aria-pressed={g === filter}
                    onClick={() => {
                      setFilter(g);
                      setLimit(24);
                    }}
                    className={
                      btn +
                      " aria-pressed:border-primary aria-pressed:text-primary"
                    }
                  >
                    {t[g]} {rows.filter((r) => r.group === g).length}
                  </button>
                ))}
              </div>
              {!shown.length && (
                <p className="text-muted-foreground">{t.empty}</p>
              )}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                {shown.slice(0, limit).map(({ p, c }) => (
                  <button
                    key={c.file_id}
                    onClick={() => {
                      select(c.file_id);
                      dialog.current?.showModal();
                    }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      className="aspect-[4/3] w-full rounded-md bg-muted object-contain"
                      loading="lazy"
                      src={p.thumbUrl || p.displayUrl}
                      alt=""
                    />
                    <span className="block truncate text-xs">{p.fileName}</span>
                  </button>
                ))}
              </div>
              {shown.length > limit && (
                <button className={btn} onClick={() => setLimit(limit + 24)}>
                  {t.more}
                </button>
              )}
              <dialog
                ref={dialog}
                onClose={() => select("")}
                className="fixed inset-0 m-auto max-w-[96vw] rounded-xl bg-card p-3 text-foreground backdrop:bg-black/70"
              >
                <div className="mb-2 flex items-center justify-between gap-3">
                  <span className="truncate">
                    {current?.p.fileName}{" "}
                    {current?.c.source === "local"
                      ? t.local
                      : current?.c.source === "r2"
                        ? t.remote
                        : ""}
                  </span>
                  <button
                    autoFocus
                    className={btn}
                    onClick={() => dialog.current?.close()}
                  >
                    {t.close}
                  </button>
                </div>
                {current && (
                  <div className="relative mx-auto w-fit">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      className="block max-h-[76vh] w-auto max-w-[86vw]"
                      src={current.p.displayUrl}
                      alt={current.p.fileName}
                    />
                    {current.c.boxes.map(([x, y, w, h], i) => (
                      <span
                        key={i}
                        className="absolute border-2 border-amber-400 shadow"
                        style={{
                          left: x * 100 + "%",
                          top: y * 100 + "%",
                          width: w * 100 + "%",
                          height: h * 100 + "%",
                        }}
                      />
                    ))}
                  </div>
                )}
              </dialog>
            </>
          )}
        </div>
      )}
    </section>
  );
}
