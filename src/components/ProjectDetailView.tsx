"use client";

import {publishStrategy} from "@/lib/publishStrategy"
import {hasSelectedLargeImage} from "@/lib/displayPolicy"
import {downloadPhotoZip} from "@/lib/browserBulkDownload"
import { useTranslator } from "@/i18n/client";
import { type DragEvent, useState, useRef, useMemo, useEffect, useCallback } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import AlbumCreator, { albumPath } from "./AlbumCreator";
import Navbar from "@/components/Navbar";
import {
  Palette, SlidersHorizontal, PanelLeft, ChevronLeft,
  Upload,
  Share2,
  Eye,
  EyeOff,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Folder,
  Plus,
  X,
  Move,
  Search,
  ArrowUpNarrowWide,
  ArrowDownWideNarrow,
  LayoutGrid,
  List,
  Settings,
  Download,
  Loader2,
  Copy,
  Check,
  Sparkles,
  MoreHorizontal,
  Trash2,
  FileCode2,
  Printer,
} from "lucide-react";
import PhotoGrid, { type ViewMode } from "@/components/PhotoGrid";
import AlbumTree, { ALBUM_DRAG_TYPE } from "@/components/AlbumTree";
import {colors,defaultNames,labelColor} from "@/lib/bridge";
import {PicksPanel} from "./ClientSelections";
import {pickCounts,type Submission} from "@/lib/clientSelections";
import {exportSidecars,LabelNames,type EditReview} from "./BridgeTools";
import ColorFilterBar from "@/components/ColorFilterBar";
import {sections} from "./ProjectOperations"
import {usePhotoPolling} from "./usePhotoPolling"
import { AI_SCOPED_REFRESH_LIMIT, mergeAiPhotoSubset } from "@/lib/aiProgressRefresh";
import LivePanel from "./LivePanel";
import BlinkPanel from "./BlinkPanel";
import AiRetouchPanel from "./AiRetouchPanel";
import UploadPanel from "@/components/UploadPanel";
import { getWatermarkVersionSignature } from "@/lib/clientWatermark";
import PhotoProcessingProgress from "@/components/PhotoProcessingProgress";
import ProjectEditDialog from "@/components/ProjectEditDialog";
import ShareModal from "@/components/ShareModal";
import PrintQueuePanel from "@/components/PrintQueuePanel";
import type { ColorLabel, Album, Project, Photo } from "@/data/mockData";
import { buildAlbumsFromPhotos } from "@/lib/albumsFromPhotos";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/ToastProvider";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { buildActiveFilterChips } from "@/lib/uxHelpers";
import { sortGalleryPhotos } from "@/lib/photoGalleryOrder";
import { countAiCullFilters, matchesAiCullFilter, type AiCullFilter } from "@/lib/aiCullDisplay";



interface FolderItem {
  id: string;
  name: string;
  parent_id?: string | null;
  folder_kind?: 'standard' | 'print';
  access_mode?: 'public' | 'hidden' | 'password_protected';
  has_password?: boolean;
  customer_upload_enabled?: boolean;
  customer_upload_default_public?: boolean;
  customer_upload_require_public_choice?: boolean;
  customer_upload_token?: string | null;
  routing_prefix_rules?: Array<{ prefix: string; enabled?: boolean; sources?: Array<'admin' | 'ftp' | 'customer_qr'> }>;
  print_mode?: 'manual' | 'semi_auto' | 'auto';
  print_runner_status?: 'running' | 'paused';
  print_client_token?: string | null;
  print_template_asset?: {
    url?: string;
    file_name?: string;
    mime_type?: string;
    file_size_bytes?: number;
    version_token?: string;
    bucket_name?: string;
    object_key?: string;
  } | null;
  print_qr_enabled?: boolean;
  print_qr_position?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';
  print_qr_size_ratio?: number;
  print_qr_offset_x?: number;
  print_qr_offset_y?: number;
  hidden_print_upload_forces_private?: boolean;
  customer_upload_public_choice_visible?: boolean;
  unlocked?: boolean;
  photo_count?: number;
}

type FolderConfigDraft = {
  accessMode: 'public' | 'hidden' | 'password_protected';
  password: string;
  folderKind: 'standard' | 'print';
  customerUploadEnabled: boolean;
  customerUploadDefaultPublic: boolean;
  customerUploadRequirePublicChoice: boolean;
  prefixRulesText: string;
  printMode: 'manual' | 'semi_auto' | 'auto';
  printQrEnabled: boolean;
  printQrPosition: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';
  printQrSizeRatio: string;
  printQrOffsetX: string;
  printQrOffsetY: string;
}

const getAllAlbumIds = (albums: Album[]): string[] =>
  albums.flatMap((a) => [a.id, ...(a.children ? getAllAlbumIds(a.children) : [])]);

const getDescendantIds = (albums: Album[], parentId: string): string[] => {
  for (const a of albums) {
    if (a.id === parentId) return [a.id, ...(a.children ? getAllAlbumIds(a.children) : [])];
    if (a.children) {
      const found = getDescendantIds(a.children, parentId);
      if (found.length) return found;
    }
  }
  return [];
};

const findAlbum = (albums: Album[], id: string): Album | null => {
  for (const a of albums) {
    if (a.id === id) return a;
    if (a.children) {
      const found = findAlbum(a.children, id);
      if (found) return found;
    }
  }
  return null;
};

const getChildAlbums = (albums: Album[], parentId: string): Album[] => {
  if (parentId === "all") return albums;
  const parent = findAlbum(albums, parentId);
  return parent?.children ?? [];
};

export default function ProjectDetailView({ projectId, isSuperAdmin = false }: { projectId: string; isSuperAdmin?: boolean }) {
  const tr = useTranslator();
  const [project, setProject] = useState<Project | null>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [delivery,setDelivery]=useState<Submission|null>(null);
  const [droppedFiles, setDroppedFiles] = useState<File[]>([]);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [editSection, setEditSection] = useState<"settings" | "appearance" | null>(null);
  const [pendingMove, setPendingMove] = useState<{ids:string[]; target:string; destination:string} | null>(null);
  const anchor = useRef<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [activeAlbum, setActiveAlbum] = useState("all");
  const [names,setNames]=useState(defaultNames);
  const [ratingFilter,setRatingFilter]=useState("all");
  const [versionFilter,setVersionFilter]=useState("all");
  const [basicFilter,setBasicFilter]=useState<"all"|"exposure"|"detail">("all");
  const [aiCullFilter, setAiCullFilter] = useState<AiCullFilter>("all");
  const [hiddenNames,setHiddenNames]=useState(false);
  const [reviewError,setReviewError]=useState(false);
  const saveQueue=useRef(Promise.resolve());
  useEffect(()=>{
    try{
      const saved=JSON.parse(localStorage.getItem("snapflare:bridge:labels")||"null");
      if(Array.isArray(saved)&&saved.length===5&&saved.every(x=>typeof x==="string"))setNames(saved);
    }catch{}
  },[]);
  const [colorFilter, setColorFilter] = useState<ColorLabel[]>([]);
  const [lists,setLists]=useState<Submission[]>([]);
  const [activeClient,setActiveClient]=useState("");
  const [picksRefresh,setPicksRefresh]=useState(0);
  const [clientMarkedFilter, setClientMarkedFilter] = useState(false);
  const [publishFilter, setPublishFilter] = useState<"all" | "published" | "unpublished">("all");
  const [expandedAlbums, setExpandedAlbums] = useState<Set<string>>(new Set());
  const [thumbSize,setThumbSize] = useState(160);
  const [square,setSquare] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [manageFoldersOpen, setManageFoldersOpen] = useState(false);
  const [folderSettingsSection, setFolderSettingsSection] = useState<"albums" | "print" | "customer">("albums");
  const [canManageFolders, setCanManageFolders] = useState(false);
  const [folderDrag, setFolderDrag] = useState<string | null>(null);
  const [moveFolderDialog, setMoveFolderDialog] = useState<{id: string; parent: string} | null>(null);
  const movingFolder = useRef(false);
  const [movingFolderBusy, setMovingFolderBusy] = useState(false);
  const [managedFolderIds, setManagedFolderIds] = useState<Set<string>>(new Set());
  const [renamingFolderName, setRenamingFolderName] = useState("");
  const [folderConfigDrafts, setFolderConfigDrafts] = useState<Record<string, FolderConfigDraft>>({});
  const [savingFolderAccessId, setSavingFolderAccessId] = useState<string | null>(null);
  const [uploadingPrintTemplateId, setUploadingPrintTemplateId] = useState<string | null>(null);
  const [removingPrintTemplateId, setRemovingPrintTemplateId] = useState<string | null>(null);
  const [copiedUploadFolderId, setCopiedUploadFolderId] = useState<string | null>(null);
  const [copiedPrintClientFolderId, setCopiedPrintClientFolderId] = useState<string | null>(null);
  const [uploadQrCodeByFolderId, setUploadQrCodeByFolderId] = useState<Record<string, string>>({});
  const [origin, setOrigin] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortKey, setSortKey] = useState<"date" | "name">("date");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const [selection, setSelectedPhotoIds] = useState<Set<string>>(new Set());
  const [moveTargetFolderId, setMoveTargetFolderId] = useState<string>("");
  const [moving, setMoving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [downloadingBatch, setDownloadingBatch] = useState(false);
  const bulkDownloadAbort = useRef<AbortController|null>(null);
  useEffect(() => () => bulkDownloadAbort.current?.abort(), [projectId]);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [downloadChoiceOpen, setDownloadChoiceOpen] = useState(false);
  const [includeWatermark,setIncludeWatermark]=useState(false);
  const [batchMoreOpen, setBatchMoreOpen] = useState(false);
  const [deleteFoldersConfirmOpen, setDeleteFoldersConfirmOpen] = useState(false);
  const [deletingFolders, setDeletingFolders] = useState(false);
  const aiRetouchTriggerRef = useRef<((mode?: "screen" | "edit") => void) | null>(null);
  const [aiEngineOnline, setAiEngineOnline] = useState(false);
  useEffect(() => { setAiEngineOnline(false); }, [projectId]);
  const [pendingAI, setPendingAI] = useState<string[]>([]);
  const { toast } = useToast();

  useEffect(() => {
    const anyModal = manageFoldersOpen || downloadChoiceOpen || deleteConfirmOpen || batchMoreOpen;
    if (!anyModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (deleteConfirmOpen && !deleting) {
        setDeleteConfirmOpen(false);
      } else if (downloadChoiceOpen && !downloadingBatch) {
        setDownloadChoiceOpen(false);
      } else if (batchMoreOpen) {
        setBatchMoreOpen(false);
      } else if (manageFoldersOpen && !deletingFolders) {
        setManageFoldersOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [manageFoldersOpen, downloadChoiceOpen, deleteConfirmOpen, batchMoreOpen, deleting, downloadingBatch, deletingFolders]);

  const fallbackShareCoverUrl = project?.project_assets?.cover?.url || project?.cover_url || "/branding/snapflare-cover.png";

  const refreshFolders = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/folders`);
      if (!res.ok) return;
      const body = await res.json();
      if (body.success && Array.isArray(body.data)) {
        setFolders(body.data);
        setCanManageFolders(body.canManageFolders === true);
      }
    } catch {
      // ignore
    }
  }, [projectId]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setOrigin(window.location.origin);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      setLoading(true);
      setError(null);
      setNotFound(false);
      setProject(null);
      setLists([]);setActiveClient("");
      setPhotos([]);

      try {
        const [projectRes, foldersRes] = await Promise.all([
          fetch(`/api/projects/${projectId}`),
          fetch(`/api/projects/${projectId}/folders`),
        ]);

        if (cancelled) return;

        if (projectRes.status === 404) {
          setNotFound(true);
          return;
        }

        const projectJson: unknown = await projectRes.json().catch(() => ({}));
        const foldersJson: unknown = await foldersRes.json().catch(() => ({}));

        const projectBody = projectJson as {
          success?: boolean;
          error?: string;
          data?: { project?: Project; photos?: unknown };
        };
        const foldersBody = foldersJson as {
          success?: boolean;
          data?: FolderItem[];
          canManageFolders?: boolean;
        };

        if (projectRes.status >= 400 || projectBody.success === false) {
          setError(projectBody.error ?? `Request failed (${projectRes.status})`);
          return;
        }

        if (projectBody.data?.project && Array.isArray(projectBody.data.photos)) {
          setProject(projectBody.data.project);
          setPhotos(projectBody.data.photos as Photo[]);
          if (foldersBody.success && Array.isArray(foldersBody.data)) {
            setFolders(foldersBody.data);
            setCanManageFolders(foldersBody.canManageFolders === true);
          }
        } else {
          setError(tr("Invalid response from server"));
        }
      } catch {
        if (!cancelled) setError(tr("Failed to load project"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const albumsForUi = useMemo(
    () => buildAlbumsFromPhotos(photos, folders),
    [photos, folders],
  );

  useEffect(() => {
    setExpandedAlbums((prev) => {
      const next = new Set(prev);
      for (const a of albumsForUi) {
        if (a.children?.length) next.add(a.id);
      }
      return next;
    });
  }, [albumsForUi]);

  useEffect(() => {
    setFolderConfigDrafts((prev) => {
      const next = { ...prev }
      for (const folder of folders) {
        if (!next[folder.id]) {
          next[folder.id] = {
            accessMode: folder.access_mode || 'public',
            password: '',
            folderKind: folder.folder_kind || 'standard',
            customerUploadEnabled: folder.customer_upload_enabled === true,
            customerUploadDefaultPublic: folder.customer_upload_default_public !== false,
            customerUploadRequirePublicChoice: folder.customer_upload_require_public_choice !== false,
            prefixRulesText: (folder.routing_prefix_rules || []).map((rule) => rule.prefix).filter(Boolean).join(', '),
            printMode: folder.print_mode || 'manual',
            printQrEnabled: folder.print_qr_enabled !== false,
            printQrPosition: folder.print_qr_position || 'bottom-right',
            printQrSizeRatio: String(folder.print_qr_size_ratio ?? 0.18),
            printQrOffsetX: String(folder.print_qr_offset_x ?? 0),
            printQrOffsetY: String(folder.print_qr_offset_y ?? 0),
          }
        }
      }
      return next
    })
  }, [folders]);

  useEffect(() => {
    const uploadableFolders = folders.filter((folder) => folder.customer_upload_enabled && folder.customer_upload_token && origin);
    if (uploadableFolders.length === 0) {
      setUploadQrCodeByFolderId({});
      return;
    }

    let cancelled = false;
    void (async () => {
      const nextEntries = await Promise.all(uploadableFolders.map(async (folder) => {
        const uploadUrl = `${origin}/upload/${folder.customer_upload_token}`;
        try {
          const dataUrl = await QRCode.toDataURL(uploadUrl, {
            errorCorrectionLevel: "H",
            margin: 2,
            width: 480,
            color: {
              dark: "#111111",
              light: "#ffffff",
            },
          });
          return [folder.id, dataUrl] as const;
        } catch {
          return [folder.id, ""] as const;
        }
      }));

      if (!cancelled) {
        setUploadQrCodeByFolderId(Object.fromEntries(nextEntries));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [folders, origin]);

  const toggleExpand = (albumId: string) => {
    setExpandedAlbums((prev) => {
      const next = new Set(prev);
      if (next.has(albumId)) next.delete(albumId);
      else next.add(albumId);
      return next;
    });
  };

  const groupIds = useMemo(() => {
    if (activeAlbum === "all") return undefined;
    const ids = new Set(getDescendantIds(albumsForUi, activeAlbum));
    return photos.filter(p => activeAlbum === "ungrouped" ? !(p.albumId ?? p.folderId) :
      ids.has(p.albumId ?? p.folderId ?? "")).map(p => p.id);
  }, [activeAlbum, albumsForUi, photos]);

  const baseFilteredPhotos = useMemo(() => {
    const pending = new Set(pendingAI);
    const selectedList=lists.find(l=>l.id===activeClient);
    const chosen=selectedList?new Set(selectedList.items.map(item=>item.id)):null;
    const counts=pickCounts(lists);
    let list = photos.filter(p=>!chosen||chosen.has(p.id)).map(photo=>{
      const p={...photo,aiPending: pending.has(photo.id),submissionCount:counts.get(photo.id)};
      const tag=p.xmpLabel && !p.adminColorTags?.length ? labelColor(p.xmpLabel,names) : undefined;
      return tag?{...p,adminColorTags:[tag]}:p;
    });
    if(ratingFilter!=="all"){
      const n=Number(ratingFilter);
      list=list.filter(p=>n>0?(p.rating??0)>=n:(p.rating??0)===n);
    }
    if(versionFilter!=="all") list=list.filter(p=>((p.versionCount??1)>1)===(versionFilter==="edited"));

    if (groupIds) {
      const inGroup = new Set(groupIds);
      list = list.filter(p => inGroup.has(p.id));
    }

    if (colorFilter.length > 0) {
      list = list.filter((p) => (p.adminColorTags ?? []).some((tag) => colorFilter.includes(tag)));
    }

    if (clientMarkedFilter) {
      list = list.filter((p) => project?.clientSelectionEnabled ? !!p.submissionCount : p.hasClientMarks === true);
    }

    const q = searchQuery.trim().toLowerCase();
    return q ? list.filter(p => p.fileName.toLowerCase().includes(q)) : list;
  }, [project?.clientSelectionEnabled,lists,activeClient,groupIds,pendingAI, clientMarkedFilter, colorFilter, searchQuery, photos,ratingFilter,versionFilter,names]);

  const aiCullCounts = useMemo(() => countAiCullFilters(baseFilteredPhotos), [baseFilteredPhotos]);
  const hasAnyAiCullResults = aiCullCounts.best + aiCullCounts.blink + aiCullCounts.duplicate + aiCullCounts.blur > 0;

  const basicCounts=useMemo(()=>({exposure:baseFilteredPhotos.filter(p=>p.basicScreen && p.basicScreen.exposure!=="none").length,
    detail:baseFilteredPhotos.filter(p=>p.basicScreen?.detail==="very_low_detail").length}),[baseFilteredPhotos]);
  const filteredPhotos = useMemo(() => {
    return baseFilteredPhotos.filter(p=>matchesAiCullFilter(p,aiCullFilter) && (basicFilter==="all" ||
      (basicFilter==="exposure" ? !!p.basicScreen && p.basicScreen.exposure!=="none" : p.basicScreen?.detail==="very_low_detail")));
  }, [baseFilteredPhotos, aiCullFilter,basicFilter]);

  const publishedCount = filteredPhotos.filter(p => p.isPublished).length;
  const displayPhotos = useMemo(() => {
    const list = filteredPhotos.filter(p => publishFilter === "all" || Boolean(p.isPublished) === (publishFilter === "published"));
    return sortGalleryPhotos(list, sortKey, sortDir);
  }, [filteredPhotos, publishFilter, sortKey, sortDir]);

  const selectedPhotoIds = useMemo(()=>new Set(displayPhotos.filter(p=>selection.has(p.id)).map(p=>p.id)),[selection,displayPhotos]);
  if(selection.size!==selectedPhotoIds.size)setSelectedPhotoIds(selectedPhotoIds);

  const filtering = !!activeClient || ratingFilter!=="all" || versionFilter!=="all" || aiCullFilter!=="all" || basicFilter!=="all" || publishFilter !== "all" || !!searchQuery.trim() || clientMarkedFilter || colorFilter.length > 0;
  const childAlbums = useMemo(
    () => getChildAlbums(albumsForUi, activeAlbum),
    [activeAlbum, albumsForUi],
  );
  const [printQueueFolderId, setPrintQueueFolderId] = useState<string | null>(null);
  const printFolders = folders.filter((folder) => folder.folder_kind === "print");
  const printQueueFolder = printFolders.find((folder) => folder.id === printQueueFolderId);

  const handleAlbumClick = (albumId: string) => {
    setActiveAlbum(albumId);
    setSearchQuery("");
    setClientMarkedFilter(false);
    setActiveClient("");
    setColorFilter([]);setRatingFilter("all");setVersionFilter("all");setAiCullFilter("all");setBasicFilter("all");
    setPublishFilter("all");
    anchor.current = null;
    setSelectedPhotoIds(new Set());
    setShowNewFolder(false);
    setExpandedAlbums((prev) => new Set([...prev, albumId]));
  };

  const albumBreadcrumb = useMemo(() => {
    if (activeAlbum === "all") return [];
    if (activeAlbum === "ungrouped") return [{id: activeAlbum, name: tr("Ungrouped")}];
    const trail: { id: string; name: string }[] = [];
    const walk = (albums: Album[], target: string): boolean => {
      for (const a of albums) {
        if (a.id === target) {
          trail.push({ id: a.id, name: a.name });
          return true;
        }
        if (a.children && walk(a.children, target)) {
          trail.unshift({ id: a.id, name: a.name });
          return true;
        }
      }
      return false;
    };
    walk(albumsForUi, activeAlbum);
    return trail;
  }, [activeAlbum, albumsForUi, tr]);


  const [albumsOpen, setAlbumsOpen] = useState(true);
  const [desktop, setDesktop] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const media = window.matchMedia("(min-width: 1024px)");
    const sync = () => setDesktop(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const refreshPhotos = useCallback(async (ids?: string[], signal?: AbortSignal) => {
    const scoped = Array.isArray(ids);
    const requested = scoped ? [...new Set(ids)].slice(0, AI_SCOPED_REFRESH_LIMIT) : [];
    if (scoped && !requested.length) return;
    try {
      const query = new URLSearchParams();
      for (const id of requested) query.append("photo", id);
      const res = await fetch(`/api/projects/${projectId}${scoped ? "?" + query : ""}`, { signal });
      if (!res.ok) throw new Error("Unable to refresh photos");
      const body = await res.json();
      if (!body.success || !Array.isArray(body.data?.photos)) throw new Error("Unable to refresh photos");
      if (signal?.aborted) return;
      if (scoped) {
        setPhotos(current => mergeAiPhotoSubset(current, requested, body.data.photos as Photo[]));
      } else {
        setPhotos(body.data.photos as Photo[]);
        if(body.data.project)setProject(body.data.project);
      }
    } catch (error) {
      // A scoped AI refresh can be retried on the next bounded queue poll.
      if (scoped) throw error;
    }
  }, [projectId]);

  const polling=usePhotoPolling(projectId,photos,setPhotos)

  const toggleColorFilter = useCallback((color: ColorLabel) => {
    setColorFilter((prev) => prev.includes(color) ? prev.filter((value) => value !== color) : [...prev, color]);
  }, []);

  const editReview:EditReview=(ids,change)=>{
    const targets=displayPhotos.filter(p=>ids.includes(p.id)&&!p.isPlaceholder&&!p.processingState);
    if(!targets.length)return;
    const targetIds=targets.map(p=>p.id);
    const color="color" in change && change.color!=="none" && !targets.every(p=>p.adminColorTags?.includes(change.color)) ? change.color : "none";
    const label=color==="none"?"":names[colors.indexOf(color)];
    const patch="rating" in change?change:{color,label};
    setPhotos(old=>old.map(p=>!targetIds.includes(p.id)?p:"rating" in change?{...p,rating:change.rating}
      :{...p,colorLabel:color,xmpLabel:label,adminColorTags:color==="none"?[]:[color]}));
    saveQueue.current=saveQueue.current.then(async()=>{
      for(let i=0;i<targetIds.length;i+=50){
        const res=await fetch(`/api/projects/${projectId}/review`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({...patch,ids:targetIds.slice(i,i+50)})});
        if(!res.ok)throw new Error();
      }
    }).catch(()=>{setReviewError(true);void refreshPhotos()});
  };
  const handleToggleAdminColorTag=(photoId:string,color:Exclude<ColorLabel,"none">)=>editReview([photoId],{color});

  const handleRemoveClientMark = useCallback(async (photo: Photo, viewerSessionId: string) => {
    const res = await fetch(`/api/photos/${photo.id}/client-mark`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, viewerSessionId }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || body.success !== true) {
      console.error('Client mark removal failed:', body.error)
      return
    }

    const clientMarkDetails = Array.isArray(body.data?.clientMarkDetails) ? body.data.clientMarkDetails : []
    const clientMarkCount = Number(body.data?.clientMarkCount) || 0
    setPhotos((prev) => prev.map((item) => item.id === photo.id ? {
      ...item,
      clientMarkDetails,
      clientMarkCount,
      hasClientMarks: body.data?.hasClientMarks === true,
      clientMarked: item.clientMarked && item.clientMarkDetails?.some((mark) => mark.viewerSessionId === viewerSessionId)
        ? false
        : item.clientMarked,
    } : item))
  }, [projectId])

  const handleRefresh = async () => {
    polling.restart();
    setPicksRefresh(v=>v+1);
    await Promise.all([refreshPhotos(), refreshFolders()]);
  };

  const getFolderConfigDraft = (folder: FolderItem): FolderConfigDraft => folderConfigDrafts[folder.id] || {
    accessMode: folder.access_mode || 'public',
    password: '',
    folderKind: folder.folder_kind || 'standard',
    customerUploadEnabled: folder.customer_upload_enabled === true,
    customerUploadDefaultPublic: folder.customer_upload_default_public !== false,
    customerUploadRequirePublicChoice: folder.customer_upload_public_choice_visible !== false,
    prefixRulesText: (folder.routing_prefix_rules || []).map((rule) => rule.prefix).filter(Boolean).join(', '),
    printMode: folder.print_mode || 'manual',
    printQrEnabled: folder.print_qr_enabled !== false,
    printQrPosition: folder.print_qr_position || 'bottom-right',
    printQrSizeRatio: String(folder.print_qr_size_ratio ?? 0.18),
    printQrOffsetX: String(folder.print_qr_offset_x ?? 0),
    printQrOffsetY: String(folder.print_qr_offset_y ?? 0),
  }

  const togglePhotoSelection = useCallback((photoId: string, selected: boolean, range: boolean) => {
    const start = range ? displayPhotos.findIndex(p => p.id === anchor.current) : -1;
    const end = displayPhotos.findIndex(p => p.id === photoId);
    if (start < 0) anchor.current = photoId;
    const ids = start < 0 ? [photoId] : displayPhotos.slice(Math.min(start,end), Math.max(start,end)+1).map(p=>p.id);
    setSelectedPhotoIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) { if (selected) next.add(id); else next.delete(id); }
      return next;
    });
  }, [displayPhotos]);

  const clearSelection = useCallback(() => {
    anchor.current = null;
    setSelectedPhotoIds(new Set());
    setMoveTargetFolderId("");
  }, []);

  const selectedManagedFolders = folders.filter((folder) => managedFolderIds.has(folder.id));

  useEffect(() => {
    setSelectedPhotoIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(displayPhotos.map((photo) => photo.id));
      const next = new Set(Array.from(prev).filter((id) => validIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [displayPhotos]);

  const allVisibleSelected =
    displayPhotos.length > 0 && displayPhotos.every((p) => selectedPhotoIds.has(p.id));
  const someVisibleSelected = displayPhotos.some((p) => selectedPhotoIds.has(p.id));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedPhotoIds((prev) => {
        const next = new Set(prev);
        for (const p of displayPhotos) next.delete(p.id);
        return next;
      });
    } else {
      setSelectedPhotoIds((prev) => {
        const next = new Set(prev);
        for (const p of displayPhotos) next.add(p.id);
        return next;
      });
    }
  };

  const handleBatchMove = async (target: string, ids: string[], skipUndoToast = false) => {
    if (!ids.length || moving || publishing || deleting || downloadingBatch) return;

    const prevFolderByPhoto = new Map<string, string | null>();
    for (const p of photos) {
      if (ids.includes(p.id)) {
        prevFolderByPhoto.set(p.id, p.folderId || null);
      }
    }

    setMoving(true);
    try {
      const folderId = target || null;
      const res = await fetch("/api/photos", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          photoIds: ids,
          folderId,
        }),
      });
      const body = await res.json();
      if (body.success) {
        await Promise.all([refreshPhotos(), refreshFolders()]);
        clearSelection();
        setBatchMoreOpen(false);
        const destName = target ? (folders.find((f) => f.id === target)?.name || tr("Albums")) : tr("All Photos");
        if (!skipUndoToast) {
          toast({
            variant: "success",
            title: tr("Moved {count} photos to {album}")
              .replace("{count}", String(ids.length))
              .replace("{album}", destName),
            action: {
              label: tr("Undo"),
              onClick: async () => {
                const groups = new Map<string, string[]>();
                prevFolderByPhoto.forEach((prevId, pid) => {
                  const key = prevId ?? "";
                  const list = groups.get(key) ?? [];
                  list.push(pid);
                  groups.set(key, list);
                });
                for (const [prevKey, pids] of groups.entries()) {
                  await fetch("/api/photos", {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ photoIds: pids, folderId: prevKey || null }),
                  });
                }
                await Promise.all([refreshPhotos(), refreshFolders()]);
                toast({ variant: "info", title: tr("Move undone") });
              },
            },
          });
        }
      } else {
        toast({ variant: "error", title: tr("Could not move photos") });
      }
    } catch {
      toast({ variant: "error", title: tr("Could not move photos") });
    } finally {
      setMoving(false);
    }
  };

  const handleDeleteCurrentVersion = async (photo: Photo) => {
    const versionNo = photo.latestVersionNo;
    if (!versionNo) return;

    const res = await fetch(`/api/photos/${photo.id}?mode=current-version&versionNo=${encodeURIComponent(String(versionNo))}`, {
      method: 'DELETE',
    });
    const body = await res.json();
    if (body.success) {
      await refreshPhotos();
      toast({ variant: "success", title: tr("Deleted current version") });
    } else {
      toast({ variant: "error", title: tr("Operation unavailable. Please refresh and try again.") });
    }
  };

  const handleDeleteAllVersions = async (photo: Photo) => {
    const res = await fetch(`/api/photos/${photo.id}?mode=all-versions`, {
      method: 'DELETE',
    });
    const body = await res.json();
    if (body.success) {
      await refreshPhotos();
      toast({ variant: "success", title: tr("Photo moved to recycle bin") });
    } else {
      toast({ variant: "error", title: tr("Operation unavailable. Please refresh and try again.") });
    }
  };

  const handleBatchDelete = async (mode: 'current-version' | 'all-versions') => {
    if (selectedPhotoIds.size === 0) return;

    const selectedPhotos = displayPhotos.filter((p) => selectedPhotoIds.has(p.id));
    const photoIds = selectedPhotos.map((photo) => photo.id);

    if (photoIds.length === 0) return;

    setDeleting(true);
    try {
      const versionNoByPhotoId = Object.fromEntries(
        selectedPhotos
          .filter((photo) => typeof photo.latestVersionNo === 'number')
          .map((photo) => [photo.id, photo.latestVersionNo as number])
      );

      const res = await fetch('/api/photos', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          photoIds,
          mode,
          versionNoByPhotoId: mode === 'current-version' ? versionNoByPhotoId : undefined,
        }),
      });
      const body = await res.json();
      if (body.success) {
        await refreshPhotos();
        clearSelection();
        setBatchMoreOpen(false);
        toast({
          variant: "success",
          title: tr("Deleted {count} photos").replace("{count}", String(photoIds.length)),
        });
      } else {
        toast({ variant: "error", title: tr("Operation unavailable. Please refresh and try again.") });
      }
    } finally {
      setDeleting(false);
    }
  };

  const handleTogglePublish = async (photo: Photo, isPublished: boolean) => {
    setPublishing(true);
    try {
      const res = await fetch(`/api/photos/${photo.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isPublished }),
      });
      const body = await res.json();
      if (body.success) {
        await refreshPhotos();
        toast({
          variant: "success",
          title: tr(isPublished ? "Photo published" : "Photo unpublished"),
          action: {
            label: tr("Undo"),
            onClick: async () => {
              await fetch(`/api/photos/${photo.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isPublished: !isPublished }),
              });
              await refreshPhotos();
            },
          },
        });
      } else {
        toast({ variant: "error", title: tr("Operation unavailable. Please refresh and try again.") });
      }
    } finally {
      setPublishing(false);
    }
  };

  const handleOpenPrint = useCallback((photo: Photo) => {
    if (typeof window === 'undefined') return
    window.open(`/projects/${encodeURIComponent(projectId)}/print/${encodeURIComponent(photo.id)}`, '_blank', 'noopener,noreferrer')
  }, [projectId])

  const handleMarkPrinted = useCallback(async (photo: Photo) => {
    const res = await fetch(`/api/photos/${photo.id}/mark-printed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || body.success !== true) {
      toast({ variant: "error", title: body.error || tr("Could not update print status") })
      return
    }

    const nextPrintCount = Number(body.data?.printCount) || 0
    const nextLastPrintedAt = typeof body.data?.lastPrintedAt === 'string' ? body.data.lastPrintedAt : undefined

    setPhotos((prev) => prev.map((item) => item.id === photo.id ? {
      ...item,
      printCount: nextPrintCount,
      lastPrintedAt: nextLastPrintedAt,
    } : item))
    toast({ variant: "success", title: tr("Marked as printed") })
  }, [projectId, toast, tr])

  const handleQueuePhotoPrinted = useCallback((photoId: string, printCount: number, lastPrintedAt?: string | null) => {
    setPhotos((prev) => prev.map((item) => item.id === photoId ? {
      ...item,
      printCount,
      lastPrintedAt: lastPrintedAt || undefined,
    } : item))
  }, [])

  const handleBatchPublish = async (isPublished: boolean) => {
    if (selectedPhotoIds.size === 0) return;
    const photoIds = Array.from(selectedPhotoIds);
    const prevPublishedById = new Map<string, boolean>();
    for (const p of photos) {
      if (selectedPhotoIds.has(p.id)) {
        prevPublishedById.set(p.id, p.isPublished === true);
      }
    }
    setPublishing(true);
    try {
      const res = await fetch('/api/photos', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          photoIds,
          isPublished,
        }),
      });
      const body = await res.json();
      if (body.success) {
        await refreshPhotos();
        clearSelection();
        setBatchMoreOpen(false);
        toast({
          variant: "success",
          title: tr(isPublished ? "Published {count} photos" : "Unpublished {count} photos").replace("{count}", String(photoIds.length)),
          action: {
            label: tr("Undo"),
            onClick: async () => {
              const toPublish: string[] = [];
              const toUnpublish: string[] = [];
              prevPublishedById.forEach((wasPub, pid) => {
                if (wasPub) toPublish.push(pid);
                else toUnpublish.push(pid);
              });
              if (toPublish.length) {
                await fetch('/api/photos', {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ photoIds: toPublish, isPublished: true }),
                });
              }
              if (toUnpublish.length) {
                await fetch('/api/photos', {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ photoIds: toUnpublish, isPublished: false }),
                });
              }
              await refreshPhotos();
              toast({ variant: "info", title: tr("Publish status restored") });
            },
          },
        });
      } else {
        toast({ variant: "error", title: tr("Operation unavailable. Please refresh and try again.") });
      }
    } finally {
      setPublishing(false);
    }
  };

  const handleBatchDownload = async (variant: 'preview' | 'full' | 'original') => {
    if (selectedPhotoIds.size === 0 || bulkDownloadAbort.current) return;
    const controller = new AbortController();
    bulkDownloadAbort.current = controller;
    setDownloadingBatch(true);
    try {
      const result = await downloadPhotoZip({photoIds:Array.from(selectedPhotoIds),variant,includeWatermark:variant!=='original'&&includeWatermark},controller.signal);
      toast({variant:"success",title:tr(result==='saved'?"Download completed":"Download started")});
      setDownloadChoiceOpen(false);
    } catch (error) {
      if(!controller.signal.aborted && !(error instanceof DOMException && error.name==='AbortError'))
        toast({variant:"error",title:error instanceof Error?error.message:tr("Download failed")});
    } finally {
      if(bulkDownloadAbort.current===controller)bulkDownloadAbort.current=null;
      setDownloadingBatch(false);
    }
  };

  const folderPath = (id: string) => {
    const folder = folders.find((entry) => entry.id === id);
    return folder ? albumPath(folder, folders) : "";
  };

  const canMoveFolder = (id: string, parentId: string | null) => {
    const source = folders.find((f) => f.id === id);
    if (!source || (source.parent_id || null) === parentId) return false;
    const visited = new Set([id]);
    for (let cursor = parentId; cursor;) {
      const row = folders.find((f) => f.id === cursor);
      if (!row || visited.has(cursor)) return false;
      visited.add(cursor);
      cursor = row.parent_id || null;
    }
    return true;
  };

  const moveFolderTo = async (id: string, parentId: string | null) => {
    if (!canManageFolders || !canMoveFolder(id, parentId) || movingFolder.current) return;
    movingFolder.current = true;
    setMovingFolderBusy(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/folders`, {
        method: "PATCH",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({ folderId: id, parentId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.success !== true || body.data?.parent_id !== parentId) {
        toast({variant: "error", title: tr("Could not move album")});
        return;
      }
      setFolders((prev) => prev.map((folder) => folder.id === id ? {...folder, parent_id: parentId} : folder));
      if (parentId) setExpandedAlbums((prev) => new Set([...prev, parentId]));
      setMoveFolderDialog(null);
      toast({variant: "success", title: tr("Album moved")});
    } catch {
      toast({variant: "error", title: tr("Could not move album")});
    } finally {
      movingFolder.current = false;
      setMovingFolderBusy(false);
    }
  };

  const dropFolder = (event: DragEvent, parentId: string | null) => {
    if (!event.dataTransfer.types.includes(ALBUM_DRAG_TYPE)) return;
    event.preventDefault();
    event.stopPropagation();
    const id = event.dataTransfer.getData(ALBUM_DRAG_TYPE);
    setFolderDrag(null);
    if (folderDrag === id) void moveFolderTo(id, parentId);
  };

  const openFolderSettings = (section: "albums" | "print" | "customer") => {
    setManagedFolderIds(new Set());
    setRenamingFolderName("");
    setFolderSettingsSection(section);
    setManageFoldersOpen(true);
    setSidebarOpen(false);
  };

  const requestFolderDelete = (id: string) => {
    if (!canManageFolders) return;
    setManagedFolderIds(new Set([id]));
    setDeleteFoldersConfirmOpen(true);
    setSidebarOpen(false);
  };

  const toggleManagedFolder = (folderId: string, checked: boolean) => {
    setManagedFolderIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(folderId);
      else next.delete(folderId);
      return next;
    });
  };

  const handleRenameManagedFolder = async () => {
    if (selectedManagedFolders.length !== 1) return;
    const target = selectedManagedFolders[0];
    const name = renamingFolderName.trim();
    if (!name) return;

    const res = await fetch(`/api/projects/${projectId}/folders`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderId: target.id, name }),
    });
    const body = await res.json();
    if (body.success) {
      await refreshFolders();
      setRenamingFolderName(name);
    } else {
      console.error('Rename folder failed:', body.error);
    }
  };

  const handleSaveFolderAccess = async (folder: FolderItem) => {
    const draft = getFolderConfigDraft(folder)
    const prefixRules = draft.prefixRulesText
      .split(',')
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean)
      .map((prefix) => ({ prefix, enabled: true, sources: ['ftp'] }))
    setSavingFolderAccessId(folder.id)
    try {
      const res = await fetch(`/api/projects/${projectId}/folders`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderId: folder.id,
          accessMode: folderSettingsSection === "albums" ? draft.accessMode : undefined,
          password: folderSettingsSection === "albums" && draft.accessMode === 'password_protected' ? draft.password : undefined,
          folderKind: folderSettingsSection === "print" ? draft.folderKind : undefined,
          settings: folderSettingsSection === "customer" ? {
            customer_upload: {
              enabled: draft.customerUploadEnabled,
              default_public: draft.customerUploadDefaultPublic,
              require_public_choice: draft.customerUploadRequirePublicChoice,
            },
            routing: {
              prefix_rules: prefixRules,
            },
          } : folderSettingsSection === "print" ? {
            print: {
              mode: draft.printMode,
              qr: {
                enabled: draft.printQrEnabled,
                position: draft.printQrPosition,
                size_ratio: Number(draft.printQrSizeRatio) || 0.18,
                offset_x: Number(draft.printQrOffsetX) || 0,
                offset_y: Number(draft.printQrOffsetY) || 0,
              },
            },
          } : undefined,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.success !== true) {
        toast({ variant: "error", title: body.error || tr("Could not save album access") })
        return
      }
      setFolderConfigDrafts((prev) => ({ ...prev, [folder.id]: { ...draft, password: '' } }))
      await refreshFolders()
      await refreshPhotos()
      toast({ variant: "success", title: tr("Album settings saved") })
    } catch {
      toast({ variant: "error", title: tr("Could not save album access") })
    } finally {
      setSavingFolderAccessId(null)
    }
  }

  const handleUploadPrintTemplate = async (folder: FolderItem, file: File | null) => {
    if (!file) return
    setUploadingPrintTemplateId(folder.id)
    try {
      const formData = new FormData()
      formData.append('file', file)
      const res = await fetch(`/api/projects/${projectId}/folders/${folder.id}/print-template`, {
        method: 'POST',
        body: formData,
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.success !== true) {
        toast({ variant: "error", title: body.error || tr("Could not upload print template") })
        return
      }
      await refreshFolders()
      toast({ variant: "success", title: tr("Print template uploaded") })
    } catch {
      toast({ variant: "error", title: tr("Could not upload print template") })
    } finally {
      setUploadingPrintTemplateId(null)
    }
  }

  const handleRemovePrintTemplate = async (folder: FolderItem) => {
    setRemovingPrintTemplateId(folder.id)
    try {
      const res = await fetch(`/api/projects/${projectId}/folders/${folder.id}/print-template`, {
        method: 'DELETE',
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.success !== true) {
        toast({ variant: "error", title: body.error || tr("Could not remove print template") })
        return
      }
      await refreshFolders()
      toast({ variant: "success", title: tr("Print template removed") })
    } catch {
      toast({ variant: "error", title: tr("Could not remove print template") })
    } finally {
      setRemovingPrintTemplateId(null)
    }
  }

  const printPreviewPhotoIds = useMemo(() => {
    const printFolderIds = new Set(folders.filter((folder) => folder.folder_kind === 'print').map((folder) => folder.id))
    return displayPhotos.filter((photo) => photo.folderId && printFolderIds.has(photo.folderId)).map((photo) => photo.id)
  }, [displayPhotos, folders])

  const handleRotateCustomerUploadToken = async (folder: FolderItem) => {
    setSavingFolderAccessId(folder.id)
    try {
      const res = await fetch(`/api/projects/${projectId}/folders`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderId: folder.id,
          rotateCustomerUploadToken: true,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.success !== true) {
        toast({ variant: "error", title: body.error || tr("Could not generate upload token") })
        return
      }
      await refreshFolders()
      toast({ variant: "success", title: tr("Upload link refreshed") })
    } catch {
      toast({ variant: "error", title: tr("Could not generate upload token") })
    } finally {
      setSavingFolderAccessId(null)
    }
  }

  const handleCopyUploadLink = async (folder: FolderItem) => {
    if (!folder.customer_upload_token || !origin) return;
    const uploadUrl = `${origin}/upload/${folder.customer_upload_token}`;
    try {
      await navigator.clipboard.writeText(uploadUrl);
    } catch {
      const el = document.createElement("textarea");
      el.value = uploadUrl;
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
    }
    setCopiedUploadFolderId(folder.id);
    toast({ variant: "success", title: tr("Copied to clipboard") });
    window.setTimeout(() => setCopiedUploadFolderId((current) => current === folder.id ? null : current), 2000);
  }

  const handleRotatePrintClientToken = async (folder: FolderItem) => {
    setSavingFolderAccessId(folder.id)
    try {
      const res = await fetch(`/api/projects/${projectId}/folders`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderId: folder.id,
          rotatePrintClientToken: true,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.success !== true) {
        toast({ variant: "error", title: body.error || tr("Could not generate print client token") })
        return
      }
      await refreshFolders()
      toast({ variant: "success", title: tr("Print client token updated") })
    } catch {
      toast({ variant: "error", title: tr("Could not generate print client token") })
    } finally {
      setSavingFolderAccessId(null)
    }
  }

  const handleCopyPrintClientToken = async (folder: FolderItem) => {
    if (!folder.print_client_token) return
    try {
      await navigator.clipboard.writeText(folder.print_client_token)
    } catch {
      const el = document.createElement("textarea");
      el.value = folder.print_client_token;
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
    }
    setCopiedPrintClientFolderId(folder.id);
    toast({ variant: "success", title: tr("Copied to clipboard") });
    window.setTimeout(() => setCopiedPrintClientFolderId((current) => current === folder.id ? null : current), 2000);
  }

  const handleDeleteManagedFolders = () => {
    if (selectedManagedFolders.length === 0) return;
    setDeleteFoldersConfirmOpen(true);
  };

  const confirmDeleteManagedFolders = async () => {
    if (selectedManagedFolders.length === 0) return;
    setDeletingFolders(true);
    try {
      const count = selectedManagedFolders.length;
      const res = await fetch(`/api/projects/${projectId}/folders`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderIds: selectedManagedFolders.map((folder) => folder.id) }),
      });
      const body = await res.json();
      if (body.success) {
        await Promise.all([refreshFolders(), refreshPhotos()]);
        if (Array.isArray(body.deletedFolderIds) && body.deletedFolderIds.includes(activeAlbum)) handleAlbumClick("all");
        setManagedFolderIds(new Set());
        setRenamingFolderName('');
        setDeleteFoldersConfirmOpen(false);
        toast({
          variant: "success",
          title: tr("Deleted {count} albums").replace("{count}", String(count)),
        });
      } else {
        toast({ variant: "error", title: body.code === "protected_album_has_photos"
          ? tr("Move the photos to another protected album before deleting this album.")
          : body.code === "protected_album_has_pending_uploads" ? tr("Wait for active uploads to finish before deleting this album.")
          : tr("Could not delete albums") });
      }
    } catch {
      toast({variant: "error", title: tr("Could not delete albums")});
    } finally {
      setDeletingFolders(false);
    }
  };

  const cycleSort = () => {
    if (sortKey === "date") {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    }
  };

  const activeFilterChips = useMemo(() => {
    const colorNames: Record<string, string> = {};
    colors.forEach((c, idx) => {
      colorNames[c] = names[idx] || defaultNames[idx] || c;
    });
    return buildActiveFilterChips({
      searchQuery,
      colorFilter,
      colorNames,
      clientMarkedFilter,
      clientMarkedLabel: tr(project?.clientSelectionEnabled ? "Submitted photos" : "Client Tagged"),
      ratingFilter,
      ratingLabel: (val) =>
        val === "0" ? tr("Unrated") : val === "-1" ? tr("Rejected") : `${"★".repeat(Number(val))}${Number(val) < 5 ? "+" : ""}`,
      versionFilter,
      versionLabel: (val) => tr(val === "original" ? "Original photo" : "Retouched"),
      aiCullFilter,
      aiCullLabel: (val) =>
        val === "best"
          ? tr("Burst picks")
          : val === "blink"
          ? tr("Blink")
          : val === "duplicate"
          ? tr("Duplicate")
          : tr("Blurry"),
    });
  }, [searchQuery, colorFilter, names, clientMarkedFilter, project?.clientSelectionEnabled, ratingFilter, versionFilter, aiCullFilter, tr]);

  const heading = loading
    ? tr("Loading…")
    : error
      ? tr("Could not load project")
      : notFound
        ? tr("Project not found")
        : (project?.name?.trim() || "Untitled project");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const showMeta = Boolean(project) && !notFound && !error && !loading;

  const isProjectPaused = Boolean(project?.visual_settings?.share_access?.paused);
  const isProjectLive = !isProjectPaused && photos.some(photo => photo.isPublished);
  const activeAlbumTitle =
    activeAlbum === "ungrouped" ? tr("Ungrouped") : albumBreadcrumb.length > 0 ? albumBreadcrumb[albumBreadcrumb.length - 1].name : tr("All Photos");

  const toggleSidebar = () => {
    if (typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches) {
      setSidebarCollapsed((v) => !v);
    } else {
      setSidebarOpen((v) => !v);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("dialog[open]")) return;
      if (sidebarOpen) {
        setSidebarOpen(false);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && target.closest("input, textarea, select, dialog, [role='dialog']")) return;
      if (
        selectedPhotoIds.size > 0 &&
        !editSection &&
        !shareOpen &&
        !manageFoldersOpen &&
        !deleteConfirmOpen &&
        !downloadChoiceOpen &&
        !batchMoreOpen &&
        !pendingMove &&
        !uploadOpen
      ) {
        clearSelection();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    sidebarOpen,
    selectedPhotoIds.size,
    editSection,
    shareOpen,
    manageFoldersOpen,
    deleteConfirmOpen,
    downloadChoiceOpen,
    batchMoreOpen,
    pendingMove,
    uploadOpen,
    clearSelection,
  ]);

  return (
    <div className="sf-work flex min-h-dvh flex-col bg-gallery-paper text-gallery-ink">
      <Navbar
        compactHeight
        breadcrumb={
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <button
              type="button"
              aria-controls="project-sidebar"
              aria-expanded={desktop ? !sidebarCollapsed : sidebarOpen}
              aria-label={tr("Toggle sidebar")}
              title={tr("Toggle sidebar")}
              onClick={toggleSidebar}
              className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-sm text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink active:scale-[0.96]"
            >
              <PanelLeft size={18} strokeWidth={1.6} aria-hidden="true" />
            </button>
            <Link
              href="/dashboard"
              className="inline-flex shrink-0 items-center gap-1 rounded-sm py-1 pr-1 text-gallery-stone transition-colors hover:text-gallery-ink"
              aria-label={tr("Projects")}
            >
              <ChevronLeft size={16} aria-hidden="true" />
              <span className="hidden sm:inline">{tr("Projects")}</span>
            </Link>
            <span className="text-gallery-line" aria-hidden="true">/</span>
            <h1 className="truncate font-semibold tracking-[-0.015em] text-gallery-ink">{heading}</h1>
            {showMeta ? (
              <span
                className={`hidden shrink-0 items-center gap-1.5 rounded-sm px-2 py-0.5 text-xs font-medium md:inline-flex ${
                  isProjectPaused
                    ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
                    : isProjectLive
                      ? "bg-tech-blue-soft text-tech-blue"
                      : "bg-gallery-paper-deep text-gallery-stone"
                }`}
              >
                <span
                  className={`size-1.5 rounded-full ${
                    isProjectPaused
                      ? "bg-amber-500"
                      : isProjectLive
                        ? "bg-tech-blue"
                        : "bg-gallery-stone/40"
                  }`}
                  aria-hidden="true"
                />
                {isProjectPaused ? tr("Access paused") : isProjectLive ? tr("Client gallery open") : tr("No published photos")}
              </span>
            ) : null}
          </div>
        }
        actions={
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              className="hidden size-9 cursor-pointer place-items-center rounded-sm text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink active:scale-[0.96] disabled:opacity-40 sm:grid"
              title={tr("Refresh")}
              aria-label={tr("Refresh")}
              onClick={handleRefresh}
              disabled={loading || Boolean(error) || notFound}
            >
              <RefreshCw size={16} aria-hidden="true" />
            </button>
            <Link
              aria-label={tr("Preview")}
              title={tr("Preview")}
              href={`/projects/${projectId}/preview`}
              className={`studio-tool ${loading || error || notFound ? "pointer-events-none opacity-45" : ""}`}
              onClick={(e) => {
                if (loading || error || notFound) e.preventDefault();
              }}
            >
              <Eye size={15} aria-hidden="true" />
              <span className="hidden md:inline">{tr("Preview")}</span>
            </Link>
            <button
              type="button"
              className="studio-tool"
              onClick={() => setShareOpen(true)}
              disabled={loading || Boolean(error) || notFound}
            >
              <Share2 size={15} aria-hidden="true" />
              <span className="hidden md:inline">{tr("Share")}</span>
            </button>
          </div>
        }
      />

      <div className="flex min-h-0 flex-1">
        {sidebarOpen ? (
          <button
            type="button"
            aria-label={tr("Close")}
            onClick={() => setSidebarOpen(false)}
            className="fixed inset-0 z-40 bg-gallery-night/40 backdrop-blur-[1px] lg:hidden"
          />
        ) : null}

        <aside
          id="project-sidebar"
          aria-label={tr("Workspace")}
          className={`fixed inset-y-0 left-0 z-50 flex w-72 shrink-0 flex-col gap-5 overflow-y-auto border-r border-gallery-line bg-gallery-paper p-3.5 transition-transform duration-200 ease-studio-drawer lg:sticky lg:top-14 lg:z-auto lg:h-[calc(100dvh-3.5rem)] lg:w-64 lg:translate-x-0 ${
            sidebarOpen ? "translate-x-0 shadow-float" : "-translate-x-full"
          } ${sidebarCollapsed ? "lg:hidden" : ""}`}
        >
          <div className="flex items-center justify-between border-b border-gallery-line pb-2.5 lg:hidden">
            <p className="truncate px-1 text-sm font-semibold text-gallery-ink">{heading}</p>
            <button
              type="button"
              aria-label={tr("Close")}
              onClick={() => setSidebarOpen(false)}
              className="grid size-8 place-items-center rounded-sm text-gallery-stone hover:bg-gallery-paper-deep hover:text-gallery-ink"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <nav aria-label={tr("Workspace")} className="space-y-0.5">
            <p className="px-2.5 pb-1.5 text-xs font-medium text-gallery-stone">{tr("Workspace")}</p>
            {(
              [
                [
                  LayoutGrid,
                  "All Photos",
                  () => {
                    handleAlbumClick("all");
                    document.getElementById("library")?.scrollIntoView({ block: "start" });
                    setSidebarOpen(false);
                  },
                ],
                [
                  Palette,
                  "Gallery appearance",
                  () => {
                    setEditSection("appearance");
                    setSidebarOpen(false);
                  },
                ],
                [
                  Settings,
                  "Project Settings",
                  () => {
                    setEditSection("settings");
                    setSidebarOpen(false);
                  },
                ],
              ] as const
            ).map(([Icon, label, action]) => (
              <button
                key={label}
                type="button"
                disabled={!showMeta}
                onClick={action}
                aria-current={label === "All Photos" && activeAlbum === "all" ? "page" : undefined}
                className="flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 text-left text-sm font-medium text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink disabled:opacity-45 aria-[current=page]:bg-tech-blue-soft aria-[current=page]:text-tech-blue"
              >
                <Icon size={16} strokeWidth={1.6} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{tr(label)}</span>
              </button>
            ))}
          </nav>

          {project && showMeta && (
            <section className="grid min-w-0 gap-2 border-t border-gallery-line pt-4">
              <h2 className="px-2.5 pb-1 text-xs font-medium text-gallery-stone">{tr("Photo processing")}</h2>
              <AiRetouchPanel
                    key={`ai-${projectId}`}
                    projectId={projectId}
                    photos={photos}
                    visibleIds={displayPhotos.map(p => p.id)}
                    groupIds={groupIds}
                    groupName={activeAlbumTitle}
                    strategy={publishStrategy(project.visual_settings)}
                    onPending={setPendingAI}
                    onOnlineChange={setAiEngineOnline}
                    selectedIds={Array.from(selectedPhotoIds)}
                    onRefresh={refreshPhotos}
                    openTriggerRef={aiRetouchTriggerRef}
                    canManageWorkerKey={isSuperAdmin}
                  />
              <LivePanel
                    key={"live-" + projectId}
                    project={project}
                    refresh={polling.sync}
                    sync={(strategy) =>
                      setProject((prev) =>
                        prev
                          ? { ...prev, visual_settings: { ...prev.visual_settings, auto_publish: strategy !== "manual", publish_strategy: strategy } }
                          : prev,
                      )
                    }
                  />
              <PicksPanel
                  key={"picks-" + projectId}
                  projectId={projectId}
                  deliver={(list) => {
                    if (uploadOpen) {
                      document.getElementById("resume-upload")?.click();
                      return;
                    }
                    setDelivery(list);
                    setUploadOpen(true);
                  }}
                  lists={lists}
                  setLists={setLists}
                  active={activeClient}
                  photos={photos}
                  refresh={picksRefresh}
                  choose={(value) => {
                    handleAlbumClick("all");
                    setActiveClient(value);
                  }}
                />
            </section>
          )}

          <nav aria-label={tr("Photo groups")} className="border-t border-gallery-line pt-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              {folders.length === 0 ? (
                <h2 className="px-2 text-sm font-medium text-gallery-ink">{tr("Photo groups")}</h2>
              ) : (
                <button
                  type="button"
                  aria-expanded={albumsOpen}
                  onClick={() => setAlbumsOpen((prev) => !prev)}
                  className="flex min-h-9 flex-1 cursor-pointer items-center gap-1.5 rounded-sm px-2 text-sm font-medium text-gallery-ink hover:bg-gallery-paper-deep"
                >
                  {albumsOpen ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
                  {tr("Photo groups")}
                </button>
              )}
              {canManageFolders && folders.length > 0 && (
                <button
                  type="button"
                  onClick={() => openFolderSettings("albums")}
                  className="min-h-9 cursor-pointer rounded-sm px-2 text-xs font-medium text-tech-blue hover:bg-tech-blue-soft"
                  aria-label={tr("Manage groups")}
                >
                  {tr("Manage")}
                </button>
              )}
            </div>
            {folders.length === 0 && showMeta && (
              <p className="mb-3 px-2 text-xs leading-5 text-gallery-stone">
                {tr("Group photos by scene or event, like arrivals and group portraits.")}
              </p>
            )}
            {showMeta && canManageFolders && !showNewFolder && (
              <button
                type="button"
                onClick={() => {
                  setAlbumsOpen(true);
                  setShowNewFolder(true);
                }}
                className="mb-2 flex min-h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-sm border border-gallery-line bg-gallery-surface text-[13px] font-medium text-gallery-ink hover:border-gallery-ink/20"
              >
                <Plus size={16} aria-hidden="true" />
                {tr("New group")}
              </button>
            )}
            {showNewFolder && project ? (
              <div className="mb-2.5">
                <AlbumCreator
                  sheet={!desktop}
                  chooseParent
                  type={project.type}
                  projectId={projectId}
                  folders={folders}
                  parentId={activeAlbum === "all" || activeAlbum === "ungrouped" ? undefined : activeAlbum}
                  onCreated={(album) => {
                    void refreshFolders();
                    handleAlbumClick(album.id);
                    if (album.parent_id) setExpandedAlbums((prev) => new Set([...prev, album.parent_id!]));
                    setSidebarOpen(false);
                  }}
                  onCancel={() => setShowNewFolder(false)}
                />
              </div>
            ) : null}

            {folderDrag && canMoveFolder(folderDrag, null) && (
              <div className="mb-2 rounded border border-dashed border-tech-blue px-2 py-2 text-xs text-tech-blue"
                onDragOver={(e) => {if (e.dataTransfer.types.includes(ALBUM_DRAG_TYPE)) {e.preventDefault(); e.dataTransfer.dropEffect = "move";}}}
                onDrop={(e) => dropFolder(e, null)}
              >{tr("Drop here to move to top level")}</div>
            )}
            {albumsOpen && folders.length > 0 ? (
              <AlbumTree
                albums={[...albumsForUi.filter(album => album.id !== "all"), {id:"ungrouped", name:tr("Ungrouped"), photoCount:photos.filter(p => !(p.albumId ?? p.folderId)).length}]}
                activeAlbumId={activeAlbum}
                onSelect={(id) => {
                  handleAlbumClick(id);
                  setSidebarOpen(false);
                }}
                expandedIds={expandedAlbums}
                onToggle={toggleExpand}
                folderActions={canManageFolders ? {
                  dragId: folderDrag,
                  startDrag: setFolderDrag,
                  endDrag: () => setFolderDrag(null),
                  canDrop: (id) => Boolean(folderDrag && !movingFolderBusy && canMoveFolder(folderDrag, id)),
                  onDrop: dropFolder,
                  onMove: (id) => {setMoveFolderDialog({id, parent: folders.find((f) => f.id === id)?.parent_id || ""}); setSidebarOpen(false);},
                  onDelete: requestFolderDelete,
                } : undefined}
              />
            ) : null}
          </nav>
          {project && sections.length > 0 ? (
            <nav aria-label={tr("More tools")} className="space-y-0.5 border-t border-gallery-line pt-4">
              <p className="px-2.5 pb-1.5 text-xs font-medium text-gallery-stone">
                {tr("More tools")}
              </p>
              {printFolders.length > 0 && <button type="button" className="flex min-h-9 w-full items-center gap-2.5 rounded-sm px-2.5 text-left text-sm font-medium text-gallery-stone hover:bg-gallery-paper-deep" onClick={() => {
                    setPrintQueueFolderId((printFolders.find((folder) => folder.id === activeAlbum) || printFolders[0]).id);
                    setSidebarOpen(false);
                  }}>
                    <Printer size={16} aria-hidden="true" />{tr("Print queue")}
                  </button>}
              {canManageFolders && folders.length > 0 && (
                <>
                  <button type="button" className="flex min-h-9 w-full items-center gap-2.5 rounded-sm px-2.5 text-left text-sm font-medium text-gallery-stone hover:bg-gallery-paper-deep" onClick={() => openFolderSettings("print")}>
                    <Printer size={16} aria-hidden="true" />{tr("Print settings")}
                  </button>
                  <button type="button" className="flex min-h-9 w-full items-center gap-2.5 rounded-sm px-2.5 text-left text-sm font-medium text-gallery-stone hover:bg-gallery-paper-deep" onClick={() => openFolderSettings("customer")}>
                    <Upload size={16} aria-hidden="true" />{tr("Customer upload and routing")}
                  </button>
                </>
              )}
              {sections.map(([key, label, Icon]) => (
                <Link
                  key={key}
                  href={"/projects/" + projectId + "/operations/" + key}
                  onClick={() => setSidebarOpen(false)}
                  className="flex min-h-9 items-center gap-2.5 rounded-sm px-2.5 text-sm font-medium text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink"
                >
                  <Icon size={16} strokeWidth={1.6} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{tr(label)}</span>
                </Link>
              ))}
            </nav>
          ) : null}
        </aside>

        <main id="library"
          onDragOver={event => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            const enabled = !uploadOpen && !loading && !error && !notFound;
            event.dataTransfer.dropEffect = enabled ? "copy" : "none";
            setDraggingFiles(enabled);
          }}
          onDragLeave={event => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
            setDraggingFiles(false);
          }}
          onDrop={event => {
            setDraggingFiles(false);
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            if (uploadOpen || loading || error || notFound) return;
            setDroppedFiles(Array.from(event.dataTransfer.files));
            setUploadOpen(true);
          }}
          className="min-w-0 flex-1 scroll-mt-14 px-4 pt-5 pb-32 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-[1440px] space-y-2 sm:space-y-4">
            {draggingFiles && (
              <div className="pointer-events-none fixed inset-4 z-50 grid place-items-center rounded-xl border-2 border-dashed border-tech-blue bg-gallery-surface/90">
                <div className="text-center text-gallery-ink">
                  <Upload className="mx-auto mb-3 text-tech-blue" aria-hidden="true" />
                  <strong>{tr("Drag & drop photos here")}</strong>
                  <p className="mt-1 text-sm">{activeAlbumTitle}</p>
                </div>
              </div>
            )}
            {polling.paused ? (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900"
              >
                <span>
                  {tr("Automatic photo updates paused. Your uploads have not been cancelled.")}
                </span>
                <Button size="sm" variant="outline" onClick={handleRefresh}>
                  {tr("Refresh")}
                </Button>
              </div>
            ) : null}

            {/* Library heading + primary Upload CTA */}
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-4">
              <div className="min-w-0">
                <div className="hidden flex-wrap items-center gap-1 text-[13px] text-gallery-stone sm:flex">
                  <button
                    type="button"
                    onClick={() => handleAlbumClick("all")}
                    className="cursor-pointer transition-colors hover:text-gallery-ink"
                  >
                    {tr("Photo library")}
                  </button>
                  {albumBreadcrumb.length > 0 ? (
                    albumBreadcrumb.map((crumb) => (
                      <span key={crumb.id} className="inline-flex items-center gap-1">
                        <ChevronRight size={13} aria-hidden="true" />
                        <button
                          type="button"
                          onClick={() => handleAlbumClick(crumb.id)}
                          className="cursor-pointer truncate transition-colors hover:text-gallery-ink"
                        >
                          {crumb.name}
                        </button>
                      </span>
                    ))
                  ) : (
                    <>
                      <ChevronRight size={13} aria-hidden="true" />
                      <span className="truncate text-gallery-ink">{tr("All Photos")}</span>
                    </>
                  )}
                </div>
                <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h2 className="min-w-0 truncate text-2xl font-semibold leading-tight tracking-[-0.03em] text-gallery-ink sm:text-[1.75rem]">{activeAlbumTitle}</h2>
                  {showMeta && project && <PhotoProcessingProgress key={projectId} projectId={projectId} photos={photos} paused={polling.paused} watermarkEnabled={project.visual_settings?.watermark?.enabled === true} watermarkSignature={getWatermarkVersionSignature(project)} />}
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  uploadOpen
                    ? document.getElementById("resume-upload")?.click()
                    : setUploadOpen(true)
                }
                disabled={loading || Boolean(error) || notFound}
                className="landing-button landing-button-sm"
              >
                <Upload size={15} aria-hidden="true" />
                <span className="hidden sm:inline">{tr("Upload photos")}</span>
              </button>
            </div>

            {/* Publish status tabs + AI cull filter pills */}
            <div className="flex flex-wrap items-end justify-between gap-3 border-b border-gallery-line">
              <div className="-mb-px flex gap-5 sm:gap-6" role="tablist" aria-label={tr("Published")}>
                {(["all", "unpublished", "published"] as const).map((key) => {
                  const isActive = key === publishFilter;
                  const tabCount =
                    key === "all"
                      ? filteredPhotos.length
                      : key === "published"
                        ? publishedCount
                        : filteredPhotos.length - publishedCount;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setPublishFilter(key)}
                      className={`group inline-flex cursor-pointer items-center gap-2 border-b-2 pb-2.5 text-sm font-medium transition-colors ${
                        isActive
                          ? "border-tech-blue text-gallery-ink"
                          : "border-transparent text-gallery-stone hover:text-gallery-ink"
                      }`}
                    >
                      <span>
                        {tr(
                          key === "all"
                            ? "All"
                            : key === "published"
                              ? "Published"
                              : "Unpublished",
                        )}
                      </span>
                      <span
                        className={`rounded-sm px-1.5 py-0.5 text-xs tabular-nums ${
                          isActive
                            ? "bg-tech-blue-soft text-tech-blue"
                            : "bg-gallery-paper-deep text-gallery-stone"
                        }`}
                      >
                        {tabCount}
                      </span>
                    </button>
                  );
                })}
              </div>

              {(basicCounts.exposure>0 || basicCounts.detail>0 || basicFilter!=="all") && <div className="mb-2 flex w-full flex-wrap items-center gap-1.5" role="group" aria-label={tr("Basic screening")}>
                <span className="text-xs text-gallery-stone">{tr("Basic screening")}:</span>
                {([["all","All",baseFilteredPhotos.length],["exposure","Review exposure",basicCounts.exposure],["detail","Review low detail",basicCounts.detail]] as const).map(([key,label,count])=><button key={key} type="button" aria-pressed={basicFilter===key}
                  onClick={()=>setBasicFilter(key)} className={`inline-flex min-h-7 items-center gap-1.5 rounded-sm border px-2.5 text-xs font-medium ${basicFilter===key?"border-tech-blue bg-tech-blue-soft text-tech-blue":"border-gallery-line bg-gallery-surface text-gallery-stone"}`}>
                  {tr(label)} <span className="tabular-nums">{count}</span></button>)}
              </div>}
              {hasAnyAiCullResults || aiCullFilter !== "all" ? (
                <div
                  className="mb-2 flex w-full flex-wrap items-center gap-1.5"
                  role="group"
                  aria-label={tr("AI review filter")}
                >
                  {(
                    [
                      ["all", "All", aiCullCounts.all],
                      ["best", "Burst picks", aiCullCounts.best],
                      ["blink", "Blink", aiCullCounts.blink],
                      ["duplicate", "Duplicate", aiCullCounts.duplicate],
                      ...(aiCullCounts.blur > 0 || aiCullFilter === "blur"
                        ? ([["blur", "Blurry", aiCullCounts.blur]] as const)
                        : []),
                    ] as ReadonlyArray<readonly [AiCullFilter, string, number]>
                  ).map(([key, label, count]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={aiCullFilter === key}
                      onClick={() => {
                        setAiCullFilter(key);
                        if (
                          (key === "blink" || key === "duplicate" || key === "blur") &&
                          publishFilter === "published"
                        ) {
                          setPublishFilter("all");
                        }
                      }}
                      className={`inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-sm border px-2.5 text-xs font-medium transition-colors ${
                        aiCullFilter === key
                          ? "border-tech-blue bg-tech-blue-soft text-tech-blue"
                          : "border-gallery-line bg-gallery-surface text-gallery-stone hover:text-gallery-ink"
                      }`}
                    >
                      <span>{tr(label)}</span>
                      <span className="tabular-nums opacity-75">{count}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Single-row PhotoToolbar */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 flex-1 sm:min-w-40 sm:max-w-xs">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-gallery-stone"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label={tr("Search…")}
                  placeholder={tr("Search…")}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="studio-field w-full min-w-0 !min-h-9 !pl-9 text-base sm:text-[13px]"
                />
              </div>

              <button
                type="button"
                aria-expanded={toolsOpen}
                aria-controls="photo-tools"
                title={tr("Filters and display")}
                aria-label={tr("Filters and display")}
                className={`studio-tool ${
                  toolsOpen ? "!border-tech-blue/40 !bg-tech-blue-soft/60" : ""
                }`}
                onClick={() => setToolsOpen((v) => !v)}
              >
                <SlidersHorizontal size={15} aria-hidden="true" />
                <span className="hidden sm:inline">{tr("Filters")}</span>
                {(colorFilter.length > 0 ||
                  clientMarkedFilter ||
                  ratingFilter !== "all" ||
                  versionFilter !== "all") ? (
                  <span className="size-1.5 rounded-full bg-tech-blue" aria-hidden="true" />
                ) : null}
              </button>

              <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
                <label className="studio-tool !px-1.5 sm:!px-3">
                  <span className="hidden text-gallery-stone sm:inline">{tr("Sort")}</span>
                  <select
                    aria-label={tr("Sort")}
                    value={sortKey}
                    onChange={(e) => setSortKey(e.target.value as "date" | "name")}
                    className="bg-transparent pr-1 font-medium text-gallery-ink focus:outline-none"
                  >
                    <option value="date">{tr("Date")}</option>
                    <option value="name">{tr("Name")}</option>
                  </select>
                </label>

                <button
                  type="button"
                  className="studio-tool !px-2.5"
                  onClick={cycleSort}
                  aria-label={tr(sortDir === "asc" ? "Ascending" : "Descending")}
                  title={tr(sortDir === "asc" ? "Ascending" : "Descending")}
                >
                  {sortDir === "asc" ? (
                    <ArrowUpNarrowWide size={16} aria-hidden="true" />
                  ) : (
                    <ArrowDownWideNarrow size={16} aria-hidden="true" />
                  )}
                </button>

                <div
                  className="flex rounded-sm border border-gallery-line bg-gallery-surface p-0.5"
                  role="group"
                  aria-label={tr("View")}
                >
                  {(["grid", "list"] as const).map((mode) => {
                    const active = mode === "list" ? viewMode === "list" : viewMode !== "list";
                    return (
                      <button
                        key={mode}
                        type="button"
                        title={tr(mode === "grid" ? "Grid" : "List")}
                        aria-label={tr(mode === "grid" ? "Grid" : "List")}
                        aria-pressed={active}
                        onClick={() => setViewMode(mode)}
                        className={`${active ? "hidden sm:grid" : "grid"} size-8 cursor-pointer place-items-center rounded-sm transition-colors ${
                          active
                            ? "bg-tech-blue-soft text-tech-blue"
                            : "text-gallery-stone hover:text-gallery-ink"
                        }`}
                      >
                        {mode === "grid" ? (
                          <LayoutGrid size={15} strokeWidth={1.7} aria-hidden="true" />
                        ) : (
                          <List size={16} strokeWidth={1.7} aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Active Filter Chips */}
            {activeFilterChips.length > 0 ? (
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="region"
                aria-label={tr("Active filters")}
              >
                {activeFilterChips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => {
                      if (chip.kind === "search") setSearchQuery("");
                      else if (chip.kind === "color" && chip.value)
                        toggleColorFilter(chip.value as ColorLabel);
                      else if (chip.kind === "clientMarked") setClientMarkedFilter(false);
                      else if (chip.kind === "rating") setRatingFilter("all");
                      else if (chip.kind === "version") setVersionFilter("all");
                      else if (chip.kind === "aiCull") setAiCullFilter("all");
                    }}
                    className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-sm border border-gallery-line bg-gallery-surface pr-2 pl-2.5 text-xs font-medium text-gallery-ink transition-colors hover:bg-gallery-paper-deep"
                  >
                    <span>{chip.label}</span>
                    <X className="h-3 w-3 text-gallery-stone" aria-hidden="true" />
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => handleAlbumClick(activeAlbum)}
                  className="min-h-8 cursor-pointer px-2 text-xs font-medium text-tech-blue hover:underline"
                >
                  {tr("Clear filters")}
                </button>
              </div>
            ) : null}

            {/* Collapsible Filter & Display Panel */}
            <div id="photo-tools" hidden={!toolsOpen}>
              <div className="grid gap-4 rounded-md border border-gallery-line bg-gallery-surface p-4 text-[13px]">
                <div className="flex w-full flex-wrap items-center gap-2.5">
                  <ColorFilterBar
                    names={names}
                    active="all"
                    onChange={() => undefined}
                    selectedColors={colorFilter}
                    onToggleColor={toggleColorFilter}
                  />
                  <button
                    type="button"
                    aria-pressed={clientMarkedFilter}
                    onClick={() => setClientMarkedFilter((prev) => !prev)}
                    className={`inline-flex min-h-8 cursor-pointer items-center rounded-sm border px-3 text-xs font-medium transition-colors ${
                      clientMarkedFilter
                        ? "border-tech-blue bg-tech-blue-soft text-tech-blue"
                        : "border-gallery-line bg-gallery-surface text-gallery-stone hover:text-gallery-ink"
                    }`}
                  >
                    {tr(project?.clientSelectionEnabled ? "Submitted photos" : "Client Tagged")}
                  </button>
                  {showMeta ? (
                    <div className="ml-auto flex items-center">
                      <BlinkPanel key={projectId} projectId={projectId} photos={photos} />
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-end gap-x-5 gap-y-3 border-t border-gallery-line pt-3">
                  <label className="grid gap-1 text-xs font-medium text-gallery-stone">
                    {tr("Rating")}
                    <select
                      className="min-h-9 rounded-sm border border-gallery-line bg-gallery-surface px-2.5 text-[13px] text-gallery-ink"
                      value={ratingFilter}
                      onChange={(e) => setRatingFilter(e.target.value)}
                    >
                      <option value="all">{tr("All")}</option>
                      <option value="0">{tr("Unrated")}</option>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>
                          {"★".repeat(n)}
                          {n < 5 ? " +" : ""}
                        </option>
                      ))}
                      <option value="-1">{tr("Rejected")}</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs font-medium text-gallery-stone">
                    {tr("Photo version")}
                    <select
                      className="min-h-9 rounded-sm border border-gallery-line bg-gallery-surface px-2.5 text-[13px] text-gallery-ink"
                      value={versionFilter}
                      onChange={(e) => setVersionFilter(e.target.value)}
                    >
                      <option value="all">{tr("All")}</option>
                      <option value="original">{tr("Original photo")}</option>
                      <option value="edited">{tr("Retouched")}</option>
                    </select>
                  </label>

                  <label className="flex min-h-9 cursor-pointer items-center gap-2 text-xs font-medium text-gallery-ink">
                    <input
                      type="checkbox"
                      className="size-4 accent-tech-blue"
                      checked={hiddenNames}
                      onChange={(e) => setHiddenNames(e.target.checked)}
                    />
                    {tr("Hide filenames")}
                  </label>

                  <LabelNames
                    names={names}
                    save={(values) => {
                      setNames(values);
                      localStorage.setItem("snapflare:bridge:labels", JSON.stringify(values));
                    }}
                  />

                  {viewMode !== "list" ? (
                    <>
                      <label className="flex min-h-9 items-center gap-2 text-xs font-medium text-gallery-stone">
                        {tr("Thumbnail size")}
                        <input
                          type="range"
                          min="112"
                          max="312"
                          step="8"
                          value={thumbSize}
                          onChange={(e) => setThumbSize(Number(e.target.value))}
                          className="w-28 cursor-pointer accent-tech-blue"
                        />
                      </label>
                      <div className="flex rounded-sm border border-gallery-line p-0.5" role="group">
                        {[false, true].map((value) => (
                          <button
                            key={String(value)}
                            type="button"
                            aria-pressed={square === value}
                            onClick={() => setSquare(value)}
                            className={`min-h-7 cursor-pointer rounded-sm px-2.5 text-xs font-medium transition-colors ${
                              square === value
                                ? "bg-tech-blue-soft text-tech-blue"
                                : "text-gallery-stone hover:text-gallery-ink"
                            }`}
                          >
                            {tr(value ? "Square" : "Original ratio")}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : null}

                  {filtering ? (
                    <button
                      type="button"
                      className="ml-auto min-h-9 cursor-pointer text-xs font-medium text-tech-blue hover:underline"
                      onClick={() => handleAlbumClick(activeAlbum)}
                    >
                      {tr("Clear filters")}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>

            {/* Midnight-Navy Floating BatchDock */}
            {selectedPhotoIds.size > 0 ? (
              <div
                role="region"
                aria-label={tr("Batch actions")}
                className="sf-dock-in fixed inset-x-2 bottom-[max(0.85rem,env(safe-area-inset-bottom))] z-30 mx-auto flex w-fit max-w-[96vw] flex-wrap items-center justify-center gap-1 rounded-lg bg-gallery-night p-1.5 text-gallery-surface shadow-float ring-1 ring-white/15 sm:gap-1.5"
              >
                <span className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-sm bg-white/15 pr-0 pl-1.5 sm:pr-1 sm:pl-3 text-[13px] font-semibold whitespace-nowrap text-white tabular-nums">
                  <span>
                    {selectedPhotoIds.size} <span className="hidden sm:inline">{tr("selected")}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      clearSelection();
                      setBatchMoreOpen(false);
                    }}
                    aria-label={tr("Clear")}
                    title={`${tr("Clear")} (Esc)`}
                    className="grid size-7 cursor-pointer place-items-center rounded-sm text-white/75 transition-colors hover:bg-white/15 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </span>

                <button
                  type="button"
                  onClick={() => void handleBatchPublish(true)}
                  disabled={deleting || moving || publishing || downloadingBatch}
                  className="inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 sm:px-3 text-[13px] font-medium whitespace-nowrap text-white transition-colors hover:bg-white/15 active:scale-[0.97] disabled:opacity-45"
                >
                  <Eye className="hidden h-4 w-4 sm:block" aria-hidden="true" />
                  <span>{publishing ? tr("Publishing…") : tr("Publish")}</span>
                </button>

                {showMeta && aiEngineOnline ? (
                  <button
                    type="button"
                    onClick={() => {
                      setBatchMoreOpen(false);
                      aiRetouchTriggerRef.current?.();
                    }}
                    disabled={deleting || moving || publishing || downloadingBatch}
                    className="inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-sm bg-tech-blue px-1.5 sm:px-3 text-[13px] font-medium whitespace-nowrap text-white transition-[filter,transform] hover:brightness-110 active:scale-[0.97] disabled:opacity-45"
                  >
                    <Sparkles className="hidden h-4 w-4 sm:block" aria-hidden="true" />
                    <span>{tr("AI Retouch")}</span>
                  </button>
                ) : null}

                <button type="button" className="inline-flex min-h-9 items-center gap-1 rounded-sm px-2 text-[13px] hover:bg-white/15" disabled={downloadingBatch}
                  onClick={() => {setBatchMoreOpen(false); setIncludeWatermark(false); setDownloadChoiceOpen(true)}}>
                  <Download size={15} className="hidden sm:block" />{tr("Download")}
                </button>
                <div className="relative">
                  <button
                    type="button"
                    aria-expanded={batchMoreOpen}
                    aria-label={tr("More actions")}
                    onClick={() => setBatchMoreOpen((v) => !v)}
                    disabled={deleting || moving || publishing || downloadingBatch}
                    className="inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-sm px-1 sm:px-2.5 text-[13px] font-medium text-white/90 transition-colors hover:bg-white/15 disabled:opacity-45"
                  >
                    {downloadingBatch ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span className="hidden md:inline">{tr("More")}</span>
                  </button>
                  {batchMoreOpen ? (
                    <div
                      role="menu"
                      className="sf-dialog-in absolute right-0 bottom-full mb-2 max-h-[60dvh] w-56 overflow-y-auto rounded-md border border-gallery-line bg-gallery-surface p-1.5 text-gallery-ink shadow-float"
                    >
                      {<button type="button" role="menuitem" className="flex min-h-9 w-full items-center gap-2.5 rounded-sm px-2.5 text-sm hover:bg-gallery-paper-deep"
                        onClick={() => {setBatchMoreOpen(false); aiRetouchTriggerRef.current?.("screen")}}>
                        <SlidersHorizontal size={16}/>{tr("Photo screening")}
                      </button>}
                <button
                  type="button"
                  onClick={() => { setBatchMoreOpen(false); void handleBatchPublish(false); }}
                  disabled={deleting || moving || publishing || downloadingBatch}
                  className="flex w-full min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-sm px-3 text-[13px] font-medium whitespace-nowrap text-gallery-ink transition-colors hover:bg-gallery-paper-deep active:scale-[0.97] disabled:opacity-45"
                >
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                  <span>{tr("Unpublish")}</span>
                </button>

                <div className="flex items-center gap-1 rounded-sm bg-gallery-paper-deep px-2 py-0.5">
                  <Folder className="h-3.5 w-3.5 shrink-0 text-gallery-stone" aria-hidden="true" />
                  <select
                    aria-label={tr("Move")}
                    value={moveTargetFolderId}
                    onChange={(e) => setMoveTargetFolderId(e.target.value)}
                    className="h-8 max-w-28 bg-transparent text-xs text-gallery-ink focus:outline-none sm:max-w-24 sm:text-[13px] [&>option]:text-gallery-ink"
                  >
                    <option value="">{tr("No album")}</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      {setBatchMoreOpen(false); void handleBatchMove(moveTargetFolderId, Array.from(selectedPhotoIds))}
                    }
                    disabled={moving || deleting || publishing}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-sm bg-gallery-surface px-2 text-xs font-medium text-gallery-ink transition-colors hover:bg-white/30 disabled:opacity-50"
                  >
                    <Move className="h-3 w-3" aria-hidden="true" />
                    {moving ? tr("Moving…") : tr("Move")}
                  </button>
                </div>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setBatchMoreOpen(false);
                          void exportSidecars(
                            displayPhotos.filter((p) => selectedPhotoIds.has(p.id)),
                            names,
                          );
                          toast({ variant: "success", title: tr("Exported XMP sidecars") });
                        }}
                        className="flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm transition-colors hover:bg-gallery-paper-deep"
                      >
                        <FileCode2 className="h-4 w-4 text-gallery-stone" aria-hidden="true" />
                        {tr("Export XMP")}
                      </button>
                      <div className="my-1 h-px bg-gallery-line" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setBatchMoreOpen(false);
                          setDeleteConfirmOpen(true);
                        }}
                        className="flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm text-destructive transition-colors hover:bg-destructive/10"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        {tr("Delete")}
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {loading && !error ? (
              <div
                aria-busy="true"
                aria-label={tr("Loading photos…")}
                className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5"
              >
                {Array.from({ length: 15 }).map((_, i) => (
                  <div
                    key={i}
                    className="overflow-hidden rounded-md bg-gallery-surface ring-1 ring-black/[0.06]"
                  >
                    <div className="sf-skeleton aspect-[3/2] w-full" />
                    <div className="space-y-1.5 p-2.5">
                      <div className="sf-skeleton h-3.5 w-3/4 rounded-sm" />
                    </div>
                  </div>
                ))}
              </div>
            ) : notFound ? (
              <div className="mx-auto my-12 max-w-md rounded-lg border border-gallery-line bg-gallery-surface p-6 text-center">
                <p className="text-base font-semibold text-gallery-ink">
                  {tr("This project could not be found.")}
                </p>
                <Button asChild variant="outline" size="sm" className="mt-4">
                  <Link href="/dashboard">{tr("Projects")}</Link>
                </Button>
              </div>
            ) : error ? (
              <div
                role="alert"
                className="mx-auto my-12 max-w-md rounded-lg border border-destructive/25 bg-gallery-surface p-6 text-center"
              >
                <p className="text-base font-semibold text-gallery-ink">
                  {tr("Photos could not be loaded.")}
                </p>
                <p className="mt-1 text-sm text-gallery-stone">{error}</p>
                <Button type="button" variant="outline" size="sm" className="mt-4" onClick={handleRefresh}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  {tr("Retry")}
                </Button>
              </div>
            ) : displayPhotos.length > 0 || !filtering ? (
              <PhotoGrid
                selectionControl={
                  displayPhotos.length > 0 ? (
                    <label className="flex min-h-9 cursor-pointer items-center gap-2 text-[13px] text-gallery-stone transition-colors hover:text-gallery-ink">
                      <input
                        type="checkbox"
                        className="size-4 rounded-sm border-gallery-line accent-tech-blue"
                        checked={allVisibleSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = someVisibleSelected && !allVisibleSelected;
                        }}
                        onChange={toggleSelectAllVisible}
                      />
                      {tr("Select visible photos")}
                    </label>
                  ) : null
                }
                photos={displayPhotos}
                project={project}
                viewMode={viewMode === "browse" ? "grid" : viewMode}
                albums={!filtering && viewMode !== "browse" ? childAlbums : []}
                onAlbumClick={handleAlbumClick}
                onDragPhoto={(id, albumId) => {
                  const folder = folders.find((f) => f.id === albumId);
                  if (!folder && albumId !== "all" && albumId !== "ungrouped") return;
                  const target = folder?.id ?? "";
                  const ids = displayPhotos
                    .filter(
                      (p) =>
                        (selectedPhotoIds.has(id) ? selectedPhotoIds.has(p.id) : p.id === id) &&
                        (p.folderId || "") !== target,
                    )
                    .map((p) => p.id);
                  if (ids.length)
                    setPendingMove({ ids, target, destination: folder?.name ?? tr("No album") });
                }}
                gridClassName="grid select-none gap-3"
                editReview={editReview}
                hiddenNames={hiddenNames}
                shortcutsDisabled={Boolean(
                  editSection ||
                    shareOpen ||
                    manageFoldersOpen ||
                    deleteConfirmOpen ||
                    downloadChoiceOpen ||
                    pendingMove ||
                    showNewFolder,
                )}
                replaceSelection={(ids) => {
                  anchor.current = ids[0] ?? null;
                  setSelectedPhotoIds(new Set(ids));
                }}
                thumbnailSize={thumbSize}
                forceSquareCards={square}
                onToggleSelect={togglePhotoSelection}
                selectedIds={Array.from(selectedPhotoIds)}
                cardVariant="gallery"
                onDeletePhoto={handleDeleteCurrentVersion}
                onDeleteAllVersions={handleDeleteAllVersions}
                onTogglePublish={handleTogglePublish}
                onToggleAdminColorTag={handleToggleAdminColorTag}
                onRemoveClientMark={handleRemoveClientMark}
                projectId={projectId}
                printPreviewPhotoIds={printPreviewPhotoIds}
                onOpenPrint={handleOpenPrint}
                onMarkPrinted={handleMarkPrinted}
                aiEngineOnline={aiEngineOnline}
                onAiRetouchChanged={refreshPhotos}
              />
            ) : (
              <div className="mx-auto my-12 max-w-md rounded-lg border border-dashed border-gallery-line bg-gallery-surface/60 px-6 py-12 text-center">
                <p className="text-base font-semibold text-gallery-ink">
                  {tr("No photos match the current filters.")}
                </p>
                <p className="mt-1 text-sm text-gallery-stone">
                  {tr("Adjust the filters or clear them to view all photos in this album.")}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  onClick={() => handleAlbumClick(activeAlbum)}
                >
                  {tr("Clear filters")}
                </Button>
              </div>
            )}
          </div>
        </main>
      </div>

      {pendingMove && (
        <dialog ref={el=>{if(el && !el.open) el.showModal()}} onCancel={()=>setPendingMove(null)}
          className="fixed inset-0 m-auto w-[min(90vw,400px)] rounded-2xl bg-card p-6 text-foreground shadow-xl backdrop:bg-black/40">
          <h2 className="break-words font-semibold">{tr("Move {count} photos to {album}?").replace("{count}", String(pendingMove.ids.length)).replace("{album}", pendingMove.destination)}</h2>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="outline" onClick={()=>setPendingMove(null)}>{tr("Cancel")}</Button>
            <Button onClick={()=>{void handleBatchMove(pendingMove.target,pendingMove.ids);setPendingMove(null)}}>{tr("Move")}</Button>
          </div>
        </dialog>
      )}
      {reviewError && <button role="alert" onClick={()=>setReviewError(false)} className="fixed top-4 left-1/2 z-[1200] -translate-x-1/2 rounded-lg bg-red-700 p-3 text-white">{tr("Could not save ratings or labels. Reloaded photos.")} ×</button>}
      <UploadPanel
        strategy={publishStrategy(project?.visual_settings)}
        projectName={project?.name}
        projectType={project?.type}
        initialFiles={droppedFiles} open={uploadOpen} delivery={delivery}
        onClose={() => {setDroppedFiles([]);setUploadOpen(false);setDelivery(null)}}
        projectId={projectId}
        initialFolderId={activeAlbum !== 'all' && activeAlbum !== 'ungrouped' ? activeAlbum : undefined}
        folders={folders}
        onFolderCreated={refreshFolders}
        onUploadDone={(_, folderId) => {
          if(!delivery)handleAlbumClick(folderId || "all");
          polling.restart();
          void refreshPhotos();
          void refreshFolders();
        }}
      />

      {project && (
        <ProjectEditDialog
          open={!!editSection} section={editSection ?? undefined}
          onClose={() => setEditSection(null)}
          project={project}
          photos={photos}
          onSaved={(updated) => setProject(updated)}
        />
      )}

      {manageFoldersOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingFolders) setManageFoldersOpen(false);
          }}
        >
          <div role="dialog" aria-modal="true" aria-labelledby="folder-settings-heading" className="sf-dialog-in flex max-h-[92dvh] w-full max-w-2xl flex-col rounded-lg border border-gallery-line bg-gallery-surface shadow-float">
            <div className="flex items-center justify-between border-b border-gallery-line px-6 py-4">
              <div>
                <h2 id="folder-settings-heading" className="text-base font-semibold tracking-[-0.015em] text-gallery-ink">{tr(folderSettingsSection === "print" ? "Print settings" : folderSettingsSection === "customer" ? "Customer upload and routing" : "Manage albums")}</h2>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setManageFoldersOpen(false)}>{tr("Close")}</Button>
            </div>
            <div className="max-h-[calc(100dvh-8rem)] space-y-4 overflow-y-auto p-4 sm:p-6">
              <div className="space-y-2">
                {folders.length === 0 ? (
                  <p className="text-sm text-gallery-stone">{tr("No albums yet.")}</p>
                ) : (
                  <div className="space-y-3">
                    {folders.map((folder) => {
                      const configDraft = getFolderConfigDraft(folder)
                      return (
                        <details key={folder.id} className="rounded-lg border border-border px-3 py-3 text-sm space-y-3">
                          <summary className="flex cursor-pointer list-none items-center gap-3 [&::-webkit-details-marker]:hidden">
                            <ChevronRight className="shrink-0" size={15} aria-hidden="true" />
                            <div className="min-w-0 flex-1 truncate font-medium">{folderPath(folder.id)}</div>
                            <span className="shrink-0 text-xs text-muted-foreground">{tr(folder.access_mode || "public")}</span>
                          </summary>
                          {folderSettingsSection === "albums" && <div className="flex items-center gap-2"><label className="flex flex-1 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={managedFolderIds.has(folder.id)}
                              onChange={(e) => {
                                toggleManagedFolder(folder.id, e.target.checked);
                                if (e.target.checked && managedFolderIds.size === 0) {
                                  setRenamingFolderName(folder.name);
                                }
                              }}
                            />
                            {tr("Select for rename or deletion")}</label>
                            <Button type="button" size="sm" variant="destructive" onClick={() => requestFolderDelete(folder.id)}>{tr("Delete album")}</Button>
                          </div>}

                          {folderSettingsSection === "albums" && <div className="grid gap-3 md:grid-cols-2">
                            <div className="space-y-1.5">
                              <label className="text-xs font-medium text-foreground">{tr("Access mode")}</label>
                              <select
                                value={configDraft.accessMode}
                                onChange={(e) => setFolderConfigDrafts((prev) => ({
                                  ...prev,
                                  [folder.id]: {
                                    ...getFolderConfigDraft(folder),
                                    ...prev[folder.id],
                                    accessMode: e.target.value as 'public' | 'hidden' | 'password_protected',
                                  },
                                }))}
                                className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-foreground"
                              >
                                <option value="public">{tr("public")}</option>
                                <option value="hidden">{tr("hidden")}</option>
                                <option value="password_protected">{tr("password_protected")}</option>
                              </select>
                            </div>

                            <div className="space-y-1.5">
                              <label className="text-xs font-medium text-foreground">{tr("Album password")}</label>
                              <Input
                                type="password"
                                value={configDraft.password}
                                onChange={(e) => setFolderConfigDrafts((prev) => ({
                                  ...prev,
                                  [folder.id]: {
                                    ...getFolderConfigDraft(folder),
                                    ...prev[folder.id],
                                    password: e.target.value,
                                  },
                                }))}
                                placeholder={folder.has_password ? tr("Leave blank to keep current password") : tr("Enter album password")}
                                disabled={configDraft.accessMode !== 'password_protected'}
                              />
                            </div>

                          </div>}

                          {folderSettingsSection === "print" && <div className="grid gap-3 md:grid-cols-2">
                            <div className="space-y-1.5">
                              <label className="text-xs font-medium text-foreground">{tr("Album kind")}</label>
                              <select
                                value={configDraft.folderKind}
                                onChange={(e) => setFolderConfigDrafts((prev) => ({
                                  ...prev,
                                  [folder.id]: {
                                    ...getFolderConfigDraft(folder),
                                    ...prev[folder.id],
                                    folderKind: e.target.value as 'standard' | 'print',
                                  },
                                }))}
                                className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-foreground"
                              >
                                <option value="standard">{tr("standard")}</option>
                                <option value="print">{tr("print")}</option>
                              </select>
                            </div>
                            <div className="space-y-1.5">
                              <label className="text-xs font-medium text-foreground">{tr("Print mode")}</label>
                              <select
                                value={configDraft.printMode}
                                disabled={configDraft.folderKind !== 'print'}
                                onChange={(e) => setFolderConfigDrafts((prev) => ({
                                  ...prev,
                                  [folder.id]: {
                                    ...getFolderConfigDraft(folder),
                                    ...prev[folder.id],
                                    printMode: e.target.value as 'manual' | 'semi_auto' | 'auto',
                                  },
                                }))}
                                className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-foreground"
                              >
                                <option value="manual">{tr("manual")}</option>
                                <option value="semi_auto">{tr("semi_auto")}</option>
                                <option value="auto">{tr("auto")}</option>
                              </select>
                            </div>
                          </div>}

                          {folderSettingsSection === "customer" && <div className="grid gap-3 md:grid-cols-2">
                            <label className="flex items-center gap-2 text-xs text-foreground">
                              <input
                                type="checkbox"
                                checked={configDraft.customerUploadEnabled}
                                onChange={(e) => setFolderConfigDrafts((prev) => ({
                                  ...prev,
                                  [folder.id]: {
                                    ...getFolderConfigDraft(folder),
                                    ...prev[folder.id],
                                    customerUploadEnabled: e.target.checked,
                                  },
                                }))}
                              />{tr("Allow customer upload")}</label>
                            <label className="flex items-center gap-2 text-xs text-foreground">
                              <input
                                type="checkbox"
                                checked={configDraft.customerUploadDefaultPublic}
                                disabled={!configDraft.customerUploadEnabled || folder.hidden_print_upload_forces_private === true}
                                onChange={(e) => setFolderConfigDrafts((prev) => ({
                                  ...prev,
                                  [folder.id]: {
                                    ...getFolderConfigDraft(folder),
                                    ...prev[folder.id],
                                    customerUploadDefaultPublic: e.target.checked,
                                  },
                                }))}
                              />{tr("Default public")}</label>
                            <label className="flex items-center gap-2 text-xs text-foreground">
                              <input
                                type="checkbox"
                                checked={configDraft.customerUploadRequirePublicChoice}
                                disabled={!configDraft.customerUploadEnabled || folder.hidden_print_upload_forces_private === true}
                                onChange={(e) => setFolderConfigDrafts((prev) => ({
                                  ...prev,
                                  [folder.id]: {
                                    ...getFolderConfigDraft(folder),
                                    ...prev[folder.id],
                                    customerUploadRequirePublicChoice: e.target.checked,
                                  },
                                }))}
                              />{tr("Show public consent checkbox")}</label>
                          </div>}

                          {folderSettingsSection === "customer" && <div className="space-y-1.5">
                            <label className="text-xs font-medium text-foreground">{tr("Auto-route filename prefixes")}</label>
                            <Input
                              value={configDraft.prefixRulesText}
                              onChange={(e) => setFolderConfigDrafts((prev) => ({
                                ...prev,
                                [folder.id]: {
                                  ...getFolderConfigDraft(folder),
                                  ...prev[folder.id],
                                  prefixRulesText: e.target.value,
                                },
                              }))}
                              placeholder={tr("PNT, PRINT")}
                            />
                            <p className="text-xs text-muted-foreground">{tr("Only FTP imports without a destination use these rules. Web uploads stay where you put them.")}</p>
                          </div>}

                          {folderSettingsSection === "print" && configDraft.folderKind === 'print' ? (
                            <div className="space-y-3 rounded-md border border-border bg-muted/20 p-3">
                              <div className="space-y-2">
                                <div>
                                  <p className="text-xs font-medium text-foreground">{tr("Print template")}</p>

                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <label className="inline-flex cursor-pointer items-center rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground hover:bg-muted">
                                    <input
                                      type="file"
                                      accept="image/png,image/jpeg,image/webp"
                                      className="hidden"
                                      onChange={(e) => {
                                        const file = e.target.files?.[0] || null
                                        void handleUploadPrintTemplate(folder, file)
                                        e.currentTarget.value = ''
                                      }}
                                    />
                                    {uploadingPrintTemplateId === folder.id ? tr("Uploading…") : tr("Upload template")}
                                  </label>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => void handleRemovePrintTemplate(folder)}
                                    disabled={!folder.print_template_asset || removingPrintTemplateId === folder.id}
                                  >
                                    {removingPrintTemplateId === folder.id ? tr("Removing…") : tr("Remove template")}
                                  </Button>
                                </div>
                                {folder.print_template_asset ? (
                                  <div className="space-y-2">
                                    <p className="text-xs text-muted-foreground">{folder.print_template_asset.file_name || 'Template configured'}</p>
                                    <img
                                      src={`/api/projects/${projectId}/folders/${folder.id}/print-template?v=${encodeURIComponent(folder.print_template_asset.version_token || '1')}`}
                                      alt={folder.print_template_asset.file_name || 'Print template'}
                                      className="max-h-48 rounded-md border border-border bg-background object-contain"
                                    />
                                  </div>
                                ) : (
                                  <p className="text-xs text-muted-foreground">{tr("No template uploaded yet.")}</p>
                                )}
                              </div>

                              <div className="grid gap-3 md:grid-cols-2">
                                <label className="flex items-center gap-2 text-xs text-foreground">
                                  <input
                                    type="checkbox"
                                    checked={configDraft.printQrEnabled}
                                    onChange={(e) => setFolderConfigDrafts((prev) => ({
                                      ...prev,
                                      [folder.id]: {
                                        ...getFolderConfigDraft(folder),
                                        ...prev[folder.id],
                                        printQrEnabled: e.target.checked,
                                      },
                                    }))}
                                  />{tr("Enable print QR")}</label>

                                <div className="space-y-1.5">
                                  <label className="text-xs font-medium text-foreground">{tr("QR position")}</label>
                                  <select
                                    value={configDraft.printQrPosition}
                                    onChange={(e) => setFolderConfigDrafts((prev) => ({
                                      ...prev,
                                      [folder.id]: {
                                        ...getFolderConfigDraft(folder),
                                        ...prev[folder.id],
                                        printQrPosition: e.target.value as 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center',
                                      },
                                    }))}
                                    className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-foreground"
                                  >
                                    <option value="top-left">{tr("top-left")}</option>
                                    <option value="top-right">{tr("top-right")}</option>
                                    <option value="bottom-left">{tr("bottom-left")}</option>
                                    <option value="bottom-right">{tr("bottom-right")}</option>
                                    <option value="center">{tr("center")}</option>
                                  </select>
                                </div>

                                <div className="space-y-1.5">
                                  <label className="text-xs font-medium text-foreground">{tr("QR size ratio")}</label>
                                  <Input
                                    value={configDraft.printQrSizeRatio}
                                    onChange={(e) => setFolderConfigDrafts((prev) => ({
                                      ...prev,
                                      [folder.id]: {
                                        ...getFolderConfigDraft(folder),
                                        ...prev[folder.id],
                                        printQrSizeRatio: e.target.value,
                                      },
                                    }))}
                                    placeholder="0.18"
                                  />
                                </div>

                                <div className="grid grid-cols-2 gap-3">
                                  <div className="space-y-1.5">
                                    <label className="text-xs font-medium text-foreground">{tr("QR offset X")}</label>
                                    <Input
                                      value={configDraft.printQrOffsetX}
                                      onChange={(e) => setFolderConfigDrafts((prev) => ({
                                        ...prev,
                                        [folder.id]: {
                                          ...getFolderConfigDraft(folder),
                                          ...prev[folder.id],
                                          printQrOffsetX: e.target.value,
                                        },
                                      }))}
                                      placeholder="0"
                                    />
                                  </div>
                                  <div className="space-y-1.5">
                                    <label className="text-xs font-medium text-foreground">{tr("QR offset Y")}</label>
                                    <Input
                                      value={configDraft.printQrOffsetY}
                                      onChange={(e) => setFolderConfigDrafts((prev) => ({
                                        ...prev,
                                        [folder.id]: {
                                          ...getFolderConfigDraft(folder),
                                          ...prev[folder.id],
                                          printQrOffsetY: e.target.value,
                                        },
                                      }))}
                                      placeholder="0"
                                    />
                                  </div>
                                </div>
                              </div>
                            </div>
                          ) : null}

                          {folderSettingsSection === "customer" && folder.hidden_print_upload_forces_private ? (
                            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{tr("This hidden print album forces customer uploads to stay private. The upload page will skip the public consent checkbox.")}</div>
                          ) : null}

                          {folderSettingsSection === "print" && configDraft.folderKind === 'print' ? (
                            <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
                              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <div>
                                  <p className="text-xs font-medium text-foreground">{tr("Desktop print client token")}</p>
                                  <p className="break-all text-xs text-muted-foreground">
                                    {folder.print_client_token || 'No token yet'}
                                  </p>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => void handleCopyPrintClientToken(folder)}
                                    disabled={!folder.print_client_token}
                                  >
                                    {copiedPrintClientFolderId === folder.id ? <Check className="mr-1.5 h-3.5 w-3.5" /> : <Copy className="mr-1.5 h-3.5 w-3.5" />}
                                    {copiedPrintClientFolderId === folder.id ? tr("Copied!") : tr("Copy token")}
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => void handleRotatePrintClientToken(folder)}
                                    disabled={savingFolderAccessId === folder.id}
                                  >
                                    {folder.print_client_token ? tr("Rotate token") : tr("Generate token")}
                                  </Button>
                                </div>
                              </div>

                            </div>
                          ) : null}

                          {folderSettingsSection === "customer" && <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                              <div>
                                <p className="text-xs font-medium text-foreground">{tr("Customer upload link")}</p>
                                <p className="break-all text-xs text-muted-foreground">
                                  {folder.customer_upload_token && origin ? `${origin}/upload/${folder.customer_upload_token}` : folder.customer_upload_token ? `/upload/${folder.customer_upload_token}` : tr("No token yet")}
                                </p>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  type="button"
                                  variant="outline"
                                  onClick={() => void handleCopyUploadLink(folder)}
                                  disabled={!folder.customer_upload_token || !origin}
                                >
                                  {copiedUploadFolderId === folder.id ? <Check className="mr-1.5 h-3.5 w-3.5" /> : <Copy className="mr-1.5 h-3.5 w-3.5" />}
                                  {copiedUploadFolderId === folder.id ? tr("Copied!") : tr("Copy upload link")}
                                </Button>
                                <Button type="button" variant="outline" onClick={() => void handleRotateCustomerUploadToken(folder)} disabled={savingFolderAccessId === folder.id || !configDraft.customerUploadEnabled}>
                                  {folder.customer_upload_token ? tr("Rotate token") : tr("Generate token")}
                                </Button>
                              </div>
                            </div>
                            {folder.customer_upload_token ? (
                              <div className="grid gap-3 md:grid-cols-[120px_minmax(0,1fr)] md:items-center">
                                <div className="flex h-[120px] w-[120px] items-center justify-center overflow-hidden rounded-lg border border-border bg-white p-2">
                                  {uploadQrCodeByFolderId[folder.id] ? (
                                    <img
                                      src={uploadQrCodeByFolderId[folder.id]}
                                      alt={`Upload QR for ${folder.name}`}
                                      className="h-full w-full object-contain"
                                    />
                                  ) : (
                                    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                                  )}
                                </div>
                                <div className="space-y-1">
                                  <p className="text-xs font-medium text-foreground">{tr("Upload QR code")}</p>

                                </div>
                              </div>
                            ) : null}
                          </div>}

                          <div className="flex justify-end">
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => void handleSaveFolderAccess(folder)}
                              disabled={savingFolderAccessId === folder.id || (folderSettingsSection === "albums" && configDraft.accessMode === 'password_protected' && !folder.has_password && !configDraft.password.trim())}
                            >
                              {savingFolderAccessId === folder.id ? tr("Saving…") : tr("Save album settings")}
                            </Button>
                          </div>
                        </details>
                      )
                    })}
                  </div>
                )}
              </div>

              {folderSettingsSection === "albums" && <>
              <div className="space-y-2">
                <label className="text-sm font-medium text-foreground">{tr("Rename selected album")}</label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    value={renamingFolderName}
                    onChange={(e) => setRenamingFolderName(e.target.value)}
                    placeholder={selectedManagedFolders.length === 1 ? tr("Album name") : tr("Select one album to rename")}
                    disabled={selectedManagedFolders.length !== 1}
                  />
                  <Button type="button" variant="outline" onClick={() => void handleRenameManagedFolder()} disabled={selectedManagedFolders.length !== 1 || !renamingFolderName.trim()}>{tr("Rename")}</Button>
                </div>
              </div>

              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-muted-foreground">{tr("Deleting albums moves their photos back to All Photos.")}</p>
                <Button type="button" variant="destructive" className="w-full sm:w-auto" onClick={() => void handleDeleteManagedFolders()} disabled={selectedManagedFolders.length === 0}>{tr("Delete selected")}</Button>
              </div></>}
            </div>
          </div>
        </div>
      )}

      {printQueueFolder && (
        <dialog ref={(el) => {if (el && !el.open) el.showModal();}}
          onCancel={(event) => {event.preventDefault(); setPrintQueueFolderId(null);}}
          className="fixed inset-0 m-auto max-h-[88dvh] w-[min(94vw,900px)] overflow-y-auto rounded-lg bg-card p-4 text-foreground shadow-xl backdrop:bg-black/40 sm:p-6">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">{tr("Print queue")}
              <select value={printQueueFolder.id} onChange={(e) => setPrintQueueFolderId(e.target.value)} className="h-10 max-w-full rounded border border-border bg-background px-2">
                {printFolders.map((folder) => <option key={folder.id} value={folder.id}>{folderPath(folder.id)}</option>)}
              </select>
            </label>
            <Button type="button" variant="outline" onClick={() => setPrintQueueFolderId(null)}>{tr("Close")}</Button>
          </div>
          <PrintQueuePanel key={printQueueFolder.id} projectId={projectId} folder={printQueueFolder}
            photos={photos} onFolderChanged={refreshFolders} onPhotoPrinted={handleQueuePhotoPrinted} />
        </dialog>
      )}
      {moveFolderDialog && (
        <dialog ref={(el) => {if (el && !el.open) el.showModal();}}
          onCancel={(event) => {event.preventDefault(); if (!movingFolderBusy) setMoveFolderDialog(null);}}
          className="fixed inset-0 m-auto w-[min(90vw,440px)] rounded-lg bg-card p-5 text-foreground shadow-xl backdrop:bg-black/40">
          <h2 className="break-words font-semibold">{tr("Move album")}: {folderPath(moveFolderDialog.id)}</h2>
          <label className="mt-4 block text-sm">{tr("Destination album")}
            <select className="mt-1 h-10 w-full rounded border border-border bg-background px-2" value={moveFolderDialog.parent}
              disabled={movingFolderBusy} onChange={(e) => setMoveFolderDialog({...moveFolderDialog, parent: e.target.value})}>
              <option value="">{tr("Top level")}</option>
              {folders.filter((f) => f.id === folders.find((row) => row.id === moveFolderDialog.id)?.parent_id || canMoveFolder(moveFolderDialog.id, f.id)).map((f) =>
                <option key={f.id} value={f.id}>{folderPath(f.id)}</option>)}
            </select>
          </label>
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={movingFolderBusy} onClick={() => setMoveFolderDialog(null)}>{tr("Cancel")}</Button>
            <Button type="button" disabled={movingFolderBusy || !canMoveFolder(moveFolderDialog.id, moveFolderDialog.parent || null)}
              onClick={() => void moveFolderTo(moveFolderDialog.id, moveFolderDialog.parent || null)}>{tr("Move")}</Button>
          </div>
        </dialog>
      )}
      {downloadChoiceOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !downloadingBatch) setDownloadChoiceOpen(false);
          }}
        >
          <div className="sf-dialog-in w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl">
            <h3 className="text-base font-semibold text-foreground">{tr("Batch Download")}</h3>

            <label className="mt-3 flex items-start gap-2 text-sm text-foreground">
              <input type="checkbox" className="mt-0.5 accent-primary" checked={includeWatermark} onChange={e=>setIncludeWatermark(e.target.checked)} disabled={downloadingBatch}/>
              <span>{tr("Include watermark")}<span className="block text-xs text-muted-foreground">{tr("Camera originals are never watermarked.")}</span></span>
            </label>
            <div className="mt-4 grid gap-2">
              <Button type="button" onClick={() => void handleBatchDownload('preview')} disabled={downloadingBatch}>{tr("Download HD")}</Button>
              {hasSelectedLargeImage(photos,selectedPhotoIds)&&<Button type="button" variant="outline" onClick={() => void handleBatchDownload('full')} disabled={downloadingBatch}>{tr("Download large image")}</Button>}
              <Button type="button" variant="outline" onClick={() => void handleBatchDownload('original')} disabled={downloadingBatch}>{tr("Download camera original")}</Button>
              <Button type="button" variant="ghost" onClick={() => {if(downloadingBatch)bulkDownloadAbort.current?.abort();else setDownloadChoiceOpen(false)}}>{tr("Cancel")}</Button>
            </div>
          </div>
        </div>
      )}

      {deleteConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deleting) setDeleteConfirmOpen(false);
          }}
        >
          <div className="sf-dialog-in w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl">
            <h3 className="text-base font-semibold text-foreground">{tr("Confirm Delete")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{tr("Files move to the recycle bin. The photo will be unpublished.")}</p>
            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => setDeleteConfirmOpen(false)} disabled={deleting}>{tr("Cancel")}</Button>
              <Button
                type="button"
                variant="outline"
                className="w-full sm:w-auto"
                onClick={async () => {
                  await handleBatchDelete('current-version');
                  setDeleteConfirmOpen(false);
                }}
                disabled={deleting || displayPhotos.some(photo => selectedPhotoIds.has(photo.id) && !(Number.isSafeInteger(photo.latestVersionNo) && (photo.latestVersionNo ?? 0) >= 1))}
              >
                {deleting ? tr("Deleting…") : tr("Delete Current Version")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                className="w-full sm:w-auto"
                onClick={async () => {
                  await handleBatchDelete('all-versions');
                  setDeleteConfirmOpen(false);
                }}
                disabled={deleting}
              >
                {deleting ? tr("Deleting…") : tr("Delete Photos")}
              </Button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={deleteFoldersConfirmOpen}
        destructive
        busy={deletingFolders}
        title={tr("Delete {count} sub-albums?").replace("{count}", String(selectedManagedFolders.length))}
        description={tr("Nested albums are also removed. Photos are kept in All Photos.")}
        confirmLabel={deletingFolders ? tr("Deleting…") : tr("Delete albums")}
        cancelLabel={tr("Cancel")}
        onConfirm={confirmDeleteManagedFolders}
        onCancel={() => setDeleteFoldersConfirmOpen(false)}
      />

      {project && (
        <ShareModal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          projectId={project.id}
          projectName={project.name}
          projectDescription={project.description}
          projectCoverUrl={fallbackShareCoverUrl}
          shareCardTitle={project.visual_settings?.share_card?.title}
          shareCardSubtitle={project.visual_settings?.share_card?.subtitle}
          onSaved={(nextShareCard) => {
            setProject((prev) => (
              prev
                ? {
                    ...prev,
                    visual_settings: {
                      ...prev.visual_settings,
                      share_card: nextShareCard,
                    },
                  }
                : prev
            ));
          }}
        />
      )}
    </div>
  );
}
