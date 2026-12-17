"use client";
import MatchOriginals from "./MatchOriginals";

import { useEffect, useRef, useState } from "react";
import { Heart, RefreshCw, X } from "lucide-react";
import { useTranslator } from "@/i18n/client";
import type { Photo } from "@/data/mockData";
import type { Submission } from "@/lib/clientSelections";

type Draft = { token: string; name: string; notes: Record<string, string>; sent?: string };
export function useSelectionDraft(id?: string) {
  const key = "snapflare:picks:" + id;
  const [stored, setStored] = useState<{ key: string; draft: Draft }>();
  const draft = stored?.key === key ? stored.draft : undefined;
  useEffect(() => {
    if (!id) return;
    let current = true;
    Promise.resolve().then(() => {
      if (!current) return;
      let value: Draft | undefined;
      try {
        value = JSON.parse(localStorage.getItem(key) ?? "null");
      } catch {}
      setStored({
        key,
        draft: value?.token && value.notes ? value : { token: crypto.randomUUID(), notes: {}, name: "" },
      });
    });
    return () => {
      current = false;
    };
  }, [id, key]);
  function save(next: Draft) {
    setStored({ key, draft: next });
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
  }
  function toggle(photo: Photo) {
    if (!draft) return;
    const notes = { ...draft.notes };
    if (Object.hasOwn(notes, photo.id)) delete notes[photo.id];
    else notes[photo.id] = "";
    save({ ...draft, notes });
  }
  return { draft, save, toggle };
}

export function MyPicks({
  id,
  photos,
  draft,
  save,
  toggle,
}: {
  id: string;
  photos: Photo[];
  draft: Draft;
  save: (d: Draft) => void;
  toggle: (p: Photo) => void;
}) {
  const tr = useTranslator();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const selected = photos.filter((p) => Object.hasOwn(draft.notes, p.id));
  const items = selected.map((p) => ({ id: p.id, note: draft.notes[p.id] }));
  const signature = JSON.stringify([draft.name, items.slice().sort((a, b) => a.id.localeCompare(b.id))]);
  const sent = draft.sent === signature;
  const missing = Object.keys(draft.notes).length - selected.length;
  async function submit() {
    if (
      !confirm(
        tr("Send this selection to the photographer? This replaces your previous submission from this browser."),
      )
    )
      return;
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch("/api/projects/" + id + "/selections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: draft.name, token: draft.token, items }),
      });
      if (!res.ok || !(await res.json()).success) throw Error();
      save({ ...draft, sent: signature });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full border border-gallery-line bg-gallery-surface px-4 py-2 text-sm font-medium text-gallery-ink shadow-xs transition-colors hover:bg-gallery-paper-deep"
        onClick={() => dialog.current?.showModal()}
      >
        <Heart size={16} className={selected.length ? "fill-rose-500 text-rose-500" : ""} />
        {tr("My selection")} · <span className="tabular-nums">{selected.length}</span>
      </button>
      <dialog
        ref={dialog}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-dvh w-[480px] max-w-full bg-gallery-surface text-gallery-ink shadow-float backdrop:bg-gallery-night/50"
      >
        <div className="flex h-full flex-col">
          <header className="flex items-center justify-between border-b border-gallery-line p-5">
            <h2 className="text-lg font-semibold tabular-nums">
              {tr("My selection")} · {selected.length}
            </h2>
            <button
              disabled={busy}
              aria-label={tr("Close")}
              className="grid size-8 cursor-pointer place-items-center rounded-sm text-gallery-stone hover:bg-gallery-paper-deep hover:text-gallery-ink"
              onClick={() => dialog.current?.close()}
            >
              <X size={18} />
            </button>
          </header>
          <fieldset disabled={busy} className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
            <p className="text-sm text-gallery-stone">
              {tr("Tap a heart to add a photo. Your draft stays in this browser until you submit it.")}
            </p>
            {!!missing && (
              <p className="text-sm text-amber-700">
                {tr("Some photos are locked or unavailable. Only visible photos will be submitted.")}
              </p>
            )}
            {selected.map((p) => (
              <div key={p.id} className="flex gap-3 border-t border-gallery-line pt-4">
                <img
                  className="size-20 rounded-md object-cover ring-1 ring-black/[0.08]"
                  alt={p.fileName}
                  src={p.thumbUrl || p.displayUrl || p.url}
                />
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex justify-between gap-2">
                    <span className="truncate text-sm font-medium tabular-nums">{p.fileName}</span>
                    <button
                      aria-label={tr("Remove") + " " + p.fileName}
                      className="cursor-pointer"
                      onClick={() => toggle(p)}
                    >
                      <Heart size={18} className="fill-rose-500 text-rose-500" />
                    </button>
                  </div>
                  <textarea
                    aria-label={tr("Retouching notes") + " " + p.fileName}
                    className="w-full rounded-md border border-gallery-line bg-gallery-paper p-2 text-sm text-gallery-ink focus:border-tech-blue focus:outline-none"
                    rows={2}
                    placeholder={tr("Retouching notes (optional)")}
                    maxLength={500}
                    value={draft.notes[p.id]}
                    onChange={(e) => save({ ...draft, notes: { ...draft.notes, [p.id]: e.target.value } })}
                  />
                </div>
              </div>
            ))}
          </fieldset>
          <footer className="space-y-3 border-t border-gallery-line p-5 text-sm">
            <label className="grid gap-1.5 font-medium">
              {tr("Your name or nickname")}
              <input
                className="studio-field"
                disabled={busy}
                maxLength={80}
                value={draft.name}
                onChange={(e) => save({ ...draft, name: e.target.value })}
              />
            </label>
            {failed && (
              <p role="alert" className="text-destructive">
                {tr("Submission failed. Refresh the gallery and try again.")}
              </p>
            )}
            {selected.length > 1000 && <p>{tr("Select up to 1,000 photos.")}</p>}
            <button
              className="landing-button w-full"
              onClick={submit}
              disabled={busy || sent || !draft.name.trim() || !items.length || items.length > 1000}
            >
              {tr(sent ? "Selection submitted" : busy ? "Submitting…" : "Submit selection")}
            </button>
          </footer>
        </div>
      </dialog>
    </>
  );
}

export function PicksPanel({
  deliver,
  projectId,
  enabled,
  setEnabled,
  lists,
  setLists,
  active,
  choose,
  photos,
  refresh,
}: {
  projectId: string;
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  lists: Submission[];
  setLists: (lists: Submission[]) => void;
  active: string;
  choose: (id: string) => void;
  photos: Photo[];
  refresh: number;
  deliver: (list: Submission) => void;
}) {
  const tr = useTranslator();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tick, reload] = useState(0);
  const url = "/api/projects/" + projectId + "/selections";
  const list = lists.find((l) => l.id === active);
  const byId = new Map(photos.map((p) => [p.id, p]));
  useEffect(() => {
    let current = true;
    fetch(url, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const data = await r.json();
        if (current) {
          setLists(data.lists);
          setFailed(false);
        }
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [url, setLists, tick, refresh]);
  async function patch(body: object) {
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw Error();
      const data = await res.json();
      if (data.list) setLists(lists.map((l) => (l.id === data.list.id ? data.list : l)));
      else setEnabled(data.enabled);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  function download() {
    if (!list) return;
    const names = list.items
      .map((i) => byId.get(i.id))
      .flatMap((p) => (p ? [(p.sourceName || p.fileName).replace(/[\r\n]/g, " ")] : []));
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([names.join("\n")], { type: "text/plain;charset=utf-8" }));
    link.download = "Snapflare-" + list.id.slice(0, 8) + ".txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  return (
    <section className="space-y-2 text-xs">
      <div className="flex items-center gap-1.5">
        <label className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2.5 rounded-sm border border-gallery-line bg-gallery-surface px-3 text-[13px] font-medium text-gallery-ink transition-colors hover:border-gallery-ink/20">
          <span className="flex min-w-0 items-center gap-2">
            <span
              className={`size-1.5 shrink-0 rounded-full transition-colors ${
                enabled ? "bg-status-online" : "bg-gallery-line"
              }`}
              aria-hidden="true"
            />
            <span className="truncate">{tr("Client selections")}</span>
          </span>
          <input
            className="sf-switch"
            type="checkbox"
            role="switch"
            disabled={busy}
            checked={enabled}
            onChange={(e) => void patch({ enabled: e.target.checked })}
          />
        </label>
        {enabled ? (
          <button
            type="button"
            disabled={busy}
            aria-label={tr("Refresh selections")}
            title={tr("Refresh selections")}
            className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-sm border border-gallery-line bg-gallery-surface text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink disabled:opacity-50"
            onClick={() => reload((v) => v + 1)}
          >
            <RefreshCw size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {failed ? (
        <p role="alert" className="px-1 text-destructive">
          {tr("Could not sync selections. Refresh and try again.")}
        </p>
      ) : null}
      {enabled && !lists.length ? (
        <p className="px-1 text-gallery-stone">{tr("No selections submitted yet.")}</p>
      ) : null}
      {!!lists.length && (
        <select
          aria-label={tr("Filter by client")}
          className="min-h-9 w-full rounded-sm border border-gallery-line bg-gallery-surface px-2.5 text-[13px] text-gallery-ink focus:border-tech-blue focus:outline-none"
          value={active}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">{tr("All photos")}</option>
          {lists.map((l) => (
            <option key={l.id} value={l.id}>
              {l.client_name} · {l.items.length} · {l.id.slice(0, 5)}
            </option>
          ))}
        </select>
      )}
      {list ? (
        <div className="space-y-2 rounded-sm border border-gallery-line bg-gallery-surface p-2.5">
          <p className="text-gallery-stone tabular-nums">
            {new Date(list.submitted_at).toLocaleString()} · {tr("Retouched")}{" "}
            {list.items.filter((i) => i.done).length}/{list.items.length}
          </p>
          <button
            type="button"
            className="studio-tool w-full justify-center"
            onClick={download}
          >
            {tr("Export original filenames")} ↓
          </button>
          <MatchOriginals
            key={list.id + list.submitted_at}
            photos={list.items.map((item) => byId.get(item.id))}
          />
          <button
            type="button"
            className="landing-button landing-button-sm w-full"
            onClick={() => deliver(list)}
          >
            {tr("Upload retouched versions")}
          </button>
          <div className="max-h-72 divide-y divide-gallery-line overflow-auto pt-1">
            {list.items.map((item) => {
              const p = byId.get(item.id);
              return (
                <div key={item.id} className="space-y-1.5 py-2.5">
                  <div className="flex items-center gap-2">
                    {p ? (
                      <img
                        src={p.thumbUrl || p.displayUrl || p.url}
                        className="size-9 rounded-sm object-cover ring-1 ring-black/[0.08]"
                        alt=""
                      />
                    ) : null}
                    <span className="break-all font-medium text-gallery-ink tabular-nums">
                      {p?.sourceName || p?.fileName || tr("Photo unavailable")}
                    </span>
                  </div>
                  {item.note ? (
                    <p className="whitespace-pre-wrap break-words rounded-sm bg-gallery-paper-deep p-2 text-gallery-ink">
                      {item.note}
                    </p>
                  ) : null}
                  {p ? (
                    <label className="flex cursor-pointer items-center gap-2 text-gallery-stone">
                      <input
                        disabled={busy}
                        type="checkbox"
                        className="accent-tech-blue"
                        checked={item.done}
                        onChange={(e) =>
                          void patch({
                            listId: list.id,
                            revision: list.revision,
                            photoId: item.id,
                            done: e.target.checked,
                          })
                        }
                      />
                      {tr("Retouching complete")}
                    </label>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}
