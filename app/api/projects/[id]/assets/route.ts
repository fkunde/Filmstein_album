import { promises as fs } from 'node:fs'
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { r2 } from '@/lib/r2/client'
import { supabase } from '@/lib/supabase/server'
import { requireAdminApiAuth } from '@/lib/auth/session'
import { getProjectPermissionContext } from '@/lib/auth/projectPermissions'
import { getLatestVersionFiles, type PhotoFileRow } from '@/lib/photoVersions'
import {
  buildAlbumAssetBuffer,
  COVER_INPUT_MAX_BYTES,
  parseCropRect,
  type AlbumPickableAssetType,
} from '@/lib/projectCover'
import { invalidateProjectReadCaches } from '@/lib/projectReadCache'
import { resolvePhotoPublicUrl } from '@/lib/resolvePhotoPublicUrl'
import {
  asAssetMap, mergeSplashPosterDuration, modifyProjectAssets, parseSplashPosterDuration, ProjectAssetMutationError,
} from '@/lib/projectAssetMutation'


const ALBUM_PICKABLE_ASSET_TYPES = new Set<AlbumPickableAssetType>(['cover', 'banner', 'splash_poster'])

const ASSET_RULES: Record<string, { maxBytes: number; mime: RegExp }> = {
  cover: { maxBytes: COVER_INPUT_MAX_BYTES, mime: /^image\/(jpeg|jpg|png|webp)$/i },
  banner: { maxBytes: 3 * 1024 * 1024, mime: /^image\/(jpeg|jpg|png|webp)$/i },
  splash_poster: { maxBytes: 5 * 1024 * 1024, mime: /^image\/(jpeg|jpg|png|webp)$/i },
  loading_gif: { maxBytes: 10 * 1024 * 1024, mime: /^image\/gif$/i },
  watermark_logo: { maxBytes: 5 * 1024 * 1024, mime: /^(image\/png|image\/svg\+xml)$/i },
}

type RouteContext = { params: Promise<{ id: string }> }

async function readPhotoFileBuffer(fileRow: PhotoFileRow): Promise<Buffer> {
  const provider = String(fileRow.storage_provider || '')
  const objectKey = String(fileRow.object_key || '')

  if (provider === 'local' && objectKey) {
    try {
      const readLocal: (p: string) => Promise<Buffer> = fs.readFile
      return await readLocal(objectKey)
    } catch {
      // Fall through to public URL
    }
  }

  if (provider === 'r2' && objectKey) {
    const bucket = String(fileRow.bucket_name || process.env.R2_BUCKET_NAME || '')
    const base = (
      process.env.R2_PUBLIC_BASE_URL ||
      process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL ||
      ''
    ).replace(/\/+$/, '')
    const key = base && objectKey.startsWith(`${base}/`) ? objectKey.slice(base.length + 1) : objectKey
    if (bucket && key && !key.startsWith('http://') && !key.startsWith('https://')) {
      try {
        const res = await r2.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
        if (res.Body) {
          const bytes = await res.Body.transformToByteArray()
          return Buffer.from(bytes)
        }
      } catch {
        // Fall through to HTTP fetch
      }
    }
  }

  const publicUrl = resolvePhotoPublicUrl(fileRow as Record<string, unknown>)
  if (publicUrl && (publicUrl.startsWith('http://') || publicUrl.startsWith('https://'))) {
    const resp = await fetch(publicUrl, { cache: 'no-store' })
    if (resp.ok) {
      return Buffer.from(await resp.arrayBuffer())
    }
  }

  throw new Error('Unable to read album photo source')
}

async function updateProjectAssets(
  projectId: string,
  change: (previous: Record<string, unknown>) => Record<string, unknown>,
  additional: Record<string, unknown> = {},
) {
  await modifyProjectAssets(
    async () => {
      const { data, error } = await supabase.from('projects')
        .select('project_assets').eq('id', projectId).maybeSingle()
      if (error) throw new Error(error.message)
      return data
    },
    async (previous, next) => {
      const update = supabase.from('projects')
        .update({ ...additional, project_assets: next }).eq('id', projectId)
      // PostgreSQL compares JSONB structurally; encode rather than interpolating into raw SQL.
      const guarded = previous === null
        ? update.is('project_assets', null)
        : update.eq('project_assets', JSON.stringify(previous))
      const { data, error } = await guarded.select('id').maybeSingle()
      if (error) throw new Error(error.message)
      return data !== null
    },
    change,
  )
  invalidateProjectReadCaches(projectId)
}

export async function PATCH(req: Request, context: RouteContext) {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth
  try {
    const { id } = await context.params
    const permission = await getProjectPermissionContext(auth, id)
    if (!permission.exists) {
      return Response.json({ success: false, error: 'Project not found' }, { status: 404 })
    }
    if (!permission.canManageProject) {
      return Response.json({ success: false, error: 'Forbidden' }, { status: 403 })
    }
    const durationSeconds = parseSplashPosterDuration(await req.json().catch(() => null))
    await updateProjectAssets(id, previous => mergeSplashPosterDuration(previous, durationSeconds))
    return Response.json({ success: true, data: { assetType: 'splash_poster', durationSeconds } })
  } catch (error) {
    if (error instanceof ProjectAssetMutationError) {
      return Response.json({ success: false, error: error.message }, { status: error.status })
    }
    return Response.json({ success: false, error: 'Unable to update poster duration' }, { status: 500 })
  }
}

async function saveProjectAssetRecord(params: {
  projectId: string
  assetType: string
  buffer: Buffer
  contentType: string
  ext: string
  fileName: string
  sourcePhotoId?: string
}) {
  const key = `projects/${params.projectId}/assets/${params.assetType}${params.ext}`
  await r2.send(new PutObjectCommand({
    Bucket: process.env.R2_BUCKET_NAME!,
    Key: key,
    Body: params.buffer,
    ContentType: params.contentType,
  }))

  const base = (process.env.R2_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL || '').replace(/\/+$/, '')
  const url = `${base}/${key}`

  const versionToken = new Date().toISOString()
  await updateProjectAssets(params.projectId, projectAssets => {
    const nextAsset: Record<string, unknown> = {
      ...asAssetMap(projectAssets[params.assetType]),
      url,
      file_name: params.fileName,
      mime_type: params.contentType || null,
      file_size_bytes: params.buffer.length,
      version_token: versionToken,
    }
    if (params.sourcePhotoId) {
      nextAsset.source_photo_id = params.sourcePhotoId
    } else {
      delete nextAsset.source_photo_id
    }
    return { ...projectAssets, [params.assetType]: nextAsset }
  }, params.assetType === 'cover' ? { cover_url: url } : {})

  return {
    assetType: params.assetType,
    url,
    fileName: params.fileName,
    mimeType: params.contentType,
    size: params.buffer.length,
    versionToken,
    ...(params.sourcePhotoId ? { sourcePhotoId: params.sourcePhotoId } : {}),
  }
}

export async function POST(req: Request, context: RouteContext) {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    const { id } = await context.params
    const permission = await getProjectPermissionContext(auth, id)
    if (!permission.exists) {
      return Response.json({ success: false, error: 'Project not found' }, { status: 404 })
    }
    if (!permission.canManageProject) {
      return Response.json({ success: false, error: 'Forbidden' }, { status: 403 })
    }

    const contentTypeHeader = (req.headers.get('content-type') || '').toLowerCase()

    // Mode 1: Pick an existing photo inside the album (or recrop current asset) as cover, banner, or splash poster
    if (contentTypeHeader.includes('application/json')) {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
      const assetType = String(body.assetType || 'cover') as AlbumPickableAssetType
      const photoId = String(body.photoId || '').trim()
      const recropCurrent = body.recropCurrent === true
      const crop = parseCropRect(body.crop)

      if (!ALBUM_PICKABLE_ASSET_TYPES.has(assetType) || (!photoId && !recropCurrent)) {
        return Response.json({ success: false, error: 'Invalid album asset selection request' }, { status: 400 })
      }

      if (recropCurrent && !photoId) {
        if (!crop) {
          return Response.json({ success: false, error: 'Missing crop coordinates' }, { status: 400 })
        }
        const { data: projectRow, error: projectErr } = await supabase
          .from('projects')
          .select('project_assets')
          .eq('id', id)
          .maybeSingle()
        if (projectErr) {
          return Response.json({ success: false, error: projectErr.message }, { status: 500 })
        }
        const assetsMap =
          projectRow?.project_assets && typeof projectRow.project_assets === 'object'
            ? (projectRow.project_assets as Record<string, Record<string, unknown>>)
            : {}
        const existingAsset = assetsMap[assetType]
        const rawUrl = typeof existingAsset?.url === 'string' ? existingAsset.url.trim() : ''
        if (!rawUrl) {
          return Response.json({ success: false, error: 'Existing asset not found' }, { status: 404 })
        }

        const publicBase = (process.env.R2_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL || '').replace(/\/+$/, '')
        const key = publicBase && rawUrl.startsWith(`${publicBase}/`)
          ? rawUrl.slice(publicBase.length + 1)
          : `projects/${id}/assets/${assetType}${String(existingAsset?.file_name || '').includes('.') ? String(existingAsset.file_name).slice(String(existingAsset.file_name).lastIndexOf('.')) : '.jpg'}`

        const obj = await r2.send(new GetObjectCommand({ Bucket: process.env.R2_BUCKET_NAME!, Key: key }))
        if (!obj.Body) {
          return Response.json({ success: false, error: 'Existing asset body missing' }, { status: 404 })
        }
        const rawBuffer = Buffer.from(await obj.Body.transformToByteArray())
        const compressed = await buildAlbumAssetBuffer(rawBuffer, assetType, crop)
        const prevFileName = typeof existingAsset?.file_name === 'string' && existingAsset.file_name.trim()
          ? existingAsset.file_name.replace(/\.[^.]+$/, '')
          : assetType
        const data = await saveProjectAssetRecord({
          projectId: id,
          assetType,
          buffer: compressed.buffer,
          contentType: compressed.mimeType,
          ext: '.jpg',
          fileName: `${prevFileName}.jpg`,
        })
        return Response.json({ success: true, data: { ...data, width: compressed.width, height: compressed.height } })
      }

      const [{ data: photoRow, error: photoErr }, { data: fileRows, error: filesErr }] = await Promise.all([
        supabase
          .from('photos')
          .select('global_photo_id')
          .eq('project_id', id)
          .eq('global_photo_id', photoId)
          .is('metadata->>bin_id', null)
          .maybeSingle(),
        supabase
          .from('photo_files')
          .select('id, photo_id, branch_type, version_no, file_name, original_file_name, object_key, storage_provider, bucket_name, processing_meta')
          .eq('photo_id', photoId)
          .is('processing_meta->>bin_id', null),
      ])

      if (photoErr || filesErr) {
        return Response.json({ success: false, error: (photoErr || filesErr)?.message || 'Query failed' }, { status: 500 })
      }
      if (!photoRow) {
        return Response.json({ success: false, error: 'Photo not found in this album' }, { status: 404 })
      }

      const typedFiles = (fileRows ?? []) as PhotoFileRow[]
      const latest = getLatestVersionFiles(typedFiles)
      const sourceFile =
        latest?.byBranch.display ??
        latest?.byBranch.original ??
        latest?.byBranch.thumb ??
        typedFiles[0]
      if (!sourceFile) {
        return Response.json({ success: false, error: 'Photo file unavailable' }, { status: 404 })
      }

      const rawBuffer = await readPhotoFileBuffer(sourceFile)
      const compressed = await buildAlbumAssetBuffer(rawBuffer, assetType, crop)
      const baseName = String(sourceFile.original_file_name || sourceFile.file_name || photoId).replace(/\.[^.]+$/, '')
      const data = await saveProjectAssetRecord({
        projectId: id,
        assetType,
        buffer: compressed.buffer,
        contentType: compressed.mimeType,
        ext: '.jpg',
        fileName: `${baseName}_${assetType}.jpg`,
        sourcePhotoId: photoId,
      })

      return Response.json({ success: true, data: { ...data, width: compressed.width, height: compressed.height } })
    }

    // Mode 2: Standard file upload (cover, banner, and splash_poster support optional user crop)
    const form = await req.formData()
    const file = form.get('file') as File | null
    const assetType = String(form.get('assetType') || '')
    const rawCropField = form.get('crop')
    let parsedCrop = null
    if (typeof rawCropField === 'string' && rawCropField.trim()) {
      try {
        parsedCrop = parseCropRect(JSON.parse(rawCropField))
      } catch {
        parsedCrop = null
      }
    }

    if (!file || !ASSET_RULES[assetType]) {
      return Response.json({ success: false, error: 'Invalid asset upload request' }, { status: 400 })
    }

    const rule = ASSET_RULES[assetType]
    // Allow larger source images when cropping server-side so photographers can upload camera JPEGs directly
    const effectiveMaxBytes =
      parsedCrop && ALBUM_PICKABLE_ASSET_TYPES.has(assetType as AlbumPickableAssetType)
        ? COVER_INPUT_MAX_BYTES
        : rule.maxBytes
    if (file.size > effectiveMaxBytes) {
      return Response.json({ success: false, error: 'File too large' }, { status: 400 })
    }
    if (!rule.mime.test(file.type || '')) {
      return Response.json({ success: false, error: 'Invalid file type' }, { status: 400 })
    }

    const rawBuffer = Buffer.from(await file.arrayBuffer())

    if (
      assetType === 'cover' ||
      (parsedCrop && ALBUM_PICKABLE_ASSET_TYPES.has(assetType as AlbumPickableAssetType))
    ) {
      const compressed = await buildAlbumAssetBuffer(rawBuffer, assetType as AlbumPickableAssetType, parsedCrop)
      const baseName = (file.name || assetType).replace(/\.[^.]+$/, '')
      const data = await saveProjectAssetRecord({
        projectId: id,
        assetType,
        buffer: compressed.buffer,
        contentType: compressed.mimeType,
        ext: '.jpg',
        fileName: `${baseName}.jpg`,
      })
      return Response.json({ success: true, data: { ...data, width: compressed.width, height: compressed.height } })
    }

    const ext = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.')) : ''
    const data = await saveProjectAssetRecord({
      projectId: id,
      assetType,
      buffer: rawBuffer,
      contentType: file.type || 'application/octet-stream',
      ext,
      fileName: file.name,
    })

    return Response.json({ success: true, data })
  } catch (error) {
    if (error instanceof ProjectAssetMutationError) {
      return Response.json({ success: false, error: error.message }, { status: error.status })
    }
    return Response.json({ success: false, error: error instanceof Error ? error.message : 'Server error' }, { status: 500 })
  }
}
