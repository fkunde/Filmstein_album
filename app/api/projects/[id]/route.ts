import { invalidateProjectReadCaches, projectReadCache } from '@/lib/projectReadCache'
import {shortCache,type Snapshot} from "@/lib/photoPolling"
import {createHash} from "node:crypto"
import { supabase } from '@/lib/supabase/server'
import { mapRowToProject } from '@/lib/mapProject'
import { requireAdminApiAuth } from '@/lib/auth/session'
import { getProjectPermissionContext } from '@/lib/auth/projectPermissions'
import { mapRowToPhoto } from '@/lib/mapPhoto'
import { getFirstVersionFiles, getFirstVersionNo, getLatestVersionFiles, getLatestVersionNo, groupPhotoFilesByVersion, type PhotoFileRow } from '@/lib/photoVersions'
import { DeleteObjectCommand } from '@aws-sdk/client-s3'
import { r2 } from '@/lib/r2/client'
import fs from 'node:fs/promises'
import { buildLegacyCopyFromPhotoFile } from '@/lib/photoFileCopies'
import { getWatermarkVersionSignature } from '@/lib/clientWatermark'
import { extractFolderShareAccessConfig, extractProjectShareAccessConfig, hashSharePassword, isFolderShareAccessGranted, isProjectShareAccessGranted } from '@/lib/shareAccess'
import { reconcileStalePendingUploads, runDirectUploadProcessingBatch } from '@/lib/uploadDirect'

type RouteContext = { params: Promise<{ id: string }> }

type FileRow = PhotoFileRow

async function pages<T>(read:(start:number,end:number)=>PromiseLike<{data:T[]|null;error:{message:string}|null}>){
  const rows:T[]=[]
  for(let offset=0;;offset+=500){
    const {data,error}=await read(offset,offset+499)
    if(error)return {data:[],error}
    rows.push(...(data??[]))
    if(!data||data.length<500)return {data:rows,error:null}
  }
}

const snapshots=shortCache<Snapshot[]>(2000)

async function statusRows(id:string,ids:string[]){
  const query=supabase.from("photos")
    .select("global_photo_id,updated_at,state:metadata->pending_upload->>status")
    .eq("project_id",id).is("metadata->>bin_id",null).order("global_photo_id")
  if(ids.length)query.in("global_photo_id",ids)
  const {data,error}=await pages((a,b)=>query.range(a,b))
  if(error)throw Error(error.message)
  if(data.some(row=>row.state==="uploaded")){
    void runDirectUploadProcessingBatch(3,id).catch(()=>console.error("Upload processing unavailable"))
  }
  const staleCutoff=Date.now()-15*60_000
  if(data.some(row=>row.state&&row.state!=="failed"&&row.updated_at&&Date.parse(row.updated_at)<staleCutoff)){
    void reconcileStalePendingUploads(id).catch(()=>undefined)
  }
  return data as Snapshot[]
}


async function readPhotos(id:string,subset:string[],publishedOnly:boolean) {
    let photosQuery = supabase
      .from('photos')
      .select('global_photo_id, project_id, folder_id, original_file_id, retouched_file_id, star_rating, color_label, status, metadata, updated_at, is_published, upload_source, customer_public_consent, print_code, print_count, last_printed_at')
      .is("metadata->>bin_id",null)
      .eq('project_id', id).order('global_photo_id')

    if(subset.length)photosQuery=photosQuery.in("global_photo_id",subset)
    if (publishedOnly) {
      photosQuery = photosQuery.eq('is_published', true)
    }

    const { data,error }=await pages((start,end)=>photosQuery.range(start,end))
    if(error)throw new Error(error.message)
    return data ?? []
}

async function readFiles(photoIds:string[]) {
    const rows: FileRow[] = []
    for(let i=0;i<photoIds.length;i+=150){
      const { data: fileRows, error: filesError } = await pages((start,end)=>supabase
        .from('photo_files')
        .select('id, photo_id, file_name, original_file_name, exif, width, height, file_size_bytes, object_key, storage_provider, created_at, branch_type, version_no, processing_meta')
        .is("processing_meta->>bin_id",null)
        .in('photo_id', photoIds.slice(i,i+150)).order('id').range(start,end))

      if (filesError) throw new Error(filesError.message)

      for (const row of (fileRows ?? []) as FileRow[]) {
        rows.push(row)
      }
    }

    return rows
}

async function readAdminTagsAndMarks(id: string, photoIds: string[]) {
  const adminTags: Array<{ photo_id: string; color: string | null }> = []
  const clientMarks: Array<{ photo_id: string; viewer_session_id: string | null; created_at: string | null }> = []
  for (let i = 0; i < photoIds.length; i += 150) {
    const chunk = photoIds.slice(i, i + 150)
    const [adminTagsResult, clientMarksResult] = await Promise.all([
      supabase
        .from('photo_admin_color_tags')
        .select('photo_id, color')
        .eq('project_id', id)
        .in('photo_id', chunk),
      supabase
        .from('photo_client_marks')
        .select('photo_id, viewer_session_id, created_at')
        .eq('project_id', id)
        .in('photo_id', chunk),
    ])
    if (adminTagsResult.error) throw new Error(adminTagsResult.error.message)
    if (clientMarksResult.error) throw new Error(clientMarksResult.error.message)
    for (const row of adminTagsResult.data ?? []) adminTags.push(row as { photo_id: string; color: string | null })
    for (const row of clientMarksResult.data ?? []) clientMarks.push(row as { photo_id: string; viewer_session_id: string | null; created_at: string | null })
  }
  return { adminTags, clientMarks }
}

async function readAdminLibrary(id:string) {
  const photos=await readPhotos(id,[],false)
  const photoIds=photos.map(row=>row.global_photo_id)
  const [files, tagsAndMarks]=await Promise.all([
    readFiles(photoIds),
    readAdminTagsAndMarks(id, photoIds),
  ])
  return {photos,files,adminTags:tagsAndMarks.adminTags,clientMarks:tagsAndMarks.clientMarks}
}
const adminReads=projectReadCache<Awaited<ReturnType<typeof readAdminLibrary>>>()

async function libraryVersion(id:string) {
  const {data,count,error}=await supabase.from('photos')
    .select('updated_at',{count:'exact'}).eq('project_id',id)
    .is("metadata->>bin_id",null)
    .order('updated_at',{ascending:false}).limit(1)
  if(error || count===null)throw new Error('Photo version unavailable')
  return {count,latest:data?.[0]?.updated_at??null}
}

export async function GET(req: Request, context: RouteContext) {
  try {
    const { id } = await context.params
    const url = new URL(req.url)
    const publishedOnly = url.searchParams.get('publishedOnly') === 'true'

    const subset=publishedOnly?[]:url.searchParams.getAll("photo")
    if(subset.length>100||subset.some(v=>!v||v.length>100))return Response.json({}, {status:400})
    const isSnapshot = !publishedOnly && url.searchParams.get("snapshot") === "1"
    let cachedProjectRow: Record<string, unknown> | null = null
    if (!publishedOnly) {
      const auth = await requireAdminApiAuth()
      if (auth instanceof Response) return auth
      const permission = await getProjectPermissionContext(auth, id, { includeProjectRow: !isSnapshot })
      if (!permission.exists) {
        return Response.json({ success: false, error: 'Not found' }, { status: 404 })
      }
      if (!permission.canAccessProject) {
        return Response.json({ success: false, error: 'Forbidden' }, { status: 403 })
      }
      cachedProjectRow = permission.projectRow ?? null
    }
    if(isSnapshot){
      const rows=await snapshots(JSON.stringify([id,subset]),()=>statusRows(id,subset))
      return Response.json({rows},{headers:{"Cache-Control":"private, no-store"}})
    }
    const viewerSessionId = url.searchParams.get('viewerSessionId')?.trim() || null

    let projectRow = cachedProjectRow
    if (!projectRow) {
      const { data: fetchedProjectRow, error: projectError } = await supabase
        .from('projects')
        .select('*')
        .eq('id', id)
        .maybeSingle()

      if (projectError) {
        return Response.json(
          { success: false, error: projectError.message },
          { status: 500 },
        )
      }
      projectRow = fetchedProjectRow as Record<string, unknown> | null
    }

    if (!projectRow) {
      return Response.json({ success: false, error: 'Not found' }, { status: 404 })
    }

    const shareAccess = extractProjectShareAccessConfig(projectRow.visual_settings)
    if (publishedOnly && shareAccess.paused) return Response.json({ success: false, paused: true }, { status: 403 })
    const requiresProjectPassword = publishedOnly && shareAccess.enabled === true && Boolean(shareAccess.password_hash)
    const projectUnlocked = !requiresProjectPassword || isProjectShareAccessGranted(req, id, shareAccess.password_hash!)

    if (publishedOnly && !projectUnlocked) {
      const project = mapRowToProject(projectRow as Record<string, unknown>)
      project.photoCount = 0
      return Response.json({
        success: true,
        data: {
          project,
          photos: [],
          access: {
            requiresProjectPassword: true,
            projectUnlocked: false,
          },
        },
      })
    }

    const checking=publishedOnly&&url.searchParams.get("liveCheck")==="1"
    if(checking){
      const token=req.headers.get("x-gallery-viewer")
      if(token&&/^[a-f0-9-]{36}$/i.test(token)){
        const viewer_hash=createHash("sha256").update(id+token).digest("hex")
        await supabase.from("live_viewers").upsert({project_id:id,viewer_hash,last_seen:new Date().toISOString()},{onConflict:"project_id,viewer_hash"})
      }
    }

    if(checking){
      const query=supabase.from("photos").select("global_photo_id,folder_id,pending:metadata->pending_upload->>status")
        .eq("project_id",id).eq("is_published",true).is("metadata->>bin_id",null).order("global_photo_id")
      const [photos,folders]=await Promise.all([
        pages((a,b)=>query.range(a,b)),
        supabase.from("project_folders").select("id,access_mode,password_hash").eq("project_id",id)
      ])
      if(photos.error||folders.error)return Response.json({}, {status:503})
      const accessById=new Map(folders.data.map(f=>[f.id,extractFolderShareAccessConfig(f)]))
      const ids=photos.data.filter(row=>{
        if(row.pending&&row.pending!=="failed")return false
        const access=row.folder_id?accessById.get(row.folder_id):null
        if(!access||access.access_mode==="public")return true
        return access.access_mode!=="hidden"&&(!access.password_hash||isFolderShareAccessGranted(req,id,row.folder_id,access.password_hash))
      }).map(row=>row.global_photo_id)
      return Response.json({ids},{headers:{"Cache-Control":"private, no-store"}})
    }

    // Shared albums must always evaluate current publication and folder
    // visibility. Subset requests already have a separate incremental path.
    const library = !publishedOnly && !subset.length
      ? await adminReads(id,()=>libraryVersion(id),()=>readAdminLibrary(id),url.searchParams.get("fresh")==="1")
      : null
    const rawPhotoRows = library?.photos ?? await readPhotos(id,subset,publishedOnly)
    const {data:folderRows,error:folderRowsError} = publishedOnly
      ? await supabase.from('project_folders').select('id, access_mode, password_hash').eq('project_id',id)
      : {data:[],error:null}
    if (folderRowsError) {
      return Response.json(
        { success: false, error: folderRowsError.message },
        { status: 500 },
      )
    }

    const folderAccessById = new Map((folderRows ?? []).map((folder) => [folder.id, extractFolderShareAccessConfig(folder)]))
    const photoRows = (rawPhotoRows ?? []).filter((row) => {
      const metadata = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? row.metadata as Record<string, unknown>
        : null
      const pendingUpload = metadata?.pending_upload && typeof metadata.pending_upload === 'object'
        ? metadata.pending_upload as Record<string, unknown>
        : null

      if (publishedOnly && pendingUpload && typeof pendingUpload.status === 'string' && pendingUpload.status !== 'failed') {
        return false
      }

      if (!publishedOnly || !row.folder_id) return true
      const access = folderAccessById.get(row.folder_id)
      if (!access || access.access_mode === 'public') return true
      if (access.access_mode === 'hidden') return false
      if (!access.password_hash) return true
      return isFolderShareAccessGranted(req, id, row.folder_id, access.password_hash)
    })



    const hasPendingPlaceholder = photoRows.some((row) => {
      const metadata = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? row.metadata as Record<string, unknown>
        : null
      const pendingUpload = metadata?.pending_upload
      return Boolean(pendingUpload && typeof pendingUpload === 'object')
    })

    if (hasPendingPlaceholder && !publishedOnly && !subset.length && photoRows.some(row=>row.metadata?.pending_upload?.status==="uploaded")) {
      void runDirectUploadProcessingBatch(3,id).catch((error) => {
        console.error('[projects/:id] placeholder batch trigger failed:', error)
      })
    }

    const staleCutoffMs = Date.now() - 15 * 60_000
    const hasStalePlaceholder = !publishedOnly && photoRows.some((row) => {
      const metadata = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? row.metadata as Record<string, unknown>
        : null
      const pendingUpload = metadata?.pending_upload && typeof metadata.pending_upload === 'object'
        ? metadata.pending_upload as Record<string, unknown>
        : null
      const status = typeof pendingUpload?.status === 'string' ? pendingUpload.status : null
      if (!status || status === 'failed') return false
      const updatedMs = typeof row.updated_at === 'string' ? Date.parse(row.updated_at) : NaN
      return Number.isFinite(updatedMs) && updatedMs < staleCutoffMs
    })
    if (hasStalePlaceholder) {
      void reconcileStalePendingUploads(id).catch(() => undefined)
    }

    const photoIds = photoRows.map((row) => row.global_photo_id)

    const filesByPhotoId = new Map<string, FileRow[]>()
    for(const row of library?.files ?? await readFiles(photoIds)){
      const list=filesByPhotoId.get(row.photo_id)??[]
      list.push(row)
      filesByPhotoId.set(row.photo_id,list)
    }

    const project = mapRowToProject(projectRow as Record<string, unknown>)
    const watermarkVersionSignature = getWatermarkVersionSignature(project)

    const adminColorTagsByPhotoId = new Map<string, string[]>()
    const clientMarkCounts = new Map<string, number>()
    const clientMarkDetailsByPhotoId = new Map<string, Array<{ viewer_session_id: string; created_at: string; label: string }>>()
    const clientMarkedPhotoIds = new Set<string>()

    if (photoIds.length > 0) {
      const tagsAndMarks = library
        ? { adminTags: library.adminTags, clientMarks: library.clientMarks }
        : await readAdminTagsAndMarks(id, photoIds)

      if (viewerSessionId) {
        for (let i = 0; i < photoIds.length; i += 150) {
          const viewerMarksResult = await supabase
            .from('photo_client_marks')
            .select('photo_id')
            .eq('project_id', id)
            .eq('viewer_session_id', viewerSessionId)
            .in('photo_id', photoIds.slice(i, i + 150))
          if (viewerMarksResult.error) {
            return Response.json({ success: false, error: viewerMarksResult.error.message }, { status: 500 })
          }
          for (const row of viewerMarksResult.data ?? []) {
            clientMarkedPhotoIds.add(row.photo_id)
          }
        }
      }

      for (const row of tagsAndMarks.adminTags) {
        const list = adminColorTagsByPhotoId.get(row.photo_id) ?? []
        if (typeof row.color === 'string') list.push(row.color)
        adminColorTagsByPhotoId.set(row.photo_id, list)
      }

      for (const row of tagsAndMarks.clientMarks) {
        clientMarkCounts.set(row.photo_id, (clientMarkCounts.get(row.photo_id) ?? 0) + 1)
        const list = clientMarkDetailsByPhotoId.get(row.photo_id) ?? []
        const viewerSessionId = typeof row.viewer_session_id === 'string' ? row.viewer_session_id : ''
        const shortId = viewerSessionId ? viewerSessionId.slice(0, 8) : 'unknown'
        list.push({
          viewer_session_id: viewerSessionId,
          created_at: typeof row.created_at === 'string' ? row.created_at : '',
          label: `viewer:${shortId}`,
        })
        clientMarkDetailsByPhotoId.set(row.photo_id, list)
      }
    }

    const photos = (photoRows ?? []).map((row) => {
      const fileRows = filesByPhotoId.get(row.global_photo_id) ?? []
      const latestVersion = getLatestVersionFiles(fileRows)
      const firstVersion = getFirstVersionFiles(fileRows)
      const versionCount = groupPhotoFilesByVersion(fileRows).length

      const mapped = mapRowToPhoto({
        ...(row as Record<string, unknown>),
        star_rating: publishedOnly ? 0 : row.star_rating,
        color_label: publishedOnly ? null : row.color_label,
        metadata: publishedOnly ? null : row.metadata,
        admin_color_tags: publishedOnly ? [] : adminColorTagsByPhotoId.get(row.global_photo_id) ?? [],
        client_mark_count: clientMarkCounts.get(row.global_photo_id) ?? 0,
        client_mark_details: publishedOnly ? [] : clientMarkDetailsByPhotoId.get(row.global_photo_id) ?? [],
        client_marked: clientMarkedPhotoIds.has(row.global_photo_id),
        latest_original_file: latestVersion?.byBranch.original ?? null,
        latest_thumb_file: latestVersion?.byBranch.thumb ?? null,
        latest_display_file: latestVersion?.byBranch.display ?? null,
        latest_client_preview_file: latestVersion?.byBranch.client_preview ?? null,
        first_original_file: firstVersion?.byBranch.original ?? firstVersion?.byBranch.raw ?? null,
        project_watermark_signature: watermarkVersionSignature,
        version_count: versionCount,
        latest_version_no: getLatestVersionNo(fileRows),
        first_version_no: getFirstVersionNo(fileRows),
      })
      const original=firstVersion?.byBranch.original??firstVersion?.byBranch.raw
      return publishedOnly?mapped:{...mapped,capture:original?.exif?.capture}
    })
    project.photoCount = photos.length

    const payload = JSON.stringify({
      success: true,
      data: {
        project,
        photos,
        access: {
          requiresProjectPassword,
          projectUnlocked,
        },
      },
    })
    const etag = `W/"${createHash('sha256').update(payload).digest('base64url').slice(0, 24)}"`
    const ifNoneMatch = req.headers.get('if-none-match')
    if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': 'private, no-cache',
        },
      })
    }

    return new Response(payload, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ETag: etag,
        'Cache-Control': 'private, no-cache',
      },
    })
  } catch {
    return Response.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}

export async function PATCH(req: Request, context: RouteContext) {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    const { id } = await context.params
    const permission = await getProjectPermissionContext(auth, id)
    if (!permission.exists) {
      return Response.json({ success: false, error: 'Not found' }, { status: 404 })
    }
    if (!permission.canManageProject) {
      return Response.json({ success: false, error: 'Forbidden' }, { status: 403 })
    }
    const body = await req.json()

    const { data: existingProjectRow, error: existingProjectError } = await supabase
      .from('projects')
      .select('ftp_ingest, visual_settings')
      .eq('id', id)
      .maybeSingle()

    if (existingProjectError) {
      return Response.json({ success: false, error: existingProjectError.message }, { status: 500 })
    }

    const updates: Record<string, unknown> = {}
    if (typeof body.name === 'string' && body.name.trim()) updates.name = body.name.trim()
    if (typeof body.client_name === 'string') updates.client_name = body.client_name.trim()
    if (typeof body.type === 'string') updates.type = body.type
    if (typeof body.status === 'string') updates.status = body.status
    if (typeof body.description === 'string') updates.description = body.description.trim()
    if (typeof body.cover_url === 'string') updates.cover_url = body.cover_url.trim()
    if (body.ftp_ingest && typeof body.ftp_ingest === 'object') {
      const existingFtpIngest = (existingProjectRow?.ftp_ingest && typeof existingProjectRow.ftp_ingest === 'object')
        ? existingProjectRow.ftp_ingest as Record<string, unknown>
        : {}
      updates.ftp_ingest = {
        ...existingFtpIngest,
        ...(body.ftp_ingest as Record<string, unknown>),
        project_code: id,
      }
    }
    if (body.project_assets && typeof body.project_assets === 'object') updates.project_assets = body.project_assets
    if (body.visual_settings && typeof body.visual_settings === 'object') {
      const incomingVisualSettings = body.visual_settings as Record<string, unknown>
      const existingVisualSettings = (existingProjectRow?.visual_settings && typeof existingProjectRow.visual_settings === 'object')
        ? existingProjectRow.visual_settings as Record<string, unknown>
        : {}
      const existingShareAccess = extractProjectShareAccessConfig(existingVisualSettings)
      const incomingShareAccess = incomingVisualSettings.share_access && typeof incomingVisualSettings.share_access === 'object'
        ? incomingVisualSettings.share_access as Record<string, unknown>
        : null

      const shareAccessEnabled = incomingShareAccess?.enabled === true
      const nextPasswordRaw = typeof incomingShareAccess?.password === 'string' ? incomingShareAccess.password.trim() : ''
      const nextShareAccess = incomingShareAccess
        ? {
            paused: incomingShareAccess.paused ?? existingShareAccess.paused,
            enabled: shareAccessEnabled,
            password_hash: shareAccessEnabled
              ? (nextPasswordRaw
                  ? hashSharePassword(nextPasswordRaw)
                  : (existingShareAccess.password_hash || ''))
              : undefined,
          }
        : existingShareAccess

      if (incomingShareAccess && shareAccessEnabled && !nextShareAccess.password_hash) {
        return Response.json({ success: false, error: 'Project password is required when password protection is enabled' }, { status: 400 })
      }

      updates.visual_settings = {
        ...existingVisualSettings,
        ...incomingVisualSettings,
        share_access: incomingShareAccess ? nextShareAccess : existingVisualSettings.share_access,
      }
    }

    if (Object.keys(updates).length === 0) {
      return Response.json({ success: false, error: 'No fields to update' }, { status: 400 })
    }

    updates.visual_settings = {
      ...(updates.visual_settings ?? existingProjectRow?.visual_settings ?? {}) as Record<string, unknown>,
      last_edited_at: new Date().toISOString(),
    }
    const settings=updates.visual_settings as Record<string,unknown>
    if(settings.live_state==="paused"&&typeof body.visual_settings?.auto_publish!=="boolean")settings.auto_publish=false
    delete settings.live_state
    const { data, error } = await supabase
      .from('projects')
      .update(updates)
      .eq('id', id)
      .select()
      .maybeSingle()

    if (error) {
      return Response.json({ success: false, error: error.message }, { status: 500 })
    }

    if (!data) {
      return Response.json({ success: false, error: 'Not found' }, { status: 404 })
    }

    invalidateProjectReadCaches(id)
    await supabase.from("project_events").insert({project_id:id,actor:auth.username,action:body.visual_settings?.watermark?"watermark":"settings"})
    return Response.json({ success: true, data })
  } catch {
    return Response.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}

export async function DELETE(_req: Request, context: RouteContext) {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    const { id } = await context.params
    const permission = await getProjectPermissionContext(auth, id)
    if (!permission.exists) {
      return Response.json({ success: false, error: 'Not found' }, { status: 404 })
    }
    if (!permission.canDeleteProject) {
      return Response.json({ success: false, error: 'Forbidden' }, { status: 403 })
    }

    const { data: fileRows, error: fileError } = await supabase
      .from('photo_files')
      .select('id, object_key, storage_provider, bucket_name, file_copies:photo_file_copies(id, photo_file_id, storage_provider, bucket_name, storage_key, status, checksum_verified, size_bytes, size_verified, is_primary_read_source, last_verified_at, last_error, created_at, updated_at)')
      .in('photo_id', (
        await supabase.from('photos').select('global_photo_id').eq('project_id', id)
      ).data?.map((row) => row.global_photo_id) ?? [])

    if (fileError) {
      return Response.json({ success: false, error: fileError.message }, { status: 500 })
    }

    for (const file of fileRows ?? []) {
      const copies = Array.isArray(file.file_copies) && file.file_copies.length > 0
        ? file.file_copies
        : [buildLegacyCopyFromPhotoFile(file)].filter(Boolean)
      for (const copy of copies) {
        if (!copy?.storage_key) continue
        if (copy.storage_provider === 'r2' && copy.bucket_name) {
          const base = (process.env.R2_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL || '').replace(/\/+$/, '')
          const key = base && copy.storage_key.startsWith(base + '/') ? copy.storage_key.slice(base.length + 1) : copy.storage_key
          try {
            await r2.send(new DeleteObjectCommand({ Bucket: copy.bucket_name, Key: key }))
          } catch {}
        } else if (copy.storage_provider === 'local') {
          try {
            await fs.rm(copy.storage_key, { force: true })
          } catch {}
        }
      }
    }

    const { data: projectRow } = await supabase
      .from('projects')
      .select('project_assets, cover_url')
      .eq('id', id)
      .maybeSingle()

    const projectAssets = (projectRow?.project_assets ?? {}) as Record<string, { url?: string }>
    const assetUrls = [projectRow?.cover_url, projectAssets.cover?.url, projectAssets.banner?.url, projectAssets.splash_poster?.url, projectAssets.loading_gif?.url, projectAssets.watermark_logo?.url].filter(Boolean) as string[]
    const publicBase = (process.env.R2_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL || '').replace(/\/+$/, '')
    for (const url of assetUrls) {
      if (process.env.R2_BUCKET_NAME && publicBase && url.startsWith(`${publicBase}/`)) {
        const key = url.slice(publicBase.length + 1)
        try {
          await r2.send(new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key }))
        } catch {}
      }
    }

    await supabase.from('photo_files').delete().in('photo_id', (
      await supabase.from('photos').select('global_photo_id').eq('project_id', id)
    ).data?.map((row) => row.global_photo_id) ?? [])
    await supabase.from('photos').delete().eq('project_id', id)
    await supabase.from('folders').delete().eq('project_id', id)
    await supabase.from('ftp_ingest_import_jobs').delete().eq('project_id', id)
    const { error: deleteProjectError } = await supabase.from('projects').delete().eq('id', id)

    if (deleteProjectError) {
      return Response.json({ success: false, error: deleteProjectError.message }, { status: 500 })
    }

    invalidateProjectReadCaches(id)
    return Response.json({ success: true })
  } catch (error) {
    return Response.json({ success: false, error: error instanceof Error ? error.message : 'Server error' }, { status: 500 })
  }
}
