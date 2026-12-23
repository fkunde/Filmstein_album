import {hasLargeImage} from './displayPolicy.ts'

export type DownloadVariant = 'original' | 'retouched-original' | 'current' | 'client-original' | 'large'

export type DownloadFileCandidate = {
  id: string
  photo_id?: string | null
  branch_type?: string | null
  version_no?: number | null
  file_name?: string | null
  original_file_name?: string | null
  object_key?: string | null
  storage_provider?: string | null
  bucket_name?: string | null
  mime_type?: string | null
  file_size_bytes?: number | string | null
  size?: number | string | null
  width?: number | null
  height?: number | null
  derived_from?: string | null
  upload_session_id?: string | null
  processing_meta?: unknown
  created_at?: string | null
}

export type StrictDownloadResolution<T extends DownloadFileCandidate = DownloadFileCandidate> = {
  file: T
  versionNo: number
  branch: string
}

function normalizeVersionNo(row: DownloadFileCandidate): number {
  const n = Number(row.version_no)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1
}

function pickNewestByCreatedAt<T extends DownloadFileCandidate>(rows: T[]): T | null {
  if (!rows.length) return null
  return [...rows].sort((a, b) => {
    const ta = a.created_at ? Date.parse(a.created_at) : 0
    const tb = b.created_at ? Date.parse(b.created_at) : 0
    return tb - ta
  })[0]
}

function rowSize(row?:DownloadFileCandidate|null){
  return {width:Number(row?.width)||undefined,height:Number(row?.height)||undefined,
    bytes:Number(row?.file_size_bytes??row?.size)||undefined}
}
function provenance(row:DownloadFileCandidate){
  const metadata=row.processing_meta&&typeof row.processing_meta==='object'?row.processing_meta as Record<string,unknown>:{}
  return {derived:row.derived_from??metadata.derived_from,session:row.upload_session_id??metadata.session_id}
}
export function cameraOverwriteSessionId(row:DownloadFileCandidate):string|null {
  const {derived,session}=provenance(row)
  // Never label a materialized edit as the camera original, even if the
  // original branch is the only one still live.
  return !derived&&normalizeVersionNo(row)>1&&typeof session==='string'&&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(session)?session:null
}

export type CameraOverwriteReceipt = {
  id:string;project_id:string;target_photo_id:string|null;result_photo_id:string|null;
  result_original_file_id:string|null;classification:string|null;upload_category:string|null;
  upload_decision:string|null;upload_source:string|null;status:string|null
}
export function verifyCameraOverwrite(file:DownloadFileCandidate,projectId:string,receipt?:CameraOverwriteReceipt):boolean{
  return Boolean(receipt&&receipt.id===cameraOverwriteSessionId(file)&&receipt.project_id===projectId&&
    receipt.target_photo_id===file.photo_id&&receipt.result_photo_id===file.photo_id&&
    receipt.result_original_file_id===file.id&&receipt.classification==='duplicate_original'&&
    receipt.upload_category==='overwrite-original'&&receipt.upload_decision==='overwrite'&&
    receipt.upload_source==='admin'&&receipt.status==='completed')
}

const RAW_EXTENSION=/\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef|srw)$/i
export function sourceDownloadName(file:DownloadFileCandidate,photoId:string){
  const keyName=file.object_key?.split('/').pop()
  if(file.branch_type==='raw'){
    // A verified RAW row is never a JPEG, even if a legacy filename is
    // missing or mislabeled. Preserve its actual recorded native suffix.
    const real=[file.original_file_name,file.file_name,keyName].find(name=>name&&RAW_EXTENSION.test(name))
    return real||`${photoId}.raw`
  }
  return file.original_file_name||file.file_name||keyName||`${photoId}.jpg`
}

/** Earliest *live* source only. If that first version contains no source, never
 * silently fall forward to a different edit. Prefer camera JPEG when present;
 * a RAW-only first version keeps its RAW bytes/filename. */
export function firstCameraCandidate<T extends DownloadFileCandidate>(rows:T[]):StrictDownloadResolution<T>|null{
  if(!rows.length)return null
  const versionNo=Math.min(...rows.map(normalizeVersionNo))
  const first=rows.filter(row=>normalizeVersionNo(row)===versionNo)
  const file=pickNewestByCreatedAt(first.filter(row=>row.branch_type==='original'))
    ??pickNewestByCreatedAt(first.filter(row=>row.branch_type==='raw'))
  if(!file||provenance(file).derived)return null
  return {file,versionNo,branch:file.branch_type||'original'}
}

/**
 * Strictly selects the requested file variant without silently falling back to
 * another version or branch (e.g. never returns v2 AI display when v1 original
 * was requested, and never returns v1 original when retouched-original was requested).
 */
export function selectStrictDownloadFile<T extends DownloadFileCandidate>(
  rows: T[],
  variant: DownloadVariant,
  verifiedCameraOverwrites?:ReadonlySet<string>,
): StrictDownloadResolution<T> | null {
  if (!rows.length) return null

  const byVersion = new Map<number, T[]>()
  for (const row of rows) {
    const v = normalizeVersionNo(row)
    const list = byVersion.get(v) ?? []
    list.push(row)
    byVersion.set(v, list)
  }

  const versions = Array.from(byVersion.keys()).sort((a, b) => a - b)
  const firstVersionNo = versions[0]
  const latestVersionNo = versions[versions.length - 1]
  const firstRows = byVersion.get(firstVersionNo) ?? []
  const latestRows = byVersion.get(latestVersionNo) ?? []

  const firstOriginal = pickNewestByCreatedAt(
    firstRows.filter((r) => r.branch_type === 'original' || r.branch_type === 'raw'),
  )
  const latestOriginal = pickNewestByCreatedAt(
    latestRows.filter((r) => r.branch_type === 'original' || r.branch_type === 'raw'),
  )
  const latestDisplay = pickNewestByCreatedAt(
    latestRows.filter((r) => r.branch_type === 'display'),
  )

  if (variant === 'original') {
    const source=firstCameraCandidate(rows)
    if(!source || (source.versionNo!==1&&!verifiedCameraOverwrites?.has(source.file.id)))return null
    return source
  }

  if(variant==='large'){
    // Large is the currently selected photographic version, not RAW or an
    // older original. Missing/unknown size information cannot prove a large.
    const full=pickNewestByCreatedAt(latestRows.filter(row=>row.branch_type==='original'))
    if(!full||!latestDisplay||!hasLargeImage({display:rowSize(latestDisplay),full:rowSize(full)}))return null
    return {file:full,versionNo:latestVersionNo,branch:'original'}
  }

  if (variant === 'current') {
    if (!latestDisplay) return null
    return { file: latestDisplay, versionNo: latestVersionNo, branch: 'display' }
  }

  if (variant === 'retouched-original') {
    if (latestVersionNo <= firstVersionNo || !latestOriginal) return null
    return { file: latestOriginal, versionNo: latestVersionNo, branch: latestOriginal.branch_type || 'original' }
  }

  // client-original
  const clientOrig = latestOriginal ?? firstOriginal
  if (!clientOrig) return null
  return {
    file: clientOrig,
    versionNo: normalizeVersionNo(clientOrig),
    branch: clientOrig.branch_type || 'original',
  }
}
