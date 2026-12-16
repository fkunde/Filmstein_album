"use client";

import { useTranslator } from "@/i18n/client";
import SwipeTrack from "./SwipeTrack";
import { useLayoutEffect,useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { X, ChevronLeft, ChevronRight, Download, Heart, Trash2, Info, Loader2, Sparkles, RotateCcw, SplitSquareHorizontal, Image as ImageIcon, Check } from "lucide-react";
import type { Photo, PhotoClientMarkDetail } from "@/data/mockData";
import { Button } from "@/components/ui/button";
import type { Project } from "@/data/mockData";
import { getClientWatermarkConfig, getWatermarkVersionSignature } from "@/lib/clientWatermark";

import { colorLabelMap } from "@/data/mockData";
import {colors as reviewColors} from "@/lib/bridge";
import {Stars,reviewKey,type EditReview} from "./BridgeTools";

interface PhotoPreviewModalProps {
  selectedIds?: string[];
  editReview?:EditReview; onExclude?:(id:string)=>void;
  onToggleSelect?: (id:string,selected:boolean,range:boolean)=>void;
  onToggleAdminColorTag?: (id:string,color:typeof reviewColors[number])=>void;
  photos: Photo[];
  projectId?: string;
  printPreviewPhotoIds?: string[];
  initialIndex: number;
  open: boolean;
  onClose: () => void;
  onDeleteCurrent?: (photo: Photo) => Promise<void> | void;
  onDeleteAllVersions?: (photo: Photo) => Promise<void> | void;
  onTogglePublish?: (photo: Photo, isPublished: boolean) => Promise<void> | void;
  onMarkPrinted?: (photo: Photo) => Promise<void> | void;
  clientDownloadMode?: boolean;
  project?: Project | null;
  onToggleClientMark?: (photo: Photo) => Promise<void> | void;
  onRemoveClientMark?: (photo: Photo, viewerSessionId: string) => Promise<void> | void;
  onAiRetouchChanged?: () => Promise<void> | void;
}

const PhotoPreviewModal = ({ photos, editReview,onExclude,selectedIds=[], onToggleSelect, onToggleAdminColorTag, projectId, printPreviewPhotoIds = [], initialIndex, open, onClose, onDeleteCurrent, onDeleteAllVersions, onTogglePublish, onMarkPrinted, clientDownloadMode = false, project = null, onToggleClientMark, onRemoveClientMark, onAiRetouchChanged }: PhotoPreviewModalProps) => {
  const tr = useTranslator();
  const [currentId,setCurrentId]=useState(photos[initialIndex]?.id);
  const position=photos.findIndex(item=>item.id===currentId);
  const index=position<0 ? Math.max(0,Math.min(initialIndex,photos.length-1)) : position;
  const [zoom,setZoom]=useState(false);
  const viewport=useRef<HTMLDivElement>(null);
  const review=Boolean(onToggleSelect && !clientDownloadMode);
  const current=photos[index];
  const picked=selectedIds.includes(current?.id);

  const [immersive,setImmersive]=useState(false)
  const [showDownloadMenu, setShowDownloadMenu] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [imageLoading, setImageLoading] = useState(true);
  const [highResId,setHighResId]=useState<string|null>(null);
  const highResRequested=highResId===current?.id;
  const setHighResRequested=(requested:boolean)=>setHighResId(requested?current.id:null);
  const [highResLoaded, setHighResLoaded] = useState(false);
  const [highResFailed, setHighResFailed] = useState(false);
  const [printPreviewEnabled, setPrintPreviewEnabled] = useState(false);
  const fullSize=zoom && highResRequested && !printPreviewEnabled;
  const [previewSrcOverride, setPreviewSrcOverride] = useState<string | null>(null);
  const [markingPrinted, setMarkingPrinted] = useState(false);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverDoneId, setCoverDoneId] = useState<string | null>(null);
  const previewOpenedAtRef = useRef<number | null>(null)
  const imageRequestStartedAtRef = useRef<number | null>(null)

  useEffect(() => {
    if (!open) return
    setImmersive(false)
    const previousOverflow = document.body.style.overflow
    const previousOverscroll = document.body.style.overscrollBehavior
    document.body.style.overflow = 'hidden'
    document.body.style.overscrollBehavior = 'none'
    return () => {
      document.body.style.overflow = previousOverflow
      document.body.style.overscrollBehavior = previousOverscroll
    }
  }, [open])

  const prev = useCallback(() => setCurrentId(photos[(index+photos.length-1)%photos.length]?.id),[photos,index]);
  const next = useCallback(() => setCurrentId(photos[(index+1)%photos.length]?.id),[photos,index]);
  const exclude=useCallback(()=>{
    if(!current||!onExclude)return;
    setCurrentId((photos[index+1]??photos[index-1]??current).id);
    onExclude(current.id);
  },[photos,index,current,onExclude]);
  useEffect(()=>{
    if(!open || !current) return;
    const handler=(e:KeyboardEvent)=>{
      if(e.isComposing || e.ctrlKey || e.metaKey || (e.altKey&&!reviewKey(e)) || (e.target as Element)?.closest?.("input,textarea,select,[contenteditable=true]")) return;
      if(showDeleteConfirm || showDownloadMenu){
        if(e.key==="Escape"){setShowDeleteConfirm(false);setShowDownloadMenu(false)}
        return;
      }
      if(e.key==="Escape"){onClose();return}
      if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
        e.preventDefault();
        if(e.key==="ArrowLeft") prev(); else next();
        return;
      }
      if(!review || e.shiftKey) return;
      if(e.code==="Space" || e.key===" "){
        e.preventDefault();
        if(!e.repeat) onClose();
      }
      if(e.key==="ArrowDown"&&onExclude){e.preventDefault();if(!e.repeat)exclude()}
      const change=reviewKey(e);
      if(change){e.preventDefault();if(!e.repeat)editReview?.([current.id],change)}
    };
    window.addEventListener("keydown",handler);
    return ()=>window.removeEventListener("keydown",handler);
  },[open,current,review,editReview,exclude,onExclude,picked,showDeleteConfirm,showDownloadMenu,onClose,prev,next,onToggleSelect,onToggleAdminColorTag]);

  const [portalReady, setPortalReady] = useState(false)

  useEffect(() => {
    setPortalReady(true)
  }, [])

  const photo = photos[index] as Photo & {
    clientMarkDetails?: PhotoClientMarkDetail[];
    displayUrl?: string;
    clientPreviewUrl?: string;
    originalUrl?: string;
    retouchedOriginalUrl?: string;
    displayFileId?: string;
    clientPreviewFileId?: string;
    versionCount?: number;
    latestVersionNo?: number;
  };

  const watermarkConfig = getClientWatermarkConfig(project)
  const watermarkVersionSignature = getWatermarkVersionSignature(project)
  const debugPreview = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1'

  useLayoutEffect(() => {
    if (!open || !current?.id) return
    setZoom(false)
    const img=viewport.current?.querySelector<HTMLImageElement>("img[data-preview]")
    setImageLoading(!img?.complete)
    setHighResId(null)
    setHighResLoaded(false)
    setHighResFailed(false)
    setPrintPreviewEnabled(false)
    setPreviewSrcOverride(null)
    setCompareOriginal(false)
  }, [current?.id, open])

  const canPreviewPrint = Boolean(projectId && !clientDownloadMode && printPreviewPhotoIds.includes(photo.id))
  const lastPrintedLabel = photo.lastPrintedAt ? new Date(photo.lastPrintedAt).toLocaleString() : ''
  const printStatusLabel = (photo.printCount || 0) > 0
    ? `Printed ${photo.printCount} time${photo.printCount === 1 ? '' : 's'}`
    : 'Not printed yet'
  const printPreviewSrc = canPreviewPrint && projectId
    ? `/api/photos/${photo.id}/print-render?projectId=${encodeURIComponent(projectId)}&ts=${photo.id}-print-${index}`
    : ''
  const previewFallbackSrc = photo
    ? `/api/photos/${photo.id}/client-render?mode=preview&disposition=inline&ts=${photo.id}-${index}&wv=${encodeURIComponent(watermarkVersionSignature)}${debugPreview ? '&debug=1' : ''}`
    : ''

  const canUseDirectClientPreview = Boolean(
    clientDownloadMode
    && photo?.clientPreviewUrl
    && (!watermarkConfig.enabled || photo.clientPreviewWatermarkSignature === watermarkVersionSignature)
  )

  const previewSrc = printPreviewEnabled && printPreviewSrc
    ? printPreviewSrc
    : (previewSrcOverride===previewFallbackSrc?previewSrcOverride:null) || (photo
    ? (clientDownloadMode
      ? (canUseDirectClientPreview ? photo.clientPreviewUrl! : previewFallbackSrc)
      : (photo.displayUrl || photo.file_url || photo.url || photo.originalUrl || photo.thumbUrl))
    : '')

  const highResSrc = photo
    ? (clientDownloadMode
      ? `/api/photos/${photo.id}/client-render?mode=download&disposition=inline&ts=${photo.id}-${index}-hires&wv=${encodeURIComponent(watermarkVersionSignature)}${debugPreview ? '&debug=1' : ''}`
      : (photo.originalUrl || photo.retouchedOriginalUrl || photo.displayUrl || photo.file_url || photo.url || photo.originalUrl || photo.thumbUrl))
    : ''

  const hasOriginalCompare = Boolean(!clientDownloadMode && photo?.originalUrl && photo?.displayUrl && photo.originalUrl !== photo.displayUrl)
  const effectiveProjectId = projectId || photo?.projectId || project?.id

  const handleSingleAiAction = async (action: 'retouch_photos' | 'revert_photos') => {
    if (!effectiveProjectId || !photo?.id || aiBusy) return
    setAiBusy(true)
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(effectiveProjectId)}/ai-retouch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, photoIds: [photo.id] }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.success) {
        alert(data.error || 'AI 修图操作失败')
        return
      }
      setCompareOriginal(false)
      await Promise.resolve(onAiRetouchChanged?.())
    } finally {
      setAiBusy(false)
    }
  }

  const activeSrc = compareOriginal && hasOriginalCompare
    ? photo.originalUrl!
    : (!printPreviewEnabled && highResRequested ? highResSrc : previewSrc)
  const previewPath = useMemo(() => {
    if (printPreviewEnabled) return 'print-preview'
    if (!clientDownloadMode) return 'non-client-preview'
    if (highResRequested) return 'client-render-download'
    if (previewSrcOverride === previewFallbackSrc) return 'client-render-fallback'
    if (canUseDirectClientPreview && photo?.clientPreviewUrl && previewSrc === photo.clientPreviewUrl) return 'clientPreviewUrl-direct'
    return 'client-render-preview'
  }, [clientDownloadMode, highResRequested, previewFallbackSrc, previewSrcOverride, photo?.clientPreviewUrl, previewSrc, canUseDirectClientPreview, printPreviewEnabled])

  useEffect(() => {
    if (!open || !photo) return
    previewOpenedAtRef.current = performance.now()
    if (debugPreview) {
      console.debug('[preview-modal] open', {
        photoId: photo.id,
        fileName: photo.fileName,
        previewPath,
        previewSrc,
        previewFallbackSrc,
      })
    }
  }, [open, photo?.id, debugPreview, previewPath, previewSrc, previewFallbackSrc, photo?.fileName])

  useEffect(() => {
    if (!open || !activeSrc) return
    imageRequestStartedAtRef.current = performance.now()
    if (debugPreview) {
      console.debug('[preview-modal] image-request-start', {
        photoId: photo?.id,
        previewPath,
        src: activeSrc,
      })
    }
  }, [open, activeSrc, debugPreview, previewPath, photo?.id])

  const centerImage=useCallback(()=>{
    const box=viewport.current;
    if(!box) return;
    box.scrollLeft=(box.scrollWidth-box.clientWidth)/2;
    box.scrollTop=(box.scrollHeight-box.clientHeight)/2;
  },[]);
  useEffect(()=>{if(fullSize) centerImage()},[fullSize,centerImage]);
  if (!open || photos.length === 0 || !portalReady || !photo) return null;

  const handleOpenPrintPage = () => {
    if (!canPreviewPrint || !projectId || typeof window === 'undefined') return
    window.open(`/projects/${encodeURIComponent(projectId)}/print/${encodeURIComponent(photo.id)}`, '_blank', 'noopener,noreferrer')
  }

  const handleMarkPrinted = async () => {
    if (!onMarkPrinted) return
    setMarkingPrinted(true)
    try {
      await onMarkPrinted(photo)
    } finally {
      setMarkingPrinted(false)
    }
  }

  const openDownload = async (variant: "current" | "retouched-original" | "original" | "client-display" | "client-original") => {
    const url = clientDownloadMode
      ? `/api/photos/${photo.id}/client-render?mode=${variant === 'client-display' ? 'preview' : 'download'}&disposition=attachment&wv=${encodeURIComponent(watermarkVersionSignature)}`
      : `/api/photos/${photo.id}/download?variant=${variant}`;
    const check = await fetch(url, { method: "HEAD" });
    if (!check.ok) {
      const body = await check.json().catch(() => ({}));
      alert(body.error || "Download failed");
      setShowDownloadMenu(false);
      return;
    }

    const a = document.createElement("a");
    a.href = url;
    a.download = photo.fileName || "photo.jpg";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setShowDownloadMenu(false);
  };

  const handleDelete = async (mode: 'current' | 'all') => {
    const action = mode === 'all' ? onDeleteAllVersions : onDeleteCurrent;
    if (!action) return;
    setDeleting(true);
    try {
      await action(photo);
      onClose();
    } finally {
      setDeleting(false);
      setShowDeleteConfirm(false);
    }
  };

  return createPortal(
    <div
      data-immersive={immersive}
      className="fixed inset-0 z-[1000] flex h-[100dvh] w-screen items-center justify-center overflow-hidden bg-black/90 backdrop-blur-md"
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
      onClick={()=>showDownloadMenu?setShowDownloadMenu(false):onClose()}
    >
      {showDownloadMenu && <div className="absolute inset-0 z-[9]" onClick={e=>e.stopPropagation()} onPointerDown={e=>{e.preventDefault();e.stopPropagation();setShowDownloadMenu(false)}} />}
      <div className="absolute left-4 top-4 z-10 flex items-center gap-2">
        {photo.isPublished === false && (
          <span className="inline-flex items-center rounded-md bg-black/70 px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm">{tr("Unpublished")}</span>
        )}
        {canPreviewPrint && (
          <span className="inline-flex items-center rounded-md bg-black/70 px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm">
            {printStatusLabel}
          </span>
        )}
        {!clientDownloadMode && hasOriginalCompare && (
          <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm ${compareOriginal ? 'bg-amber-600/90' : 'bg-sky-600/90'}`}>
            {compareOriginal
              ? '正在查看：初始原图 (v1)'
              : photo.aiRetouch
                ? `AI 精修 (${photo.aiRetouch.engineVersion}${photo.aiRetouch.route ? ' · ' + photo.aiRetouch.route : ''})`
                : `当前版本 (v${photo.latestVersionNo || 2})`}
          </span>
        )}
      </div>

      <div className="absolute top-4 right-4 z-10 flex items-center gap-2">
        {!clientDownloadMode && hasOriginalCompare && (
          <Button
            size="sm"
            variant="ghost"
            className="gap-1.5 text-white hover:bg-white/15"
            onClick={(e) => {
              e.stopPropagation();
              setCompareOriginal((v) => !v);
            }}
          >
            <SplitSquareHorizontal className="h-4 w-4" />
            {compareOriginal ? '看精修图' : '对比原图'}
          </Button>
        )}
        {!clientDownloadMode && effectiveProjectId && (
          photo.aiRetouch ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={aiBusy}
              className="gap-1 text-white hover:bg-white/15"
              onClick={(e) => {
                e.stopPropagation();
                void handleSingleAiAction('revert_photos');
              }}
            >
              {aiBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
              还原原图
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={aiBusy}
              className="gap-1 text-sky-300 hover:bg-white/15 hover:text-sky-200"
              onClick={(e) => {
                e.stopPropagation();
                void handleSingleAiAction('retouch_photos');
              }}
            >
              {aiBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              AI 修图
            </Button>
          )
        )}
        {clientDownloadMode && onToggleClientMark ? (
          <Button
            size="icon"
            variant="ghost"
            className="text-white hover:bg-white/10"
            onClick={(e) => {
              e.stopPropagation();
              void onToggleClientMark(photo);
            }}
          >
            <Heart className={`h-5 w-5 ${photo.clientMarked ? 'fill-rose-500 text-rose-400' : ''}`} />
          </Button>
        ) : (
          <Button size="icon" variant="ghost" className="text-white hover:bg-white/10" onClick={(e) => { e.stopPropagation(); }}>
            <Heart className="h-5 w-5" />
          </Button>
        )}
        {onTogglePublish && (
          <Button
            size="sm"
            variant="ghost"
            className="text-white hover:bg-white/10"
            onClick={(e) => {
              e.stopPropagation();
              void onTogglePublish(photo, !photo.isPublished);
            }}
          >
            {photo.isPublished ? tr("Unpublish") : tr("Publish")}
          </Button>
        )}
        {!clientDownloadMode && projectId && !photo.isPlaceholder && (
          <Button
            size="sm"
            variant="ghost"
            disabled={coverBusy}
            className="text-white hover:bg-white/10"
            onClick={async (e) => {
              e.stopPropagation();
              setCoverBusy(true);
              try {
                const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/assets`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ assetType: "cover", photoId: photo.id }),
                });
                const body = await res.json().catch(() => null);
                if (res.ok && body?.success === true) {
                  setCoverDoneId(photo.id);
                  setTimeout(() => setCoverDoneId((prev) => (prev === photo.id ? null : prev)), 2500);
                  await onAiRetouchChanged?.();
                }
              } finally {
                setCoverBusy(false);
              }
            }}
          >
            {coverBusy ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : coverDoneId === photo.id ? (
              <Check className="mr-1.5 h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <ImageIcon className="mr-1.5 h-3.5 w-3.5" />
            )}
            {coverDoneId === photo.id ? tr("Cover updated") : tr("Set as cover")}
          </Button>
        )}
        {canPreviewPrint && (
          <Button
            size="sm"
            variant="ghost"
            className="text-white hover:bg-white/10"
            onClick={(e) => {
              e.stopPropagation();
              handleOpenPrintPage();
            }}
          >{tr("Print")}</Button>
        )}
        {canPreviewPrint && onMarkPrinted && (
          <Button
            size="sm"
            variant="ghost"
            className="text-white hover:bg-white/10"
            disabled={markingPrinted}
            onClick={(e) => {
              e.stopPropagation();
              void handleMarkPrinted();
            }}
          >
            {markingPrinted ? tr("Saving…") : tr("Mark as printed")}
          </Button>
        )}
        {canPreviewPrint && (
          <Button
            size="sm"
            variant="ghost"
            className="text-white hover:bg-white/10"
            onClick={(e) => {
              e.stopPropagation();
              setZoom(false);
              setPrintPreviewEnabled((prev) => !prev);
              setImageLoading(true);
              setHighResRequested(false);
              setHighResFailed(false);
            }}
          >
            {printPreviewEnabled ? tr("View Photo") : tr("Print Preview")}
          </Button>
        )}
        {onDeleteCurrent && (
          <Button size="icon" variant="ghost" className="text-white hover:bg-white/10" onClick={(e) => { e.stopPropagation(); setShowDeleteConfirm(true); }} disabled={deleting}>
            <Trash2 className="h-5 w-5" />
          </Button>
        )}
        <Button size="icon" variant="ghost" className="text-white hover:bg-white/10" onClick={(e) => { e.stopPropagation(); setShowInfo((v) => !v); }}>
          <Info className="h-5 w-5" />
        </Button>
        <div className="relative">
          <Button size="icon" variant="ghost" className="text-white hover:bg-white/10" onClick={(e) => { e.stopPropagation(); setShowDownloadMenu((v) => !v); }}>
            <Download className="h-5 w-5" />
          </Button>
          {showDownloadMenu && (
            <div className="absolute right-0 top-10 z-30 min-w-40 rounded-lg border border-border bg-card p-1 text-foreground shadow-lg">
              {clientDownloadMode ? (
                <>
                  <button
                    type="button"
                    className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-muted"
                    onClick={(e) => {
                      e.stopPropagation();
                      void openDownload("client-display");
                    }}
                  >{tr("Download Preview")}</button>
                  <button
                    type="button"
                    className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-muted"
                    onClick={(e) => {
                      e.stopPropagation();
                      void openDownload("client-original");
                    }}
                  >{tr("Download Original")}</button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-muted"
                    onClick={(e) => {
                      e.stopPropagation();
                      void openDownload("current");
                    }}
                  >{tr("Download Current Version")}</button>
                  {(photo.versionCount || 1) > 1 && (
                    <button
                      type="button"
                      className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-muted"
                      onClick={(e) => {
                        e.stopPropagation();
                        void openDownload("retouched-original");
                      }}
                    >{tr("Download Retouched Original")}</button>
                  )}
                  <button
                    type="button"
                    className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-muted"
                    onClick={(e) => {
                      e.stopPropagation();
                      void openDownload("original");
                    }}
                  >{tr("Download Initial Original")}</button>
                </>
              )}
            </div>
          )}
        </div>
        <Button size="icon" variant="ghost" className="text-white hover:bg-white/10" onClick={onClose}>
          <X className="h-5 w-5" />
        </Button>
      </div>

      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); prev(); }}
        className={(clientDownloadMode?"hidden sm:block ":"")+"absolute left-4 z-10 rounded-full bg-white/10 p-2 text-white hover:bg-white/20 transition-colors"}
      >
        <ChevronLeft className="h-6 w-6" />
      </button>

      <SwipeTrack photoId={photo.id} viewer={clientDownloadMode} single={photos.length<2}
        disabled={fullSize||showDeleteConfirm||showDownloadMenu}
        onTap={()=>{setShowInfo(false);setImmersive(v=>!v)}}
        onHold={()=>{setImmersive(false);setShowDownloadMenu(true)}}
        onDismiss={onClose}
        change={step=>step>0?next():prev()}>
        {(photos.length>1&&!fullSize?[-1,0,1]:[0]).map(step=>{
          const i=(index+step+photos.length)%photos.length
          const item=photos[i]
          const direct=item.clientPreviewUrl&&(!watermarkConfig.enabled||item.clientPreviewWatermarkSignature===watermarkVersionSignature)
          const clientSrc=direct?item.clientPreviewUrl:"/api/photos/"+item.id+"/client-render?mode=preview&disposition=inline&ts="+item.id+"-"+i+"&wv="+encodeURIComponent(watermarkVersionSignature)+(debugPreview?"&debug=1":"")
          const src=step===0?activeSrc:clientDownloadMode?clientSrc:(item.displayUrl||item.file_url||item.url||item.originalUrl||item.thumbUrl)
          const placeholder=step===0&&clientDownloadMode&&highResRequested&&!highResLoaded?previewSrc:clientDownloadMode&&watermarkConfig.enabled?undefined:item.thumbUrl
          const size=fullSize?"m-auto block w-auto max-w-none max-h-none":onExclude?"max-h-[calc(100dvh-10rem)] max-w-[66vw] object-contain":"max-h-full max-w-[min(92vw,1200px)] object-contain"
          return <div key={photos.length===2&&step===1?"copy-"+item.id:item.id} aria-hidden={step!==0}
            className="absolute inset-0" style={{left:(step*100)+"%",width:"100%"}}>
          <div ref={step===0?viewport:undefined}
            className={fullSize?"relative h-full overflow-auto overscroll-contain bg-black/50":"relative flex h-full items-center justify-center"}>
          {placeholder&&!fullSize&&placeholder!==src&&<img alt="" draggable={false} src={placeholder}
            className={"absolute pointer-events-none "+size} data-thumb=""/>}
          {step===0&&imageLoading && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center preview-spinner">
              <div className="flex items-center gap-3 rounded-full bg-white/10 px-4 py-2 text-sm text-white">
                <Loader2 className="h-4 w-4 animate-spin" />
                {highResRequested && !highResLoaded ? tr("Loading high resolution…") : tr("Loading image…")}
              </div>
            </div>
          )}
          <img
            key={src}
            data-preview=""
            src={src}
            draggable={false}
            fetchPriority={step===0?"high":"low"}
            alt={step===0?item.fileName:""}
            className={"relative "+size}
            onLoad={(event) => {
              const thumb=event.currentTarget.parentElement?.querySelector<HTMLImageElement>("img[data-thumb]")
              if(thumb)thumb.hidden=true
              if(step!==0)return
              setImageLoading(false)
              if(fullSize) centerImage()
              if (highResRequested) setHighResLoaded(true)
              if (debugPreview) {
                const requestMs = imageRequestStartedAtRef.current == null ? null : Math.round(performance.now() - imageRequestStartedAtRef.current)
                const totalSinceOpenMs = previewOpenedAtRef.current == null ? null : Math.round(performance.now() - previewOpenedAtRef.current)
                const headers = event.currentTarget.currentSrc.includes('/api/photos/')
                  ? 'inspect network response headers for X-Debug-*'
                  : 'direct image request'
                console.debug('[preview-modal] image-loaded', {
                  photoId: photo.id,
                  previewPath,
                  src: event.currentTarget.currentSrc,
                  requestMs,
                  totalSinceOpenMs,
                  headers,
                })
              }
            }}
            onError={(event) => {
              if(step!==0){
                if(clientDownloadMode&&direct&&event.currentTarget.getAttribute("src")===item.clientPreviewUrl){
                  event.currentTarget.src="/api/photos/"+item.id+"/client-render?mode=preview&disposition=inline&ts="+item.id+"-"+i+"&wv="+encodeURIComponent(watermarkVersionSignature)
                }
                return
              }
              if (debugPreview) {
                const requestMs = imageRequestStartedAtRef.current == null ? null : Math.round(performance.now() - imageRequestStartedAtRef.current)
                const totalSinceOpenMs = previewOpenedAtRef.current == null ? null : Math.round(performance.now() - previewOpenedAtRef.current)
                console.debug('[preview-modal] image-error', {
                  photoId: photo.id,
                  previewPath,
                  src: event.currentTarget.currentSrc || activeSrc,
                  requestMs,
                  totalSinceOpenMs,
                })
              }
              if (!highResRequested && clientDownloadMode && canUseDirectClientPreview && photo.clientPreviewUrl && previewSrc === photo.clientPreviewUrl) {
                setPreviewSrcOverride(previewFallbackSrc)
                setImageLoading(true)
                return
              }
              setImageLoading(false)
              if (highResRequested) {
                setZoom(false)
                setHighResFailed(true)
                setHighResRequested(false)
              }
            }}
          />

          {!review && item.isPublished === false && (
            <div className="absolute inset-0 bg-black/20 pointer-events-none" />
          )}
          </div>
          </div>
        })}
      </SwipeTrack>

      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); next(); }}
        className={(clientDownloadMode?"hidden sm:block ":"")+"absolute right-4 z-10 rounded-full bg-white/10 p-2 text-white hover:bg-white/20 transition-colors"}
      >
        <ChevronRight className="h-6 w-6" />
      </button>

      {onExclude&&!fullSize&&photos.length>1&&[-1,1].map(step=>{
        const item=photos[(index+step+photos.length)%photos.length];
        return <button key={step} type="button" onClick={e=>{e.stopPropagation();step<0?prev():next()}}
          className={"absolute top-1/2 hidden w-[10vw] -translate-y-1/2 opacity-60 hover:opacity-100 md:block "+(step<0?"left-[6%]":"right-[6%]")}>
          <img alt={item.fileName} src={item.thumbUrl||item.displayUrl||item.url} className="max-h-[55vh] object-contain"/>
        </button>
      })}
      <div className="absolute bottom-[max(1.5rem,env(safe-area-inset-bottom))] left-1/2 flex w-max max-w-full -translate-x-1/2 flex-wrap items-center justify-center gap-2 text-sm text-white/70">
        {review && <div onClick={e=>e.stopPropagation()} className="flex max-w-full flex-wrap justify-center items-center gap-2 whitespace-nowrap rounded-2xl bg-black/75 px-3 py-1 text-xs text-white">
          {editReview&&<Stars photo={photo} edit={editReview}/>}
          {onExclude?<button type="button" onClick={exclude}>↓ {tr("Exclude from review")}</button>:<button type="button" aria-pressed={picked} onClick={()=>onToggleSelect?.(photo.id,!picked,false)}
            className="rounded-full border border-white/30 px-3 py-1.5 aria-pressed:bg-blue-600">{tr(picked?"Deselect":"Select")}</button>}
          {reviewColors.map((tag,i)=><button type="button" key={tag} title={tr(colorLabelMap[tag].label)+(i<4?" · "+(i+6):"")}
            aria-label={tr(colorLabelMap[tag].label)} aria-pressed={photo.adminColorTags?.includes(tag)??false}
            onClick={()=>onToggleAdminColorTag?.(photo.id,tag)}
            className={`size-5 rounded-full text-[11px] font-semibold text-black aria-pressed:ring-2 aria-pressed:ring-white ${colorLabelMap[tag].bg}`}>{i<4?i+6:""}</button>)}
          {!printPreviewEnabled && <button type="button" aria-pressed={fullSize} onClick={()=>{
            if(!fullSize && !highResRequested){
              setHighResRequested(true);
              setHighResFailed(false);
              if(activeSrc!==highResSrc) setImageLoading(true);
            }
            if(fullSize && imageLoading){
              setHighResId(null);
              setImageLoading(false);
            }
            setZoom(!fullSize);
          }} className="rounded-full border border-white/30 px-2 py-1.5">{fullSize?tr("Fit to screen"):"100%"}</button>}
        </div>}
        {!review && !printPreviewEnabled && !highResLoaded && (
          <button
            type="button"
            className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs text-white/85 transition hover:bg-white/10 disabled:opacity-50"
            disabled={highResRequested && imageLoading}
            onClick={(e) => {
              e.stopPropagation()
              setHighResRequested(true)
              setImageLoading(true)
              setHighResFailed(false)
            }}
          >
            {highResRequested && imageLoading ? tr("Loading original…") : tr("View Original")}
          </button>
        )}
        {printPreviewEnabled && (
          <span className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs text-white/85">{tr("Print preview")}</span>
        )}
        <span>{index + 1} / {photos.length}</span>
      </div>

      {highResFailed && !printPreviewEnabled && (
        <div className="absolute bottom-[calc(max(1.5rem,env(safe-area-inset-bottom))+2.5rem)] left-1/2 z-20 -translate-x-1/2 rounded-full border border-white/10 bg-black/60 px-3 py-1 text-xs text-white/85 backdrop-blur">{tr("Original image unavailable. Current image is the highest available quality.")}</div>
      )}

      {showInfo && (
        <div className="absolute bottom-14 left-1/2 z-20 w-[min(92vw,560px)] -translate-x-1/2 rounded-xl border border-white/10 bg-black/65 px-4 py-3 text-white backdrop-blur">
          <p className="text-sm font-medium">{photo.fileName}</p>
          <p className="mt-1 text-xs text-white/75">{photo.uploadedAt || 'Unknown time'}</p>
          {!clientDownloadMode && (
            <div className="mt-3 space-y-2">
              {canPreviewPrint && (
                <div className="rounded-lg border border-white/10 bg-white/5 px-3 py-2">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs font-medium uppercase tracking-wide text-white/75">{tr("Print status")}</p>
                    <span className="text-xs text-white/85">{printStatusLabel}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/60">
                    {photo.printCode ? <span>{tr("Code:")} {photo.printCode}</span> : null}
                    <span>{tr("Count:")} {photo.printCount ?? 0}</span>
                    {lastPrintedLabel ? <span>{tr("Last printed:")} {lastPrintedLabel}</span> : null}
                  </div>
                </div>
              )}
              {project?.clientSelectionEnabled?<p>{tr("Client selections")} · {photo.submissionCount??0}</p>:<>
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-medium uppercase tracking-wide text-white/75">{tr("Client Marks")}</p>
                <span className="text-xs text-white/60">{photo.clientMarkCount ?? photo.clientMarkDetails?.length ?? 0} {tr("marks")}</span>
              </div>
              {(photo.clientMarkDetails?.length ?? 0) > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {photo.clientMarkDetails?.map((mark) => (
                    <button
                      key={mark.viewerSessionId}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void onRemoveClientMark?.(photo, mark.viewerSessionId)
                      }}
                      className="group inline-flex items-center gap-1 rounded-full border border-white/15 px-2.5 py-1 text-xs text-white/85 transition hover:border-white/35 hover:bg-white/10"
                      title={`Remove ${mark.label}`}
                    >
                      <span>{mark.label}</span>
                      <span className="hidden text-white/60 group-hover:inline">×</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-white/60">{tr("No client marks yet")}</p>
              )}</>}
            </div>
          )}
        </div>
      )}

      {showDeleteConfirm && (
        <div className="absolute inset-0 z-[60] flex items-center justify-center bg-black/60" onClick={(e) => e.stopPropagation()}>
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 text-foreground shadow-2xl">
            <h3 className="text-base font-semibold">{tr("Confirm Delete")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              {tr("Files move to the recycle bin. The photo will be unpublished.")}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setShowDeleteConfirm(false)} disabled={deleting}>{tr("Cancel")}</Button>
              {onDeleteCurrent && onDeleteAllVersions && (
                <Button type="button" variant="outline" onClick={() => void handleDelete('current')} disabled={deleting}>
                  {deleting ? tr("Deleting…") : tr("Delete Current Version")}
                </Button>
              )}
              <Button type="button" variant="destructive" onClick={() => void handleDelete('all')} disabled={deleting}>
                {deleting ? tr("Deleting…") : tr("Delete Photo")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body
  );
};

export default PhotoPreviewModal;
