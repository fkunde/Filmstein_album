import { findFolderByCustomerUploadToken } from '@/lib/folderSettings'
import { HeadObjectCommand } from '@aws-sdk/client-s3'

import { r2 } from '@/lib/r2/client'
import { supabase } from '@/lib/supabase/server'

export async function POST(req: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const folder = await findFolderByCustomerUploadToken((await context.params).token)
    if (!folder) return Response.json({ success: false }, { status: 404 })
    const body = await req.json().catch(() => null)
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
    if (!sessionId) {
      return Response.json({ success: false, error: 'Missing sessionId' }, { status: 400 })
    }

    const { data: session, error: sessionError } = await supabase
      .from('upload_sessions')
      .select('id, target_photo_id, file_name, source_bucket_name, source_object_key, file_size_bytes, status, upload_source, classification, upload_decision, matched_photo_id')
      .eq('id', sessionId)
      .eq('upload_source', 'customer_qr').eq('project_id', folder.project_id).eq('folder_id', folder.id)
      .maybeSingle()

    if (sessionError) {
      return Response.json({ success: false, error: sessionError.message }, { status: 500 })
    }
    if (!session) {
      return Response.json({ success: false, error: 'Upload session not found' }, { status: 404 })
    }
    if (session.status === 'completed' || session.status === 'processing' || session.status === 'uploaded') {
      return Response.json({ success: true, data: { sessionId, status: session.status } })
    }
    if (!session.source_bucket_name || !session.source_object_key) {
      return Response.json({ success: false, error: 'Upload source is missing' }, { status: 400 })
    }

    const head = await r2.send(new HeadObjectCommand({
      Bucket: String(session.source_bucket_name),
      Key: String(session.source_object_key),
    }))
    const remoteSize = Number(head.ContentLength ?? 0)
    if (remoteSize <= 0 || remoteSize !== Number(session.file_size_bytes)) {
      return Response.json({ success: false, error: `Uploaded object size mismatch (${remoteSize} != ${session.file_size_bytes})` }, { status: 409 })
    }

    const { data: marked, error: markUploadedError } = await supabase
      .from('upload_sessions')
      .update({ status: 'uploaded', processing_error: null })
      .eq('id', sessionId).eq('status','initiated').select('status').maybeSingle()
    if (!markUploadedError && !marked) {
      const {data: current} = await supabase.from('upload_sessions').select('status').eq('id',sessionId).maybeSingle()
      if (current && ['uploaded','processing','completed'].includes(current.status)) return Response.json({success:true,data:{sessionId,status:current.status}})
      return Response.json({success:false,error:'Upload state changed'},{status:409})
    }

    if (markUploadedError) {
      return Response.json({ success: false, error: markUploadedError.message }, { status: 500 })
    }


    return Response.json({ success: true, data: { sessionId, status: 'uploaded', acceptedForBackgroundProcessing: true } })
  } catch (error) {
    return Response.json({ success: false, error: error instanceof Error ? error.message : 'Server error' }, { status: 500 })
  }
}
