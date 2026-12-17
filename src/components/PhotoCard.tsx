"use client";

import { Stars, type EditReview } from "./BridgeTools";
import { useTranslator } from "@/i18n/client";
import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Maximize2, Download, Heart, Loader2 } from "lucide-react";
import type { Photo } from "@/data/mockData";
import { colorLabelMap } from "@/data/mockData";
import { useToast } from "@/components/ui/ToastProvider";
import { getAiCullBadge, getAiCullBadgeClass } from "@/lib/aiCullDisplay";
import { cn } from "@/lib/utils";

interface PhotoCardProps {
  photo: Photo;
  pick?: () => void;
  onClick?: () => void;
  review?: boolean;
  editReview?: EditReview;
  hiddenNames?: boolean;
  onDoubleClick?: () => void;
  selected?: boolean;
  onSelect?: (selected: boolean, range: boolean) => void;
  selectionMode?: boolean;
  variant?: "gallery" | "overlay";
  hideStatusBadge?: boolean;
  hideMetaOverlay?: boolean;
  hideDownloadButton?: boolean;
  clientDownloadMode?: boolean;
  forceSquare?: boolean;
  onToggleAdminColorTag?: (
    photoId: string,
    color: Exclude<keyof typeof colorLabelMap, "none">,
  ) => void;
  onPrint?: () => void;
}

const PhotoCard = ({
  photo,
  pick,
  onClick,
  onDoubleClick,
  review = false,
  editReview,
  hiddenNames,
  selected,
  onSelect,
  selectionMode = false,
  variant = "gallery",
  hideDownloadButton = false,
  clientDownloadMode = false,
  forceSquare = false,
  onToggleAdminColorTag,
  onPrint,
}: PhotoCardProps) => {
  const tr = useTranslator();
  const { toast } = useToast();
  const adminColorTags = photo.adminColorTags ?? [];
  const isEdited = (photo.versionCount || 1) > 1;
  const [showDownloadMenu, setShowDownloadMenu] = useState(false);
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showDownloadMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setShowDownloadMenu(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showDownloadMenu]);

  const handleCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onSelect?.(!selected, e.shiftKey);
  };

  const openDownload = async (
    variantName:
      | "current"
      | "retouched-original"
      | "original"
      | "client-display"
      | "client-original",
  ) => {
    const url = clientDownloadMode
      ? `/api/photos/${photo.id}/client-render?mode=${
          variantName === "client-display" ? "preview" : "download"
        }&disposition=attachment`
      : `/api/photos/${photo.id}/download?variant=${variantName}`;
    const check = await fetch(url, { method: "HEAD" });
    if (!check.ok) {
      toast({ variant: "error", title: tr("Download failed") });
      setShowDownloadMenu(false);
      return;
    }

    const a = document.createElement("a");
    a.href = url;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setShowDownloadMenu(false);
  };

  const aiCullBadge = getAiCullBadge(photo.aiCull);
  const hasRetouchedOriginal = Boolean(
    photo.retouchedOriginalUrl && photo.retouchedOriginalUrl !== photo.originalUrl,
  );

  const imageSrc = (
    (photo as Photo & { thumbUrl?: string; displayUrl?: string }).thumbUrl ||
    photo.url ||
    ""
  ).trim();
  const uploadedAt = photo.uploadedAt ? new Date(photo.uploadedAt).toLocaleString() : "Unknown time";
  const printStatusLabel =
    photo.printCode || photo.printCount || photo.lastPrintedAt
      ? photo.printCount && photo.printCount > 0
        ? `Printed ${photo.printCount} time${photo.printCount === 1 ? "" : "s"}`
        : "Not printed yet"
      : "";
  const isImageUnavailable = !imageSrc || failedImageSrc === imageSrc;
  const isStillProcessing = Boolean(photo.processingState) && photo.processingState !== "failed";
  const isProcessingPlaceholder =
    isStillProcessing ||
    (photo.processingState === "failed" && (isImageUnavailable || photo.isPlaceholder));
  const isPendingVisual = isProcessingPlaceholder || isImageUnavailable;
  const processingLabel =
    photo.processingMessage ||
    (photo.processingState === "failed"
      ? "Processing failed"
      : photo.processingState === "uploaded"
        ? "Upload completed"
        : photo.processingState === "processing"
          ? "Generating previews..."
          : "Uploading...");
  const unavailableLabel =
    photo.processingMessage ||
    (photo.processingState === "failed"
      ? "Processing failed"
      : photo.processingState
        ? processingLabel
        : "Preview not ready yet");

  const heart =
    pick && !isPendingVisual ? (
      <button
        type="button"
        aria-label={tr("My selection") + " " + photo.fileName}
        aria-pressed={!!photo.clientMarked}
        className="absolute right-2 top-2 z-20 rounded-full bg-black/50 p-2 text-white transition-colors hover:bg-black/70"
        onClick={(e) => {
          e.stopPropagation();
          pick();
        }}
      >
        <Heart size={17} className={photo.clientMarked ? "fill-rose-500 text-rose-500" : ""} />
      </button>
    ) : null;

  if (variant === "overlay") {
    return (
      <div
        className={cn(
          "group relative overflow-hidden bg-gallery-paper-deep ring-1 ring-black/[0.08] transition-shadow duration-200 hover:shadow-float",
          forceSquare ? "aspect-square rounded-none" : "rounded-none",
          onClick && !isPendingVisual ? "cursor-pointer" : "cursor-default",
        )}
        onClick={isPendingVisual ? undefined : onClick}
      >
        <div className={cn("overflow-hidden", forceSquare ? "aspect-square" : "")}>
          {isPendingVisual ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gallery-paper-deep px-4 text-center">
              {photo.processingState === "failed" ? (
                <AlertCircle className="h-7 w-7 text-destructive" />
              ) : (
                <Loader2 className="h-7 w-7 animate-spin text-tech-blue" />
              )}
              <p className="text-xs text-gallery-stone">{unavailableLabel}</p>
            </div>
          ) : (
            <img
              src={imageSrc}
              alt={photo.fileName}
              className={cn(
                "h-full w-full transition-transform duration-300 ease-studio-out group-hover:scale-[1.03]",
                forceSquare ? "object-cover" : "object-contain bg-gallery-paper-deep",
              )}
              loading="lazy"
              onError={() => setFailedImageSrc(imageSrc)}
            />
          )}
        </div>

        {selected ? <div className="pointer-events-none absolute inset-0 z-10 bg-tech-blue/15" /> : null}

        {heart ||
          (photo.clientMarked ? (
            <div className="absolute right-2 top-2 z-20 rounded-full bg-black/45 p-1 text-white">
              <Heart className="h-3.5 w-3.5 fill-current text-rose-400" />
            </div>
          ) : null)}

        {onSelect !== undefined ? (
          <button
            type="button"
            aria-pressed={selected}
            aria-label={photo.fileName}
            onClick={handleCheckboxClick}
            className={cn(
              "absolute bottom-2 right-2 z-20 flex h-8 w-8 items-center justify-center rounded-sm border transition-[opacity,background-color,transform] duration-150 active:scale-[0.95]",
              selected
                ? "border-tech-blue bg-tech-blue opacity-100"
                : selectionMode
                  ? "border-white/80 bg-gallery-night/45 opacity-100 backdrop-blur-sm"
                  : "border-white/70 bg-gallery-night/45 opacity-80 backdrop-blur-sm group-hover:opacity-100",
            )}
          >
            {selected ? <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} /> : null}
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "group min-w-0 overflow-visible bg-gallery-surface transition-shadow duration-150",
        review ? "rounded-md" : forceSquare ? "rounded-none" : "rounded-md",
        selected
          ? "ring-2 ring-tech-blue shadow-sm"
          : "ring-1 ring-black/[0.08] hover:ring-black/[0.16] hover:shadow-float",
      )}
    >
      <div
        className={cn(
          "relative overflow-hidden bg-gallery-paper-deep",
          review
            ? forceSquare
              ? "aspect-square rounded-t-md"
              : "aspect-[3/2] rounded-t-md"
            : forceSquare
              ? "aspect-square rounded-none"
              : "aspect-[3/2] rounded-t-md",
          onClick && !isPendingVisual ? (review ? "cursor-zoom-in" : "cursor-pointer") : "cursor-default",
        )}
        onDoubleClick={
          review && !isPendingVisual
            ? (e) => {
                if (!(e.target as Element).closest("button")) onDoubleClick?.();
              }
            : undefined
        }
        title={review && !isPendingVisual ? tr("Click to preview") : undefined}
        onClick={isPendingVisual ? undefined : onClick}
      >
        {isPendingVisual ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-gallery-paper-deep px-4 text-center">
            {photo.processingState === "failed" ? (
              <AlertCircle className="h-7 w-7 text-destructive" />
            ) : (
              <Loader2 className="h-7 w-7 animate-spin text-tech-blue" />
            )}
            <div className="space-y-0.5">
              <p className="line-clamp-2 text-xs font-medium text-gallery-ink">{photo.fileName}</p>
              <p className="text-[11px] text-gallery-stone">{unavailableLabel}</p>
            </div>
          </div>
        ) : (
          <img
            src={imageSrc}
            alt={photo.fileName}
            className={cn(
              "h-full w-full transition-transform duration-300 ease-studio-out",
              review && !forceSquare ? "object-contain" : "object-cover",
              !review && !selected ? "group-hover:scale-[1.02]" : "",
            )}
            loading="lazy"
            onError={() => setFailedImageSrc(imageSrc)}
          />
        )}

        {selected ? (
          <div className="pointer-events-none absolute inset-0 z-10 bg-tech-blue/10" />
        ) : null}

        {/* Top-left selection checkbox (matches Lovable studio spatial rhythm) */}
        {onSelect !== undefined ? (
          <button
            type="button"
            aria-pressed={selected}
            aria-label={photo.fileName}
            onClick={handleCheckboxClick}
            className={cn(
              "absolute top-2 left-2 z-20 grid size-6 cursor-pointer place-items-center rounded-sm border shadow-xs transition-[opacity,background-color,transform] duration-150 active:scale-[0.94]",
              review && !selectionMode && !selected && "sf-photo-check",
              selected
                ? "border-tech-blue bg-tech-blue text-white opacity-100"
                : "border-white/80 bg-gallery-night/35 text-white backdrop-blur-sm opacity-90 group-hover:opacity-100",
            )}
          >
            {selected ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : null}
          </button>
        ) : null}

        {/* Top-right expand-to-review button (visible on hover/focus/touch) */}
        {review && !isPendingVisual ? (
          <button
            type="button"
            aria-label={tr("Review photo") + " " + photo.fileName}
            onClick={(e) => {
              e.stopPropagation();
              onDoubleClick?.();
            }}
            className="absolute top-2 right-2 z-30 grid size-7 cursor-pointer place-items-center rounded-sm bg-gallery-night/50 text-white backdrop-blur-sm opacity-0 transition-[opacity,background-color] duration-150 hover:bg-gallery-night/80 focus-visible:opacity-100 group-hover:opacity-100"
          >
            <Maximize2 size={14} aria-hidden="true" />
          </button>
        ) : null}

        {/* Bottom-left non-destructive status pills (never darken image with brightness-50!) */}
        <div className="pointer-events-none absolute bottom-2 left-2 z-20 flex flex-wrap items-center gap-1">
          {photo.isPublished === false ? (
            <span className="rounded-sm bg-gallery-night/75 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
              {tr("Unpublished")}
            </span>
          ) : null}
          {photo.uploadSource === "customer_qr" && photo.customerPublicConsent === false ? (
            <span className="rounded-sm bg-gallery-night/75 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
              {tr("Customer private")}
            </span>
          ) : null}
        </div>

        {/* Bottom-right AI badges */}
        {!clientDownloadMode && (photo.aiRetouch || aiCullBadge) ? (
          <div className="pointer-events-none absolute right-2 bottom-2 z-20 flex flex-wrap justify-end gap-1">
            {photo.aiRetouch ? (
              <span className="rounded-sm bg-tech-blue/90 px-1.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm">
                {tr("AI Retouched")}
              </span>
            ) : null}
            {aiCullBadge ? (
              <span
                className={`rounded-sm px-1.5 py-0.5 text-[10px] font-semibold backdrop-blur-sm ${getAiCullBadgeClass(
                  aiCullBadge.tone,
                )}`}
              >
                {tr(aiCullBadge.labelKey)}
                {aiCullBadge.burstSize ? ` · ${aiCullBadge.burstSize}` : ""}
              </span>
            ) : null}
          </div>
        ) : null}

        {/* Client heart indicator */}
        {heart ||
          (photo.clientMarked ? (
            <div className="absolute left-10 top-2 z-20 rounded-full bg-black/45 p-1 text-white">
              <Heart className="h-3 w-3 fill-current text-rose-400" />
            </div>
          ) : null)}

        {/* Color tags (offset from expand button in review mode) */}
        {(adminColorTags.length > 0 || onToggleAdminColorTag) ? (
          <>
            {adminColorTags.length > 0 ? (
              <div
                className={cn(
                  "pointer-events-none absolute top-2.5 z-20 flex items-center justify-end gap-1 transition-opacity group-hover:opacity-0",
                  review ? "right-10" : "right-2",
                )}
              >
                {adminColorTags.map((tag) => (
                  <span
                    key={tag}
                    className={`h-2.5 w-2.5 rounded-full ring-1 ring-white/80 ${colorLabelMap[tag].bg}`}
                  />
                ))}
              </div>
            ) : null}
            {onToggleAdminColorTag ? (
              <div
                className={cn(
                  "pointer-events-none absolute top-2 z-30 flex items-center justify-end gap-1 rounded-sm bg-gallery-night/55 px-1.5 py-1 opacity-0 backdrop-blur-sm transition-opacity group-hover:pointer-events-auto group-hover:opacity-100",
                  review ? "right-10" : "right-2",
                )}
              >
                {(["red", "yellow", "green", "blue", "purple"] as const).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleAdminColorTag(photo.id, tag);
                    }}
                    className={`h-3 w-3 cursor-pointer rounded-full ${colorLabelMap[tag].bg} ring-2 ${
                      adminColorTags.includes(tag)
                        ? "ring-white ring-offset-1 ring-offset-black/30"
                        : "ring-transparent"
                    } transition-transform hover:scale-110`}
                    aria-label={tr(colorLabelMap[tag].label)}
                    aria-pressed={adminColorTags.includes(tag)}
                  />
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      {/* Metadata footer */}
      <div
        className={cn(
          "flex items-center justify-between border-t border-gallery-line/70",
          review ? "gap-1.5 px-2.5 py-1.5" : "gap-2 px-3 py-2.5",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {!hiddenNames ? (
              <p
                className={cn(
                  "min-w-0 flex-1 truncate font-medium tabular-nums transition-colors",
                  review ? "text-xs" : "text-[13px]",
                  selected ? "text-tech-blue" : "text-gallery-ink",
                )}
                title={photo.fileName}
              >
                {photo.fileName}
              </p>
            ) : null}
            {(!review || isEdited || isPendingVisual) ? (
              <span
                className={cn(
                  "inline-flex shrink-0 items-center rounded-sm px-1.5 py-0.5 text-[10px] font-semibold",
                  isPendingVisual
                    ? photo.processingState === "failed"
                      ? "bg-destructive/10 text-destructive"
                      : "bg-amber-50 text-amber-700"
                    : isEdited
                      ? "bg-tech-blue-soft text-tech-blue"
                      : "bg-gallery-paper-deep text-gallery-stone",
                )}
              >
                {isPendingVisual
                  ? photo.processingState === "failed"
                    ? tr("Failed")
                    : tr("Processing")
                  : isEdited
                    ? tr("Retouched")
                    : tr("Original")}
              </span>
            ) : null}
          </div>

          {editReview ? (
            <div className="mt-0.5 flex flex-wrap items-center justify-between gap-1">
              <Stars photo={photo} edit={editReview} />
              {!!photo.submissionCount && (
                <span
                  className="inline-flex items-center gap-1 text-xs text-rose-500 tabular-nums"
                  title={tr("Client selections")}
                >
                  <Heart size={12} className="fill-current" />
                  {photo.submissionCount}
                </span>
              )}
            </div>
          ) : null}

          {!review ? (
            <p className="mt-0.5 text-xs text-gallery-stone tabular-nums">{uploadedAt}</p>
          ) : null}
          {!review && printStatusLabel ? (
            <p className="mt-0.5 text-xs text-gallery-stone">{printStatusLabel}</p>
          ) : null}
        </div>

        {(!hideDownloadButton || onPrint) && !isPendingVisual ? (
          <div className="relative z-30 flex shrink-0 items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
            {onPrint ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onPrint();
                }}
                className="cursor-pointer rounded-sm px-2 py-1 text-xs font-medium text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink"
                title={tr("Print")}
                aria-label={tr("Print")}
              >
                {tr("Print")}
              </button>
            ) : null}

            {!hideDownloadButton ? (
              <div className="relative" ref={menuRef}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowDownloadMenu((v) => !v);
                  }}
                  className="grid size-7 cursor-pointer place-items-center rounded-sm text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink"
                  title={tr("Download")}
                  aria-label={tr("Download")}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {showDownloadMenu ? (
                  <div className="sf-dialog-in absolute right-0 top-8 z-50 min-w-44 rounded-md border border-gallery-line bg-gallery-surface p-1 text-gallery-ink shadow-float">
                    {clientDownloadMode ? (
                      <>
                        <button
                          type="button"
                          className="block w-full cursor-pointer rounded-sm px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-gallery-paper-deep"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openDownload("client-display");
                          }}
                        >
                          {tr("Download Preview")}
                        </button>
                        <button
                          type="button"
                          className="block w-full cursor-pointer rounded-sm px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-gallery-paper-deep"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openDownload("client-original");
                          }}
                        >
                          {tr("Download Original")}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="block w-full cursor-pointer rounded-sm px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-gallery-paper-deep"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openDownload("current");
                          }}
                        >
                          {photo.aiRetouch
                            ? tr("Download AI Retouched")
                            : tr("Download Current Version")}
                        </button>
                        {hasRetouchedOriginal ? (
                          <button
                            type="button"
                            className="block w-full cursor-pointer rounded-sm px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-gallery-paper-deep"
                            onClick={(e) => {
                              e.stopPropagation();
                              void openDownload("retouched-original");
                            }}
                          >
                            {tr("Download Retouched Original")}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="block w-full cursor-pointer rounded-sm px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-gallery-paper-deep"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openDownload("original");
                          }}
                        >
                          {tr("Download Initial Original")}
                        </button>
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
};

export default PhotoCard;
