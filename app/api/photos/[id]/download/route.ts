import { supabase as internalSupabase } from '@/lib/supabase/server'
export const runtime = 'nodejs';

import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { promises as fs } from "node:fs";
import path from "node:path";
import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import type { PhotoFileRow } from '@/lib/photoVersions'
import {selectStrictDownloadFile, firstCameraCandidate, cameraOverwriteSessionId, verifyCameraOverwrite, sourceDownloadName, type DownloadVariant} from '@/lib/photoDownloadVariant'
import { getCandidateLocalPaths } from '@/lib/aiRetouchConfig'
import { extractFolderShareAccessConfig, extractProjectShareAccessConfig, isFolderShareAccessGranted, isProjectShareAccessGranted } from '@/lib/shareAccess'
import { resolveSelfFetchOrigin } from '@/lib/internalOrigin'
import { requireAdminApiAuth } from '@/lib/auth/session'
import { getProjectPermissionContext } from '@/lib/auth/projectPermissions'
import { r2 } from '@/lib/r2/client'
import { resolvePhotoPublicUrl } from '@/lib/resolvePhotoPublicUrl'

async function fetchSelfRender(request: NextRequest, renderPath: string, method: 'GET' | 'HEAD') {
  const internalUrl = `${resolveSelfFetchOrigin(request)}${renderPath}`
  // Only share authorization for our own renderer, not unrelated/admin cookies.
  // Never forward these on an R2 redirect or fall back to a request-controlled host.
  const shareCookies=(request.headers.get('cookie')||'').split(';').map(x=>x.trim())
    .filter(x=>x.startsWith('snapflare_share_project_access_')||x.startsWith('snapflare_share_folder_access_')).join('; ')
  const response=await fetch(internalUrl,{method,headers:shareCookies?{cookie:shareCookies}:undefined,redirect:'manual'})
  if (response.status===307) {
    const target=response.headers.get('location')
    if (!target || !target.startsWith('https://')) return new Response(null,{status:502})
    return fetch(target,{method,redirect:'error'})
  }
  return response
}

function getSupabaseAdmin() {
  if (process.env.SNAPFLARE_POSTGREST_SOCKET) return internalSupabase
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    throw new Error("Missing Supabase env");
  }

  return createClient(supabaseUrl, supabaseKey);
}

function stripLegacyDownloadPrefixes(photoId: string, baseName: string): string {
  let name = baseName.trim()

  const escapedPhotoId = photoId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const patterns = [
    new RegExp(`^${escapedPhotoId}_v\\d+_`, 'i'),
    new RegExp(`^${escapedPhotoId}_(?:original|retouched_original)_`, 'i'),
    new RegExp(`^${escapedPhotoId}_`, 'i'),
    /^\d+_(?:original|retouched_original)_/i,
  ]

  let changed = true
  while (changed) {
    changed = false
    for (const pattern of patterns) {
      const next = name.replace(pattern, '')
      if (next !== name) {
        name = next
        changed = true
      }
    }
  }

  return name || 'photo'
}

function extractR2Key(objectKey: string): string | null {
  const trimmed = objectKey.trim()
  if (!trimmed) return null
  const bases = [
    process.env.R2_PUBLIC_BASE_URL,
    process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL,
    'https://photo.filmstein.com',
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().replace(/\/+$/, ''))

  for (const base of bases) {
    if (trimmed.startsWith(`${base}/`)) {
      return trimmed.slice(base.length + 1)
    }
  }
  if (/^https?:\/\//i.test(trimmed)) return null
  return trimmed.replace(/^\/+/, '')
}

async function readExactAdminFile(
  file: PhotoFileRow,
  headOnly: boolean,
): Promise<{
  buffer: Buffer | null
  contentLength: number | null
  contentType: string
  source: string
} | null> {
  const provider = String(file.storage_provider || '').trim().toLowerCase()
  const objectKey = String(file.object_key || '').trim()
  const fallbackMime = String((file as Record<string, unknown>).mime_type || (file.branch_type==='raw'?'application/octet-stream':'image/jpeg'))

  if (provider === 'local') {
    if (!objectKey) return null
    for (const candidate of getCandidateLocalPaths(objectKey)) {
      try {
        if (headOnly) {
          const stat = await fs.stat(candidate)
          if (stat.isFile()) {
            return {
              buffer: null,
              contentLength: stat.size,
              contentType: fallbackMime,
              source: 'local',
            }
          }
        } else {
          const buf = await fs.readFile(candidate)
          return {
            buffer: buf,
            contentLength: buf.length,
            contentType: fallbackMime,
            source: 'local',
          }
        }
      } catch {
        // Try next candidate path for the same exact file row
      }
    }
    return null
  }

  if (provider === 'r2' && objectKey) {
    const bucket = String(file.bucket_name || process.env.R2_BUCKET_NAME || '').trim()
    const key = extractR2Key(objectKey)
    if (bucket && key) {
      try {
        if (headOnly) {
          const head = await r2.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
          const fallbackSize = Number((file as Record<string, unknown>).file_size_bytes) || null
          return {
            buffer: null,
            contentLength: typeof head.ContentLength === 'number' ? head.ContentLength : fallbackSize,
            contentType: head.ContentType || fallbackMime,
            source: 'r2',
          }
        }
        const obj = await r2.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
        if (obj.Body) {
          const bytes = await obj.Body.transformToByteArray()
          const buf = Buffer.from(bytes)
          return {
            buffer: buf,
            contentLength: buf.length,
            contentType: obj.ContentType || fallbackMime,
            source: 'r2',
          }
        }
      } catch {
        // Fall through to direct public URL fetch for the SAME exact file row
      }
    }
  }

  const publicUrl = resolvePhotoPublicUrl(file as unknown as Record<string, unknown>)
  if (publicUrl && /^https?:\/\//i.test(publicUrl)) {
    const res = await fetch(publicUrl, { method: headOnly ? 'HEAD' : 'GET', cache: 'no-store' })
    if (res.ok) {
      const contentType = res.headers.get('content-type') || fallbackMime
      if (headOnly) {
        const lenHeader = res.headers.get('content-length')
        const parsedLen = lenHeader ? Number(lenHeader) : NaN
        const fallbackSize = Number((file as Record<string, unknown>).file_size_bytes) || null
        return {
          buffer: null,
          contentLength: Number.isFinite(parsedLen) ? parsedLen : fallbackSize,
          contentType,
          source: 'public-url',
        }
      }
      const buf = Buffer.from(await res.arrayBuffer())
      return {
        buffer: buf,
        contentLength: buf.length,
        contentType,
        source: 'public-url',
      }
    }
  }

  return null
}

async function resolveDownload(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
  options?: { headOnly?: boolean }
) {
  try {
    const { id } = await context.params;
    const variantRaw = request.nextUrl.searchParams.get("variant")
    const clientSafe = request.nextUrl.searchParams.get('clientSafe') === 'true'
    const variant: DownloadVariant =
      variantRaw === 'original' || variantRaw === 'retouched-original' || variantRaw === 'current' || variantRaw === 'client-original' || variantRaw === 'large'
        ? variantRaw
        : 'original'

    if (clientSafe && variant !== 'current' && variant !== 'client-original') {
      return Response.json({ error: 'Client-safe downloads only allow public variants' }, { status: 403 });
    }

    if (!clientSafe && variant === 'client-original') {
      return Response.json({ error: 'client-original is only available in client-safe mode' }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();

    const { data: photoRow, error: photoError } = await supabase
      .from('photos')
      .select('global_photo_id, is_published, project_id, folder_id, projects:project_id(visual_settings), project_folders:folder_id(access_mode, password_hash)')
      .is("metadata->>bin_id", null)
      .eq('global_photo_id', id)
      .maybeSingle()

    if (photoError) {
      return Response.json({ error: photoError.message }, { status: 500 });
    }
    if (!photoRow) {
      return Response.json({ error: 'Photo not found' }, { status: 404 });
    }

    if (clientSafe) {
      if (photoRow.is_published !== true) {
        return Response.json({ error: 'Photo is not available for client download' }, { status: 403 });
      }

      const projectRow = Array.isArray(photoRow.projects) ? photoRow.projects[0] : photoRow.projects
      const shareAccess = extractProjectShareAccessConfig(projectRow?.visual_settings)
      if (shareAccess.paused) return Response.json({ error: 'Sharing paused' }, { status: 403 })
      if (shareAccess.enabled === true && shareAccess.password_hash && !isProjectShareAccessGranted(request, photoRow.project_id, shareAccess.password_hash)) {
        return Response.json({ error: 'Project password is required before downloading this photo' }, { status: 403 })
      }

      const folderRow = Array.isArray(photoRow.project_folders) ? photoRow.project_folders[0] : photoRow.project_folders
      const folderAccess = extractFolderShareAccessConfig(folderRow)
      if (folderAccess.access_mode === 'hidden') {
        return Response.json({ error: 'Photo is not available for client download' }, { status: 403 })
      }
      if (folderAccess.access_mode === 'password_protected' && folderAccess.password_hash && photoRow.folder_id && !isFolderShareAccessGranted(request, photoRow.project_id, photoRow.folder_id, folderAccess.password_hash)) {
        return Response.json({ error: 'Album password is required before downloading this photo' }, { status: 403 })
      }
    } else {
      const auth = await requireAdminApiAuth()
      if (auth instanceof Response) return auth
      const permission = await getProjectPermissionContext(auth, photoRow.project_id)
      if (!permission.exists) {
        return Response.json({ error: 'Project not found' }, { status: 404 })
      }
      if (!permission.canAccessProject) {
        return Response.json({ error: 'Forbidden' }, { status: 403 })
      }
    }

    const { data: fileRows, error } = await supabase
      .from("photo_files")
      .select("id, photo_id, branch_type, file_name, original_file_name, object_key, storage_provider, bucket_name, mime_type, version_no, created_at, file_size_bytes, width, height, derived_from:processing_meta->>derived_from, upload_session_id:processing_meta->>session_id, checksum_sha256, file_copies:photo_file_copies(id, photo_file_id, storage_provider, bucket_name, storage_key, status, checksum_verified, size_bytes, size_verified, is_primary_read_source, last_verified_at, last_error, created_at, updated_at)")
      .is("processing_meta->>bin_id", null)
      .eq("photo_id", id)
      .order('version_no', { ascending: false })
      .order('created_at', { ascending: false })

    if (error) {
      return Response.json({ error: error.message }, { status: 500 });
    }

    const rows = (fileRows ?? []) as PhotoFileRow[]
    const verifiedCameraOverwrites=new Set<string>()
    if(!clientSafe&&variant==='original'){
      const candidate=firstCameraCandidate(rows)?.file
      const sessionId=candidate?cameraOverwriteSessionId(candidate):null
      if(candidate&&sessionId){
        const {data:receipt,error:receiptError}=await supabase.from('upload_sessions')
          .select('id,project_id,target_photo_id,result_photo_id,result_original_file_id,classification,upload_category,upload_decision,upload_source,status')
          .eq('id',sessionId).eq('project_id',photoRow.project_id).maybeSingle()
        if(receiptError)return Response.json({error:'Camera original provenance unavailable'},{status:503})
        if(verifyCameraOverwrite(candidate,photoRow.project_id,receipt??undefined))verifiedCameraOverwrites.add(candidate.id)
      }
    }
    const resolved = selectStrictDownloadFile(rows, variant,verifiedCameraOverwrites)

    if (!resolved) {
      return Response.json({ error: `No downloadable file found for variant ${variant}` }, { status: 404 });
    }

    const { file, versionNo, branch } = resolved
    const sourceName=sourceDownloadName(file,id)
    const sourceExt=path.extname(sourceName)
    const ext = clientSafe||branch==='display' ? '.jpg' : sourceExt.toLowerCase()||'.jpg';
    const readableBase = stripLegacyDownloadPrefixes(id, path.basename(sourceName, sourceExt).replace(/\s+/g, '_'));
    const variantSuffix =
      variant === 'original' ? 'original' : variant === 'retouched-original' ? 'retouched_original' : variant === 'large' ? 'large' : 'retouched'
    const filename = `${id}_v${versionNo}_${variantSuffix}_${readableBase}${ext}`;

    // Client-safe public downloads continue to route through watermarked client-render.
    if (clientSafe) {
      const renderMode = variant === 'client-original' ? 'download' : 'preview'
      const renderPath = `/api/photos/${id}/client-render?mode=${renderMode}&disposition=attachment`
      const upstream = await fetchSelfRender(request, renderPath, options?.headOnly ? 'HEAD' : 'GET')
      if (!upstream.ok) {
        const errorText = await upstream.text().catch(() => '')
        return Response.json({ error: errorText || `Watermarked download failed: ${upstream.status}` }, { status: 502 })
      }

      const contentType = upstream.headers.get("content-type") || "image/jpeg"
      return new Response(options?.headOnly ? null : upstream.body, {
        headers: {
          "Content-Type": contentType,
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
          "Cache-Control": "private, no-store",
          "X-Download-Variant": variant,
          "X-Download-Resolved-Version": String(versionNo),
          "X-Download-Resolved-Branch": branch,
          "X-Download-Watermarked": "true",
          ...(upstream.headers.get('x-image-source') ? { "X-Image-Source": upstream.headers.get('x-image-source')! } : {}),
          ...(upstream.headers.get('x-image-fallback') ? { "X-Image-Fallback": upstream.headers.get('x-image-fallback')! } : {}),
          ...(upstream.headers.get('x-watermark-fallback') ? { "X-Watermark-Fallback": upstream.headers.get('x-watermark-fallback')! } : {}),
        },
      })
    }

    // Admin backend download: strictly serve the exact requested file version directly from storage (unwatermarked, zero silent fallback).
    const exactFile = await readExactAdminFile(file, Boolean(options?.headOnly))
    if (!exactFile) {
      return Response.json(
        { error: `Requested ${variant} (v${versionNo} ${branch}) file is unavailable in storage` },
        { status: 404 },
      )
    }

    return new Response(options?.headOnly ? null : new Uint8Array(exactFile.buffer!), {
      status: 200,
      headers: {
        "Content-Type": exactFile.contentType,
        ...(exactFile.contentLength != null ? { "Content-Length": String(exactFile.contentLength) } : {}),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "private, no-store",
        "X-Download-Variant": variant,
        "X-Download-Resolved-Version": String(versionNo),
        "X-Download-Resolved-Branch": branch,
        "X-Download-Resolved-File-Id": String(file.id),
        "X-Download-Source": exactFile.source,
        "X-Download-Watermarked": "false",
      },
    })
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Internal server error" },
      { status: 500 }
    );
  }
}

export async function HEAD(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return resolveDownload(request, context, { headOnly: true });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return resolveDownload(request, context, { headOnly: false });
}
