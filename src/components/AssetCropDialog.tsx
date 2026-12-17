"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Move, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslator } from "@/i18n/client";
import { Button } from "@/components/ui/button";
import type { AlbumPickableAssetType, NormalizedCropRect } from "@/lib/projectCover";

interface AssetCropDialogProps {
  open: boolean;
  assetType: AlbumPickableAssetType;
  imageSrc: string;
  fileName?: string;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (crop: NormalizedCropRect) => void;
}

const ASSET_FRAME_CONFIG: Record<
  AlbumPickableAssetType,
  {
    titleKey: string;
    ratioLabel: string;
    sizeLabel: string;
    aspectRatio: number;
    frameClassName: string;
  }
> = {
  cover: {
    titleKey: "Adjust Cover Framing",
    ratioLabel: "1:1",
    sizeLabel: "500 × 500 px",
    aspectRatio: 1,
    frameClassName: "w-[min(320px,calc(100vw-4rem))] aspect-square",
  },
  banner: {
    titleKey: "Adjust Banner Framing",
    ratioLabel: "16:9",
    sizeLabel: "1500 × 844 px",
    aspectRatio: 1500 / 844,
    frameClassName: "w-[min(520px,calc(100vw-4rem))] aspect-[1500/844]",
  },
  splash_poster: {
    titleKey: "Adjust Splash Poster Framing",
    ratioLabel: "9:16",
    sizeLabel: "1500 × 2668 px",
    aspectRatio: 1500 / 2668,
    frameClassName: "h-[min(420px,calc(100dvh-21rem))] min-h-[260px] aspect-[1500/2668]",
  },
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export default function AssetCropDialog({
  open,
  assetType,
  imageSrc,
  fileName,
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: AssetCropDialogProps) {
  const tr = useTranslator();
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [imageError, setImageError] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef<{ pointerId: number; startX: number; startY: number; panX: number; panY: number } | null>(null);

  const config = ASSET_FRAME_CONFIG[assetType];

  useEffect(() => {
    if (!open) return;
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setNaturalSize(null);
    setImageError(false);
    setDragging(false);
    dragOriginRef.current = null;
  }, [open, imageSrc, assetType]);

  useEffect(() => {
    if (!open) return;
    const node = frameRef.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setFrameSize({ width: rect.width, height: rect.height });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, assetType]);

  const metrics = useMemo(() => {
    if (!naturalSize || frameSize.width <= 0 || frameSize.height <= 0) {
      return { renderW: 0, renderH: 0, maxPanX: 0, maxPanY: 0 };
    }
    const baseScale = Math.max(frameSize.width / naturalSize.width, frameSize.height / naturalSize.height);
    const renderW = naturalSize.width * baseScale * zoom;
    const renderH = naturalSize.height * baseScale * zoom;
    const maxPanX = Math.max(0, (renderW - frameSize.width) / 2);
    const maxPanY = Math.max(0, (renderH - frameSize.height) / 2);
    return { renderW, renderH, maxPanX, maxPanY };
  }, [naturalSize, frameSize, zoom]);

  const clampedPan = useMemo(
    () => ({
      x: clamp(pan.x, -metrics.maxPanX, metrics.maxPanX),
      y: clamp(pan.y, -metrics.maxPanY, metrics.maxPanY),
    }),
    [pan.x, pan.y, metrics.maxPanX, metrics.maxPanY],
  );

  const applyZoom = useCallback(
    (nextZoomRaw: number) => {
      const nextZoom = clamp(Number(nextZoomRaw.toFixed(2)), 1, 3);
      setZoom((prevZoom) => {
        if (prevZoom === nextZoom || !naturalSize || frameSize.width <= 0 || frameSize.height <= 0) {
          return nextZoom;
        }
        const ratio = nextZoom / prevZoom;
        const baseScale = Math.max(frameSize.width / naturalSize.width, frameSize.height / naturalSize.height);
        const nextW = naturalSize.width * baseScale * nextZoom;
        const nextH = naturalSize.height * baseScale * nextZoom;
        const nextMaxX = Math.max(0, (nextW - frameSize.width) / 2);
        const nextMaxY = Math.max(0, (nextH - frameSize.height) / 2);
        setPan((curr) => ({
          x: clamp(curr.x * ratio, -nextMaxX, nextMaxX),
          y: clamp(curr.y * ratio, -nextMaxY, nextMaxY),
        }));
        return nextZoom;
      });
    },
    [frameSize.height, frameSize.width, naturalSize],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onCancel();
        return;
      }
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
      if ((e.target as Element)?.closest?.("input,textarea,select")) return;
      e.preventDefault();
      const step = e.shiftKey ? 24 : 8;
      setPan((curr) => ({
        x: clamp(
          curr.x + (e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0),
          -metrics.maxPanX,
          metrics.maxPanX,
        ),
        y: clamp(
          curr.y + (e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0),
          -metrics.maxPanY,
          metrics.maxPanY,
        ),
      }));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onCancel, metrics.maxPanX, metrics.maxPanY]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (busy || !naturalSize) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragOriginRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      panX: clampedPan.x,
      panY: clampedPan.y,
    };
    setDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || origin.pointerId !== e.pointerId) return;
    const dx = e.clientX - origin.startX;
    const dy = e.clientY - origin.startY;
    setPan({
      x: clamp(origin.panX + dx, -metrics.maxPanX, metrics.maxPanX),
      y: clamp(origin.panY + dy, -metrics.maxPanY, metrics.maxPanY),
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || origin.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragOriginRef.current = null;
    setDragging(false);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (busy || !naturalSize) return;
    e.preventDefault();
    const delta = -e.deltaY * 0.0018;
    applyZoom(zoom + delta);
  };

  const handleConfirm = () => {
    if (!naturalSize || metrics.renderW <= 0 || metrics.renderH <= 0) return;
    const imgLeft = (frameSize.width - metrics.renderW) / 2 + clampedPan.x;
    const imgTop = (frameSize.height - metrics.renderH) / 2 + clampedPan.y;
    const visLeft = Math.max(0, -imgLeft);
    const visTop = Math.max(0, -imgTop);
    const crop: NormalizedCropRect = {
      x: clamp(visLeft / metrics.renderW, 0, 0.98),
      y: clamp(visTop / metrics.renderH, 0, 0.98),
      width: clamp(frameSize.width / metrics.renderW, 0.02, 1),
      height: clamp(frameSize.height / metrics.renderH, 0.02, 1),
    };
    onConfirm(crop);
  };

  if (!open) return null;

  const imgLeft = (frameSize.width - metrics.renderW) / 2 + clampedPan.x;
  const imgTop = (frameSize.height - metrics.renderH) / 2 + clampedPan.y;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-3 backdrop-blur-sm sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr(config.titleKey)}
        className="sf-dialog-in flex max-h-[calc(100dvh-1.5rem)] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white text-neutral-900 shadow-float"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-base font-semibold tracking-[-0.015em] text-neutral-900">
                {tr(config.titleKey)}
              </h3>
              <span className="rounded-sm bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-neutral-600">
                {config.ratioLabel} · {config.sizeLabel}
              </span>
            </div>
            <p className="mt-0.5 truncate text-xs text-neutral-500">
              {fileName ? `${fileName} · ` : ""}
              {tr("Drag the preview to reposition, or zoom to fine-tune the frame.")}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={tr("Close")}
            onClick={onCancel}
            className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-sm text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Neutral color-accurate interactive crop stage */}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto bg-neutral-100 px-4 py-6 sm:px-8 sm:py-8">
          <div
            ref={frameRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onWheel={handleWheel}
            className={`relative select-none touch-none overflow-hidden rounded-md bg-neutral-200 shadow-md ring-1 ring-black/15 ${config.frameClassName} ${
              dragging ? "cursor-grabbing" : "cursor-grab"
            }`}
          >
            {imageError ? (
              <div className="flex h-full w-full items-center justify-center px-4 text-center text-xs text-neutral-600">
                {tr("Could not load preview image.")}
              </div>
            ) : (
              <>
                {!naturalSize ? (
                  <div className="flex h-full w-full items-center justify-center text-neutral-500">
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                ) : null}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imageSrc}
                  alt={fileName || tr(config.titleKey)}
                  draggable={false}
                  onLoad={(e) => {
                    const el = e.currentTarget;
                    if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                      setNaturalSize({ width: el.naturalWidth, height: el.naturalHeight });
                    }
                  }}
                  onError={() => setImageError(true)}
                  style={
                    naturalSize && metrics.renderW > 0
                      ? {
                          width: `${metrics.renderW}px`,
                          height: `${metrics.renderH}px`,
                          transform: `translate3d(${imgLeft}px, ${imgTop}px, 0)`,
                        }
                      : { opacity: 0, width: "100%", height: "100%" }
                  }
                  className="pointer-events-none absolute top-0 left-0 max-w-none select-none"
                />
              </>
            )}

            {/* Rule-of-thirds composition grid */}
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 transition-opacity duration-150 ${
                dragging ? "opacity-85" : "opacity-35"
              }`}
            >
              <div className="absolute inset-y-0 left-1/3 w-px bg-white/70 shadow-[0_0_2px_rgba(0,0,0,0.55)]" />
              <div className="absolute inset-y-0 left-2/3 w-px bg-white/70 shadow-[0_0_2px_rgba(0,0,0,0.55)]" />
              <div className="absolute inset-x-0 top-1/3 h-px bg-white/70 shadow-[0_0_2px_rgba(0,0,0,0.55)]" />
              <div className="absolute inset-x-0 top-2/3 h-px bg-white/70 shadow-[0_0_2px_rgba(0,0,0,0.55)]" />
            </div>

            {/* Subtle drag signifier pill */}
            {naturalSize && !dragging ? (
              <div className="pointer-events-none absolute bottom-2.5 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-sm">
                <Move className="h-3 w-3" aria-hidden="true" />
                {tr("Drag to position")}
              </div>
            ) : null}
          </div>
          {error ? (
            <p role="alert" className="mt-3 max-w-md rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-center text-xs font-medium text-red-700">
              {error}
            </p>
          ) : null}
        </div>

        {/* Zoom controls & actions */}
        <div className="flex flex-col gap-3 border-t border-neutral-200 bg-white px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-1 items-center gap-2.5">
            <button
              type="button"
              disabled={busy || zoom <= 1}
              aria-label={tr("Zoom out")}
              onClick={() => applyZoom(zoom - 0.15)}
              className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-sm border border-neutral-200 bg-white text-neutral-800 transition-colors hover:bg-neutral-100 disabled:opacity-40"
            >
              <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <input
              type="range"
              min={1}
              max={3}
              step={0.05}
              value={zoom}
              disabled={busy || !naturalSize}
              aria-label={tr("Zoom")}
              onChange={(e) => applyZoom(Number(e.target.value))}
              className="h-1.5 w-full max-w-[200px] cursor-pointer accent-neutral-900"
            />
            <button
              type="button"
              disabled={busy || zoom >= 3}
              aria-label={tr("Zoom in")}
              onClick={() => applyZoom(zoom + 0.15)}
              className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-sm border border-neutral-200 bg-white text-neutral-800 transition-colors hover:bg-neutral-100 disabled:opacity-40"
            >
              <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span className="w-11 text-xs font-medium tabular-nums text-neutral-500">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              disabled={busy || (zoom === 1 && clampedPan.x === 0 && clampedPan.y === 0)}
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-sm px-2 text-xs font-medium text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 disabled:opacity-40"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              {tr("Reset")}
            </button>
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}>
              {tr("Cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || !naturalSize || imageError}
              onClick={handleConfirm}
              className="bg-neutral-900 text-white hover:bg-neutral-800"
            >
              {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
              {busy ? tr("Applying…") : tr("Apply framing")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
