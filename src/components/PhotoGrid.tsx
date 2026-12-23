"use client";

import { useTranslator } from "@/i18n/client";
import {Stars,reviewKey,type EditReview} from "./BridgeTools";
import { useEffect,useRef,useState, useMemo } from "react";
import { AlertCircle, Check, Heart, Loader2, Maximize2 } from "lucide-react";
import type { Photo, Album, Project } from "@/data/mockData";
import { colorLabelMap } from "@/data/mockData";
import PhotoCard from "@/components/PhotoCard";
import PhotoPreviewModal from "@/components/PhotoPreviewModal";
import EmptyPhotosState from "@/components/EmptyPhotosState";

export type ViewMode = "browse" | "grid" | "list";

interface PhotoGridProps {
  selectionControl?: React.ReactNode;
  editReview?:EditReview;
  hiddenNames?:boolean;
  shortcutsDisabled?:boolean;
  replaceSelection?:(ids:string[])=>void;
  photos: Photo[];
  previewPhotos?:Photo[];
  viewMode?: ViewMode;
  albums?: Album[];
  onAlbumClick?: (albumId: string) => void;
  onDragPhoto?: (id: string, albumId: string) => void;
  onToggleSelect?: (photoId: string, selected: boolean, range: boolean) => void;
  selectedIds?: string[];
  cardVariant?: "gallery" | "overlay";
  hideStatusBadge?: boolean;
  hideMetaOverlay?: boolean;
  hideDownloadButton?: boolean;
  clientDownloadMode?: boolean;
  gridClassName?: string;
  thumbnailSize?: number;
  onDeletePhoto?: (photo: Photo) => Promise<void> | void;
  onDeleteAllVersions?: (photo: Photo) => Promise<void> | void;
  onTogglePublish?: (photo: Photo, isPublished: boolean) => Promise<void> | void;
  forceSquareCards?: boolean;
  project?: Project | null;
  projectId?: string;
  printPreviewPhotoIds?: string[];
  onOpenPrint?: (photo: Photo) => void;
  onMarkPrinted?: (photo: Photo) => Promise<void> | void;
  onToggleClientMark?: (photo: Photo) => Promise<void> | void;
  onRemoveClientMark?: (photo: Photo, viewerSessionId: string) => Promise<void> | void;
  onToggleAdminColorTag?: (photoId: string, color: "red" | "green" | "blue" | "yellow" | "purple") => void;
  aiEngineOnline?: boolean;
  onAiRetouchChanged?: () => Promise<void> | void;
}

const PhotoGrid = ({selectionControl,editReview,hiddenNames,shortcutsDisabled,replaceSelection,
  photos,previewPhotos,
  viewMode = "browse",
  onToggleSelect, onDragPhoto,
  selectedIds = [],
  cardVariant = "gallery",
  hideStatusBadge = false,
  hideMetaOverlay = false,
  hideDownloadButton = false,
  clientDownloadMode = false,
  gridClassName, thumbnailSize,
  onDeletePhoto,
  onDeleteAllVersions,
  onTogglePublish,
  forceSquareCards = false,
  project = null,
  projectId,
  printPreviewPhotoIds = [],
  onOpenPrint,
  onMarkPrinted,
  onToggleClientMark,
  onRemoveClientMark,
  onToggleAdminColorTag,
  aiEngineOnline = false,
  onAiRetouchChanged,
}: PhotoGridProps) => {
  const tr = useTranslator();
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);

  const review = Boolean(thumbnailSize && onToggleSelect);
  const reviewPhotos = useMemo(()=>review ? photos.filter(photo=>
    !photo.isPlaceholder && (!photo.processingState || photo.processingState==="failed") &&
    Boolean(photo.displayUrl || photo.url || photo.originalUrl || photo.thumbUrl)
  ) : previewPhotos??photos,[review,photos,previewPhotos]);
  const preview = (id:string)=>{
    const i=reviewPhotos.findIndex(item=>item.id===id);
    if(i>=0) setPreviewIndex(i);
  };
  const [round,setRound]=useState<string[]|null>(null);
  const focus=useRef("");
  const origin=useRef("");
  const draggedAtRef = useRef(0);
  const visible=round?reviewPhotos.filter(p=>round.includes(p.id)):reviewPhotos;
  const startReview=()=>{
    const chosen=reviewPhotos.filter(p=>!selectedIds.length||selectedIds.includes(p.id));
    if(!chosen.length)return;
    setRound(chosen.map(p=>p.id));
    setPreviewIndex(0);
  };
  const close=()=>{
    if(round)replaceSelection?.(visible.map(p=>p.id));
    setRound(null);
    setPreviewIndex(null);
  };
  const onExclude=round?(id:string)=>{
    const rest=visible.filter(p=>p.id!==id).map(p=>p.id);
    if(rest.length)setRound(rest);
    else {replaceSelection?.([]);setRound(null);setPreviewIndex(null)}
  }:undefined;
  const reviewProps=review ? {onToggleSelect,selectedIds,onToggleAdminColorTag,editReview,onExclude} : {};
  useEffect(()=>{
    if(!review || shortcutsDisabled)return;
    if(previewIndex!==null){
      if(!visible.length){
        const timer=setTimeout(()=>{setPreviewIndex(null);setRound(null)},0);
        return ()=>clearTimeout(timer);
      }
      return;
    }
    const handle=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.isComposing||(e.target as Element)?.closest?.("input,textarea,select,[contenteditable=true],dialog,[role=dialog]"))return;
      const ids=reviewPhotos.map(p=>p.id);
      if(!ids.length)return;
      const key=e.key.toLowerCase();
      const chosen=ids.filter(id=>selectedIds.includes(id));
      const active=chosen.includes(focus.current)?focus.current:chosen[0];
      if(e.ctrlKey||e.metaKey){
        if(e.altKey)return;
        if(key==="a")replaceSelection?.(e.shiftKey?[]:ids);
        else if(key==="i"&&e.shiftKey)replaceSelection?.(ids.filter(id=>!selectedIds.includes(id)));
        else if(key==="b"&&!e.shiftKey)startReview();
        else return;
      }else if(reviewKey(e)&&chosen.length){
        if(!e.repeat)editReview?.(chosen,reviewKey(e)!);
      }else if(e.altKey)return;
      else if(key==="escape")replaceSelection?.([]);
      else if(key===" "){
        if(!e.repeat)preview(active??ids[0]);
      }else if(["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)){
        const nodes=Array.from(document.querySelectorAll<HTMLElement>("[data-bridge-id]"));
        const columns=nodes.filter(n=>n.offsetTop===nodes[0].offsetTop).length||1;
        const step=e.key==="ArrowLeft"?-1:e.key==="ArrowRight"?1:e.key==="ArrowUp"?-columns:columns;
        const i=active?Math.min(ids.length-1,Math.max(0,ids.indexOf(active)+step)):0;
        if(!e.shiftKey||!chosen.includes(origin.current))origin.current=e.shiftKey&&active?active:ids[i];
        focus.current=ids[i];
        const a=ids.indexOf(origin.current);
        replaceSelection?.(ids.slice(Math.min(a,i),Math.max(a,i)+1));
        nodes.find(n=>n.dataset.bridgeId===ids[i])?.scrollIntoView({block:"nearest"});
      }else return;
      e.preventDefault();
    };
    window.addEventListener("keydown",handle);
    return ()=>window.removeEventListener("keydown",handle);
  });
  const reviewBar=(selectionControl || (review&&reviewPhotos.length>0)) && <div className="mb-2.5 flex items-center justify-between gap-3 text-[13px] text-gallery-stone">
    {selectionControl}
    {review&&reviewPhotos.length>0&&<button type="button" className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-sm px-2.5 text-[13px] font-medium text-gallery-ink transition-colors hover:bg-gallery-paper-deep focus-visible:outline-2 focus-visible:outline-tech-blue"
      title={tr("Space to preview · 0–5 rating · 6–9 labels · Alt + Delete to reject")} aria-keyshortcuts="Meta+b Control+b"
      onClick={startReview}><Maximize2 size={14} strokeWidth={1.7} aria-hidden="true"/>{tr("Review mode")}</button>}
  </div>;
  const isPhotoSelected = (photoId: string) => selectedIds.includes(photoId);
  const interactions = (id: string) => onDragPhoto ? {
    "data-bridge-id":review?id:undefined,
    onDragStart: (e: React.DragEvent) => e.preventDefault(),
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if(e.pointerType !== "mouse" || e.button !== 0 || (e.target as Element).closest("button,a,input")) return;
      const {clientX:x,clientY:y,pointerId} = e;
      const card = e.currentTarget;
      let target: HTMLElement | null = null;
      let dragging = false;
      const move = (event: PointerEvent) => {
        if(event.pointerId !== pointerId || (!dragging && Math.hypot(event.clientX-x,event.clientY-y)<6)) return;
        dragging = true;
        card.style.opacity = "0.55";
        card.style.cursor = "grabbing";
        target?.removeAttribute("data-dragover");
        target = document.elementFromPoint(event.clientX,event.clientY)?.closest<HTMLElement>("[data-drop-album]") ?? null;
        target?.setAttribute("data-dragover","true");
        if(event.clientY<45) window.scrollBy(0,-24);
      };
      const finish = (event: Event) => {
        document.removeEventListener("pointermove",move);
        document.removeEventListener("pointerup",finish);
        document.removeEventListener("pointercancel",finish);
        window.removeEventListener("blur",finish);
        if (!dragging) return;
        draggedAtRef.current = Date.now();
        card.style.opacity = "";
        card.style.cursor = "";
        target?.removeAttribute("data-dragover");
        if(event.type==="pointerup" && target?.dataset.dropAlbum) onDragPhoto(id,target.dataset.dropAlbum);
      };
      document.addEventListener("pointermove",move);
      document.addEventListener("pointerup",finish);
      document.addEventListener("pointercancel",finish);
      window.addEventListener("blur",finish);
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (Date.now() - draggedAtRef.current < 250) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if ((e.target as Element).closest("a,button,input")) return;
      focus.current = id;
      if (!e.shiftKey) origin.current = id;
      if (e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        onToggleSelect?.(id, true, true);
      } else if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        onToggleSelect?.(id, !selectedIds.includes(id), false);
      }
    },
  } : {};
  const selectionActive = Boolean(onToggleSelect);
  const selectionMode = useMemo(() => selectedIds.length > 0, [selectedIds.length]);

  if (viewMode === "list") {
    const isEmpty = photos.length === 0;
    return (
      <>{reviewBar}
        <div className="divide-y divide-gallery-line border-y border-gallery-line bg-gallery-surface">
          {photos.map((photo) => {
            const listThumbSrc = ((photo as Photo & { thumbUrl?: string }).thumbUrl || photo.url || "").trim();
            const isStillProcessing = Boolean(photo.processingState) && photo.processingState !== "failed";
            const isProcessingPlaceholder = isStillProcessing || (photo.processingState === "failed" && (!listThumbSrc || photo.isPlaceholder));
            const isPreviewUnavailable = isProcessingPlaceholder || !listThumbSrc;
            const isSelected = isPhotoSelected(photo.id);
            return (
              <div
                key={photo.id} {...interactions(photo.id)}
                onDoubleClick={e=>{if(review && !isPreviewUnavailable && !(e.target as Element).closest("button,a")) preview(photo.id)}}
                className={`flex cursor-pointer items-center gap-3 px-3 py-2.5 text-left transition-colors ${
                  isSelected ? "bg-tech-blue-soft/65" : "hover:bg-gallery-paper-deep/65"
                }`}
                onClick={(e) => {
                  if (Date.now() - draggedAtRef.current < 250) return;
                  if ((e.target as Element).closest("a,button,input")) return;
                  if (!isPreviewUnavailable) preview(photo.id);
                }}
              >
                {selectionActive && (
                  <button
                    type="button" aria-label={photo.fileName} aria-pressed={isSelected}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSelect?.(photo.id, !isSelected, e.shiftKey);
                    }}
                    className={`grid size-6 shrink-0 cursor-pointer place-items-center rounded-sm border transition-colors ${
                      isSelected ? "border-tech-blue bg-tech-blue text-white" : "border-gallery-line bg-gallery-surface hover:border-gallery-ink/30"
                    }`}
                  >
                    {isSelected && <Check size={14} strokeWidth={3} aria-hidden="true" />}
                  </button>
                )}
                <div className="relative shrink-0">
                  {isPreviewUnavailable ? (
                    <div className="flex h-10 w-14 items-center justify-center rounded-sm bg-gallery-paper-deep text-gallery-stone">
                      {photo.processingState === "failed" ? <AlertCircle className="h-4 w-4 text-destructive" /> : <Loader2 className="h-4 w-4 animate-spin text-tech-blue" />}
                    </div>
                  ) : (
                    <img src={listThumbSrc} alt={photo.fileName} className="h-10 w-14 rounded-sm object-cover ring-1 ring-black/[0.08]" />
                  )}
                  {!!photo.submissionCount&&<span className="absolute -bottom-1 -right-1 rounded-sm bg-gallery-night/85 px-1 text-[10px] font-medium text-white tabular-nums">♥ {photo.submissionCount}</span>}
                  {photo.clientMarked && (
                    <span className="absolute -right-1 -top-1 rounded-full bg-gallery-night/80 p-0.5 text-white shadow-sm">
                      <Heart className="h-2.5 w-2.5 fill-current text-rose-400" />
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {!hiddenNames&&<p className="truncate text-sm font-medium text-gallery-ink tabular-nums">{photo.fileName}</p>}
                    {photo.aiPending && <span className="text-xs text-tech-blue">{tr("AI processing")}</span>}
                    {!clientDownloadMode && !photo.aiPending && photo.aiRetouch && <span className="text-xs text-tech-blue">{tr(photo.aiRetouch.qcPassed === false ? "Review AI edit" : "AI Retouched")}</span>}
                    {photo.isPublished === false && <span className="rounded-sm bg-gallery-paper-deep px-1.5 py-0.5 text-[11px] font-medium text-gallery-stone">{tr("Unpublished")}</span>}
                    {editReview&&<Stars photo={photo} edit={editReview}/>}
                    {(photo.adminColorTags ?? []).length > 0 && (
                      <div className="flex items-center gap-1 rounded-sm bg-gallery-paper-deep px-1.5 py-0.5">
                        {(photo.adminColorTags ?? []).map((tag) => (
                          <span key={tag} className={`h-2 w-2 rounded-full ${colorLabelMap[tag].bg}`} />
                        ))}
                      </div>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-gallery-stone">
                    {photo.processingMessage || (isStillProcessing ? "Processing in background…" : !listThumbSrc ? "Preview not ready yet" : photo.tag)}
                  </p>
                </div>
                <p className="hidden text-xs text-gallery-stone tabular-nums sm:block">{photo.uploadedAt}</p>
              </div>
            );
          })}
        </div>
        {isEmpty && <EmptyPhotosState title={tr("No photos in this album")} description={tr("Upload photos to see them here.")} />}
        {previewIndex !== null && visible.length>0 && (
          <PhotoPreviewModal
            photos={visible} {...reviewProps}
            initialIndex={previewIndex}
            open
            onClose={close}
            onDeleteCurrent={onDeletePhoto}
            onDeleteAllVersions={onDeleteAllVersions}
            onTogglePublish={onTogglePublish}
            clientDownloadMode={clientDownloadMode}
            project={project}
            projectId={projectId}
            printPreviewPhotoIds={printPreviewPhotoIds}
            onMarkPrinted={onMarkPrinted}
            onToggleClientMark={onToggleClientMark}
            onRemoveClientMark={onRemoveClientMark}
            aiEngineOnline={aiEngineOnline}
          onAiRetouchChanged={onAiRetouchChanged}
          />
        )}
      </>
    );
  }

  const isEmpty = photos.length === 0;
  const isMasonry = Boolean(gridClassName?.includes('columns-'))

  return (
    <>{reviewBar}
      <div style={thumbnailSize?{gridTemplateColumns:`repeat(auto-fill,minmax(min(100%, ${thumbnailSize}px),1fr))`}:undefined} className={gridClassName || "grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4"}>
        {photos.map((photo) => (
          <div key={photo.id} data-gallery-photo={clientDownloadMode?photo.id:undefined} {...interactions(photo.id)} className={isMasonry ? 'mb-3 break-inside-avoid' : ''}>
            <PhotoCard
              photo={photo}
              variant={cardVariant}
              pick={clientDownloadMode&&project?.clientSelectionEnabled&&onToggleClientMark?()=>void onToggleClientMark(photo):undefined}
              review={review} editReview={editReview} hiddenNames={hiddenNames}
              onDoubleClick={()=>preview(photo.id)}
              onClick={() => preview(photo.id)}
              selected={selectionActive ? isPhotoSelected(photo.id) : undefined}
              selectionMode={selectionMode}
              onSelect={selectionActive ? (s, range) => onToggleSelect?.(photo.id, s, range) : undefined}
              hideStatusBadge={hideStatusBadge}
              hideMetaOverlay={hideMetaOverlay}
              hideDownloadButton={hideDownloadButton}
              clientDownloadMode={clientDownloadMode}
              forceSquare={forceSquareCards}
              onToggleAdminColorTag={onToggleAdminColorTag}
              onPrint={printPreviewPhotoIds.includes(photo.id) ? (() => onOpenPrint?.(photo)) : undefined}
            />
          </div>
        ))}
      </div>
      {isEmpty && <EmptyPhotosState title={tr("No photos yet")} description={tr("Upload photos to get started.")} />}
      {previewIndex !== null && visible.length>0 && (
        <PhotoPreviewModal
          photos={visible} {...reviewProps}
          initialIndex={previewIndex}
          open
          onClose={close}
          onDeleteCurrent={onDeletePhoto}
          onDeleteAllVersions={onDeleteAllVersions}
          onTogglePublish={onTogglePublish}
          clientDownloadMode={clientDownloadMode}
          project={project}
          projectId={projectId}
          printPreviewPhotoIds={printPreviewPhotoIds}
          onMarkPrinted={onMarkPrinted}
          onToggleClientMark={onToggleClientMark}
          onRemoveClientMark={onRemoveClientMark}
          aiEngineOnline={aiEngineOnline}
          onAiRetouchChanged={onAiRetouchChanged}
        />
      )}
    </>
  );
};

export default PhotoGrid;
