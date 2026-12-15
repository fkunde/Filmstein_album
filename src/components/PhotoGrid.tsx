"use client";

import { useTranslator } from "@/i18n/client";
import {Stars,reviewKey,type EditReview} from "./BridgeTools";
import { useEffect,useRef,useState, useMemo } from "react";
import { AlertCircle, Heart, Loader2 } from "lucide-react";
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
  const reviewBar=(selectionControl || (review&&reviewPhotos.length>0)) && <div className="mb-2 flex items-center justify-between gap-3 text-xs text-muted-foreground">
    {selectionControl}
    {review&&reviewPhotos.length>0&&<button type="button" className="rounded px-2 py-1.5 text-sm font-medium text-foreground hover:bg-muted"
      title={tr("Space to preview · 0–5 rating · 6–9 labels · Alt + Delete to reject")} aria-keyshortcuts="Meta+b Control+b"
      onClick={startReview}>{tr("Review mode")}</button>}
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
      if ((e.target as Element).closest("a,button,input")||window.matchMedia("(pointer: coarse)").matches)return;
      focus.current=id;
      if(!e.shiftKey)origin.current=id;
      e.preventDefault();
      e.stopPropagation();
      if(e.shiftKey)onToggleSelect?.(id,true,true);
      else if(e.ctrlKey||e.metaKey)onToggleSelect?.(id,!selectedIds.includes(id),false);
      else replaceSelection?.([id]);
    },
  } : {};
  const selectionActive = Boolean(onToggleSelect);
  const selectionMode = useMemo(() => selectedIds.length > 0, [selectedIds.length]);

  if (viewMode === "list") {
    const isEmpty = photos.length === 0;
    return (
      <>{reviewBar}
        <div className="flex flex-col gap-1">
          {photos.map((photo) => {
            const listThumbSrc = ((photo as Photo & { thumbUrl?: string }).thumbUrl || photo.url || "").trim();
            const isStillProcessing = Boolean(photo.processingState) && photo.processingState !== "failed";
            const isProcessingPlaceholder = isStillProcessing || (photo.processingState === "failed" && (!listThumbSrc || photo.isPlaceholder));
            const isPreviewUnavailable = isProcessingPlaceholder || !listThumbSrc;
            return (
              <div
                key={photo.id} {...interactions(photo.id)}
                onDoubleClick={e=>{if(review && !isPreviewUnavailable && !(e.target as Element).closest("button,a")) preview(photo.id)}}
                className={`flex items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors ${
                  isPhotoSelected(photo.id) ? "border-sky-400 bg-sky-50/50" : "border-border bg-card hover:bg-accent/50"
                }`}
                onClick={() => {
                  if (!isPreviewUnavailable && (!review || window.matchMedia("(pointer: coarse)").matches)) preview(photo.id);
                }}
              >
                {selectionActive && (
                  <button
                    type="button" aria-label={photo.fileName} aria-pressed={isPhotoSelected(photo.id)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSelect?.(photo.id, !isPhotoSelected(photo.id), e.shiftKey);
                    }}
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition-all ${
                      isPhotoSelected(photo.id) ? "border-sky-600 bg-sky-600" : "border-muted-foreground"
                    }`}
                  >
                    {isPhotoSelected(photo.id) && <span className="text-xs text-white">✓</span>}
                  </button>
                )}
                <div className="relative shrink-0">
                  {isPreviewUnavailable ? (
                    <div className="flex h-10 w-10 items-center justify-center rounded bg-muted text-muted-foreground">
                      {photo.processingState === "failed" ? <AlertCircle className="h-4 w-4 text-destructive" /> : <Loader2 className="h-4 w-4 animate-spin text-primary" />}
                    </div>
                  ) : (
                    <img src={listThumbSrc} alt={photo.fileName} className="h-10 w-10 rounded object-cover" />
                  )}
                  {!!photo.submissionCount&&<span className="absolute -bottom-1 -right-1 rounded bg-black/70 px-1 text-xs text-white">♥ {photo.submissionCount}</span>}
                  {photo.clientMarked && (
                    <span className="absolute -right-1 -top-1 rounded-full bg-black/70 p-0.5 text-white shadow-sm">
                      <Heart className="h-2.5 w-2.5 fill-current text-rose-400" />
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    {!hiddenNames&&<p className="truncate text-sm font-medium text-foreground">{photo.fileName}</p>}{editReview&&<Stars photo={photo} edit={editReview}/>}
                    {(photo.adminColorTags ?? []).length > 0 && (
                      <div className="flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5">
                        {(photo.adminColorTags ?? []).map((tag) => (
                          <span key={tag} className={`h-2 w-2 rounded-full ${colorLabelMap[tag].bg}`} />
                        ))}
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {photo.processingMessage || (isStillProcessing ? "Processing in background…" : !listThumbSrc ? "Preview not ready yet" : photo.tag)}
                  </p>
                </div>
                <p className="hidden text-xs text-muted-foreground sm:block">{photo.uploadedAt}</p>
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
              onClick={() => {if(!review || window.matchMedia("(pointer: coarse)").matches) preview(photo.id)}}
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
          onAiRetouchChanged={onAiRetouchChanged}
        />
      )}
    </>
  );
};

export default PhotoGrid;
