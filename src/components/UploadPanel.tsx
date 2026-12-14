"use client";

import { useRef, useState, useCallback, useEffect, useMemo } from "react";
import { Upload, X, CheckCircle2, AlertCircle, Loader2, Clock, Folder, Plus } from "lucide-react";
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
  sessionId?: string;
  _raw?: File;
}

interface FolderItem {
  id: string;
  name: string;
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
  open: boolean;
  onClose: () => void;
  projectId?: string;
  initialFolderId?: string;
  folders?: FolderItem[];
  onUploadDone?: (completedCount: number) => void;
  onFolderCreated?: () => void;
}

const sha256Hex = async (file: File) => {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2, "0")).join("");
};

const formatSpeed = (bytesPerSecond: number): string => {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "—";
  if (bytesPerSecond < 1024) return `${bytesPerSecond.toFixed(0)} B/s`;
  if (bytesPerSecond < 1024 * 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`;
};

const formatDuration = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return "<1s";
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes <= 0) return `${seconds}s`;
  if (minutes < 60) return `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours}h ${remMinutes}m`;
};

const putFileToSignedUrl = (url: string, file: File, contentType: string, onProgress: (progress: number, loadedBytes: number, totalBytes: number) => void) =>
  new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.setRequestHeader("Content-Type", contentType || "application/octet-stream");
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

const UploadPanelContent = ({
  onClose,
  projectId,
  initialFolderId,
  folders = [],
  onUploadDone,
  onFolderCreated,
}: Omit<UploadPanelProps, "open">) => {
  const [files, setFiles] = useState<UploadFile[]>([]);
  const [displayPreset, setDisplayPreset] = useState<"original" | "6000" | "4000">("4000");
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFolderId, setSelectedFolderId] = useState<string>(initialFolderId ?? "");
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [mixedBatchActionOpen, setMixedBatchActionOpen] = useState(false);
  const analyzeQueueRef = useRef<UploadFile[]>([]);
  const activeAnalyzeCountRef = useRef(0);
  const runAnalyzeQueueRef = useRef<() => void>(() => undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadProgressRef = useRef<Record<string, { lastLoaded: number; lastAt: number }>>({});
  const queueSpeedSamplesRef = useRef<Array<{ at: number; uploadedBytes: number }>>([]);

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
      const nextFile = analyzeQueueRef.current.shift();
      if (!nextFile?._raw) continue;

      activeAnalyzeCountRef.current += 1;
      setFiles((prev) => prev.map((file) => file.id === nextFile.id ? { ...file, status: "Analyzing", reason: "Computing checksum and checking duplicates…" } : file));

      sha256Hex(nextFile._raw)
        .then(async (checksumSha256) => {
          const res = await fetch("/api/upload/analyze", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              projectId,
              fileName: nextFile._raw?.name,
              checksumSha256,
            }),
          });

          const body = await res.json().catch(() => null);
          if (res.ok && body?.success && body?.data) {
            applyAnalysisResult(nextFile.id, {
              ...body.data,
              checksumSha256,
            });
            return;
          }

          applyAnalysisResult(nextFile.id, {
            classification: "unknown",
            checksumSha256,
            reason: body?.error || body?.message || "Analyze failed",
          });
        })
        .catch(() => {
          applyAnalysisResult(nextFile.id, {
            classification: "unknown",
            reason: "Analyze failed",
          });
        })
        .finally(() => {
          activeAnalyzeCountRef.current = Math.max(0, activeAnalyzeCountRef.current - 1);
          runAnalyzeQueueRef.current();
        });
    }
  }, [applyAnalysisResult, projectId]);

  useEffect(() => {
    runAnalyzeQueueRef.current = runAnalyzeQueue;
  }, [runAnalyzeQueue]);

  const addFiles = useCallback((rawFiles: FileList | File[]) => {
    const pendingFiles: UploadFile[] = Array.from(rawFiles).map((f) => ({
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
  }, [projectId, runAnalyzeQueue]);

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
    setFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const setStatus = (id: string, status: UploadFile["status"], progress = 0, reason?: string, patch?: Partial<UploadFile>) => {
    setFiles((prev) =>
      prev.map((f) => (f.id === id ? { ...f, status, progress, reason: reason ?? f.reason, ...patch } : f)),
    );
  };

  const setUploadDecision = (id: string, uploadDecision: UploadFile["uploadDecision"]) => {
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, uploadDecision } : f)));
  };

  const handleNewFolder = async () => {
    const name = newFolderName.trim();
    if (!name || !projectId) {
      setShowNewFolder(false);
      setNewFolderName("");
      return;
    }

    try {
      const res = await fetch(`/api/projects/${projectId}/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const body = await res.json();
      if (body.success && body.data) {
        setSelectedFolderId(body.data.id);
        onFolderCreated?.();
      }
    } catch {
      // ignore
    }
    setNewFolderName("");
    setShowNewFolder(false);
  };

  const uploadOne = async (file: UploadFile): Promise<boolean> => {
    if (!file._raw || !projectId) return false;
    if (!file.checksumSha256) {
      setStatus(file.id, "Failed", 0, "Missing checksum analysis");
      return false;
    }

    setStatus(file.id, "Analyzing", 0, "Requesting direct upload session…");

    try {
      const initRes = await fetch("/api/upload/direct/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          folderId: selectedFolderId || null,
          fileName: file._raw.name,
          mimeType: file._raw.type || "application/octet-stream",
          fileSizeBytes: file._raw.size,
          checksumSha256: file.checksumSha256,
          displayPreset,
          uploadDecision: file.uploadDecision ?? null,
          analysis: {
            fileName: file.fileName,
            classification: file.classification,
            matchedPhotoId: file.matchedPhotoId,
            matchedVersionNo: file.matchedVersionNo,
            nextVersionNo: file.nextVersionNo,
            checksumSha256: file.checksumSha256,
            normalizedBaseName: file.normalizedBaseName,
            reason: file.reason,
          },
        }),
      });

      const initBody = await initRes.json().catch(() => null);
      if (!initRes.ok || !initBody?.success || !initBody?.data) {
        setStatus(file.id, "Failed", 0, initBody?.error || `Init failed (${initRes.status})`);
        return false;
      }

      const sessionId = String(initBody.data.sessionId);
      setFiles((prev) => prev.map((f) => f.id === file.id ? { ...f, sessionId } : f));

      const uploadStartedAt = Date.now();
      uploadProgressRef.current[file.id] = { lastLoaded: 0, lastAt: uploadStartedAt };
      queueSpeedSamplesRef.current.push({ at: uploadStartedAt, uploadedBytes: uploadedQueueBytes });
      setStatus(file.id, "Uploading", 0, "Uploading original to R2…", { uploadStartedAt, uploadedBytes: 0, uploadSpeedBps: 0 });
      await putFileToSignedUrl(
        String(initBody.data.uploadUrl),
        file._raw,
        file._raw.type || "application/octet-stream",
        (progress, loadedBytes) => {
          const now = Date.now();
          const prev = uploadProgressRef.current[file.id] || { lastLoaded: 0, lastAt: now };
          const deltaBytes = Math.max(0, loadedBytes - prev.lastLoaded);
          const deltaMs = Math.max(1, now - prev.lastAt);
          const instantBps = (deltaBytes / deltaMs) * 1000;
          uploadProgressRef.current[file.id] = { lastLoaded: loadedBytes, lastAt: now };
          const otherUploadedBytes = files
            .filter((candidate) => candidate.id !== file.id)
            .reduce((sum, candidate) => {
              if (candidate.status === "Completed" || candidate.status === "Uploaded" || candidate.status === "Processing") return sum + (candidate.sizeBytes || 0);
              if (candidate.status === "Uploading") return sum + Math.min(candidate.uploadedBytes || 0, candidate.sizeBytes || 0);
              return sum;
            }, 0);
          queueSpeedSamplesRef.current.push({ at: now, uploadedBytes: otherUploadedBytes + loadedBytes });
          setStatus(file.id, "Uploading", progress, "Uploading original to R2…", {
            uploadedBytes: loadedBytes,
            uploadSpeedBps: instantBps,
            uploadStartedAt,
          });
        },
      );

      setStatus(file.id, "Uploading", 100, "Original reached R2. Finalizing upload session…", {
        uploadedBytes: file._raw.size,
        uploadSpeedBps: 0,
      });
      queueSpeedSamplesRef.current.push({ at: Date.now(), uploadedBytes: uploadedQueueBytes - (file.uploadedBytes || 0) + file._raw.size });
      const completeRes = await fetch("/api/upload/direct/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });

      const completeBody = await completeRes.json().catch(() => null);
      if (!completeRes.ok || !completeBody?.success) {
        throw new Error(completeBody?.error || `Complete failed (${completeRes.status})`);
      }

      setFiles((prev) => prev.map((f) => f.id === file.id ? {
        ...f,
        status: "Completed",
        progress: 100,
        reason: "Upload completed. Previews will finish in the background — you can close this dialog.",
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

  const handleUploadSubset = async (subset: UploadFile[]) => {
    if (!subset.length || !projectId) return;

    let completed = 0;
    for (const file of subset) {
      if (file.classification === "duplicate_original" || file.analysisType === "duplicate") {
        if (file.uploadDecision === "skip") {
          setStatus(file.id, "Skipped", 0, "Skipped by user");
          continue;
        }
        if (file.classification === "duplicate_original" && file.uploadDecision !== "overwrite") {
          continue;
        }
      }
      const ok = await uploadOne(file);
      if (ok) completed += 1;
    }
    if (completed) onUploadDone?.(completed);
  };

  const handleUpload = async () => {
    const pending = files.filter((f) => f.status === "Pending");
    if (!pending.length || !projectId) return;

    const actionable = pending.filter((f) => !(f.classification === "duplicate_original" && fileNeedsDecision(f)));
    const hasRetouch = actionable.some((f) => f.classification === "retouch_upload");
    const hasNormal = actionable.some((f) => f.classification === "new_original" || f.classification === "unknown");

    if (hasRetouch && hasNormal) {
      setMixedBatchActionOpen(true);
      return;
    }

    await handleUploadSubset(actionable);
  };

  const fileNeedsDecision = (file: UploadFile) => file.classification === "duplicate_original" && !file.uploadDecision;

  const totalQueueBytes = useMemo(() => files.reduce((sum, file) => sum + (file.sizeBytes || 0), 0), [files]);
  const uploadedQueueBytes = useMemo(() => files.reduce((sum, file) => {
    if (file.status === "Completed" || file.status === "Processing" || file.status === "Uploaded") return sum + (file.sizeBytes || 0);
    if (file.status === "Uploading") return sum + Math.min(file.uploadedBytes || 0, file.sizeBytes || 0);
    return sum;
  }, 0), [files]);
  const overallQueueProgress = totalQueueBytes > 0 ? Math.min(100, Math.round((uploadedQueueBytes / totalQueueBytes) * 100)) : 0;
  const remainingQueueBytes = Math.max(0, totalQueueBytes - uploadedQueueBytes);

  const averagedQueueSpeedBps = useMemo(() => {
    const now = Date.now();
    const samples = queueSpeedSamplesRef.current
      .filter((sample) => now - sample.at <= 15000)
      .sort((a, b) => a.at - b.at);
    queueSpeedSamplesRef.current = samples;
    if (samples.length < 2) return 0;
    const first = samples[0];
    const last = samples[samples.length - 1];
    const deltaBytes = Math.max(0, last.uploadedBytes - first.uploadedBytes);
    const deltaMs = Math.max(1, last.at - first.at);
    return (deltaBytes / deltaMs) * 1000;
  }, [uploadedQueueBytes]);

  const estimatedQueueMs = averagedQueueSpeedBps > 0 ? (remainingQueueBytes / averagedQueueSpeedBps) * 1000 : NaN;

  const pendingCount = files.filter((f) => f.status === "Pending").length;
  const analyzingCount = files.filter((f) => f.status === "Analyzing").length;
  const uploadedCount = files.filter((f) => f.status === "Uploaded").length;
  const processingCount = files.filter((f) => f.status === "Processing").length;
  const uploadingCount = files.filter((f) => f.status === "Uploading").length;
  const allDone = pendingCount === 0 && analyzingCount === 0 && uploadingCount === 0 && files.length > 0;
  const pendingFiles = files.filter((f) => f.status === "Pending");
  const actionablePendingFiles = pendingFiles.filter((f) => f.classification !== "duplicate_original");
  const pendingRetouchCount = actionablePendingFiles.filter((f) => f.classification === "retouch_upload").length;
  const pendingNormalCount = actionablePendingFiles.filter((f) => f.classification === "new_original" || f.classification === "unknown").length;
  const pendingDuplicateCount = pendingFiles.filter((f) => f.classification === "duplicate_original").length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-[calc(100vh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl">
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <h2 className="text-base font-semibold text-foreground">Upload Photos</h2>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground transition-colors">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto p-6">
          <input
            ref={inputRef}
            type="file"
            multiple
            accept="image/*"
            className="hidden"
            onChange={handleFileInput}
          />

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 flex-1">
              <Folder className="h-4 w-4 text-muted-foreground" />
              <select
                value={selectedFolderId}
                onChange={(e) => setSelectedFolderId(e.target.value)}
                className="flex-1 h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
              >
                <option value="">No folder</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </div>
            {showNewFolder ? (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Folder name"
                  className="h-9 w-32 rounded-md border border-input bg-background px-3 py-1 text-sm"
                  onKeyDown={(e) => { if (e.key === "Enter") handleNewFolder(); if (e.key === "Escape") { setShowNewFolder(false); setNewFolderName(""); } }}
                  autoFocus
                />
                <Button size="sm" type="button" onClick={handleNewFolder}>Add</Button>
                <Button size="sm" variant="ghost" type="button" onClick={() => { setShowNewFolder(false); setNewFolderName(""); }}>Cancel</Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" type="button" onClick={() => setShowNewFolder(true)}>
                <Plus className="h-4 w-4 mr-1" />
                New Folder
              </Button>
            )}
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Display version
            </label>
            <select
              value={displayPreset}
              onChange={(e) => setDisplayPreset(e.target.value as "original" | "6000" | "4000")}
              className="h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
            >
              <option value="original">Original</option>
              <option value="6000">Max edge 6000px</option>
              <option value="4000">Max edge 4000px</option>
            </select>
            <p className="text-xs text-muted-foreground">
              Original files go straight to R2. After transfer finishes, background processing continues on the server and you can close this dialog.
            </p>
          </div>

          <div
            role="button"
            tabIndex={0}
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onClick={() => inputRef.current?.click()}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") inputRef.current?.click(); }}
            className={`flex flex-col items-center justify-center rounded-lg border-2 border-dashed bg-surface py-10 transition-colors cursor-pointer ${
              isDragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/40"
            }`}
          >
            <Upload className="mb-3 h-8 w-8 text-muted-foreground" />
            <p className="text-sm font-medium text-foreground">Drag & drop photos here</p>
            <p className="mt-1 text-xs text-muted-foreground">or click to browse files · JPG, PNG, RAW up to 50 MB</p>
            <Button variant="outline" size="sm" className="mt-4" type="button">
              Select Files
            </Button>
          </div>

          {files.length > 0 && (
            <div className="space-y-2">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  Files ({files.length})
                  {allDone && <span className="ml-1.5 text-green-600 normal-case font-normal tracking-normal">— Upload transfer done</span>}
                </p>
                {pendingCount > 0 && (
                  <Button size="sm" variant="outline" type="button" onClick={handleUpload}>
                    Upload All ({pendingCount})
                  </Button>
                )}
                {analyzingCount > 0 && (
                  <span className="text-xs text-muted-foreground">Analyzing {analyzingCount}…</span>
                )}
                {uploadedCount > 0 && (
                  <span className="text-xs text-muted-foreground">{uploadedCount} queued for background processing</span>
                )}
                {processingCount > 0 && (
                  <span className="text-xs text-muted-foreground">Processing {processingCount}…</span>
                )}
                {pendingDuplicateCount > 0 && (
                  <span className="text-xs text-amber-700">{pendingDuplicateCount} duplicate file(s) need decision</span>
                )}
                </div>
                {!allDone && (
                  <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="text-muted-foreground">Queue progress</span>
                      <span className="font-medium text-foreground">{overallQueueProgress}%</span>
                    </div>
                    <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${overallQueueProgress}%` }} />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                      <span>{formatFileSize(uploadedQueueBytes)} / {formatFileSize(totalQueueBytes)}</span>
                      <span>Average speed: {formatSpeed(averagedQueueSpeedBps)}</span>
                      <span>ETA: {Number.isFinite(estimatedQueueMs) ? formatDuration(estimatedQueueMs) : "—"}</span>
                    </div>
                  </div>
                )}
              </div>
              <ul className="max-h-80 space-y-2 overflow-y-auto pr-1">
                {files.map((file) => (
                  <li key={file.id} className="flex items-center gap-3 rounded-lg bg-surface px-3 py-2.5">
                    {statusIcon(file.status)}
                    <div className="flex-1 min-w-0">
                      <p className="truncate text-sm text-foreground">{file.fileName}</p>
                      <p className="text-xs text-muted-foreground">{file.size}</p>
                      <p className="text-xs text-muted-foreground">
                        {file.classification === "new_original" && `New original${file.normalizedBaseName ? ` · ${file.normalizedBaseName}` : ""}`}
                        {file.classification === "retouch_upload" && `Retouch upload${file.matchedPhotoId ? ` · ${file.matchedPhotoId}` : ""}${file.nextVersionNo ? ` · v${file.nextVersionNo}` : ""}`}
                        {file.classification === "duplicate_original" && `Duplicate original${file.matchedPhotoId ? ` · ${file.matchedPhotoId}` : ""}`}
                        {file.classification === "invalid_retouch_reference" && `Invalid retouch reference${file.reason ? ` · ${file.reason}` : ""}`}
                        {file.classification === "unknown" && `Unknown${file.reason ? ` · ${file.reason}` : ""}`}
                        {!file.classification && (file.status === "Analyzing" ? "Analyzing…" : "Waiting for analyze…")}
                      </p>
                      {file.reason && ["Uploading", "Uploaded", "Processing", "Failed", "Skipped"].includes(file.status) && (
                        <p className="text-[11px] text-muted-foreground">{file.reason}</p>
                      )}
                      {(file.status === "Uploading" || (file.status === "Processing" && (file.uploadedBytes || 0) > 0)) && (
                        <p className="text-[11px] text-muted-foreground">
                          {formatFileSize(file.uploadedBytes || 0)} / {formatFileSize(file.sizeBytes || 0)}
                          {file.status === "Uploading" ? ` · ${formatSpeed(file.uploadSpeedBps || 0)}` : ""}
                        </p>
                      )}
                    </div>
                    {(file.status === "Uploading" || file.status === "Processing") && (
                      <div className="w-24">
                        <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                          <div
                            className="h-full rounded-full bg-primary transition-all"
                            style={{ width: `${file.progress}%` }}
                          />
                        </div>
                      </div>
                    )}
                    <span className="text-xs text-muted-foreground whitespace-nowrap">{file.status}</span>
                    {file.classification === "duplicate_original" && file.status === "Pending" && (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant={file.uploadDecision === "skip" ? "secondary" : "outline"} type="button" onClick={() => setUploadDecision(file.id, "skip")}>
                          Skip
                        </Button>
                        <Button size="sm" variant={file.uploadDecision === "overwrite" ? "secondary" : "outline"} type="button" onClick={() => setUploadDecision(file.id, "overwrite")}>
                          Overwrite
                        </Button>
                      </div>
                    )}
                    {(file.status === "Pending" || file.status === "Analyzing") && (
                      <button
                        type="button"
                        onClick={() => handleRemove(file.id)}
                        className="text-muted-foreground hover:text-destructive transition-colors"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                    {file.status === "Failed" && (
                      <button
                        type="button"
                        onClick={() => {
                          setFiles((prev) =>
                            prev.map((f) =>
                              f.id === file.id ? { ...f, status: "Pending", progress: 0 } : f,
                            ),
                          );
                        }}
                        className="text-xs text-primary hover:underline"
                      >
                        Retry
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {mixedBatchActionOpen && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-medium">Mixed batch detected</p>
              <p className="mt-1">This batch contains {pendingNormalCount} standard photos and {pendingRetouchCount} retouched versions. These two types follow different processing rules.</p>
              {pendingDuplicateCount > 0 && (
                <p className="mt-1 text-xs">There are also {pendingDuplicateCount} duplicate photos in this batch. They will not be uploaded.</p>
              )}
              <ul className="mt-2 list-disc pl-5 text-xs">
                <li>Standard photos generate a compressed display image</li>
                <li>Retouched versions use the original file directly as the display image</li>
              </ul>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" type="button" onClick={async () => {
                  setMixedBatchActionOpen(false);
                  await handleUploadSubset(actionablePendingFiles.filter((f) => f.classification === "new_original" || f.classification === "unknown"));
                }}>
                  Upload Standard Photos Only
                </Button>
                <Button size="sm" variant="outline" type="button" onClick={async () => {
                  setMixedBatchActionOpen(false);
                  await handleUploadSubset(actionablePendingFiles.filter((f) => f.classification === "retouch_upload"));
                }}>
                  Upload Retouched Versions Only
                </Button>
                <Button size="sm" variant="ghost" type="button" onClick={() => setMixedBatchActionOpen(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const UploadPanel = ({ open, ...props }: UploadPanelProps) => {
  if (!open) return null;
  return <UploadPanelContent {...props} />;
};

export default UploadPanel;
