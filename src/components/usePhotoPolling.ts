"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { Photo } from "@/data/mockData";
import { changedPhotos, nextPoll, type Snapshot } from "@/lib/photoPolling";

async function read(path: string, signal: AbortSignal) {
  const res = await fetch(path, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!res.ok) throw Error("Photo status unavailable");
  return res.json();
}
function chunks(ids: string[]) {
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) batches.push(ids.slice(i, i + 100));
  return batches;
}
function params(ids: string[]) {
  const query = new URLSearchParams();
  for (const id of ids) query.append("photo", id);
  return query;
}

export function usePhotoPolling(
  id: string,
  photos: Photo[],
  setPhotos: Dispatch<SetStateAction<Photo[]>>,
) {
  const current = useRef(photos);
  useLayoutEffect(() => {
    current.current = photos;
  }, [photos]);
  const [paused, setPaused] = useState(false);
  const [retry, setRetry] = useState(0);
  const pending = photos.some(
    (p) => p.processingState && p.processingState !== "failed",
  );
  const requestSync = useRef(() => {});
  const sync = useCallback(() => requestSync.current(), []);
  const restart = useCallback(() => {
    setPaused(false);
    setRetry((v) => v + 1);
  }, []);

  useEffect(() => {
    const base = "/api/projects/" + id + "?";
    let timer: number,
      attempt = 0,
      errors = 0;
    let disposed = false,
      running = false,
      all = false,
      stopped = false;
    let start = Date.now();
    let controller: AbortController | undefined;
    let peerSyncedAt = 0;
    const channel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel(`snapflare-photo-poll:${id}`)
        : null;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (!disposed && !document.hidden)
        timer = window.setTimeout(check, delay);
    };
    if (channel) {
      channel.onmessage = (event: MessageEvent) => {
        if (disposed || !event.data || typeof event.data !== "object") return;
        const msg = event.data as {
          type?: string;
          at?: number;
          added?: Photo[];
          updated?: Photo[];
          removed?: string[];
        };
        if (msg.type === "checked" && typeof msg.at === "number") {
          peerSyncedAt = Math.max(peerSyncedAt, msg.at);
          if ((msg.updated?.length || msg.added?.length || msg.removed?.length) && !running) {
            const removedSet = new Set(msg.removed ?? []);
            const updatedMap = new Map((msg.updated ?? []).map((p) => [p.id, p]));
            setPhotos((prev) => {
              const existing = new Set(prev.map((p) => p.id));
              const added = (msg.added ?? []).filter((p) => !existing.has(p.id));
              return [
                ...added,
                ...prev.flatMap((p) =>
                  removedSet.has(p.id) ? [] : [updatedMap.get(p.id) ?? p],
                ),
              ];
            });
          }
        }
      };
    }
    function stop() {
      stopped = true;
      setPaused(true);
    }
    async function check() {
      if (disposed || running || document.hidden || stopped) return;
      if (pending && !nextPoll(start, Date.now(), attempt, errors))
        return stop();
      const full = all;
      if (!full && Date.now() - peerSyncedAt < 3500) {
        const delay = nextPoll(start, Date.now(), attempt, errors);
        if (delay) schedule(delay);
        return;
      }
      all = false;
      const known = current.current.filter(
        (p) =>
          p.projectId === id &&
          (full || (p.processingState && p.processingState !== "failed")),
      );
      if (!full && !known.length) return;
      running = true;
      controller = new AbortController();
      const signal = controller.signal;
      try {
        const rows: Snapshot[] = [];
        for (const batch of full ? [[]] : chunks(known.map((p) => p.id))) {
          const data = await read(base + "snapshot=1&" + params(batch), signal);
          if (!Array.isArray(data.rows)) throw Error();
          rows.push(...data.rows);
        }
        const { changed, removed } = changedPhotos(known, rows);
        const updates = new Map<string, Photo>();
        for (const batch of chunks(changed)) {
          const data = await read(base + params(batch), signal);
          if (!data.success || !Array.isArray(data.data?.photos)) throw Error();
          for (const photo of data.data.photos) updates.set(photo.id, photo);
        }
        if (disposed || signal.aborted) return;
        if (removed.size || updates.size) {
          const original = new Map(known.map((p) => [p.id, p]));
          const addedList = [...updates.values()].filter((p) => !original.has(p.id));
          const updatedList = [...updates.values()].filter((p) => original.has(p.id));
          setPhotos((prev) => {
            const existing = new Set(prev.map((p) => p.id));
            const added = addedList.filter((p) => !existing.has(p.id));
            return [
              ...added,
              ...prev.flatMap((p) =>
                original.get(p.id) !== p
                  ? [p]
                  : removed.has(p.id)
                    ? []
                    : [updates.get(p.id) ?? p],
              ),
            ];
          });
          channel?.postMessage({
            type: "checked",
            at: Date.now(),
            added: addedList,
            updated: updatedList,
            removed: [...removed],
          });
        } else {
          channel?.postMessage({ type: "checked", at: Date.now() });
        }
        errors = 0;
        attempt = changed.length || removed.size ? 0 : attempt + 1;
      } catch {
        if (!signal.aborted) errors++;
        all = all || full;
      } finally {
        running = false;
        if (!disposed && !document.hidden) {
          if (errors >= 4) stop();
          else if (all && !errors) schedule(400);
          else if (pending || all) {
            const delay = nextPoll(start, Date.now(), attempt, errors);
            if (delay) schedule(delay);
            else stop();
          }
        }
      }
    }
    requestSync.current = () => {
      if (!pending && !running && !all) start = Date.now();
      all = true;
      if (!running && !stopped) schedule(400);
    };
    function visibility() {
      if (document.hidden) {
        clearTimeout(timer);
        controller?.abort();
      } else if (pending || all) schedule(250);
    }
    document.addEventListener("visibilitychange", visibility);
    if (pending) schedule(4000);
    return () => {
      disposed = true;
      requestSync.current = () => {};
      controller?.abort();
      clearTimeout(timer);
      channel?.close();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [id, pending, retry, setPhotos]);
  return { sync, restart, paused };
}
