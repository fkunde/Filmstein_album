import { uploadClaimsReady } from '@/lib/uploadClaimReadiness'
import {normalizeMark} from "@/lib/bridge"
import { isCanonicalOriginalSource } from '@/lib/r2CanonicalOriginal'
import { prepareCanonicalOriginal, signedCanonicalOriginalPut } from '@/lib/r2CanonicalOriginalServer'
import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

import { requireAdminApiAuth } from '@/lib/auth/session'
import { getProjectPermissionContext } from '@/lib/auth/projectPermissions'
import { createScopedLegacyClaimClient, supabase } from '@/lib/supabase/server'
import { r2 } from '@/lib/r2/client'
import { analyzeUploadMetadata, buildR2PublicUrl, buildUploadTempKey, createPlaceholderPhoto } from '@/lib/uploadDirect'

export async function POST(req: Request) {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    const body = await req.json().catch(() => null)
    const projectId = typeof body?.projectId === 'string' ? body.projectId.trim() : ''
    const folderId = typeof body?.folderId === 'string' && body.folderId.trim() ? body.folderId.trim() : null
    const fileName = typeof body?.fileName === 'string' ? body.fileName.trim() : ''
    const mimeType = typeof body?.mimeType === 'string' && body.mimeType.trim() ? body.mimeType.trim() : 'application/octet-stream'
    const fileSizeBytes = Number(body?.fileSizeBytes)
    const checksumSha256 = typeof body?.checksumSha256 === 'string' ? body.checksumSha256.trim().toLowerCase() : ''
    const requestedDisplayPreset = body?.displayPreset === 'original' || body?.displayPreset === '6000' || body?.displayPreset === '4000' || body?.displayPreset === '1600'
      ? body.displayPreset
      : '4000'
    // New claims, including requests from older clients, use the fixed HD policy.
    const displayPreset = '4000'
    const uploadDecision = body?.uploadDecision === 'overwrite' || body?.uploadDecision === 'skip' ? body.uploadDecision : null
    // Server-only canary gates one exact project without enabling all capable clients.
    // The usual authentication and project-management permission checks still apply.
    const canonicalTestProject = process.env.SNAPFLARE_R2_DIRECT_CANONICAL_TEST_PROJECT_ID
    const canonicalCanary = typeof canonicalTestProject === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(canonicalTestProject)
      && projectId === canonicalTestProject
    const canonicalRequested = body?.directCanonicalOriginal === true
      && (process.env.SNAPFLARE_R2_DIRECT_CANONICAL === 'enabled' || canonicalCanary)
    if(canonicalRequested && !/^[a-f0-9]{64}$/.test(checksumSha256))
      return Response.json({success:false,error:'Invalid original checksum'},{status:400})
    const requestId = typeof body?.requestId === 'string' ? body.requestId.trim().toLowerCase() : ''
    if (requestId && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)) return Response.json({success:false,error:'Invalid request ID'}, {status:400})

    if (!projectId || !fileName || !Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || !checksumSha256) {
      return Response.json({ success: false, error: 'Missing required upload init fields' }, { status: 400 })
    }

    const permission = await getProjectPermissionContext(auth, projectId)
    if (!permission.exists) {
      return Response.json({ success: false, error: 'Project not found' }, { status: 404 })
    }
    if (!permission.canManageProject) {
      return Response.json({ success: false, error: 'Forbidden' }, { status: 403 })
    }

    if (folderId) {
      const {data: folder,error} = await supabase.from('project_folders').select('id').eq('id',folderId).eq('project_id',projectId).maybeSingle()
      if (error || !folder) return Response.json({success:false,error:'Album unavailable'},{status:400})
    }
    if (!(await uploadClaimsReady(true))) return Response.json({success:false,error:'Upload safety guards unavailable'},{status:503})
    if (requestId) {
      const {data: existing, error: existingError} = await supabase.from('upload_sessions')
        .select('id,project_id,created_by_admin_user_id,file_name,file_size_bytes,checksum_sha256,mime_type,source_bucket_name,source_object_key,status,target_photo_id,classification,matched_photo_id,upload_decision,display_preset,folder_id')
        .eq('id',requestId).maybeSingle()
      if(existingError) return Response.json({success:false,error:'Session lookup failed'},{status:503})
      if(existing) {
        if(existing.project_id!==projectId || existing.created_by_admin_user_id!==auth.id || existing.file_name!==fileName || Number(existing.file_size_bytes)!==fileSizeBytes || existing.checksum_sha256!==checksumSha256 || existing.mime_type!==mimeType || (existing.display_preset!==displayPreset && existing.display_preset!==requestedDisplayPreset) || (existing.folder_id??null)!==folderId || (existing.upload_decision??null)!==uploadDecision || (body.expectedPhotoId && body.expectedPhotoId!==existing.matched_photo_id) || (body.nameDecision==='version' && existing.classification!=='retouch_upload'))
          return Response.json({success:false,error:'Request ID conflict'},{status:409})
        if(['uploaded','processing','completed'].includes(existing.status)) return Response.json({success:true,data:{sessionId:requestId,status:existing.status}})
        if(existing.status!=='initiated') return Response.json({success:false,error:'Upload session requires recovery'},{status:409})
        const oldKey=buildUploadTempKey({projectId,sessionId:requestId,fileName})
        if(existing.source_bucket_name!==process.env.R2_BUCKET_NAME || !existing.target_photo_id)
          return Response.json({success:false,code:'SESSION_INITIALIZING',error:'Upload session is initializing or requires recovery'},{status:409})
        // Replay derives the policy from the bound key, not today's flags.
        // A newly requested canonical session can recover a lost bind ACK.
        const canonical = isCanonicalOriginalSource(projectId,existing.target_photo_id,fileName,existing.source_object_key)
          || (canonicalRequested && !existing.source_object_key)
        let expectedKey=oldKey
        if(canonical){
          try{expectedKey=await prepareCanonicalOriginal(projectId,requestId,auth.id)}
          catch{return Response.json({success:false,error:'Canonical source unavailable; retry same session'},{status:503})}
          if(!isCanonicalOriginalSource(projectId,existing.target_photo_id,fileName,expectedKey) ||
            (existing.source_object_key && existing.source_object_key!==expectedKey))
            return Response.json({success:false,error:'Canonical binding changed'},{status:409})
        }else if(existing.source_object_key!==expectedKey)
          return Response.json({success:false,code:'SESSION_INITIALIZING',error:'Upload session is initializing or requires recovery'},{status:409})
        try {
          const head=await r2.send(new HeadObjectCommand({Bucket:existing.source_bucket_name,Key:expectedKey,...(canonical?{ChecksumMode:'ENABLED'}:{})}))
          if(Number(head.ContentLength)!==fileSizeBytes || (canonical && head.ChecksumSHA256!==Buffer.from(checksumSha256,'hex').toString('base64'))) return Response.json({success:false,error:'Existing upload size or checksum mismatch; recovery required'},{status:409})
          return Response.json({success:true,data:{sessionId:requestId,status:'initiated',needsComplete:true}})
        } catch (error) {
          const e=error as {$metadata?:{httpStatusCode?:number};name?:string}
          if(e.$metadata?.httpStatusCode!==404 && e.name!=='NotFound' && e.name!=='NoSuchKey') return Response.json({success:false,error:'Upload status unavailable'},{status:503})
        }
        if(canonical){
          const signed=await signedCanonicalOriginalPut(existing.source_bucket_name,expectedKey,checksumSha256)
          return Response.json({success:true,data:{sessionId:requestId,status:'initiated',...signed,method:'PUT'}})
        }
        const uploadUrl=await getSignedUrl(r2,new PutObjectCommand({Bucket:existing.source_bucket_name,Key:expectedKey,ContentType:mimeType}),{expiresIn:900})
        return Response.json({success:true,data:{sessionId:requestId,status:'initiated',uploadUrl,method:'PUT',headers:{'Content-Type':mimeType}}})
      }
    }
    const exactOverlapReply = (analysis: Awaited<ReturnType<typeof analyzeUploadMetadata>>) => {
      if (analysis.reason === 'exact checksum duplicate') {
        return Response.json({success:false,code:'EXACT_DUPLICATE',duplicateState:analysis.duplicateState ?? 'stored'}, {status:409})
      }
      if (analysis.duplicateState === 'in_progress') {
        return Response.json({success:false,code:'EXACT_UPLOAD_PENDING',error:'The identical file is currently transferring. Retry when it is confirmed.'}, {status:409})
      }
      return null
    }
    const normalizedAnalysis = await analyzeUploadMetadata({projectId,fileName,checksumSha256})
    const duplicateReply = exactOverlapReply(normalizedAnalysis)
    if (duplicateReply) return duplicateReply
    if (body.nameDecision === 'version' && (!body.expectedPhotoId || normalizedAnalysis.matchedPhotoId !== body.expectedPhotoId)) {
      return Response.json({success:false,error:'Review the matching original before uploading.'},{status:409})
    }
    if (normalizedAnalysis.reason === 'matched existing original filename' && body.nameDecision === 'separate') {
      normalizedAnalysis.classification = 'new_original'
      normalizedAnalysis.matchedPhotoId = null
      normalizedAnalysis.matchedVersionNo = null
    } else if (normalizedAnalysis.reason === 'matched existing original filename' && body.nameDecision === 'version' && normalizedAnalysis.matchedPhotoId && normalizedAnalysis.matchedPhotoId === body.expectedPhotoId) {
      normalizedAnalysis.classification = 'retouch_upload'
    }
    if (normalizedAnalysis.classification === 'retouch_upload' && normalizedAnalysis.matchedPhotoId !== body.expectedPhotoId) {
      return Response.json({success:false,error:'Review the matching original before uploading.'},{status:409})
    }
    if (uploadDecision && (uploadDecision !== 'overwrite' || normalizedAnalysis.classification !== 'duplicate_original' || !normalizedAnalysis.matchedPhotoId || normalizedAnalysis.matchedPhotoId !== body.expectedPhotoId)) {
      return Response.json({success:false,error:'Please check duplicate photos again.'},{status:409})
    }
    if (normalizedAnalysis.classification === 'invalid_retouch_reference') {
      return Response.json({ success: false, error: normalizedAnalysis.reason || 'Invalid retouch reference', data: normalizedAnalysis }, { status: 409 })
    }

    if (normalizedAnalysis.classification === 'duplicate_original' && uploadDecision !== 'overwrite') {
      return Response.json({
        success: false,
        error: 'Duplicate original requires overwrite confirmation before upload',
        code: 'DUPLICATE_NEEDS_DECISION',
        data: normalizedAnalysis,
      }, { status: 409 })
    }

    const uploadCategory = uploadDecision === 'overwrite'
      ? 'overwrite-original'
      : normalizedAnalysis.classification === 'retouch_upload'
        ? 'retouch'
        : null

    const shouldCreatePlaceholderPhoto = !uploadDecision
      && normalizedAnalysis.classification !== 'duplicate_original'
      && normalizedAnalysis.classification !== 'retouch_upload'
      && !normalizedAnalysis.matchedPhotoId

    const claimClient = uploadDecision === 'overwrite'
      ? createScopedLegacyClaimClient({projectId, checksum: checksumSha256, photoId: normalizedAnalysis.matchedPhotoId ?? null, directOverwrite: true})
      : supabase
    const { data: insertedSession, error: insertError } = await claimClient
      .from('upload_sessions')
      .insert([{
        ...(requestId ? { id: requestId } : {}),
        project_id: projectId,
        folder_id: folderId,
        target_photo_id: uploadDecision === 'overwrite' ? normalizedAnalysis.matchedPhotoId : normalizedAnalysis.classification === 'retouch_upload' ? normalizedAnalysis.matchedPhotoId : null,
        file_name: fileName,
        mime_type: mimeType,
        file_size_bytes: fileSizeBytes,
        checksum_sha256: checksumSha256,
        display_preset: displayPreset,
        upload_category: shouldCreatePlaceholderPhoto && body.publishAfterProcessing === true
          ? (body.publishMode === "immediate" || body.publishMode === "keepers" || body.publishMode === "retouch" ? "publish-" + body.publishMode : "publish-new")
          : uploadCategory,
        upload_decision: uploadDecision,
        classification: normalizedAnalysis.classification,
        upload_source: 'admin',
        customer_public_consent: null,
        matched_photo_id: normalizedAnalysis.matchedPhotoId,
        matched_version_no: normalizedAnalysis.matchedVersionNo,
        next_version_no: normalizedAnalysis.nextVersionNo,
        normalized_base_name: normalizedAnalysis.normalizedBaseName,
        reason: normalizedAnalysis.reason,
        source_bucket_name: process.env.R2_BUCKET_NAME!,
        created_by_admin_user_id: auth.id,
        warnings: [],
      }])
      .select('id')
      .single()

    if (insertError || !insertedSession) {
      if (insertError?.code === '23505') {
        if(requestId) {
          const {data: same}=await supabase.from('upload_sessions').select('id,created_by_admin_user_id').eq('id',requestId).maybeSingle()
          if(same?.created_by_admin_user_id===auth.id) return Response.json({success:false,code:'SESSION_INITIALIZING',error:'Upload session is initializing'}, {status:409})
        }
        // The atomic claim may race the analysis. Re-read the exact checksum
        // before deciding it is safe to skip; a different hash targeting the
        // same photo remains an actual conflict. Do not equate any 23505
        // (including a merely initiated claim) with a durable duplicate.
        const current = await analyzeUploadMetadata({projectId,fileName,checksumSha256})
        const overlapReply = exactOverlapReply(current)
        if(overlapReply) return overlapReply
        return Response.json({ success: false, code: 'UPLOAD_CONFLICT', error: 'An overlapping upload is already in progress. Try again after it completes.' }, { status: 409 })
      }
      return Response.json({ success: false, error: 'Failed to create upload session' }, { status: 500 })
    }

    let targetPhotoId = uploadDecision === 'overwrite'
      ? normalizedAnalysis.matchedPhotoId
      : normalizedAnalysis.classification === 'retouch_upload'
        ? normalizedAnalysis.matchedPhotoId
        : null

    if (shouldCreatePlaceholderPhoto) {
      try {
        targetPhotoId = await createPlaceholderPhoto({
          projectId,
          folderId: folderId,
          fileName,
          sessionId: insertedSession.id,
          uploadSource: 'admin',
          customerPublicConsent: null,
          isPublished: false,
          bridge:normalizeMark(body.bridge),
        })
      } catch (error) {
        await supabase.from('upload_sessions').delete().eq('id', insertedSession.id)
        return Response.json({ success: false, error: error instanceof Error ? error.message : 'Failed to create placeholder photo' }, { status: 500 })
      }
    }

    if (targetPhotoId) {
      const { error: bindTargetPhotoError } = await supabase
        .from('upload_sessions')
        .update({ target_photo_id: targetPhotoId })
        .eq('id', insertedSession.id)

      if (bindTargetPhotoError) {
        if (shouldCreatePlaceholderPhoto) {
          await supabase.from('photos').delete().eq('global_photo_id', targetPhotoId)
        }
        await supabase.from('upload_sessions').delete().eq('id', insertedSession.id)
        return Response.json({ success: false, error: bindTargetPhotoError.message }, { status: 500 })
      }
    }

    if(canonicalRequested){
      // A failure here may have committed the binding; never fall back to a
      // mutable PUT. The request ID provides bounded idempotent replay.
      let key:string
      try{key=await prepareCanonicalOriginal(projectId,insertedSession.id,auth.id)}
      catch{return Response.json({success:false,error:'Canonical source unavailable; retry same session'},{status:503})}
      if(!isCanonicalOriginalSource(projectId,targetPhotoId,fileName,key))return Response.json({success:false,error:'Invalid canonical binding'},{status:503})
      const signed=await signedCanonicalOriginalPut(process.env.R2_BUCKET_NAME!,key,checksumSha256)
      return Response.json({success:true,data:{sessionId:insertedSession.id,status:'initiated',...signed,method:'PUT',
        analysis:normalizedAnalysis,resolvedFolderId:folderId,matchedByPrefix:false}})
    }

    const objectKey = buildUploadTempKey({ projectId, sessionId: insertedSession.id, fileName })
    const uploadUrl = await getSignedUrl(r2, new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME!,
      Key: objectKey,
      ContentType: mimeType,
    }), { expiresIn: 900 })

    const sourcePublicUrl = buildR2PublicUrl(objectKey)
    const { error: updateError } = await supabase
      .from('upload_sessions')
      .update({ source_object_key: objectKey, source_public_url: sourcePublicUrl })
      .eq('id', insertedSession.id)

    if (updateError) {
      return Response.json({ success: false, error: updateError.message }, { status: 500 })
    }

    return Response.json({
      success: true,
      data: {
        sessionId: insertedSession.id,
        status: 'initiated',
        uploadUrl,
        method: 'PUT',
        objectKey,
        sourcePublicUrl,
        headers: {
          'Content-Type': mimeType,
        },
        analysis: normalizedAnalysis,
        resolvedFolderId: folderId,
        matchedByPrefix: false,
      },
    })
  } catch (error) {
    console.error('[upload/direct/init] error:', error)
    return Response.json({ success: false, error: error instanceof Error ? error.message : 'Server error' }, { status: 500 })
  }
}
