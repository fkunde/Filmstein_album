import { uploadClaimsReady } from '@/lib/uploadClaimReadiness'
import { encodeDisplayJpeg } from '@/lib/displayJpeg'
import {readCapture} from "@/lib/captureMatch"
import {cameraDate} from "@/lib/cameraDate"
import {publishStrategy} from "@/lib/publishStrategy"
import {embeddedXmp,markFields,markMeta} from "@/lib/bridge"
import { promises as fs } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {enqueueBlink} from '@/lib/enqueueBlink'
import {enqueuePhoto} from '@/lib/automaticRetouch'
import {eligibleNewUpload} from '@/lib/aiRetouchConfig'
import sharp from 'sharp'
import { supabase, createScopedLegacyClaimClient } from '../../../src/lib/supabase/server'
import { requireAdminApiAuth } from '@/lib/auth/session'
import { r2 } from '../../../src/lib/r2/client'
import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { extractPhotoIdFromFileName, extractVersionNoFromFileName, looksLikeRetouchFile, normalizeBaseName, type UploadAnalysisResult } from '@/lib/uploadAnalysis'
import { BRANCH_TYPE_CLIENT_PREVIEW, buildWatermarkedClientPreview, getClientPreviewFileName, getClientPreviewKey } from '@/lib/clientPreviewAsset'
import { getWatermarkVersionSignature } from '@/lib/clientWatermark'
import type { Project } from '@/data/mockData'
import { resolveUploadFolderByPrefix } from '@/lib/folderSettings'
import { generateUniquePrintCode } from '@/lib/printCode'

const BRANCH_TYPE_ORIGINAL = 'original';
const BRANCH_TYPE_RAW = 'raw';
const BRANCH_TYPE_THUMB = 'thumb';
const BRANCH_TYPE_DISPLAY = 'display';
const GLOBAL_PHOTO_ID_RE = /GP-[A-Z0-9]{12,}/i;

function buildGlobalPhotoId() {
  return `GP-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

function sanitizeFileName(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]+/g, '_');
}

function appendVersionSuffix(fileName: string, versionNo: number) {
  const ext = path.extname(fileName);
  const base = fileName.slice(0, fileName.length - ext.length) || fileName;
  return `${sanitizeFileName(base)}_v${versionNo}${ext}`;
}

function hasValidInternalUploadToken(req: Request) {
  const expected = process.env.FTP_INGEST_INTERNAL_TOKEN
  return Boolean(expected && req.headers.get('x-openclaw-internal-token') === expected)
}

function detectUploadKind(file: File): 'raw' | 'image' {
  const lower = file.name.toLowerCase();
  if (/\.(cr2|cr3|nef|arw|dng|raf|rw2|orf|pef|srw)$/.test(lower)) return 'raw';
  if (/\.(jpg|jpeg|png|webp)$/.test(lower)) return 'image';
  return 'image';
}


function sha256(buffer: Buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function getProjectPhotoIds(projectId: string) {
  const { data, error } = await supabase
    .from('photos')
    .select('global_photo_id')
    .is("metadata->>bin_id",null)
    .eq('project_id', projectId)

  if (error) {
    throw error
  }

  return (data ?? [])
    .map((row) => String(row.global_photo_id ?? ''))
    .filter(Boolean)
}

async function getImageMetadata(buffer: Buffer) {
  const metadata = await sharp(buffer).metadata();
  const exifPayload: Record<string, unknown> = {
    captured_at: cameraDate(buffer),
    format: metadata.format ?? null,
    space: metadata.space ?? null,
    channels: metadata.channels ?? null,
    density: metadata.density ?? null,
    hasProfile: metadata.hasProfile ?? null,
    hasAlpha: metadata.hasAlpha ?? null,
    orientation: metadata.orientation ?? null,
  };

  return {
    width: metadata.width ?? null,
    height: metadata.height ?? null,
    exif: exifPayload,
  };
}

async function buildThumb(buffer: Buffer) {
  const encode = (quality: number) => sharp(buffer)
    .rotate()
    .resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: false })
    .toBuffer()
  const first = await encode(76)
  // The target is best-effort: pathological images get at most one retry.
  return first.length <= 100 * 1024 ? first : encode(52)
}

async function buildDisplay(buffer: Buffer, preset: 'original' | '6000' | '4000') {
  return encodeDisplayJpeg(buffer, preset)
}

async function uploadToR2(params: {
  key: string;
  body: Buffer;
  contentType: string;
}) {
  await r2.send(new PutObjectCommand({
    Bucket: process.env.R2_BUCKET_NAME!,
    Key: params.key,
    Body: params.body,
    ContentType: params.contentType,
  }));

  const base = (process.env.R2_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  return `${base}/${params.key}`;
}

async function buildClientPreviewAsset(params: {
  projectId: string;
  photoId: string;
  versionNo: number;
  versionedBaseName: string;
  originalFileName: string;
  displayBuffer: Buffer;
  supabaseClient: typeof supabase;
}) {
  const { data: projectRow, error: projectError } = await params.supabaseClient
    .from('projects')
    .select('project_assets, visual_settings')
    .eq('id', params.projectId)
    .maybeSingle();

  if (projectError) {
    return { ok: false as const, skipped: false as const, reason: `project watermark config lookup failed: ${projectError.message}` };
  }

  const projectAssets = asRecord(projectRow?.project_assets) ?? {};
  const visualSettings = asRecord(projectRow?.visual_settings) ?? {};
  const watermark = asRecord(visualSettings.watermark) ?? {};
  const watermarkLogo = asRecord(projectAssets.watermark_logo);
  const logoUrl = typeof watermarkLogo?.url === 'string' ? watermarkLogo.url : undefined;
  const watermarkEnabled = Boolean(watermark.enabled && logoUrl);
  const watermarkSignature = getWatermarkVersionSignature({
    project_assets: (projectRow?.project_assets as Project['project_assets']) || undefined,
    visual_settings: (projectRow?.visual_settings as Project['visual_settings']) || undefined,
  } as Project);

  if (!watermarkEnabled || !logoUrl) {
    return { ok: false as const, skipped: true as const, reason: 'watermark disabled or logo missing' };
  }

  let outputBuffer: Buffer;
  try {
    const logoRes = await fetch(logoUrl);
    if (!logoRes.ok) {
      return { ok: false as const, skipped: false as const, reason: `watermark logo fetch failed (${logoRes.status})` };
    }

    const logoBuffer = Buffer.from(await logoRes.arrayBuffer());
    outputBuffer = await buildWatermarkedClientPreview({
      sourceBuffer: params.displayBuffer,
      logoBuffer,
      watermark,
      mode: 'preview',
    });
  } catch (error) {
    return {
      ok: false as const,
      skipped: false as const,
      reason: `watermark preview generation failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const fileName = getClientPreviewFileName(params.versionedBaseName);
  const key = getClientPreviewKey({
    projectId: params.projectId,
    photoId: params.photoId,
    versionedBaseName: params.versionedBaseName,
  });

  const url = await uploadToR2({
    key,
    body: outputBuffer,
    contentType: 'image/jpeg',
  });

  const metadata = await getImageMetadata(outputBuffer);
  const row = {
    photo_id: params.photoId,
    branch_type: BRANCH_TYPE_CLIENT_PREVIEW,
    version_no: params.versionNo,
    variant_type: 1,
    file_name: fileName,
    original_file_name: params.originalFileName,
    storage_provider: 'r2',
    bucket_name: process.env.R2_BUCKET_NAME!,
    object_key: url,
    mime_type: 'image/jpeg',
    file_size_bytes: outputBuffer.length,
    width: metadata.width,
    height: metadata.height,
    checksum_sha256: sha256(outputBuffer),
    exif: metadata.exif,
    processing_meta: {
      derived_from: 'display',
      preset: 'client-preview-watermarked-v1',
      watermark_signature: watermarkSignature,
    },
    created_by: null,
  };

  const { data: insertedRow, error: insertError } = await params.supabaseClient
    .from('photo_files')
    .insert([row])
    .select('id, object_key')
    .single();

  if (insertError || !insertedRow) {
    await deleteStoredAsset({
      storage_provider: 'r2',
      bucket_name: process.env.R2_BUCKET_NAME!,
      object_key: url,
    }).catch(() => undefined)
    return { ok: false as const, skipped: false as const, reason: insertError?.message || 'Failed to create client preview row' };
  }

  return { ok: true as const, id: insertedRow.id, url: insertedRow.object_key as string };
}

async function deleteStoredAsset(file: { storage_provider?: string | null; bucket_name?: string | null; object_key?: string | null }) {
  if (file.storage_provider === 'r2' && file.bucket_name && file.object_key) {
    const base = (process.env.R2_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL || '').replace(/\/+$/, '')
    const key = base && file.object_key.startsWith(base + '/')
      ? file.object_key.slice(base.length + 1)
      : file.object_key

    await r2.send(new DeleteObjectCommand({
      Bucket: file.bucket_name,
      Key: key,
    }))
    return
  }

  if (file.storage_provider === 'local' && file.object_key) {
    await fs.rm(file.object_key, { force: true })
  }
}

export async function POST(req: Request) {
  let legacyClaimId: string | null = null
  let actor="ftp"
  if (!hasValidInternalUploadToken(req)) {
    const auth = await requireAdminApiAuth()
    if (auth instanceof Response) return auth
    actor=auth.username
  }

  try {
    const url = new URL(req.url);
    if (url.searchParams.get('analyze') === 'true') {
      const formData = await req.formData();
      const file = formData.get('file') as File | null;
      const projectId = formData.get('projectId') as string | null;

      if (!file) {
        return new Response(JSON.stringify({ success: false, error: 'Missing file' }), { status: 400 });
      }

      const checksum = sha256(Buffer.from(await file.arrayBuffer()));
      const embeddedPhotoId = extractPhotoIdFromFileName(file.name);
      const embeddedVersionNo = extractVersionNoFromFileName(file.name);
      const hasSystemPhotoIdPrefix = Boolean(embeddedPhotoId);
      const normalizedBaseName = normalizeBaseName(file.name);

      let matchedPhotoId: string | null = null;
      let matchedVersionNo: number | null = embeddedVersionNo;
      let nextVersionNo: number | null = null;
      let classification: UploadAnalysisResult['classification'] = 'unknown';
      let reason = 'no matching rule';
      let targetProjectId = projectId?.trim() || null;

      if (embeddedPhotoId) {
        const { data: matchedPhoto, error: matchedPhotoError } = await supabase
          .from('photos')
          .select('global_photo_id, project_id')
          .eq('global_photo_id', embeddedPhotoId)
          .maybeSingle();

        if (matchedPhotoError) {
          return new Response(JSON.stringify({ success: false, error: matchedPhotoError.message }), { status: 500 });
        }

        if (matchedPhoto) {
          matchedPhotoId = String(matchedPhoto.global_photo_id);
          targetProjectId = String(matchedPhoto.project_id ?? targetProjectId ?? '');
        }
      }

      if (hasSystemPhotoIdPrefix) {
        if (matchedPhotoId) {
          const { data: existingVersions } = await supabase
            .from('photo_files')
            .select('version_no')
            .eq('photo_id', matchedPhotoId);
          const maxVersion = Math.max(0, ...((existingVersions ?? []).map((row) => Number(row.version_no) || 0)));
          nextVersionNo = maxVersion + 1;
          classification = 'retouch_upload';
          reason = 'matched system photoId prefix';
        } else {
          classification = 'invalid_retouch_reference';
          reason = 'system photoId prefix found but target photo not found';
        }
      } else {
        const scopedPhotoIds = targetProjectId ? await getProjectPhotoIds(targetProjectId) : [];
        const duplicateFileRows = scopedPhotoIds.length > 0
          ? (await supabase
              .from('photo_files')
              .select('photo_id, version_no, checksum_sha256')
              .eq('checksum_sha256', checksum)
              .is("processing_meta->>bin_id",null)
              .in('photo_id', scopedPhotoIds)
              .limit(5)).data
          : [];

        if (duplicateFileRows && duplicateFileRows.length > 0) {
          matchedPhotoId = String(duplicateFileRows[0].photo_id);
          matchedVersionNo = Number(duplicateFileRows[0].version_no) || null;
          classification = 'duplicate_original';
          reason = 'exact checksum duplicate';
        } else {
          const candidateOriginalNames = Array.from(new Set([file.name, `${normalizedBaseName}${file.name.match(/\.[^.]+$/)?.[0] ?? ''}`]));
          const duplicateNameRows = scopedPhotoIds.length > 0
            ? (await supabase
                .from('photo_files')
                .select('photo_id, version_no, original_file_name')
                .in('original_file_name', candidateOriginalNames)
                .eq('branch_type', 'original')
                .is("processing_meta->>bin_id",null)
                .in('photo_id', scopedPhotoIds)
                .limit(5)).data
            : [];

          if (duplicateNameRows && duplicateNameRows.length > 0) {
            matchedPhotoId = String(duplicateNameRows[0].photo_id)
            matchedVersionNo = Number(duplicateNameRows[0].version_no) || null
            classification = 'duplicate_original'
            reason = 'matched existing original filename'
          } else if (looksLikeRetouchFile(file.name) && matchedPhotoId) {
            classification = 'retouch_upload'
            reason = 'retouch hint matched existing photo'
          } else {
            classification = 'new_original'
            reason = 'no system prefix and no duplicate match'
          }
        }
      }

      const diagnostics = {
        fileName: file.name,
        embeddedPhotoId,
        embeddedVersionNo,
        normalizedBaseName,
      }

      return new Response(JSON.stringify({
        success: true,
        data: {
          fileName: file.name,
          checksumSha256: checksum,
          classification,
          matchedPhotoId,
          matchedVersionNo,
          normalizedBaseName,
          reason,
          nextVersionNo,
          diagnostics,
        },
      }), { status: 200 });
    }

    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const projectId = formData.get('projectId') as string | null;
    const folderId = formData.get('folderId') as string | null;
    const photoId = formData.get('photoId') as string | null;
    const displayPresetRaw = formData.get('displayPreset');
    const uploadCategory = formData.get('uploadCategory') as string | null;
    const overwriteOriginal = uploadCategory === 'overwrite-original';
    const displayPreset =
      displayPresetRaw === 'original' || displayPresetRaw === '6000' || displayPresetRaw === '4000'
        ? displayPresetRaw
        : '4000';

    if (!file) {
      return new Response(JSON.stringify({ success: false, error: 'Missing file' }), { status: 400 });
    }

    if (!projectId && !photoId) {
      return new Response(JSON.stringify({ success: false, error: 'Missing projectId or photoId' }), { status: 400 });
    }

    const resolvedFolder = projectId
      ? await resolveUploadFolderByPrefix({
          projectId: projectId.trim(),
          explicitFolderId: folderId,
          fileName: file.name,
          source: 'ftp',
        })
      : { folderId: folderId || null, matchedByPrefix: false as const };
    const effectiveFolderId = resolvedFolder.folderId;

    let targetPhotoId = photoId?.trim() || null;
    let targetProjectId = projectId?.trim() || null;
    let createdNewPhoto = false;

    if (!targetPhotoId) {
      const embeddedPhotoId = file.name.match(GLOBAL_PHOTO_ID_RE)?.[0]?.toUpperCase() || null;
      if (embeddedPhotoId) {
        let existingPhotoQuery = supabase
          .from('photos')
          .select('global_photo_id, project_id')
          .eq('global_photo_id', embeddedPhotoId);

        if (targetProjectId) {
          existingPhotoQuery = existingPhotoQuery.eq('project_id', targetProjectId);
        }

        const { data: matchedPhoto, error: matchedPhotoError } = await existingPhotoQuery.maybeSingle();
        if (matchedPhotoError) {
          return new Response(JSON.stringify({ success: false, error: matchedPhotoError.message }), { status: 500 });
        }

        if (matchedPhoto) {
          targetPhotoId = String(matchedPhoto.global_photo_id);
          targetProjectId = String(matchedPhoto.project_id);
        }
      }
    }

    if (targetPhotoId) {
      const { data: existingPhoto, error: existingPhotoError } = await supabase
        .from('photos')
        .select('global_photo_id, project_id')
        .eq('global_photo_id', targetPhotoId)
        .maybeSingle();

      if (existingPhotoError) {
        return new Response(JSON.stringify({ success: false, error: existingPhotoError.message }), { status: 500 });
      }

      if (!existingPhoto) {
        return new Response(JSON.stringify({ success: false, error: 'Photo not found' }), { status: 404 });
      }

      targetProjectId = String(existingPhoto.project_id);
    }

    if (!targetProjectId) {
      return new Response(JSON.stringify({ success: false, error: 'Missing resolved projectId' }), { status: 400 });
    }
    const originalBuffer = Buffer.from(await file.arrayBuffer());
    const checksum = sha256(originalBuffer);
    const hasSystemPhotoIdPrefix = Boolean(file.name.match(GLOBAL_PHOTO_ID_RE)?.[0]?.toUpperCase());
    if (!(await uploadClaimsReady())) return Response.json({success:false,error:'Upload safety guards unavailable'},{status:503});
    // Legacy FTP/import and direct browser uploads share the active-session claim.
    const legacyAllowExisting = Boolean(overwriteOriginal || (hasSystemPhotoIdPrefix && targetPhotoId));
    const claimClient = legacyAllowExisting ? createScopedLegacyClaimClient({projectId:targetProjectId,checksum,photoId:targetPhotoId}) : supabase;
    const { data: claim, error: claimError } = await claimClient.from('upload_sessions').insert([{
      project_id: targetProjectId, folder_id: effectiveFolderId, file_name: file.name,
      file_size_bytes: file.size, checksum_sha256: checksum, mime_type: file.type || 'application/octet-stream',
      display_preset: displayPreset, status: 'processing', upload_source: 'ftp',
      matched_photo_id: targetPhotoId, target_photo_id: targetPhotoId,
      upload_category: legacyAllowExisting ? 'legacy-explicit-existing' : 'legacy-original',
      classification: targetPhotoId ? 'retouch_upload' : 'new_original',
    }]).select('id').single();
    if (claimError || !claim) {
      if(claimError?.code==='23505' && claimError.message==='checksum already exists') {
        const {data: duplicates} = await supabase.from('photo_files').select('photo_id,version_no,photos!photo_id!inner(project_id)')
          .is('processing_meta->>bin_id',null).eq('photos.project_id',targetProjectId).eq('checksum_sha256',checksum).limit(1);
        const first=duplicates?.[0];
        return Response.json({success:false,code:'EXACT_DUPLICATE',error:'Exact duplicate detected',...(first?{duplicateOf:{photoId:first.photo_id,versionNo:Number(first.version_no)||null}}:{})},{status:409});
      }
      return Response.json({success:false,code:'UPLOAD_CONFLICT',error:'Conflicting or duplicate upload; review the existing photo.'},{status:claimError?.code==='23505'?409:503});
    }
    legacyClaimId = String(claim.id);
    if (!targetPhotoId) {
      targetPhotoId = buildGlobalPhotoId();
      const printCode = await generateUniquePrintCode();
      const { error: photoError } = await supabase
        .from('photos')
        .insert([{
          global_photo_id: targetPhotoId,
          project_id: targetProjectId,
          folder_id: effectiveFolderId,
          star_rating: 0,
          status: 1,
          is_published: false,
          upload_source: 'ftp',
          customer_public_consent: null,
          print_code: printCode,
          print_count: 0,
          last_printed_at: null,
          updated_at: new Date().toISOString(),
        }]);

      if (photoError) {
        return new Response(JSON.stringify({ success: false, error: photoError.message }), { status: 500 });
      }

      createdNewPhoto = true;
    }

    if (!targetProjectId) {
      return new Response(JSON.stringify({ success: false, error: 'Missing resolved projectId' }), { status: 400 });
    }

    const uploadKind = detectUploadKind(file);
    const originalBranchType = uploadKind === 'raw' ? BRANCH_TYPE_RAW : BRANCH_TYPE_ORIGINAL;

    const scopedPhotoIds = await getProjectPhotoIds(targetProjectId)
    const duplicateCheckResult = scopedPhotoIds.length > 0
      ? await supabase
          .from('photo_files')
          .select('id, photo_id, version_no, checksum_sha256')
          .eq('checksum_sha256', checksum)
          .is("processing_meta->>bin_id",null)
          .in('photo_id', scopedPhotoIds)
          .limit(5)
      : { data: [], error: null }
    const duplicateFileRows = duplicateCheckResult.data ?? []
    const duplicateCheckError = duplicateCheckResult.error

    if (duplicateCheckError) {
      return new Response(JSON.stringify({ success: false, error: duplicateCheckError.message }), { status: 500 });
    }

    if (!hasSystemPhotoIdPrefix && duplicateFileRows.length > 0) {
      if (overwriteOriginal) {
        targetPhotoId = photoId?.trim() || String(duplicateFileRows[0].photo_id)
      } else {
        if (createdNewPhoto && targetPhotoId) {
          await supabase.from('photos').delete().eq('global_photo_id', targetPhotoId)
          createdNewPhoto = false
        }
        return new Response(JSON.stringify({
          success: false,
          error: 'Exact duplicate detected',
          code: 'EXACT_DUPLICATE',
          duplicateOf: {
            photoId: duplicateFileRows[0].photo_id,
            versionNo: Number(duplicateFileRows[0].version_no) || null,
          },
        }), { status: 409 });
      }
    }

    let nextVersionNo = 1;
    let overwrittenVersionCleanupCount = 0;
    if (targetPhotoId) {
      const { data: existingVersions, error: existingVersionsError } = await supabase
        .from('photo_files')
        .select('id, version_no, storage_provider, bucket_name, object_key, processing_meta')
        .eq('photo_id', targetPhotoId);

      if (existingVersionsError) {
        return new Response(JSON.stringify({ success: false, error: existingVersionsError.message }), { status: 500 });
      }

      if(existingVersions?.some(row=>row.processing_meta?.bin_id) && (overwriteOriginal || existingVersions.every(row=>row.processing_meta?.bin_id))){
        return Response.json({success:false,error:"Restore deleted versions before overwriting"},{status:409})
      }
      const versionNos = Array.from(new Set((existingVersions ?? []).map((row) => Number(row.version_no) || 0).filter(Boolean))).sort((a, b) => a - b)

      if (overwriteOriginal && versionNos.length > 0) {
        const versionsToDelete = versionNos.filter((versionNo) => versionNo > 1)
        if (versionsToDelete.length > 0) {
          const filesToDelete = (existingVersions ?? []).filter((row) => versionsToDelete.includes(Number(row.version_no) || 0))
          const { error: deleteVersionRowsError } = await supabase
            .from('photo_files')
            .delete()
            .eq('photo_id', targetPhotoId)
            .in('version_no', versionsToDelete)

          if (deleteVersionRowsError) {
            return new Response(JSON.stringify({ success: false, error: deleteVersionRowsError.message }), { status: 500 });
          }

          for (const fileRow of filesToDelete) {
            await deleteStoredAsset(fileRow)
          }
          overwrittenVersionCleanupCount = versionsToDelete.length
        }

        nextVersionNo = 1
        const { error: deleteOriginalRowsError } = await supabase
          .from('photo_files')
          .delete()
          .eq('photo_id', targetPhotoId)
          .eq('version_no', 1)

        if (deleteOriginalRowsError) {
          return new Response(JSON.stringify({ success: false, error: deleteOriginalRowsError.message }), { status: 500 });
        }

        const originalFilesToDelete = (existingVersions ?? []).filter((row) => (Number(row.version_no) || 0) === 1)
        for (const fileRow of originalFilesToDelete) {
          await deleteStoredAsset(fileRow)
        }
      } else {
        const maxVersion = Math.max(0, ...((existingVersions ?? []).map((row) => Number(row.version_no) || 0)));
        nextVersionNo = maxVersion + 1;
      }
    }
    const originalStorageName = appendVersionSuffix(file.name, nextVersionNo);
    const baseKey = `${targetProjectId}/${targetPhotoId}`;
    const originalDir = originalBranchType === BRANCH_TYPE_RAW ? 'raw' : 'original';
    const originalKey = `${baseKey}/${originalDir}/${sanitizeFileName(originalStorageName)}`;
    const originalUrl = await uploadToR2({
      key: originalKey,
      body: originalBuffer,
      contentType: file.type || 'application/octet-stream',
    });

    let originalWidth: number | null = null;
    let originalHeight: number | null = null;
    let originalExif: Record<string, unknown> = {};

    if (uploadKind === 'image') {
      const originalMeta = await getImageMetadata(originalBuffer);
      originalWidth = originalMeta.width;
      originalHeight = originalMeta.height;
      originalExif = {...originalMeta.exif,capture:await readCapture(originalBuffer)};
    }

    const originalInsert = {
      photo_id: targetPhotoId,
      branch_type: originalBranchType,
      version_no: nextVersionNo,
      variant_type: 1,
      file_name: originalStorageName,
      original_file_name: file.name,
      storage_provider: 'r2',
      bucket_name: process.env.R2_BUCKET_NAME!,
      object_key: originalUrl,
      mime_type: file.type || null,
      file_size_bytes: file.size,
      width: originalWidth,
      height: originalHeight,
      checksum_sha256: checksum,
      exif: originalExif,
      processing_meta: { source: 'upload-api-r2' },
      created_by: null,
    };

    const createdFileIds: Record<string, string | null> = {
      original: null,
      thumb: null,
      display: null,
      clientPreview: null,
    };
    const createdStoredAssets: Array<{ storage_provider: string; bucket_name: string | null; object_key: string | null }> = [{
      storage_provider: 'r2',
      bucket_name: process.env.R2_BUCKET_NAME!,
      object_key: originalUrl,
    }];
    const warnings: string[] = [];

    const rollbackUploadArtifacts = async (reason: string) => {
      for (const asset of createdStoredAssets.slice().reverse()) {
        await deleteStoredAsset(asset).catch(() => undefined)
      }

      const fileIds = Object.values(createdFileIds).filter((value): value is string => Boolean(value))
      if (fileIds.length > 0) {
        await supabase.from('photo_files').delete().in('id', fileIds)
      }

      if (createdNewPhoto && targetPhotoId) {
        await supabase.from('photos').delete().eq('global_photo_id', targetPhotoId)
      }

      return new Response(JSON.stringify({ success: false, error: reason }), { status: 500 })
    }

    const { data: originalFileRow, error: originalFileError } = await supabase
      .from('photo_files')
      .insert([originalInsert])
      .select('id')
      .single();

    if (originalFileError || !originalFileRow) {
      return rollbackUploadArtifacts(originalFileError?.message || 'Failed to create original file row');
    }

    createdFileIds.original = originalFileRow.id;

    let displayUrl = '';

    if (uploadKind === 'image') {
      const isRetouchUpload = uploadCategory === 'retouch' || (hasSystemPhotoIdPrefix && targetPhotoId !== null) || (targetPhotoId !== null && (looksLikeRetouchFile(file.name) || extractVersionNoFromFileName(file.name) !== null));
      const thumbBuffer = await buildThumb(originalBuffer);
      const displayBuffer = isRetouchUpload ? originalBuffer : await buildDisplay(originalBuffer, displayPreset);
      const thumbMeta = await getImageMetadata(thumbBuffer);
      const displayMeta = await getImageMetadata(displayBuffer);
      const safeName = sanitizeFileName(file.name.replace(/\.[^.]+$/, ''));
      const versionedBaseName = `${safeName}_v${nextVersionNo}`;
      const displayExt = isRetouchUpload ? (path.extname(file.name) || '.bin') : '.jpg';
      const displayFileName = `${versionedBaseName}${displayExt}`;
      const thumbKey = `${baseKey}/thumb/${versionedBaseName}.jpg`;
      const displayKey = `${baseKey}/display/${displayFileName}`;

      const thumbUrl = await uploadToR2({
        key: thumbKey,
        body: thumbBuffer,
        contentType: 'image/jpeg',
      });
      createdStoredAssets.push({ storage_provider: 'r2', bucket_name: process.env.R2_BUCKET_NAME!, object_key: thumbUrl });

      displayUrl = await uploadToR2({
        key: displayKey,
        body: displayBuffer,
        contentType: isRetouchUpload ? (file.type || 'application/octet-stream') : 'image/jpeg',
      });
      createdStoredAssets.push({ storage_provider: 'r2', bucket_name: process.env.R2_BUCKET_NAME!, object_key: displayUrl });

      const { data: thumbRow, error: thumbError } = await supabase
        .from('photo_files')
        .insert([{
          photo_id: targetPhotoId,
          branch_type: BRANCH_TYPE_THUMB,
          version_no: nextVersionNo,
          variant_type: 1,
          file_name: `${versionedBaseName}.jpg`,
          original_file_name: file.name,
          storage_provider: 'r2',
          bucket_name: process.env.R2_BUCKET_NAME!,
          object_key: thumbUrl,
          mime_type: 'image/jpeg',
          file_size_bytes: thumbBuffer.length,
          width: thumbMeta.width,
          height: thumbMeta.height,
          checksum_sha256: sha256(thumbBuffer),
          exif: thumbMeta.exif,
          processing_meta: { derived_from: 'original', preset: 'thumb-400px-100kb' },
          created_by: null,
        }])
        .select('id')
        .single();

      if (thumbError || !thumbRow) {
        return new Response(JSON.stringify({ success: false, error: thumbError?.message || 'Failed to create thumb row' }), { status: 500 });
      }
      createdFileIds.thumb = thumbRow.id;

      const { data: displayRow, error: displayError } = await supabase
        .from('photo_files')
        .insert([{
          photo_id: targetPhotoId,
          branch_type: BRANCH_TYPE_DISPLAY,
          version_no: nextVersionNo,
          variant_type: 1,
          file_name: displayFileName,
          original_file_name: file.name,
          storage_provider: 'r2',
          bucket_name: process.env.R2_BUCKET_NAME!,
          object_key: displayUrl,
          mime_type: isRetouchUpload ? (file.type || null) : 'image/jpeg',
          file_size_bytes: displayBuffer.length,
          width: displayMeta.width,
          height: displayMeta.height,
          checksum_sha256: isRetouchUpload ? originalInsert.checksum_sha256 : sha256(displayBuffer),
          exif: displayMeta.exif,
          processing_meta: isRetouchUpload ? { derived_from: 'original', preset: 'retouch-direct-display', reused_original_buffer: true } : { derived_from: 'original', preset: displayPreset },
          created_by: null,
        }])
        .select('id')
        .single();

      if (displayError || !displayRow) {
        return new Response(JSON.stringify({ success: false, error: displayError?.message || 'Failed to create display row' }), { status: 500 });
      }
      createdFileIds.display = displayRow.id;

      const clientPreviewAsset = await buildClientPreviewAsset({
        projectId: targetProjectId,
        photoId: targetPhotoId,
        versionNo: nextVersionNo,
        versionedBaseName,
        originalFileName: file.name,
        displayBuffer,
        supabaseClient: supabase,
      });

      if (clientPreviewAsset.ok) {
        createdFileIds.clientPreview = clientPreviewAsset.id;
      } else {
        const warningMessage = `${clientPreviewAsset.skipped ? 'client preview asset skipped' : 'client preview asset generation failed'}: ${clientPreviewAsset.reason}`;
        console.warn('[upload] client preview asset unavailable, continuing without stored client preview', {
          reason: clientPreviewAsset.reason,
          skipped: clientPreviewAsset.skipped,
          projectId: targetProjectId,
          photoId: targetPhotoId,
          versionNo: nextVersionNo,
        });
        warnings.push(warningMessage);
      }
    }

    const photoUpdates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
      upload_source: 'ftp',
    };

    let uploadSettings: unknown
    if (createdNewPhoto) {
      const bridge=embeddedXmp(originalBuffer);
      Object.assign(photoUpdates,markFields(bridge),{metadata:markMeta(bridge)});
      const {data: settings} = await supabase.from('projects').select('visual_settings').eq('id',targetProjectId).maybeSingle();
      uploadSettings = settings?.visual_settings
      if (publishStrategy(uploadSettings) === "immediate") photoUpdates.is_published = true;
    }
    if (createdFileIds.original) {
      photoUpdates.original_file_id = createdFileIds.original;
    }
    if (createdFileIds.display) {
      photoUpdates.retouched_file_id = createdFileIds.display;
    } else if (!photoId && createdFileIds.original) {
      photoUpdates.retouched_file_id = createdFileIds.original;
    }

    const { error: updateError } = await supabase
      .from('photos')
      .update(photoUpdates)
      .eq('global_photo_id', targetPhotoId);

    if (updateError) {
      return new Response(JSON.stringify({ success: false, error: updateError.message }), { status: 500 });
    }

    await supabase.from("project_events").insert({project_id:targetProjectId,actor,action:"upload",photo_id:targetPhotoId,file_name:file.name})
    enqueueBlink(targetProjectId,createdFileIds.display)
    if (eligibleNewUpload({ source: 'ftp', created: createdNewPhoto, version: nextVersionNo, category: uploadCategory })) {
      await enqueuePhoto({
        projectId: targetProjectId,
        photoId: targetPhotoId,
        folderId: effectiveFolderId,
        originalId: createdFileIds.original,
        displayId: createdFileIds.display,
        publishAfter: publishStrategy(uploadSettings),
      }, uploadSettings).catch(error => {
        console.error('[photo queue] enqueue failed', error)
        warnings.push('Could not queue automatic processing')
      })
    }
    const {data: finalizedClaim, error: finalizationError} = await supabase.from('upload_sessions')
      .update({status:'completed',processing_error:null,completed_at:new Date().toISOString()})
      .eq('id',legacyClaimId).eq('status','processing').select('id').maybeSingle();
    if(finalizationError || !finalizedClaim) throw new Error('Legacy upload saved but claim finalization failed; manual review required');
    legacyClaimId = null;
    return new Response(JSON.stringify({
      success: true,
      url: displayUrl || null,
      photoId: targetPhotoId,
      originalFileId: createdFileIds.original,
      thumbFileId: createdFileIds.thumb,
      displayFileId: createdFileIds.display,
      clientPreviewFileId: createdFileIds.clientPreview,
      overwriteOriginal,
      overwrittenVersionCleanupCount,
      warnings,
    }), { status: 200 });
  } catch (err) {
    console.error('upload error:', err);
    return new Response(JSON.stringify({
      success: false,
      error: err instanceof Error ? err.message : 'Server error',
    }), { status: 500 });
  } finally {
    if (legacyClaimId) {
      const {error} = await supabase.from('upload_sessions').update({status:'failed', processing_error:'Legacy upload failed or was interrupted'}).eq('id',legacyClaimId).eq('status','processing');
      if(error) console.error('[legacy upload] claim finalization failed:', error);
    }
  }
}
