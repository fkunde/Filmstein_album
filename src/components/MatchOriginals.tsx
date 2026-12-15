"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "@/i18n/client";
import type { Photo } from "@/data/mockData";
import {
  matchCaptures,
  readLocalCapture,
  type LocalShot,
} from "@/lib/captureMatch";

const copy = {
  zh: [
    "匹配本地原片",
    "选择原片文件夹",
    "仅在本机读取拍摄信息，不上传或修改原片。请选只含原片的文件夹。",
    "已匹配",
    "待确认",
    "未找到",
    "缺少拍摄时间",
    "导出原片文件名",
    "关闭",
    "未读取到拍摄时间",
    "选择对应原片",
    "正在读取",
    "没有可识别的原片文件",
    "根据机身序列号、拍摄时间和亚秒时间匹配。信息不全时请手动确认。",
    "原片有重名，导出时将保留相对路径。",
  ],
  en: [
    "Match local originals",
    "Choose originals folder",
    "Only metadata is read locally. Files stay untouched on this device. Choose a folder with originals only.",
    "Matched",
    "Review",
    "Not found",
    "No capture time",
    "Export matched filenames",
    "Close",
    "No readable capture time",
    "Choose original",
    "Reading",
    "No supported files found",
    "Matches use camera serial number, capture time and subseconds. Confirm incomplete matches manually.",
    "Duplicate names detected. The export will include relative paths.",
  ],
  de: [
    "Lokale Originale zuordnen",
    "Ordner mit Originalen wählen",
    "Nur die Aufnahmedaten werden lokal gelesen. Deine Dateien bleiben unverändert auf diesem Gerät. Wähle einen Ordner nur mit Originalen.",
    "Zugeordnet",
    "Bitte prüfen",
    "Nicht gefunden",
    "Aufnahmezeit fehlt",
    "Dateinamen exportieren",
    "Schließen",
    "Aufnahmezeit nicht lesbar",
    "Original auswählen",
    "Lese Dateien",
    "Keine unterstützten Dateien gefunden",
    "Seriennummer und Aufnahmezeit einschließlich Sekundenbruchteilen dienen zur Zuordnung. Prüfe unvollständige Treffer selbst.",
    "Bei gleichen Dateinamen werden relative Pfade exportiert.",
  ],
};
export default function MatchOriginals({
  photos,
}: {
  photos: (Photo | undefined)[];
}) {
  const locale = useLocale();
  const t =
    copy[
      locale.startsWith("zh") ? "zh" : locale.startsWith("de") ? "de" : "en"
    ];
  const dialog = useRef<HTMLDialogElement>(null);
  const scanController = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState("");
  const [local, setLocal] = useState<LocalShot[]>();
  const [skipped, setSkipped] = useState(0);
  const [picks, setPicks] = useState<Record<number, string>>({});
  useEffect(() => () => scanController.current?.abort(), []);
  const rows = useMemo(
    () =>
      matchCaptures(
        photos.map(
          (p) =>
            p?.capture ?? (p?.capturedAt ? { time: p.capturedAt } : undefined),
        ),
        local ?? [],
      ),
    [photos, local],
  );
  const paths = rows.map((r, i) => r.match || picks[i]);
  const used = new Set(paths.filter(Boolean));
  const exportNames = Array.from(used).map((p) => p.split("/").pop()!);
  const duplicateNames =
    new Set(exportNames.map((name) => name.toLowerCase())).size !==
    exportNames.length;
  const missing = rows.filter((r) => !r.candidates.length).length;
  async function scan(files: File[]) {
    scanController.current?.abort();
    const controller = new AbortController();
    scanController.current = controller;
    const candidates = files.filter(
      (f) =>
        /\.(arw|nef|dng|cr2|cr3|raf|rw2|orf|pef|srw|tiff?|jpe?g|heic)$/i.test(
          f.name,
        ) && !f.name.startsWith("._"),
    );
    setLocal(undefined);
    setPicks({});
    setSkipped(0);
    if (!candidates.length) {
      setProgress(t[12]);
      return;
    }
    const found: LocalShot[] = [];
    for (let i = 0; i < candidates.length; i += 4) {
      if (controller.signal.aborted) return;
      if (i % 20 === 0)
        setProgress(t[11] + " " + i + " / " + candidates.length);
      await Promise.all(
        candidates.slice(i, i + 4).map(async (file) => {
          const capture = await readLocalCapture(file).catch(() => undefined);
          if (capture)
            found.push({ path: file.webkitRelativePath || file.name, capture });
        }),
      );
    }
    if (controller.signal.aborted) return;
    setProgress("");
    setSkipped(candidates.length - found.length);
    setLocal(found);
  }
  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob(
        [
          (duplicateNames ? Array.from(used) : exportNames)
            .map((p) => p.replace(/[\r\n]/g, " "))
            .join("\n"),
        ],
        { type: "text/plain;charset=utf-8" },
      ),
    );
    link.download = duplicateNames
      ? "Snapflare-paths.txt"
      : "Snapflare-originals.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  return (
    <>
      <button
        className="w-full rounded-md border p-2 font-medium hover:bg-muted"
        onClick={() => dialog.current?.showModal()}
      >
        {t[0]}
      </button>
      <dialog
        ref={dialog}
        onClose={() => {
          scanController.current?.abort();
          setProgress("");
        }}
        className="fixed inset-0 m-auto max-h-[85dvh] w-[min(94vw,740px)] rounded-2xl bg-card text-sm text-foreground shadow-xl backdrop:bg-black/50"
      >
        <header className="flex items-center justify-between border-b p-5">
          <h2 className="text-lg font-semibold">{t[0]}</h2>
          <button onClick={() => dialog.current?.close()}>{t[8]}</button>
        </header>
        <div className="space-y-4 p-5">
          <p className="text-muted-foreground">
            {t[2]} {t[13]}
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              className="rounded-lg bg-primary px-4 py-2 text-primary-foreground"
              onClick={() => dialog.current?.querySelector("input")?.click()}
            >
              {t[1]}
            </button>
            <input
              type="file"
              multiple
              hidden
              ref={(node) => {
                node?.setAttribute("webkitdirectory", "");
              }}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length) void scan(files);
              }}
            />
            {!!used.size && (
              <button
                className="rounded-lg border px-4 py-2"
                onClick={download}
              >
                {t[7]} · {used.size}
              </button>
            )}
          </div>
          {duplicateNames && <p>{t[14]}</p>}
          {progress && <p role="status">{progress}</p>}
          {!!skipped && (
            <p className="text-amber-700">
              {t[9]} · {skipped}
            </p>
          )}
          {local && (
            <>
              <div role="status" className="flex flex-wrap gap-4 font-medium">
                <span className="text-emerald-700">
                  {t[3]} {used.size}
                </span>
                <span>
                  {t[4]} {rows.length - used.size - missing}
                </span>
                <span>
                  {t[5]} {missing}
                </span>
              </div>
              <div className="max-h-[42dvh] divide-y overflow-auto">
                {rows.map(({ match, candidates }, i) => (
                  <div
                    key={i}
                    className="grid gap-2 py-3 sm:grid-cols-2 sm:items-center"
                  >
                    <span className="break-all">
                      {photos[i]?.sourceName || photos[i]?.fileName || "—"}
                    </span>
                    {match ? (
                      <span className="break-all text-emerald-700">
                        {match}
                      </span>
                    ) : candidates.length ? (
                      <select
                        aria-label={t[10] + " " + (i + 1)}
                        className="min-w-0 rounded border bg-card p-2"
                        value={picks[i] || ""}
                        onChange={(e) =>
                          setPicks({ ...picks, [i]: e.target.value })
                        }
                      >
                        <option value="">{t[10]}</option>
                        {candidates.map(({ path, capture }) => (
                          <option
                            key={path}
                            value={path}
                            disabled={used.has(path) && picks[i] !== path}
                          >
                            {path} · {capture.model}{" "}
                            {capture.time.split("T")[1]}
                            {capture.fraction && "." + capture.fraction}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-muted-foreground">
                        {photos[i]?.capture || photos[i]?.capturedAt
                          ? t[5]
                          : t[6]}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </dialog>
    </>
  );
}
