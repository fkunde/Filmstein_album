"use client";

import PublishStrategyField from "./PublishStrategyField"
import {publishStrategy, type PublishStrategy} from "@/lib/publishStrategy"
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslator } from "@/i18n/client";
import type { Project } from "@/data/mockData";
import { liveCadence } from "@/lib/liveCadence";

export default function LivePanel({
  project,
  sync,
  refresh,
}: {
  project: Project;
  sync: (strategy: PublishStrategy) => void;
  refresh: () => void;
}) {
  const tr = useTranslator();
  const strategy = publishStrategy(project.visual_settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [offline, setOffline] = useState(false);
  const changed = useEffectEvent(refresh);

  useEffect(() => {
    const controller = new AbortController();
    const next = liveCadence(10000, 60000);
    let previous: string | undefined;
    let timer: number,
      running = false;
    async function read() {
      if (document.hidden || controller.signal.aborted || running) return;
      running = true;
      let revision: string | undefined;
      try {
        const res = await fetch("/api/projects/" + project.id + "/live?digest=1", {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        if (!res.ok) throw Error();
        const data = await res.json();
        if (typeof data.revision !== "string") throw Error();
        if (controller.signal.aborted) return;
        revision = data.revision;
        if (previous !== undefined && previous !== revision) changed();
        previous = revision;
        setOffline(false);
      } catch {
        if (!controller.signal.aborted) setOffline(true);
      } finally {
        running = false;
        if (!controller.signal.aborted && !document.hidden)
          timer = window.setTimeout(read, next(revision));
      }
    }
    function resume() {
      clearTimeout(timer);
      if (!document.hidden) void read();
    }
    document.addEventListener("visibilitychange", resume);
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [project.id]);

  async function change(value: PublishStrategy) {
    setBusy(true);
    setError(false);
    try {
      const res = await fetch("/api/projects/" + project.id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visual_settings: { auto_publish: value !== "manual", publish_strategy: value } }),
      });
      if (!res.ok) throw Error();
      sync(value);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1.5">
      <PublishStrategyField value={strategy} onChange={change} disabled={busy} />
      {(error || offline) ? (
        <p role="alert" className="px-1 text-xs leading-5 text-destructive">
          {tr(
            error
              ? "Could not save publishing preferences. Please try again."
              : "Statistics unavailable. Retrying…",
          )}
        </p>
      ) : null}
    </div>
  );
}
