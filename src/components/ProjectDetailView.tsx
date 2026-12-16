"use client";

import { useTranslator } from "@/i18n/client";
import { useState, useRef, useMemo, useEffect, useCallback } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import AlbumCreator from "./AlbumCreator";
import Navbar from "@/components/Navbar";
import {
  Palette, SlidersHorizontal, PanelLeft, ArrowLeft,
  Upload,
  Share2,
  Eye,
  EyeOff,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Pencil,
  Folder,
  Plus,
  X,
  Move,
  Search,
  ArrowUpDown,
  LayoutGrid,
  List,
  Paintbrush,
  Settings,
  Download,
  Loader2,
  Copy,
  Check,
  Sparkles,
  MoreHorizontal,
  Trash2,
  FileCode2,
} from "lucide-react";
import PhotoGrid, { type ViewMode } from "@/components/PhotoGrid";
import AlbumTree from "@/components/AlbumTree";
import {colors,defaultNames,labelColor} from "@/lib/bridge";
import {PicksPanel} from "./ClientSelections";
import {pickCounts,type Submission} from "@/lib/clientSelections";
import {exportSidecars,LabelNames,type EditReview} from "./BridgeTools";
import ColorFilterBar from "@/components/ColorFilterBar";
import {sections} from "./ProjectOperations"
import {usePhotoPolling} from "./usePhotoPolling"
import LivePanel from "./LivePanel";
import BlinkPanel from "./BlinkPanel";
import AiRetouchPanel from "./AiRetouchPanel";
import UploadPanel from "@/components/UploadPanel";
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
import { countAiCullFilters, matchesAiCullFilter, type AiCullFilter } from "@/lib/aiCullDisplay";

const tabs = ["Photos", "Selections"] as const;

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
  const [activeTab, setActiveTab] = useState<string>("Photos");
  const [delivery,setDelivery]=useState<Submission|null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [editSection, setEditSection] = useState<"settings" | "appearance" | null>(null);
  const [pendingMove, setPendingMove] = useState<{ids:string[]; target:string; destination:string} | null>(null);
  const anchor = useRef<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [activeAlbum, setActiveAlbum] = useState("all");
  const [names,setNames]=useState(defaultNames);
  const [ratingFilter,setRatingFilter]=useState("all");
  const [versionFilter,setVersionFilter]=useState("all");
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
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [downloadChoiceOpen, setDownloadChoiceOpen] = useState(false);
  const [batchMoreOpen, setBatchMoreOpen] = useState(false);
  const [deleteFoldersConfirmOpen, setDeleteFoldersConfirmOpen] = useState(false);
  const [deletingFolders, setDeletingFolders] = useState(false);
  const aiRetouchTriggerRef = useRef<(() => void) | null>(null);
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

  const baseFilteredPhotos = useMemo(() => {
    const selectedList=lists.find(l=>l.id===activeClient);
    const chosen=selectedList?new Set(selectedList.items.map(item=>item.id)):null;
    const counts=pickCounts(lists);
    let list = photos.filter(p=>!chosen||chosen.has(p.id)).map(photo=>{
      const p={...photo,submissionCount:counts.get(photo.id)};
      const tag=p.xmpLabel && !p.adminColorTags?.length ? labelColor(p.xmpLabel,names) : undefined;
      return tag?{...p,adminColorTags:[tag]}:p;
    });
    if(ratingFilter!=="all"){
      const n=Number(ratingFilter);
      list=list.filter(p=>n>0?(p.rating??0)>=n:(p.rating??0)===n);
    }
    if(versionFilter!=="all") list=list.filter(p=>((p.versionCount??1)>1)===(versionFilter==="edited"));

    if (activeAlbum !== "all") {
      const ids = getDescendantIds(albumsForUi, activeAlbum);
      list = list.filter((p) => {
        const aid = p.albumId ?? p.folderId;
        return aid && ids.includes(aid);
      });
    }

    if (activeTab === "Selections") {
      list = list.filter((p) => p.selected);
    }

    if (colorFilter.length > 0) {
      list = list.filter((p) => (p.adminColorTags ?? []).some((tag) => colorFilter.includes(tag)));
    }

    if (clientMarkedFilter) {
      list = list.filter((p) => project?.clientSelectionEnabled ? !!p.submissionCount : p.hasClientMarks === true);
    }

    const q = searchQuery.trim().toLowerCase();
    return q ? list.filter(p => p.fileName.toLowerCase().includes(q)) : list;
  }, [project?.clientSelectionEnabled,lists,activeClient,activeAlbum, activeTab, clientMarkedFilter, colorFilter, searchQuery, photos, albumsForUi,ratingFilter,versionFilter,names]);

  const aiCullCounts = useMemo(() => countAiCullFilters(baseFilteredPhotos), [baseFilteredPhotos]);
  const hasAnyAiCullResults = aiCullCounts.best + aiCullCounts.blink + aiCullCounts.duplicate + aiCullCounts.blur > 0;

  const filteredPhotos = useMemo(() => {
    if (aiCullFilter === "all") return baseFilteredPhotos;
    return baseFilteredPhotos.filter((p) => matchesAiCullFilter(p, aiCullFilter));
  }, [baseFilteredPhotos, aiCullFilter]);

  const publishedCount = filteredPhotos.filter(p => p.isPublished).length;
  const displayPhotos = useMemo(() => {
    let list = filteredPhotos.filter(p => publishFilter === "all" || Boolean(p.isPublished) === (publishFilter === "published"));
    const mul = sortDir === "asc" ? 1 : -1;
    list = [...list].sort((a, b) => {
      if (sortKey === "name") return mul * a.fileName.localeCompare(b.fileName);
      const ta = new Date(a.uploadedAt || 0).getTime();
      const tb = new Date(b.uploadedAt || 0).getTime();
      return mul * (ta - tb);
    });
    return list;
  }, [filteredPhotos, publishFilter, sortKey, sortDir]);

  const selectedPhotoIds = useMemo(()=>new Set(displayPhotos.filter(p=>selection.has(p.id)).map(p=>p.id)),[selection,displayPhotos]);
  if(selection.size!==selectedPhotoIds.size)setSelectedPhotoIds(selectedPhotoIds);

  const filtering = !!activeClient || ratingFilter!=="all" || versionFilter!=="all" || aiCullFilter!=="all" || publishFilter !== "all" || !!searchQuery.trim() || clientMarkedFilter || colorFilter.length > 0;
  const childAlbums = useMemo(
    () => getChildAlbums(albumsForUi, activeAlbum),
    [activeAlbum, albumsForUi],
  );
  const activePrintFolder = useMemo(
    () => folders.find((folder) => folder.id === activeAlbum && folder.folder_kind === "print") || null,
    [activeAlbum, folders],
  );

  const handleAlbumClick = (albumId: string) => {
    setActiveAlbum(albumId);
    setSearchQuery("");
    setClientMarkedFilter(false);
    setActiveClient("");
    setColorFilter([]);setRatingFilter("all");setVersionFilter("all");setAiCullFilter("all");
    setPublishFilter("all");
    anchor.current = null;
    setSelectedPhotoIds(new Set());
    setShowNewFolder(false);
    setExpandedAlbums((prev) => new Set([...prev, albumId]));
  };

  const albumBreadcrumb = useMemo(() => {
    if (activeAlbum === "all") return [];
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
  }, [activeAlbum, albumsForUi]);


  const [albumsOpen, setAlbumsOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const media = window.matchMedia("(min-width: 1024px)");
    const sync = () => setAlbumsOpen(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const refreshPhotos = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}`);
      if (!res.ok) return;
      const body = await res.json();
      if (body.success && Array.isArray(body.data?.photos)) {
        setPhotos(body.data.photos as Photo[]);
        if(body.data.project)setProject(body.data.project);
      }
    } catch {
      // ignore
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

  const handleBatchDownload = async (variant: 'preview' | 'original') => {
    if (selectedPhotoIds.size === 0) return;
    setDownloadingBatch(true);
    try {
      const res = await fetch('/api/photos/download-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          photoIds: Array.from(selectedPhotoIds),
          variant,
        }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast({ variant: "error", title: body?.error || tr("Download failed") });
        return;
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = variant === 'original' ? 'photos-original.zip' : 'photos-preview.zip';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);

      const skippedCount = Number(res.headers.get('X-Zip-Skipped-Count') || '0');
      if (skippedCount > 0) {
        toast({
          variant: "info",
          title: `${skippedCount} ${tr("file(s) skipped during download")}`,
        });
      } else {
        toast({ variant: "success", title: tr("Download started") });
      }

      setDownloadChoiceOpen(false);
    } catch (err) {
      console.error('Batch download failed:', err);
      toast({ variant: "error", title: tr("Download failed") });
    } finally {
      setDownloadingBatch(false);
    }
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
          accessMode: draft.accessMode,
          password: draft.accessMode === 'password_protected' ? draft.password : undefined,
          folderKind: draft.folderKind,
          settings: {
            customer_upload: {
              enabled: draft.customerUploadEnabled,
              default_public: draft.customerUploadDefaultPublic,
              require_public_choice: draft.customerUploadRequirePublicChoice,
            },
            routing: {
              prefix_rules: prefixRules,
            },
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
          },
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
        setManagedFolderIds(new Set());
        setRenamingFolderName('');
        setDeleteFoldersConfirmOpen(false);
        toast({
          variant: "success",
          title: tr("Deleted {count} albums").replace("{count}", String(count)),
        });
      } else {
        toast({ variant: "error", title: body.error || tr("Could not delete albums") });
      }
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
      ? "Could not load project"
      : notFound
        ? "Project not found"
        : (project?.name?.trim() || "Untitled project");
  const [sidebarOpen,setSidebarOpen]=useState(false);
  const [toolsOpen,setToolsOpen]=useState(false);
  const showMeta = Boolean(project) && !notFound && !error && !loading;

  return (
    <div className="sf-work min-h-screen bg-background">
      <Navbar
        breadcrumb={
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <Link
              href="/dashboard"
              className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
             aria-label={tr("Projects")}><span className="hidden sm:inline">← {tr("Projects")}</span><ArrowLeft className="size-4 sm:hidden"/></Link>
            <span className="text-muted-foreground">/</span>
            <span className="truncate font-medium text-foreground">{heading}</span>

          </div>
        }
        actions={
          <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto">

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="hidden lg:inline-flex h-9 w-9"
              title={tr("Refresh")}
              onClick={handleRefresh}
              disabled={loading || Boolean(error) || notFound}
            >
              <RefreshCw className="h-4 w-4" />
            </Button>
            <Button variant="outline" size="sm" className="size-9 p-0 sm:h-9 sm:w-auto sm:px-3" asChild>
              <Link
                aria-label={tr("Preview")} title={tr("Preview")} href={`/projects/${projectId}/preview`}
                className={loading || error || notFound ? "pointer-events-none opacity-50" : undefined}
                onClick={(e) => {
                  if (loading || error || notFound) e.preventDefault();
                }}
              >
                <Eye className="size-4 sm:mr-1.5" /><span className="hidden sm:inline">{tr("Preview")}</span></Link>
            </Button>
            <Button
              type="button"
              size="sm"
              className="px-2.5 sm:px-3"
              onClick={() => setShareOpen(true)}
              disabled={loading || Boolean(error) || notFound}
            >
              <Share2 className="mr-1.5 h-3.5 w-3.5" />{tr("Share")}</Button>
          </div>
        }
      />

      <main className="mx-auto max-w-[1680px] px-4 py-3 lg:px-9 lg:py-5">
        {error && (
          <p className="mb-4 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}

        {polling.paused&&<div role="status" className="mb-3 flex items-center justify-between gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          {tr("Automatic photo updates paused. Your uploads have not been cancelled.")}
          <Button size="sm" variant="outline" onClick={handleRefresh}>{tr("Refresh")}</Button>
        </div>}
        <div className="flex flex-col gap-3 lg:flex-row lg:gap-6">

            <aside id="project-sidebar" className={`${sidebarOpen?"block":"hidden"} w-full shrink-0 border-b pb-3 lg:sticky lg:top-4 lg:block lg:max-h-[94vh] lg:w-56 lg:self-start lg:overflow-auto lg:border-b-0 lg:border-r lg:pr-5`}>
              <p className="mb-1.5 hidden px-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80 lg:block">
                {tr("Workspace")}
              </p>
              <nav className="grid grid-cols-2 gap-0.5 text-sm sm:grid-cols-3 lg:grid-cols-1">
                {([
                  [LayoutGrid, "Photo library", () => document.getElementById("library")?.scrollIntoView({block:"start"})],
                  [Palette, "Gallery appearance", () => setEditSection("appearance")],
                  [Settings, "Project Settings", () => setEditSection("settings")],
                ] as const).map(([Icon, label, action]) => (
                  <button key={label} disabled={!showMeta} onClick={action} aria-current={label==="Photo library"?"page":undefined}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left text-muted-foreground transition-colors hover:bg-muted aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-foreground">
                    <Icon size={16} className="shrink-0"/>{tr(label)}
                  </button>
                ))}
              </nav>
              {project && sections.length > 0 && (
                <div className="mt-3 border-t pt-3">
                  <p className="mb-1.5 hidden px-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80 lg:block">
                    {tr("Operations")}
                  </p>
                  <nav className="grid grid-cols-2 gap-0.5 text-sm sm:grid-cols-3 lg:grid-cols-1">
                    {sections.map(([key,label,Icon])=><Link key={key} href={"/projects/"+projectId+"/operations/"+key}
                      className="flex items-center gap-2 rounded-md px-2.5 py-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"><Icon size={16} className="shrink-0"/>{tr(label)}</Link>)}
                  </nav>
                </div>
              )}
              <div className="mt-3 border-y py-2 px-2">
        {project&&!loading&&!error&&<LivePanel key={"live-"+projectId} project={project} refresh={polling.sync}
          sync={(auto_publish)=>setProject(prev=>prev?{...prev,visual_settings:{...prev.visual_settings,auto_publish}}:prev)}/>}
              {project&&<PicksPanel key={"picks-"+projectId} projectId={projectId} enabled={!!project.clientSelectionEnabled}
                setEnabled={value=>setProject(prev=>prev?{...prev,clientSelectionEnabled:value}:prev)}
                deliver={list=>{if(uploadOpen){document.getElementById("resume-upload")?.click();return}setDelivery(list);setUploadOpen(true)}}
                lists={lists} setLists={setLists} active={activeClient} photos={photos} refresh={picksRefresh}
                choose={value=>{handleAlbumClick("all");setActiveClient(value)}}/>}
              </div>
              <div className="w-full overflow-hidden px-2 py-4">
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setAlbumsOpen((prev) => !prev)}
                    className="flex min-w-0 flex-1 items-start gap-2 text-left"
                  >
                    {albumsOpen ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
                    <div className="min-w-0">
                      <h2 className="text-sm font-medium">{tr("Albums")}</h2>
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setManageFoldersOpen(true)}
                      className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      title={tr("Manage albums")}
                    >
                      <Settings className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAlbumsOpen(true);
                        setShowNewFolder(true);
                      }}
                      className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      title={tr("New album")}
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                {showNewFolder && project && <div className="mt-3"><AlbumCreator
                  type={project.type} projectId={projectId} folders={folders}
                  parentId={activeAlbum==="all"?undefined:activeAlbum}
                  onCreated={album=>{void refreshFolders();handleAlbumClick(album.id)}}
                  onCancel={()=>setShowNewFolder(false)} /></div>}
                {albumsOpen && folders.length>0 && (
                  <div className="mt-3">
                    <AlbumTree
                      albums={albumsForUi}
                      activeAlbumId={activeAlbum}
                      onSelect={handleAlbumClick}
                      expandedIds={expandedAlbums}
                      onToggle={toggleExpand}
                    />
                  </div>
                )}
              </div>
            </aside>

          <div id="library" className="min-w-0 flex-1 scroll-mt-5 space-y-3 pb-32">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5 text-lg font-semibold text-muted-foreground break-all">
                  <button aria-controls="project-sidebar" aria-expanded={sidebarOpen} aria-label={tr("More actions")} className="grid size-9 place-items-center rounded-md border lg:hidden" onClick={()=>setSidebarOpen(v=>!v)}><PanelLeft size={17}/></button>
                  <button
                    type="button"
                    onClick={() => handleAlbumClick("all")}
                    className={`hover:text-foreground ${activeAlbum === "all" ? "font-medium text-foreground" : ""}`}
                  >{tr("All Photos")}</button>
                  {albumBreadcrumb.map((crumb) => (
                    <span key={crumb.id} className="flex items-center gap-1.5">
                      <span>/</span>
                      <button
                        type="button"
                        onClick={() => handleAlbumClick(crumb.id)}
                        className="hover:text-foreground"
                      >
                        {crumb.name}
                      </button>
                    </span>
                  ))}
                </div>
              <Button
                    type="button"
                    size="sm"
                    onClick={() => uploadOpen ? document.getElementById("resume-upload")?.click() : setUploadOpen(true)}
                    disabled={loading || Boolean(error) || notFound}
                  >
                    <Upload className="mr-1.5 h-3.5 w-3.5" />{tr("Upload photos")}</Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b">
              <div className="flex flex-wrap gap-x-4 sm:gap-x-6">
                {(["all","unpublished","published"] as const).map(key=>(
                  <button key={key} aria-pressed={key===publishFilter} onClick={()=>setPublishFilter(key)}
                    className="border-b-2 border-transparent py-3 text-sm text-muted-foreground aria-pressed:border-primary aria-pressed:font-semibold aria-pressed:text-primary">
                    {tr(key==="all"?"All":key==="published"?"Published":"Unpublished")}
                    <span className="ml-2 text-xs tabular-nums">{key==="all"?filteredPhotos.length:key==="published"?publishedCount:filteredPhotos.length-publishedCount}</span>
                  </button>
                ))}
              </div>
              {(hasAnyAiCullResults || aiCullFilter !== "all") && (
                <div className="flex flex-wrap items-center gap-1.5 py-2" role="group" aria-label={tr("AI review filter")}>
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
                        if ((key === "blink" || key === "duplicate" || key === "blur") && publishFilter === "published") {
                          setPublishFilter("all");
                        }
                      }}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                        aiCullFilter === key
                          ? "bg-foreground text-background shadow-sm"
                          : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground"
                      }`}
                    >
                      <span>{tr(label)}</span>
                      <span className="tabular-nums opacity-75">{count}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-20 flex-1 sm:max-w-xs">
                <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/>
                <Input type="search" aria-label={tr("Search…")} placeholder={tr("Search…")} value={searchQuery} onChange={e=>setSearchQuery(e.target.value)} className="h-9 pl-8"/>
              </div>
              <button type="button" aria-expanded={toolsOpen} aria-controls="photo-tools" title={tr("Filters and display")} aria-label={tr("Filters and display")}
                className="relative inline-flex h-9 items-center gap-1.5 rounded-md border px-2.5 text-sm hover:bg-muted aria-expanded:bg-muted" onClick={()=>setToolsOpen(v=>!v)}>
                <SlidersHorizontal size={16}/><span className="hidden sm:inline">{tr("Filters")}</span>
                {(colorFilter.length>0 || clientMarkedFilter || ratingFilter!=="all" || versionFilter!=="all")&&<span className="size-1.5 rounded-full bg-primary"/>}
              </button>
              {showMeta&&<AiRetouchPanel key={`ai-${projectId}`} projectId={projectId} photos={photos} selectedIds={Array.from(selectedPhotoIds)} onRefresh={refreshPhotos} openTriggerRef={aiRetouchTriggerRef} canManageWorkerKey={isSuperAdmin}/>}
              <div className="ml-auto flex items-center gap-0.5">
                <select aria-label={tr("Sort")} value={sortKey} onChange={e=>setSortKey(e.target.value as "date"|"name")} className="h-9 max-w-16 rounded-md bg-background px-0 text-xs sm:max-w-24 sm:px-1 sm:text-sm">
                  <option value="date">{tr("Date")}</option><option value="name">{tr("Name")}</option>
                </select>
                <button className="sf-icon" onClick={cycleSort} aria-label={tr("Sort")} title={tr(sortDir==="asc"?"Ascending":"Descending")}><ArrowUpDown size={16}/></button>
                <span className="mx-1 h-4 w-px bg-border"/>
                {(["grid","list"] as const).map(mode=><button key={mode} className="sf-icon" title={tr(mode==="grid"?"Grid":"List")} aria-label={tr(mode==="grid"?"Grid":"List")} aria-pressed={mode==="list"?viewMode==="list":viewMode!=="list"} onClick={()=>setViewMode(mode)}>
                  {mode==="grid"?<LayoutGrid size={16}/>:<List size={17}/>}
                </button>)}
              </div>
            </div>
            {activeFilterChips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5" role="region" aria-label={tr("Active filters")}>
                {activeFilterChips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => {
                      if (chip.kind === "search") setSearchQuery("");
                      else if (chip.kind === "color" && chip.value) toggleColorFilter(chip.value as ColorLabel);
                      else if (chip.kind === "clientMarked") setClientMarkedFilter(false);
                      else if (chip.kind === "rating") setRatingFilter("all");
                      else if (chip.kind === "version") setVersionFilter("all");
                      else if (chip.kind === "aiCull") setAiCullFilter("all");
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                  >
                    <span>{chip.label}</span>
                    <X className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => handleAlbumClick(activeAlbum)}
                  className="cursor-pointer px-1.5 py-1 text-xs font-medium text-primary hover:underline"
                >
                  {tr("Clear filters")}
                </button>
              </div>
            )}
            <div id="photo-tools" hidden={!toolsOpen}>
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-muted/50 p-3 text-sm">
                <div className="flex w-full flex-wrap items-center gap-3">
                    <ColorFilterBar names={names} active="all" onChange={() => undefined} selectedColors={colorFilter} onToggleColor={toggleColorFilter} />
                    <button
                      type="button"
                      onClick={() => setClientMarkedFilter((prev) => !prev)}
                      className={`cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors ${clientMarkedFilter ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground hover:text-foreground'}`}
                    >{tr(project?.clientSelectionEnabled?"Submitted photos":"Client Tagged")}</button>
                    {showMeta && (
                      <div className="ml-auto flex items-center">
                        <BlinkPanel key={projectId} projectId={projectId} photos={photos} />
                      </div>
                    )}
                </div>
                <label className="grid gap-1">{tr("Rating")}
                  <select className="rounded border bg-card p-1.5" value={ratingFilter} onChange={e=>setRatingFilter(e.target.value)}>
                    <option value="all">{tr("All")}</option>
                    <option value="0">{tr("Unrated")}</option>
                    {[1,2,3,4,5].map(n=><option key={n} value={n}>{"★".repeat(n)}{n<5?" +":""}</option>)}
                    <option value="-1">{tr("Rejected")}</option>
                  </select>
                </label>
                <label className="grid gap-1">{tr("Photo version")}
                  <select className="rounded border bg-card p-1.5" value={versionFilter} onChange={e=>setVersionFilter(e.target.value)}>
                    <option value="all">{tr("All")}</option><option value="original">{tr("Original photo")}</option><option value="edited">{tr("Retouched")}</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={hiddenNames} onChange={e=>setHiddenNames(e.target.checked)}/>{tr("Hide filenames")}</label>
                <LabelNames names={names} save={values=>{setNames(values);localStorage.setItem("snapflare:bridge:labels",JSON.stringify(values))}}/>
                {filtering && <button className="text-xs text-primary" onClick={()=>handleAlbumClick(activeAlbum)}>{tr("Clear filters")}</button>}
                  {viewMode!=="list" && <>
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                      {tr("Thumbnail size")}
                      <input type="range" min="112" max="312" step="8" value={thumbSize} onChange={e=>setThumbSize(Number(e.target.value))} className="w-28 cursor-pointer accent-primary" />
                    </label>
                    <div className="flex rounded-lg border bg-card p-1">
                      {[false,true].map(value=><button key={String(value)} aria-pressed={square===value} onClick={()=>setSquare(value)}
                        className="rounded px-2 py-1 text-xs text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground">{tr(value?"Square":"Original ratio")}</button>)}
                    </div>
                  </>}
              </div>
            </div>
            {selectedPhotoIds.size > 0 && (
              <div
                role="region"
                aria-label={tr("Batch actions")}
                className="sf-dock-in fixed inset-x-2 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 mx-auto flex w-fit max-w-[96vw] flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-border bg-card/95 px-3 py-2.5 shadow-2xl backdrop-blur-md sm:gap-2 sm:px-3.5"
              >
                <div className="flex items-center gap-1.5 pr-1">
                  <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-2 text-xs font-semibold tabular-nums text-primary-foreground">
                    {selectedPhotoIds.size}
                  </span>
                  <span className="hidden text-xs font-medium text-muted-foreground sm:inline">{tr("selected")}</span>
                  <button
                    type="button"
                    onClick={() => {
                      clearSelection();
                      setBatchMoreOpen(false);
                    }}
                    aria-label={tr("Clear")}
                    title={tr("Clear")}
                    className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <span className="hidden h-5 w-px bg-border sm:inline-block" />

                <Button
                  size="sm"
                  type="button"
                  onClick={() => void handleBatchPublish(true)}
                  disabled={deleting || moving || publishing || downloadingBatch}
                >
                  <Eye className="mr-1.5 h-3.5 w-3.5" />
                  {publishing ? tr("Publishing…") : tr("Publish selection")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onClick={() => void handleBatchPublish(false)}
                  disabled={deleting || moving || publishing || downloadingBatch}
                >
                  <EyeOff className="mr-1.5 h-3.5 w-3.5" />
                  {tr("Unpublish")}
                </Button>

                {showMeta && (
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    onClick={() => {
                      setBatchMoreOpen(false);
                      aiRetouchTriggerRef.current?.();
                    }}
                    disabled={deleting || moving || publishing || downloadingBatch}
                  >
                    <Sparkles className="mr-1.5 h-3.5 w-3.5 text-primary" />
                    {tr("Retouch & cull")}
                  </Button>
                )}

                <div className="flex items-center gap-1 rounded-lg border border-input bg-background px-1.5 py-0.5">
                  <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <select
                    aria-label={tr("Move")}
                    value={moveTargetFolderId}
                    onChange={(e) => setMoveTargetFolderId(e.target.value)}
                    className="h-7 max-w-28 bg-transparent text-xs focus:outline-none sm:max-w-36 sm:text-sm"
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
                    onClick={() => void handleBatchMove(moveTargetFolderId, Array.from(selectedPhotoIds))}
                    disabled={moving || deleting || publishing}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-secondary px-2 text-xs font-medium text-secondary-foreground transition-colors hover:bg-secondary/80 disabled:opacity-50"
                  >
                    <Move className="h-3 w-3" />
                    {moving ? tr("Moving…") : tr("Move")}
                  </button>
                </div>

                <div className="relative">
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    aria-expanded={batchMoreOpen}
                    aria-label={tr("More actions")}
                    onClick={() => setBatchMoreOpen((v) => !v)}
                    disabled={deleting || moving || publishing || downloadingBatch}
                  >
                    {downloadingBatch ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <MoreHorizontal className="h-4 w-4" />
                    )}
                    <span className="ml-1 hidden md:inline">{tr("More")}</span>
                  </Button>
                  {batchMoreOpen && (
                    <div
                      role="menu"
                      className="sf-dialog-in absolute right-0 bottom-full mb-2 w-48 rounded-xl border border-border bg-card p-1.5 shadow-xl"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setBatchMoreOpen(false);
                          setDownloadChoiceOpen(true);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted"
                      >
                        <Download className="h-4 w-4 text-muted-foreground" />
                        {tr("Download")}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setBatchMoreOpen(false);
                          void exportSidecars(displayPhotos.filter((p) => selectedPhotoIds.has(p.id)), names);
                          toast({ variant: "success", title: tr("Exported XMP sidecars") });
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted"
                      >
                        <FileCode2 className="h-4 w-4 text-muted-foreground" />
                        {tr("Export XMP")}
                      </button>
                      <div className="my-1 h-px bg-border" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setBatchMoreOpen(false);
                          setDeleteConfirmOpen(true);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-destructive transition-colors hover:bg-destructive/10"
                      >
                        <Trash2 className="h-4 w-4" />
                        {tr("Delete")}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activePrintFolder ? (
              <PrintQueuePanel
                projectId={projectId}
                folder={activePrintFolder}
                photos={displayPhotos}
                onFolderChanged={refreshFolders}
                onPhotoPrinted={handleQueuePhotoPrinted}
              />
            ) : null}

            {loading && !error ? (
              <div
                aria-busy="true"
                aria-label={tr("Loading photos…")}
                className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5"
              >
                {Array.from({ length: 15 }).map((_, i) => (
                  <div key={i} className="overflow-hidden rounded-lg border border-border bg-card">
                    <div className="sf-skeleton aspect-[3/2] w-full" />
                  </div>
                ))}
              </div>
            ) : notFound ? (
              <p className="py-12 text-center text-sm text-muted-foreground">{tr("This project could not be found.")}</p>
            ) : error ? (
              <p className="py-12 text-center text-sm text-muted-foreground">{tr("Photos could not be loaded.")}</p>
            ) : displayPhotos.length > 0 || !filtering ? (
              <PhotoGrid
                selectionControl={displayPhotos.length>0&&<label className="flex cursor-pointer items-center gap-2 hover:text-sky-600 transition-colors">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-input"
                    checked={allVisibleSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someVisibleSelected && !allVisibleSelected;
                    }}
                    onChange={toggleSelectAllVisible}
                  />{tr("Select visible photos")}</label>}
                photos={displayPhotos} project={project}
                viewMode={viewMode === "browse" ? "grid" : viewMode}
                albums={!filtering && viewMode !== "browse" ? childAlbums : []}
                onAlbumClick={handleAlbumClick}
                onDragPhoto={(id,albumId)=>{
                  const folder = folders.find(f=>f.id===albumId);
                  if(!folder && albumId!=="all") return;
                  const target = folder?.id ?? "";
                  const ids = displayPhotos.filter(p=>(selectedPhotoIds.has(id) ? selectedPhotoIds.has(p.id) : p.id===id) && (p.folderId||"")!==target).map(p=>p.id);
                  if(ids.length) setPendingMove({ids, target, destination:folder?.name ?? tr("No album")});
                }}
                gridClassName="grid select-none gap-2"
                editReview={editReview}
                hiddenNames={hiddenNames}
                shortcutsDisabled={Boolean(editSection||shareOpen||manageFoldersOpen||deleteConfirmOpen||downloadChoiceOpen||pendingMove||showNewFolder)}
                replaceSelection={ids=>{anchor.current=ids[0]??null;setSelectedPhotoIds(new Set(ids))}}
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
                onAiRetouchChanged={refreshPhotos}
              />
            ) : (
              <p className="py-12 text-center text-sm text-muted-foreground">{tr("No photos match the current filters.")}</p>
            )}

          </div>
        </div>
      </main>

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
        autoPublish={project?.visual_settings?.auto_publish === true}
        projectName={project?.name}
        projectType={project?.type}
        open={uploadOpen} delivery={delivery}
        onClose={() => {setUploadOpen(false);setDelivery(null)}}
        projectId={projectId}
        initialFolderId={activeAlbum !== 'all' ? activeAlbum : undefined}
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
          <div className="sf-dialog-in flex w-full max-w-xl flex-col rounded-2xl border border-border bg-card shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <div>
                <h2 className="text-base font-semibold text-foreground">{tr("Manage Albums")}</h2>

              </div>
              <Button variant="ghost" size="sm" onClick={() => setManageFoldersOpen(false)}>{tr("Close")}</Button>
            </div>
            <div className="max-h-[calc(100vh-8rem)] space-y-4 overflow-y-auto p-4 sm:p-6">
              <div className="space-y-2">
                {folders.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{tr("No albums yet.")}</p>
                ) : (
                  <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                    {folders.map((folder) => {
                      const configDraft = getFolderConfigDraft(folder)
                      return (
                        <div key={folder.id} className="rounded-lg border border-border px-3 py-3 text-sm space-y-3">
                          <div className="flex items-center gap-3">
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
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium text-foreground">{folder.name}</p>
                              <p className="text-xs text-muted-foreground">{folder.parent_id ? 'Sub-album' : 'Top-level album'} · {folder.access_mode || 'public'} · {folder.folder_kind || 'standard'}</p>
                            </div>
                          </div>

                          <div className="grid gap-3 md:grid-cols-3">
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
                          </div>

                          <div className="grid gap-3 md:grid-cols-2">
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
                          </div>

                          <div className="space-y-1.5">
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
                          </div>

                          {configDraft.folderKind === 'print' ? (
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

                          {folder.hidden_print_upload_forces_private ? (
                            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{tr("This hidden print album forces customer uploads to stay private. The upload page will skip the public consent checkbox.")}</div>
                          ) : null}

                          {configDraft.folderKind === 'print' ? (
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

                          <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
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
                          </div>

                          <div className="flex justify-end">
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => void handleSaveFolderAccess(folder)}
                              disabled={savingFolderAccessId === folder.id || (configDraft.accessMode === 'password_protected' && !folder.has_password && !configDraft.password.trim())}
                            >
                              {savingFolderAccessId === folder.id ? tr("Saving…") : tr("Save album settings")}
                            </Button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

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
              </div>
            </div>
          </div>
        </div>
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

            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => setDownloadChoiceOpen(false)} disabled={downloadingBatch}>{tr("Cancel")}</Button>
              <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => void handleBatchDownload('preview')} disabled={downloadingBatch}>{tr("Download Preview")}</Button>
              <Button type="button" className="w-full sm:w-auto" onClick={() => void handleBatchDownload('original')} disabled={downloadingBatch}>{tr("Download Original")}</Button>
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
                disabled={deleting}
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
        description={tr("Photos inside them will be moved back to All Photos.")}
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
