"use client";

import {strategyHints, strategyLabels, type PublishStrategy} from "@/lib/publishStrategy"
import { useTranslator } from "@/i18n/client";
import { useRef, useState, useCallback, useEffect, useMemo } from "react";
import { Upload, X, CheckCircle2, AlertCircle, Loader2, Clock, Folder, Plus } from "lucide-react";
import {parseXmp,sidecarKey,type BridgeMark} from "@/lib/bridge";
import { checksumFile } from "@/lib/fileChecksum";
import { runDirectUpload, type JsonReply } from "@/lib/directUploadTransport";
import { runUploadSlots } from "@/lib/uploadSlots";
import { sortUploadDetails } from "@/lib/uploadDetailOrder";
import { planUploads, type NameDecision } from "@/lib/uploadPolicy";
import AlbumCreator, { albumPath, type AlbumOption } from "./AlbumCreator";
import type { ProjectType } from "@/data/mockData";
import { Button } from "@/components/ui/button";

const ANALYZE_CONCURRENCY = 3;

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const statusIcon = (status: UploadFile["status"]) => {
  switch (status) {
    case "Completed":
      return <CheckCircle2 className="h-4 w-4 text-green-600" />;
    case "Uploaded":
      return <CheckCircle2 className="h-4 w-4 text-primary" />;
    case "Failed":
      return <AlertCircle className="h-4 w-4 text-destructive" />;
    case "Uploading":
    case "Analyzing":
    case "Processing":
      return <Loader2 className="h-4 w-4 text-primary animate-spin" />;
    case "Pending":
    case "Skipped":
      return <Clock className="h-4 w-4 text-muted-foreground" />;
  }
};

interface UploadFile {
  id: string;
  fileName: string;
  size: string;
  sizeBytes?: number;
  status: "Pending" | "Analyzing" | "Uploading" | "Uploaded" | "Processing" | "Completed" | "Failed" | "Skipped";
  progress: number;
  uploadedBytes?: number;
  uploadStartedAt?: number;
  uploadSpeedBps?: number;
  analysisType?: "new" | "retouch" | "duplicate" | "unknown";
  classification?: "duplicate_original" | "retouch_upload" | "new_original" | "unknown" | "invalid_retouch_reference";
  matchedPhotoId?: string | null;
  matchedVersionNo?: number | null;
  nextVersionNo?: number | null;
  checksumSha256?: string;
  normalizedBaseName?: string;
  reason?: string;
  uploadDecision?: "skip" | "overwrite" | null;
  nameDecision?: NameDecision;
  sessionId?: string;
  bridge?: BridgeMark;
  _raw?: File;
}

interface UploadAnalysisData {
  fileName?: string;
  classification?: UploadFile["classification"];
  matchedPhotoId?: string | null;
  matchedVersionNo?: number | null;
  nextVersionNo?: number | null;
  checksumSha256?: string;
  normalizedBaseName?: string;
  reason?: string;
}

interface UploadPanelProps {
  initialFiles?: File[];
  delivery?:import("@/lib/clientSelections").Submission|null;
  open: boolean;
  onClose: () => void;
  projectId: string;
  projectType?: ProjectType;
  projectName?: string;
  strategy?: PublishStrategy;
  mobilePicker?: () => Promise<File[]>;
  initialFolderId?: string;
  folders?: AlbumOption[];
  onUploadDone?: (completedCount: number, folderId: string) => void;
  onFolderCreated?: () => void;
}

const sha256Hex = checksumFile;

const formatSpeed = (bytesPerSecond: number): string => {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "—";
  if (bytesPerSecond < 1024) return `${bytesPerSecond.toFixed(0)} B/s`;
  if (bytesPerSecond < 1024 * 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`;
};

const putFileToSignedUrl = (url: string, file: File, contentType: string, onProgress: (progress: number, loadedBytes: number, totalBytes: number) => void, headers?:Record<string,string>) =>
  new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.timeout = 120000;
    xhr.ontimeout = () => reject(new Error("R2 upload timed out"));
    xhr.onabort = () => reject(new Error("R2 upload canceled"));
    xhr.setRequestHeader("Content-Type", headers?.["Content-Type"] || contentType || "application/octet-stream");
    if(headers?.["If-None-Match"])xhr.setRequestHeader("If-None-Match",headers["If-None-Match"]);
    if(headers?.["x-amz-checksum-sha256"])xhr.setRequestHeader("x-amz-checksum-sha256",headers["x-amz-checksum-sha256"]);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.max(1, Math.min(99, Math.round((event.loaded / event.total) * 100))), event.loaded, event.total);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100, file.size, file.size);
        resolve();
      } else {
        reject(new Error(`R2 upload failed (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("R2 upload failed"));
    xhr.send(file);
  });

const UploadPanelContent = ({delivery, initialFiles,
  onClose,
  projectId,
  projectName, projectType, strategy = "manual", mobilePicker,
  initialFolderId,
  folders = [],
  onUploadDone,
  onFolderCreated,
}: Omit<UploadPanelProps, "open">) => {
  const tr = useTranslator();
  const [files, setFilesState] = useState<UploadFile[]>([]);
  // Keep the live queue visible to async workers without reading a stale render.
  const filesRef = useRef<UploadFile[]>([]);
  const setFiles = useCallback((value: React.SetStateAction<UploadFile[]>) => {
    const next = typeof value === "function" ? value(filesRef.current) : value;
    filesRef.current = next;
    setFilesState(next);
  }, []);
  const [displayPreset, setDisplayPreset] = useState<"original" | "6000" | "4000" | "1600">("4000");
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFolderId, setSelectedFolderId] = useState<string>(initialFolderId ?? "");
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [mode,setMode]=useState<"new"|"version">(delivery?"version":"new");
  const [publish,setPublish]=useState(strategy !== "manual");
  const publishMode = strategy === "manual" ? "immediate" : strategy;
  const [busy,setBusy]=useState(false);
  const [minimized,setMinimized]=useState(false);
  const [search,setSearch]=useState("");
  const [limit,setLimit]=useState(8);
  const [created,setCreated]=useState<AlbumOption[]>([]);
  const [sidecars,setSidecars]=useState<Record<string,BridgeMark>>({});
  const [reading,setReading]=useState(0);
  const readingRef=useRef(0);
  const sidecarsRef=useRef(sidecars);
  const [stopping,setStopping]=useState(false);
  const [ignored,setIgnored]=useState(0);
  const folderInput=useRef<HTMLInputElement>(null);
  const stop=useRef(false);
  const disposed=useRef(false);
  const runningRef=useRef(false);
  const [batchInfo,setBatchInfo]=useState<{startedAt:number;ids:string[];totalBytes:number}|null>(null);
  const [clock,setClock]=useState(Date.now());
  useEffect(()=>{if(!busy)return;const timer=setInterval(()=>setClock(Date.now()),1000);return ()=>clearInterval(timer)},[busy]);
  useEffect(() => {
    stop.current = false;disposed.current=false;
    return () => { disposed.current=true;stop.current = true; analyzeQueueRef.current = []; };
  }, []);
  const dialog=useRef<HTMLDialogElement>(null);
  const options=[...folders,...created.filter(f=>!folders.some(x=>x.id===f.id))];
  const destination=options.find(f=>f.id===selectedFolderId);
  useEffect(()=>{
    const el=dialog.current;
    if(minimized) el?.close();
    else if(el && !el.open) el.showModal();
  },[minimized]);
  useEffect(()=>{
    if(!busy) return;
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true};
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[busy]);

  const analyzeQueueRef = useRef<UploadFile[]>([]);
  const activeAnalyzeCountRef = useRef(0);
  const runAnalyzeQueueRef = useRef<() => void>(() => undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadProgressRef = useRef<Record<string, { lastLoaded: number; lastAt: number }>>({});



  const applyAnalysisResult = useCallback((id: string, data?: UploadAnalysisData) => {
    setFiles((prev) => prev.map((file) => {
      if (file.id !== id) return file;
      if (!data) {
        return {
          ...file,
          status: "Pending",
          classification: "unknown",
          analysisType: "unknown",
          reason: file.reason || "Analyze failed",
        };
      }

      return {
        ...file,
        status: "Pending",
        classification: data.classification,
        uploadDecision: data.reason==="exact checksum duplicate" ? "skip" : null,
        analysisType: data.classification === "duplicate_original"
          ? "duplicate"
          : data.classification === "retouch_upload"
            ? "retouch"
            : data.classification === "new_original"
              ? "new"
              : "unknown",
        matchedPhotoId: data.matchedPhotoId ?? null,
        matchedVersionNo: data.matchedVersionNo ?? null,
        nextVersionNo: data.nextVersionNo ?? null,
        checksumSha256: data.checksumSha256,
        normalizedBaseName: data.normalizedBaseName,
        reason: data.reason,
      };
    }));
  }, []);

  const runAnalyzeQueue = useCallback(() => {
    if (!projectId) return;

    while (activeAnalyzeCountRef.current < ANALYZE_CONCURRENCY && analyzeQueueRef.current.length > 0) {
      const group = analyzeQueueRef.current.splice(0, 25).filter(file => Boolean(file._raw));
      if (!group.length) continue;
      activeAnalyzeCountRef.current += 1;
      const ids = new Set(group.map(file => file.id));
      setFiles(prev => prev.map(file => ids.has(file.id) ? { ...file, status: "Analyzing", reason: "Computing checksums and checking duplicates…" } : file));
      void (async () => {
        const prepared: Array<{file:UploadFile;checksumSha256:string}> = [];
        for (const file of group) {
          if (disposed.current) return;
          try {
            const {checksumSha256,bridge} = await sha256Hex(file._raw!);
            setFiles(old=>old.map(f=>f.id===file.id?{...f,bridge}:f));
            prepared.push({file,checksumSha256});
          } catch { applyAnalysisResult(file.id,{classification:"unknown",reason:"Checksum failed"}); }
        }
        if (!prepared.length || disposed.current) return;
        try {
          const res=await fetch("/api/upload/analyze-batch",{
            method:"POST",headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(30000),
            body:JSON.stringify({projectId,items:prepared.map(({file,checksumSha256})=>({fileName:file._raw!.name,checksumSha256}))}),
          });
          const body=await res.json().catch(()=>null);
          prepared.forEach(({file,checksumSha256},index)=>{
            const result=body?.results?.[index];
            if(res.ok && body?.success && result?.ok && result.value) applyAnalysisResult(file.id,{...result.value,checksumSha256});
            else applyAnalysisResult(file.id,{classification:"unknown",checksumSha256,reason:result?.error || body?.error || "Analyze failed"});
          });
        } catch {
          prepared.forEach(({file,checksumSha256})=>applyAnalysisResult(file.id,{classification:"unknown",checksumSha256,reason:"Analyze failed"}));
        }
      })().finally(() => {
        activeAnalyzeCountRef.current = Math.max(0, activeAnalyzeCountRef.current - 1);
        runAnalyzeQueueRef.current();
      });
    }
  }, [applyAnalysisResult, projectId]);

  useEffect(() => {
    runAnalyzeQueueRef.current = runAnalyzeQueue;
  }, [runAnalyzeQueue]);

  const addFiles = useCallback((rawFiles: FileList | File[]) => {
    if (runningRef.current && stop.current) return;
    if (!runningRef.current) { setBatchInfo(null); stop.current=false; setStopping(false); }
    const images=Array.from(rawFiles).filter(f=>f.size>0 && (f.type.startsWith("image/")||/\.(jpe?g|png|tiff?|dng|cr[23]|arw|nef|raw|heic|webp)$/i.test(f.name)));
    const packets=Array.from(rawFiles).filter(f=>/\.xmp$/i.test(f.name) && f.size>0 && f.size<=2097152);
    setIgnored(n=>n+rawFiles.length-images.length-packets.length);
    if(packets.length){
      readingRef.current++;setReading(n=>n+1);
      void (async()=>{
        const incoming:Record<string,BridgeMark>={};
        for(const packet of packets){
          const value=parseXmp(await packet.text().catch(()=>""));
          if(Object.keys(value).length) incoming[sidecarKey(packet.webkitRelativePath||packet.name)]=value;
          else setIgnored(n=>n+1);
        }
        sidecarsRef.current={...sidecarsRef.current,...incoming};setSidecars(sidecarsRef.current);
      })().finally(()=>{readingRef.current=Math.max(0,readingRef.current-1);setReading(n=>n-1)});
    }
    const pendingFiles: UploadFile[] = images.map((f) => ({
      id: crypto.randomUUID(),
      fileName: f.name,
      size: formatFileSize(f.size),
      sizeBytes: f.size,
      status: projectId ? "Analyzing" : "Pending",
      progress: 0,
      uploadedBytes: 0,
      uploadSpeedBps: 0,
      _raw: f,
    }));

    setFiles((prev) => [...prev, ...pendingFiles]);

    if (projectId) {
      analyzeQueueRef.current.push(...pendingFiles);
      runAnalyzeQueue();
    }
  }, [projectId, runAnalyzeQueue, setFiles]);

  const pendingDrop = useRef(initialFiles);
  useEffect(() => {
    if (!pendingDrop.current?.length) return;
    // Wait for the dialog mount to settle before starting checksum work.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || !pendingDrop.current) return;
      addFiles(pendingDrop.current);
      pendingDrop.current = undefined;
    });
    return () => { cancelled = true; };
  }, [addFiles]);

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) addFiles(e.target.files);
    e.target.value = "";
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files.length > 0) addFiles(e.dataTransfer.files);
  };

  const handleRemove = (id: string) => {
    analyzeQueueRef.current=analyzeQueueRef.current.filter(f=>f.id!==id);
    setFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const setStatus = (id: string, status: UploadFile["status"], progress = 0, reason?: string, patch?: Partial<UploadFile>) => {
    setFiles((prev) =>
      prev.map((f) => (f.id === id ? { ...f, status, progress, reason: reason ?? f.reason, ...patch } : f)),
    );
  };

  const uploadOne = async (file: UploadFile): Promise<boolean> => {
    if (!file._raw || !projectId) return false;
    if (!file.checksumSha256) {
      setStatus(file.id, "Failed", 0, "Missing checksum analysis");
      return false;
    }

    setStatus(file.id, "Uploading", 0, "Requesting direct upload session…",{uploadStartedAt:Date.now()});

    try {
      const newPhoto=file.nameDecision!=="version" && file.classification!=="retouch_upload";
      const requestBody = {
        requestId:file.id, projectId, directCanonicalOriginal:true,
        folderId:newPhoto ? selectedFolderId || null : null,
        fileName:file._raw.name, mimeType:file._raw.type || "application/octet-stream",
        fileSizeBytes:file._raw.size, checksumSha256:file.checksumSha256, displayPreset,
        uploadDecision:file.uploadDecision ?? null, nameDecision:file.nameDecision,
        expectedPhotoId:file.matchedPhotoId,
        bridge:newPhoto?{...file.bridge,...sidecarsRef.current[sidecarKey(file._raw.webkitRelativePath||file.fileName)]}:undefined,
        publishAfterProcessing:newPhoto && publish, publishMode:strategy,
      };
      const postJson = async (url:string, payload:unknown):Promise<JsonReply> => {
        const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(20000)});
        return {ok:response.ok,status:response.status,body:await response.json().catch(()=>null)};
      };
      const uploadStartedAt=Date.now();
      uploadProgressRef.current[file.id]={lastLoaded:0,lastAt:uploadStartedAt};
      const result=await runDirectUpload({
        init:()=>postJson("/api/upload/direct/init",requestBody),
        put:async (url,headers)=>{
          setStatus(file.id,"Uploading",0,"Uploading original to R2…",{uploadStartedAt,uploadedBytes:0,uploadSpeedBps:0});
          await putFileToSignedUrl(url,file._raw!,file._raw!.type || "application/octet-stream",(progress,loadedBytes)=>{
            const now=Date.now(), prev=uploadProgressRef.current[file.id] || {lastLoaded:0,lastAt:now};
            const instantBps=(Math.max(0,loadedBytes-prev.lastLoaded)/Math.max(1,now-prev.lastAt))*1000;
            uploadProgressRef.current[file.id]={lastLoaded:loadedBytes,lastAt:now};
            setStatus(file.id,"Uploading",progress,"Uploading original to R2…",{uploadedBytes:loadedBytes,uploadSpeedBps:instantBps,uploadStartedAt});
          },headers);
        },
        complete:async sessionId=>{
          setStatus(file.id,"Uploading",100,"Original reached R2. Confirming durable queue…",{uploadedBytes:file._raw!.size,uploadSpeedBps:0,sessionId});
          return postJson("/api/upload/direct/complete",{sessionId});
        },
        sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms)),
      });
      if(result==="duplicate") {setStatus(file.id,"Skipped",0,"exact checksum duplicate",{uploadDecision:"skip"});return false;}

      setFiles((prev) => prev.map((f) => f.id === file.id ? {
        ...f,
        status: "Uploaded",
        progress: 100,
        reason: "Original queued. Previews are still processing in the background — you can close this dialog.",
        uploadedBytes: f.sizeBytes ?? f.uploadedBytes,
        uploadSpeedBps: 0,
        _raw: undefined,
      } : f));
      return true;
    } catch (err) {
      console.error(`[UploadPanel] ${file.fileName} upload error:`, err);
      setStatus(file.id, "Failed", 0, err instanceof Error ? err.message : "Upload failed", { uploadSpeedBps: 0 });
      return false;
    }
  };

  const deliveryIds=useMemo(()=>delivery?new Set(delivery.items.map(i=>i.id)):null,[delivery]);
  const counts=useMemo(()=>{
    const plan=planUploads(files,mode);
    if(!deliveryIds)return plan;
    const valid=(f:UploadFile)=>!!f.matchedPhotoId&&deliveryIds.has(f.matchedPhotoId)&&f.nameDecision!=="separate";
    const ready=plan.ready.filter(valid);
    const problems=[...plan.problems,...plan.ready.filter(f=>!valid(f))];
    return {...plan,ready,problems};
  },[files,mode,deliveryIds]);
  const excluded=(f:UploadFile)=>counts.duplicates.has(f.id)||counts.skipped.has(f.id);
  const decide=(decision:NameDecision|undefined,id?:string)=>{
    setFiles(old=>old.map(f=>{
      if(decision==="version"&&deliveryIds&&!deliveryIds.has(f.matchedPhotoId||""))return f;
      if(!counts.conflicts.has(f.id)||(id&&f.id!==id)||(decision==="version"&&!f.matchedPhotoId))return f;
      return {...f,nameDecision:decision};
    }));
  };
  const versions=counts.ready.filter(f=>f.nameDecision==="version"||f.classification==="retouch_upload").length;
  const analyzing=reading>0 || files.some(f=>f.status==="Analyzing");
  const done=files.filter(f=>f.status==="Uploaded"||f.status==="Completed").length;
  const bytes=files.reduce((sum,f)=>sum+(excluded(f)?0:f.sizeBytes||0),0);
  const uploadedQueueBytes=files.reduce((sum,f)=>sum+(excluded(f)?0:f.uploadedBytes||0),0);
  const batchIds=useMemo(()=>new Set(batchInfo?.ids??[]),[batchInfo]);
  const batchRows=batchInfo ? files.filter(f=>batchIds.has(f.id)) : files;
  const batchTransferred=batchInfo ? batchRows.reduce((total,file)=>total+Math.min(file.sizeBytes||0,file.uploadedBytes||0),0) : 0;
  const progress=batchInfo ? (batchInfo.totalBytes?Math.round(batchTransferred/batchInfo.totalBytes*100):0) : bytes?Math.round(uploadedQueueBytes/bytes*100):0;
  const transferPhase=busy || batchInfo!==null;
  const batchDone=batchRows.filter(f=>f.status==="Uploaded"||f.status==="Completed").length;
  const batchUploading=batchRows.filter(f=>f.status==="Uploading"||f.status==="Processing").length;
  const batchWaiting=batchRows.filter(f=>f.status==="Pending"||f.status==="Analyzing").length +
    (transferPhase ? counts.ready.filter(f=>!batchIds.has(f.id)).length : 0);
  const newAnalyzing=transferPhase ? files.filter(f=>!batchIds.has(f.id)&&f.status==="Analyzing").length : 0;
  const batchFailed=batchRows.filter(f=>f.status==="Failed").length;
  const batchSkipped=batchRows.filter(f=>f.status==="Skipped").length;
  const batchSeconds=batchInfo ? Math.max(0,(clock-batchInfo.startedAt)/1000) : 0;
  const batchSpeed=batchSeconds>=2 ? batchTransferred/batchSeconds : 0;
  const etaSeconds=batchInfo && batchSpeed>0 ? Math.ceil(Math.max(0,batchInfo.totalBytes-batchTransferred)/batchSpeed) : null;
  const run=async()=>{
    if(runningRef.current||busy||analyzing||counts.unresolved||!counts.ready.length) return;
    runningRef.current=true; stop.current=false;setStopping(false);
    const startedAt=Date.now();setClock(startedAt);
    let batch=counts.ready;
    const attempted=new Set<string>();
    const scheduled:string[]=[];
    let totalBytes=0, completed=0;
    setBusy(true);
    try {
      for (;;) {
        if (stop.current) break;
        if(batch.length){
          for(const f of batch){attempted.add(f.id);scheduled.push(f.id);totalBytes+=f.sizeBytes||0;}
          setBatchInfo({startedAt,ids:[...scheduled],totalBytes});
          completed+=await runUploadSlots(batch,file=>[
            `hash:${file.checksumSha256}`,
            `name:${file.fileName.trim().normalize('NFC').toLowerCase()}`,
            ...(file.matchedPhotoId ? [`photo:${file.matchedPhotoId}`] : []),
          ],uploadOne,()=>stop.current,5,100);
        }
        // Appended files are analyzed concurrently during transfer, but admitted
        // only after the originally scheduled FIFO batch. Keep the dialog busy
        // until the new selection is analyzed; unresolved conflicts stay for review.
        while(!stop.current && (activeAnalyzeCountRef.current || analyzeQueueRef.current.length || readingRef.current))
          await new Promise(resolve=>setTimeout(resolve,100));
        if(stop.current) break;
        const next=planUploads(filesRef.current,mode);
        batch=next.ready.filter(f=>!attempted.has(f.id) &&
          (!deliveryIds || (!!f.matchedPhotoId && deliveryIds.has(f.matchedPhotoId) && f.nameDecision!=="separate")));
        if(!batch.length) break;
      }
    } finally {
      runningRef.current=false;setBusy(false);setStopping(false);
      if(completed) onUploadDone?.(completed,mode==="new"?selectedFolderId:initialFolderId||"");
    }
  };
  const clear=()=>{
    analyzeQueueRef.current=[]; uploadProgressRef.current={};sidecarsRef.current={};
    setSidecars({});setFiles([]);setIgnored(0);setLimit(8);setBatchInfo(null);
  };
  const close=()=>{
    if(busy){setMinimized(true);return}
    analyzeQueueRef.current=[];
    onClose();
  };
  const title=versions>0&&versions===counts.ready.length?"Upload retouched versions":versions?"Upload selected files":mode==="version"?"Upload retouched versions":publish && publishMode === "immediate" ? "Upload and publish" : "Upload photos";
  const problemSet=new Set(counts.problems);
  const sorted=[...counts.problems,...files.filter(f=>!problemSet.has(f)&&counts.conflicts.has(f.id)),...files.filter(f=>!problemSet.has(f)&&!counts.conflicts.has(f.id))];
  const detailOrder=transferPhase ? sortUploadDetails(files) : sorted;
  if(minimized) return <button id="resume-upload" className="fixed bottom-5 right-5 z-40 w-64 rounded-xl border bg-card p-4 text-left text-sm shadow-lg" onClick={()=>setMinimized(false)}>
    <span className="block truncate font-semibold">{projectName}</span>
    {busy?tr("Uploading"):tr("View upload results")} · {done}/{files.length-counts.duplicates.size-counts.skipped.size}
    <progress className="mt-2 block h-1 w-full" value={progress} max={100}/>
  </button>;
  return <dialog ref={dialog} onCancel={e=>{e.preventDefault();close()}} aria-label={tr("Upload photos")}
    className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-dvh w-[520px] max-w-full bg-card text-foreground shadow-2xl backdrop:bg-black/35">
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between gap-3 border-b px-6 py-5">
        <div className="min-w-0"><h2 className="text-xl font-semibold">{tr("Upload photos")}</h2><p className="mt-1 truncate text-sm text-muted-foreground">{projectName}</p></div>
        <button onClick={close} aria-label={tr(busy?"Minimize":"Close")} className="grid size-8 cursor-pointer place-items-center rounded-sm text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink"><X size={18} aria-hidden="true"/></button>
      </header>
      <div className="flex-1 space-y-5 overflow-y-auto p-5 sm:p-6">
        {delivery?<p className="rounded-md bg-gallery-paper-deep p-3 text-sm tabular-nums">{tr("Client selections")} · {delivery.client_name} · {delivery.items.length}</p>:<div className="flex rounded-md bg-gallery-paper-deep p-1 ring-1 ring-gallery-line/70">
          {(["new","version"] as const).map(m=><button key={m} disabled={busy} aria-pressed={mode===m} onClick={()=>{setMode(m);setShowNewFolder(false)}}
            className="flex-1 cursor-pointer rounded-sm px-2 py-2 text-[13px] font-medium text-gallery-stone transition-colors hover:text-gallery-ink aria-pressed:bg-gallery-surface aria-pressed:text-tech-blue aria-pressed:shadow-xs">{tr(m==="new"?"New photos":"Retouched versions")}</button>)}
        </div>}
        {mode==="new"?<section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="upload-album" className="text-sm font-semibold">{tr("Upload to")}</label>
            <button disabled={busy} className="flex items-center gap-1 text-sm font-medium text-primary" onClick={()=>setShowNewFolder(!showNewFolder)}><Plus size={16}/>{tr("New album")}</button>
          </div>
          {options.length>5 && <input className="w-full rounded-lg border px-3 py-2 text-sm" disabled={busy} placeholder={tr("Search albums")} value={search} onChange={e=>setSearch(e.target.value)}/>}
          <div className="flex items-center gap-2 rounded-lg border px-3 py-2"><Folder size={17} className="shrink-0 text-muted-foreground"/>
            <select id="upload-album" className="min-w-0 flex-1 bg-card text-sm" value={selectedFolderId} disabled={busy} onChange={e=>{setSelectedFolderId(e.target.value);setSearch("")}}>
              <option value="">{tr("No album")}</option>
              {options.filter(f=>f===destination||albumPath(f,options).toLowerCase().includes(search.trim().toLowerCase())).map(f=><option key={f.id} value={f.id}>{albumPath(f,options)}</option>)}
            </select>
          </div>
          {showNewFolder && projectType && <AlbumCreator type={projectType} projectId={projectId} folders={options} parentId={selectedFolderId}
            onCancel={()=>setShowNewFolder(false)} onCreated={album=>{setCreated(old=>[...old,album]);setSelectedFolderId(album.id);setShowNewFolder(false);setSearch("");onFolderCreated?.()}}/>}
        </section>:<p className="text-sm text-muted-foreground">{tr("Use the original photo ID or filename. Versions keep the original album and visibility.")}</p>}
        <input ref={inputRef} type="file" multiple accept="image/*,.xmp,.dng,.cr2,.cr3,.nef,.arw,.raw" className="hidden" onChange={handleFileInput}/>
        <input ref={folderInput} type="file" multiple {...{webkitdirectory:""}} className="hidden" onChange={handleFileInput}/>
        {!stopping && <div onDragOver={e=>{e.preventDefault();setIsDragging(true)}} onDragLeave={()=>setIsDragging(false)} onDrop={handleDrop}
          className={`rounded-md border border-dashed px-3 text-center transition-colors ${files.length?"py-3.5":"py-9"} ${isDragging?"border-tech-blue bg-tech-blue-soft/65":"border-gallery-line bg-gallery-paper-deep/55"}`}>
          {!files.length && <><div className="mx-auto mb-3 grid size-11 place-items-center rounded-md bg-tech-blue-soft text-tech-blue"><Upload size={20} strokeWidth={1.6} aria-hidden="true"/></div><p className="mb-4 text-sm font-medium text-gallery-ink">{tr("Drag & drop photos here")}</p></>}
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="sm" onClick={async()=>mobilePicker?addFiles(await mobilePicker()):inputRef.current?.click()}>{tr(files.length?"Add photos":"Choose photos")}</Button>
            {!mobilePicker && <Button variant="outline" size="sm" onClick={()=>folderInput.current?.click()}>{tr("Choose folder")}</Button>}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">{tr("Local folders will not create albums.")}</p>
        </div>}
        {mode==="new" && <p className="text-xs text-muted-foreground">{tr("Include matching .xmp files to import ratings and labels.")} {Object.keys(sidecars).length>0 && <>XMP · {Object.keys(sidecars).length}</>}</p>}
        {ignored>0 && <p className="text-xs text-muted-foreground">{tr("Unsupported or empty files")} · {ignored}</p>}
        {files.length>0 && <section className="space-y-3">
          <div className="flex justify-between gap-2 text-sm"><strong>{files.length} {tr("photos")} · {formatFileSize(bytes)}</strong>
            <button disabled={busy||reading>0} className="text-muted-foreground" onClick={clear}>{tr("Clear")}</button>
          </div>
          {!transferPhase && <div className="grid grid-cols-4 gap-2">{sorted.slice(0,8).map(f=><LocalPreview key={f.id} file={f} remove={()=>handleRemove(f.id)}/>)}</div>}
          {!transferPhase && <div aria-live="polite" className="space-y-2 text-xs">
            <p className="font-medium">{tr("Checked")} {files.filter(f=>f.status!=="Analyzing").length} / {files.length}</p>
            <div className="flex flex-wrap gap-2">
              <span className="rounded-md bg-emerald-50 px-2 py-1 text-emerald-800">{tr("New photos")} {counts.ready.length-versions}</span>
              {!!versions&&<span className="rounded-md bg-sky-50 px-2 py-1 text-sky-800">{tr("New versions")} {versions}</span>}
              <span className="rounded-md bg-muted px-2 py-1">{tr("Duplicates skipped")} {counts.duplicates.size}</span>
              {!!counts.skipped.size&&<span className="rounded-md bg-muted px-2 py-1">{tr("Manually skipped")} {counts.skipped.size}</span>}
              {!!counts.problems.length&&<span className="rounded-md bg-amber-50 px-2 py-1 text-amber-900">{tr("Review needed")} {counts.problems.length}</span>}
            </div>
          </div>}
          {transferPhase && newAnalyzing>0 && <p className="text-xs text-muted-foreground">{tr("Checking added photos")} · {newAnalyzing}</p>}
          {transferPhase && <div className="grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4">
            <span className="rounded-md bg-sky-50 px-2 py-1 text-sky-800">{tr("Uploading")} {batchUploading}</span>
            <span className="rounded-md bg-muted px-2 py-1">{tr("Waiting to upload")} {batchWaiting}</span>
            <span className="rounded-md bg-emerald-50 px-2 py-1 text-emerald-800">{tr("Transferred")} {batchDone}</span>
            <span className="rounded-md bg-muted px-2 py-1">{tr("Failed")} {batchFailed}{batchSkipped>0 && <> · {tr("Skipped")} {batchSkipped}</>}</span>
          </div>}
          {!busy&&!analyzing&&counts.conflicts.size>0&&<div className="space-y-2 rounded-lg border p-3 text-xs">
            <strong>{tr("Same name, different content")} · {counts.conflicts.size}</strong>
            <p className="text-muted-foreground">{tr("Versions keep their album and visibility. Only unique matches can be updated.")}</p>
            {counts.conflicts.size>1&&<div className="flex flex-wrap gap-2">
              {(["separate","version","skip"] as const).filter(d=>!delivery||d!=="separate").map(d=><button type="button" className="rounded-md border px-2 py-1.5 hover:bg-muted disabled:opacity-40" key={d}
                disabled={d==="version"&&!files.some(f=>counts.conflicts.has(f.id)&&f.matchedPhotoId)}
                onClick={()=>decide(d)}>{tr(d==="separate"?"Keep all separately":d==="version"?"Update unique matches":"Skip all conflicts")}</button>)}
            </div>}
          </div>}
          {transferPhase && <div className="space-y-1 text-xs">
            <progress className="h-1.5 w-full" max="100" value={progress}/>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 tabular-nums" role="status">
              <span className="whitespace-nowrap">{tr("Transferred")} {batchDone} / {batchRows.length} · {progress}%</span>
              {batchInfo && <>
                <span className="text-right whitespace-nowrap">ETA {!busy || etaSeconds === null ? "—" : `${Math.floor(etaSeconds / 60)}m ${String(etaSeconds % 60).padStart(2,"0")}s`}</span>
                <span className="whitespace-nowrap">{formatFileSize(batchTransferred)} / {formatFileSize(batchInfo.totalBytes)}</span>
                <span className="text-right whitespace-nowrap">{formatSpeed(busy?batchSpeed:0)}</span>
              </>}
            </div>
            {done>0 && <p>{tr("Previews are processed in the background.")}</p>}
          </div>}
          <details open={counts.problems.length>0||counts.conflicts.size>0||busy} className="text-xs">
            <summary className="cursor-pointer font-medium">{tr("File details")} ({files.length})</summary>
            <div className="max-h-60 divide-y overflow-auto">
            {detailOrder.slice(0,limit).map(f=><div key={f.id} className="flex flex-wrap items-center gap-2 py-2">
              {statusIcon(f.status)}
              <span className="min-w-0 flex-1 truncate" title={f.fileName}>{f.fileName}</span>
              <span>{tr(counts.duplicates.has(f.id)?"Duplicate":counts.skipped.has(f.id)?"Skipped":f.status)}</span>
              {!busy && <button aria-label={tr("Remove")} onClick={()=>handleRemove(f.id)}><X size={14}/></button>}
              {counts.conflicts.has(f.id) && <div className="w-full space-y-1">
                <p>{tr("Same name, different content")} · {f.matchedPhotoId||tr("No unique original")}</p>
                <select aria-label={f.fileName} disabled={busy||analyzing} className="w-full rounded border bg-card p-1.5" value={f.nameDecision || ""} onChange={e=>decide((e.target.value||undefined) as NameDecision|undefined,f.id)}>
                  <option value="">{tr("Choose how to handle this file")}</option>
                  <option value="skip">{tr("Skip this photo")}</option>
                  {!delivery&&<option value="separate">{tr("Keep as a separate photo")}</option>}
                  {f.matchedPhotoId && (!deliveryIds||deliveryIds.has(f.matchedPhotoId)) && <option value="version">{tr("Add as a new version")}</option>}
                </select>
              </div>}
              {deliveryIds && f.status==="Pending" && !excluded(f) && !deliveryIds.has(f.matchedPhotoId||"")&& <p className="w-full text-amber-700">{tr("No match in this selection")}</p>}
              {counts.problems.includes(f) && !delivery && !counts.conflicts.has(f.id) && f.status==="Pending" && <p className="w-full text-amber-700">{tr(f.classification==="invalid_retouch_reference"?"Original not found":f.reason==="exact checksum upload in progress"?"Matching upload is still in progress":f.classification==="unknown"?"Analysis failed":f.classification==="duplicate_original"&&!f.nameDecision?"Choose how to handle this file":mode==="new"?"Switch to retouched versions":"Switch to new photos")}</p>}
              {f.status==="Failed" && <p className="w-full break-words text-destructive">{f.reason}</p>}
              {!busy && (f.status==="Failed"||f.classification==="unknown") && <button className="text-primary" onClick={()=>{
                if(!f._raw)return;
                handleRemove(f.id);addFiles([f._raw]);
              }}>{tr("Retry")}</button>}
            </div>)}
            {limit<files.length && <button className="py-2 text-primary" onClick={()=>setLimit(n=>n+40)}>{tr("Show more")}</button>}
            </div>
          </details>
        </section>}
        {mode==="new" && <fieldset className="space-y-2" disabled={busy}>
          <legend className="mb-2 text-sm font-semibold text-gallery-ink">{tr("Publishing")}</legend>
          {[false,true].map(value=><label key={String(value)} className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${publish===value?"border-tech-blue bg-tech-blue-soft/55":"border-gallery-line bg-gallery-surface hover:bg-gallery-paper-deep/50"}`}>
            <input type="radio" name="publish" checked={publish===value} onChange={()=>setPublish(value)} className="mt-1 accent-tech-blue"/>
            <span className="text-sm font-medium text-gallery-ink">{tr(strategyLabels[value ? publishMode : "manual"])}<span className="mt-1 block text-xs font-normal text-gallery-stone">{tr(strategyHints[value ? publishMode : "manual"])}</span></span>
          </label>)}
          <details className="pt-2 text-sm"><summary className="cursor-pointer">{tr("More settings")}</summary>
            <label className="mt-3 flex items-center justify-between gap-2">{tr("Display version")}
              <select className="rounded-md border p-2" value={displayPreset} onChange={e=>setDisplayPreset(e.target.value as typeof displayPreset)}>
                <option value="original">{tr("Original")}</option><option value="6000">{tr("Max edge 6000px")}</option><option value="4000">{tr("Max edge 4000px")}</option><option value="1600">{tr("Max edge 1600px")}</option>
              </select>
            </label>
          </details>
        </fieldset>}
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t p-4">
        {busy?<><Button variant="ghost" onClick={()=>{stop.current=true;setStopping(true)}} disabled={stopping}>{tr("Stop after current uploads")}</Button><Button onClick={close}>{tr("Minimize")}</Button></>:<>
          <Button variant="ghost" onClick={close}>{tr(done?"View photos":"Cancel")}</Button>
          <Button onClick={run} disabled={analyzing||counts.unresolved>0||showNewFolder||!counts.ready.length||!!(selectedFolderId&&!destination)}>
            {analyzing?tr("Analyzing"):counts.unresolved?tr("Resolve conflicts first"):tr(title)}{!analyzing && !counts.unresolved && counts.ready.length>0?" · "+counts.ready.length:""}
          </Button>
        </>}
      </footer>
    </div>
  </dialog>
};

function LocalPreview({file,remove}:{file:UploadFile;remove?:()=>void}){
  const tr=useTranslator();
  const ref=useRef<HTMLImageElement>(null);
  useEffect(()=>{
    const img=ref.current;
    if(!file._raw||!img) return;
    const url=URL.createObjectURL(file._raw);
    img.hidden=false;
    img.src=url;
    return ()=>URL.revokeObjectURL(url);
  },[file._raw]);
  return <div className="relative grid aspect-square place-items-center overflow-hidden rounded-lg bg-muted" title={file.fileName}>
    {statusIcon(file.status)}
    {file._raw && <img ref={ref} alt="" className="absolute inset-0 size-full object-cover" onError={e=>{e.currentTarget.hidden=true}}/>}
    {remove && <button className="absolute right-1 top-1 rounded-full bg-black/60 p-1 text-white" aria-label={tr("Remove")+" "+file.fileName} onClick={remove}><X size={12}/></button>}
  </div>
}
export default function UploadPanel({open,...props}:UploadPanelProps){
  return open?<UploadPanelContent {...props}/>:null;
}
