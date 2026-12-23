import {markFields,markMeta,type BridgeMark} from "./bridge"
import path from 'node:path'
import crypto from 'node:crypto'
import { supabase } from '@/lib/supabase/server'
import {
  extractPhotoIdFromFileName,
  extractVersionNoFromFileName,
  normalizeBaseName,
  type UploadAnalysisResult,
} from '@/lib/uploadAnalysis'
import type { UploadSource } from '@/lib/folderSettings'
import { generateUniquePrintCode } from '@/lib/printCode'
// Rendering and publication belong exclusively to the socket-only media
// process (uploadDirectWorker.ts), never to a Next request or timer.
export type DirectUploadStatus = 'initiated' | 'uploaded' | 'processing' | 'completed' | 'failed'

export type UploadSessionRow = {
  id: string
  project_id: string
  folder_id: string | null
  target_photo_id: string | null
  file_name: string
  mime_type: string | null
  file_size_bytes: number
  checksum_sha256: string
  display_preset: 'original' | '6000' | '4000' | '1600'
  upload_category: string | null
  upload_decision: 'skip' | 'overwrite' | null
  upload_source: UploadSource
  customer_public_consent: boolean | null
  classification: UploadAnalysisResult['classification']
  matched_photo_id: string | null
  matched_version_no: number | null
  next_version_no: number | null
  normalized_base_name: string | null
  reason: string | null
  source_bucket_name: string | null
  source_object_key: string | null
  source_public_url: string | null
  status: DirectUploadStatus
  processing_error: string | null
  result_photo_id: string | null
  result_original_file_id: string | null
  result_thumb_file_id: string | null
  result_display_file_id: string | null
  result_client_preview_file_id: string | null
  warnings: string[] | null
}

type PendingUploadStatus = 'uploading' | 'uploaded' | 'processing' | 'failed'

function buildPendingUploadMetadata(params: {
  sessionId: string
  fileName: string
  status: PendingUploadStatus
  message: string
  createdAt?: string
}) {
  return {
    pending_upload: {
      session_id: params.sessionId,
      file_name: params.fileName,
      status: params.status,
      message: params.message,
      created_at: params.createdAt || new Date().toISOString(),
    },
  }
}

function buildGlobalPhotoId() {
  return `GP-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`
}

export async function createPlaceholderPhoto(params: {
  projectId: string
  folderId?: string | null
  fileName: string
  sessionId: string
  uploadSource?: UploadSource
  customerPublicConsent?: boolean | null
  bridge?: BridgeMark
  isPublished?: boolean
}) {
  const photoId = buildGlobalPhotoId()
  const now = new Date().toISOString()
  const printCode = await generateUniquePrintCode()
  const { error } = await supabase.from('photos').insert([{
    global_photo_id: photoId,
    project_id: params.projectId,
    folder_id: params.folderId || null,
    ...markFields(params.bridge??{}),
    status: 1,
    is_published: params.isPublished === true,
    upload_source: params.uploadSource || 'admin',
    customer_public_consent: params.customerPublicConsent ?? null,
    print_code: printCode,
    print_count: 0,
    metadata: {...markMeta(params.bridge??{}),gallery_uploaded_at: now,...buildPendingUploadMetadata({
      sessionId: params.sessionId,
      fileName: params.fileName,
      status: 'uploading',
      message: 'Upload in progress…',
      createdAt: now,
    })},
    updated_at: now,
  }])

  if (error) throw error
  return photoId
}

export function sanitizeFileName(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]+/g, '_')
}

export function appendVersionSuffix(fileName: string, versionNo: number) {
  const ext = path.extname(fileName)
  const base = fileName.slice(0, fileName.length - ext.length) || fileName
  return `${sanitizeFileName(base)}_v${versionNo}${ext}`
}

export function detectUploadKindByName(fileName: string): 'raw' | 'image' {
  const lower = fileName.toLowerCase()
  if (/\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef|srw)$/.test(lower)) return 'raw'
  if (/\.(jpg|jpeg|png|webp)$/.test(lower)) return 'image'
  return 'image'
}

export function buildR2PublicUrl(key: string) {
  const base = (process.env.R2_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL || '').replace(/\/+$/, '')
  return `${base}/${key}`
}

export function buildUploadTempKey(params: { projectId: string; sessionId: string; fileName: string }) {
  return `uploads/${params.projectId}/${params.sessionId}/${sanitizeFileName(params.fileName)}`
}

type DuplicateMatch = {
  photo_id: string | null
  version_no: number | null
  activeStatus?: 'initiated' | 'uploaded' | 'processing'
}

const activeStatuses = ['initiated', 'uploaded', 'processing']

/** Active claims are read first, followed by canonical file rows. Publication
 * commits the canonical rows atomically with removing the active claim. Thus
 * a concurrent publication cannot vanish between these two reads. No image
 * bytes, unbounded scans, or completed/failed session-history lookup. */
async function activeChecksumMatches(projectId: string | null, checksums: string[]) {
  const { data, error } = await supabase.from('upload_sessions')
    .select('checksum_sha256, target_photo_id, matched_version_no, status')
    .eq('project_id', projectId).in('checksum_sha256', checksums)
    .in('status', activeStatuses).limit(1001)
  if (error) throw error
  const matches = new Map<string, DuplicateMatch>()
  for (const row of data ?? []) if (row.checksum_sha256)
    matches.set(row.checksum_sha256, {
      photo_id: row.target_photo_id ?? null,
      version_no: row.matched_version_no ?? null,
      activeStatus: row.status,
    })
  return matches
}

/** A bounded bulk prefetch; null means cardinality exceeded and callers must fall back. */
export async function prefetchUploadChecksums(projectId: string, checksums: string[]): Promise<Map<string, DuplicateMatch> | null> {
  const unique = [...new Set(checksums)]
  const matches = await activeChecksumMatches(projectId, unique)
  const { data, error, count } = await supabase.from('photo_files')
    .select('checksum_sha256, photo_id, version_no, photos!photo_id!inner(project_id)', {count:'exact'})
    .is('processing_meta->>bin_id',null).eq('photos.project_id',projectId)
    .in('checksum_sha256',unique).limit(1001)
  if(error) throw error
  // Respect a PostgREST max-rows cap as well as our own limit.
  if((data?.length ?? 0)>=1001 || (typeof count==='number' && count>(data?.length ?? 0))) return null
  for(const row of data ?? []) if(row.checksum_sha256 && (!matches.has(row.checksum_sha256) || matches.get(row.checksum_sha256)?.activeStatus))
    matches.set(row.checksum_sha256,{photo_id:row.photo_id,version_no:row.version_no})
  return matches
}

export async function analyzeUploadMetadata(params: {
  projectId?: string | null
  fileName: string
  checksumSha256: string
  prefetchedDuplicate?: DuplicateMatch | null
}): Promise<UploadAnalysisResult> {
  const embeddedPhotoId = extractPhotoIdFromFileName(params.fileName)
  const embeddedVersionNo = extractVersionNoFromFileName(params.fileName)
  const normalizedBaseName = normalizeBaseName(params.fileName)

  let matchedPhotoId: string | null = null
  let matchedVersionNo: number | null = embeddedVersionNo
  let nextVersionNo: number | null = null
  let classification: UploadAnalysisResult['classification'] = 'unknown'
  let reason = 'no matching rule'
  let targetProjectId = params.projectId?.trim() || null

  let duplicateFileRows: DuplicateMatch[]
  if(params.prefetchedDuplicate !== undefined) duplicateFileRows = params.prefetchedDuplicate ? [params.prefetchedDuplicate] : []
  else {
    const active = await activeChecksumMatches(targetProjectId, [params.checksumSha256])
    const { data, error } = await supabase.from('photo_files')
      .select('photo_id, version_no, photos!photo_id!inner(project_id)')
      .is('processing_meta->>bin_id',null).eq('photos.project_id',targetProjectId)
      .eq('checksum_sha256',params.checksumSha256).limit(1)
    if(error) throw error
    const pending = active.get(params.checksumSha256)
    duplicateFileRows = data?.length ? data : pending ? [pending] : []
  }

  let duplicateState: UploadAnalysisResult['duplicateState']
  if (duplicateFileRows && duplicateFileRows.length > 0) {
    const match = duplicateFileRows[0]
    matchedPhotoId = match.photo_id ?? null
    matchedVersionNo = Number(match.version_no) || null
    // An initiated claim has not acknowledged the original in R2; the other
    // upload may fail. Never silently skip on this evidence alone.
    if (match.activeStatus === 'initiated') {
      classification = 'unknown'
      reason = 'exact checksum upload in progress'
      duplicateState = 'in_progress'
      matchedPhotoId = null
      matchedVersionNo = null
    } else {
      classification = 'duplicate_original'
      reason = 'exact checksum duplicate'
      duplicateState = match.activeStatus ? 'queued' : 'stored'
    }
  } else if (embeddedPhotoId) {
    const { data: matchedPhoto, error: matchedPhotoError } = await supabase
      .from('photos')
      .select('global_photo_id, project_id')
      .eq('global_photo_id', embeddedPhotoId)
      .maybeSingle()

    if (matchedPhotoError) throw matchedPhotoError

    if (matchedPhoto && (!targetProjectId || matchedPhoto.project_id === targetProjectId)) {
      matchedPhotoId = String(matchedPhoto.global_photo_id)
      targetProjectId = String(matchedPhoto.project_id ?? targetProjectId ?? '')
    }

    if (matchedPhotoId) {
      const { data: existingVersions, error: existingVersionsError } = await supabase
        .from('photo_files')
        .select('version_no')
        .eq('photo_id', matchedPhotoId)

      if (existingVersionsError) throw existingVersionsError

      const maxVersion = Math.max(0, ...((existingVersions ?? []).map((row) => Number(row.version_no) || 0)))
      nextVersionNo = maxVersion + 1
      classification = 'retouch_upload'
      reason = 'matched system photoId prefix'
    } else {
      classification = 'invalid_retouch_reference'
      reason = 'system photoId prefix found but target photo not found'
    }
  } else {
    const candidateOriginalNames = Array.from(new Set([
      params.fileName,
      `${normalizedBaseName}${params.fileName.match(/\.[^.]+$/)?.[0] ?? ''}`,
    ]))
    const { data: duplicateNameRows, error: nameError } = await supabase
      .from('photo_files')
      .select('photo_id, version_no, photos!photo_id!inner(project_id)')
      .is("processing_meta->>bin_id",null)
      .eq('photos.project_id', targetProjectId)
      .in('original_file_name', candidateOriginalNames)
      .in('branch_type', ['original','raw'])
      .limit(100)
    if (nameError) throw nameError

    if (duplicateNameRows && duplicateNameRows.length > 0) {
      matchedPhotoId = String(duplicateNameRows[0].photo_id)
      matchedVersionNo = Number(duplicateNameRows[0].version_no) || null
      classification = 'duplicate_original'
      reason = 'matched existing original filename'
      if (duplicateNameRows.length===100 || new Set(duplicateNameRows.map(row=>row.photo_id)).size>1) matchedPhotoId=null
    } else {
      classification = 'new_original'
      reason = 'no system prefix and no duplicate match'
    }
  }

  return {
    fileName: params.fileName,
    checksumSha256: params.checksumSha256,
    classification,
    matchedPhotoId,
    matchedVersionNo,
    normalizedBaseName,
    reason,
    nextVersionNo,
    ...(duplicateState ? { duplicateState } : {}),
  }
}
