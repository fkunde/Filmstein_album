import { enqueueManual, pendingPhotoIds, photoQueueStatus, cancelPhotoJobs } from '@/lib/automaticRetouch'
import { requireAdminApiAuth } from '@/lib/auth/session'
import { getProjectPermissionContext } from '@/lib/auth/projectPermissions'
import {
  checkRetouchServiceHealth,
  extractProjectAiRetouchConfig,
  revertPhotoAiRetouch,
} from '@/lib/aiRetouch'
import { invalidateProjectReadCaches } from '@/lib/projectReadCache'
import { supabase } from '@/lib/supabase/server'

type RouteContext = { params: Promise<{ id: string }> }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

async function photoStats(projectId: string) {
  const stats = { total: 0, retouched: 0, culledBlink: 0, culledBlur: 0, culledDuplicate: 0, selectedBest: 0 }
  const pageSize = 500
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from('photos')
      .select('engine:metadata->ai_retouch->>engine_version,decision:metadata->ai_cull->>status')
      .eq('project_id', projectId)
      .is('metadata->>bin_id', null)
      .order('global_photo_id')
      .range(offset, offset + pageSize - 1)
    if (error) throw error
    stats.total += data.length
    for (const { engine, decision } of data) {
      if (engine) stats.retouched++
      if (decision === 'CULLED_BLINK') stats.culledBlink++
      else if (decision === 'CULLED_BLUR') stats.culledBlur++
      else if (decision === 'CULLED_DUPLICATE') stats.culledDuplicate++
      else if (decision === 'SELECTED_BEST' || decision === 'SELECTED_BEST_FALLBACK') stats.selectedBest++
    }
    if (data.length < pageSize) return stats
  }
}

export async function GET(req: Request, context: RouteContext) {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    const { id } = await context.params
    const permission = await getProjectPermissionContext(auth, id, { includeProjectRow: true })
    if (!permission.exists) return Response.json({ success: false, error: 'Not found' }, { status: 404 })
    if (!permission.canAccessProject)
      return Response.json({ success: false, error: 'Forbidden' }, { status: 403 })

    const query = new URL(req.url).searchParams
    const progressOnly = query.get('progress') === '1'
    const [serviceHealth, queue, stats] = await Promise.all([
      checkRetouchServiceHealth(),
      photoQueueStatus(id, query.get('queue') === '1'),
      progressOnly ? null : photoStats(id),
    ])
    const config = extractProjectAiRetouchConfig(permission.projectRow?.visual_settings)
    return Response.json(
      { success: true, serviceHealth, config, basicAvailable:process.env.SNAPFLARE_THUMBNAIL_QUALITY_PRECHECK !== 'false', stats: { ...stats, pending: queue.pending }, runs: queue.runs, pendingIds: queue.pendingIds, jobs: queue.jobs },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return Response.json(
      { success: false, error: err instanceof Error ? err.message : 'Server error' },
      { status: 500 },
    )
  }
}

export async function POST(req: Request, context: RouteContext) {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    const { id } = await context.params
    const permission = await getProjectPermissionContext(auth, id, { includeProjectRow: true })
    if (!permission.exists) return Response.json({ success: false, error: 'Not found' }, { status: 404 })
    if (!permission.canManageProject)
      return Response.json({ success: false, error: 'Forbidden' }, { status: 403 })

    // No album control operation accepts an image. Bound chunked bodies too.
    const reader=req.body?.getReader()
    if(!reader)return Response.json({success:false,error:'Missing metadata'},{status:400})
    const parts:Uint8Array[]=[]
    let size=0
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      size+=value.byteLength
      if(size>256*1024){
        await reader.cancel().catch(()=>{})
        return Response.json({success:false,error:'Too many photo IDs'},{status:413})
      }
      parts.push(value)
    }
    const raw=Buffer.concat(parts).toString('utf8')
    if(/image_base64|json_b64/i.test(raw))return Response.json({success:false,error:'Images not accepted'},{status:415})
    let body: Record<string, unknown>
    try {body=JSON.parse(raw)}
    catch {return Response.json({success:false,error:'Invalid metadata'},{status:400})}
    if(!asRecord(body))return Response.json({success:false,error:'Invalid metadata'},{status:400})
    const action = String(body.action || '')
    if (process.env.SNAPFLARE_RETOUCH_DISABLED === '1' &&
        ['retouch_photos', 'cull_and_retouch', 'save_config'].includes(action)) {
      return Response.json({ success: false, error: 'Processing is paused on this server.' }, { status: 503 })
    }
    const existingVisual = asRecord(permission.projectRow?.visual_settings) ?? {}
    const currentConfig = extractProjectAiRetouchConfig({ai_retouch: existingVisual.ai_retouch})

    if (action === 'cancel_pending' || action === 'clear_pending') {
      const ids = body.photoIds
      if (action === 'cancel_pending' && (!Array.isArray(ids) || !ids.length ||
          ids.some(pid => typeof pid !== 'string' || !pid.trim()))) {
        return Response.json({success:false,error:'Invalid photoIds'},{status:400})
      }
      if (action === 'clear_pending' && ids !== undefined)
        return Response.json({success:false,error:'Invalid clear request'},{status:400})
      const result = await cancelPhotoJobs(id, action === 'clear_pending' ? null : [...new Set<string>(ids as string[])])
      return Response.json({success:true,...result})
    }

    if (action === 'save_basic_screening') {
      if (body.enabled === true && process.env.SNAPFLARE_THUMBNAIL_QUALITY_PRECHECK === 'false') return Response.json({success:false,error:'Basic screening is paused on this server.'},{status:503})
      if (typeof body.enabled !== 'boolean') return Response.json({success:false,error:'Invalid screening setting'},{status:400})
      const nextVisual = {...existingVisual, ai_retouch:{...asRecord(existingVisual.ai_retouch),basic_screen_on_upload:body.enabled},last_edited_at:new Date().toISOString()}
      const {error}=await supabase.from('projects').update({visual_settings:nextVisual}).eq('id',id)
      if(error)return Response.json({success:false,error:error.message},{status:500})
      invalidateProjectReadCaches(id)
      return Response.json({success:true,config:extractProjectAiRetouchConfig(nextVisual)})
    }

    if (action === 'save_config') {
      const proposed = asRecord(body.config) ?? {}
      // Existing smart opt-ins stay configured on disconnect; new enables need a live Mac.
      if(proposed.cull_on_upload === true && !currentConfig.cull_on_upload && !(await checkRetouchServiceHealth()).online)
        return Response.json({success:false,error:'Mac engine offline',code:'AI_WORKER_OFFLINE'},{status:409})
      // Basic screening is independent and only edited through its narrow action.
      const {basic_screen_on_upload: _basic, ...smartPatch}=proposed
      const nextConfig = extractProjectAiRetouchConfig({
        ai_retouch: { ...currentConfig, ...smartPatch },
      })
      const nextVisual = {
        ...existingVisual,
        ai_retouch: nextConfig,
        last_edited_at: new Date().toISOString(),
      }
      const { error } = await supabase.from('projects').update({ visual_settings: nextVisual }).eq('id', id)
      if (error) return Response.json({ success: false, error: error.message }, { status: 500 })
      invalidateProjectReadCaches(id)
      return Response.json({ success: true, config: extractProjectAiRetouchConfig(nextVisual) })
    }

    if (action === 'restore_culled') {
      const photoId = String(body.photoId || '')
      if (!photoId) return Response.json({ success: false, error: 'Missing photoId' }, { status: 400 })
      const { data: row } = await supabase
        .from('photos')
        .select('metadata')
        .eq('project_id', id)
        .eq('global_photo_id', photoId)
        .maybeSingle()
      const meta = asRecord(row?.metadata) ?? {}
      const prevCull = asRecord(meta.ai_cull) ?? {}
      const nextMeta = {
        ...meta,
        ai_cull: { ...prevCull, status: 'RESTORED_MANUAL', restored_at: new Date().toISOString() },
      }
      const { error } = await supabase
        .from('photos')
        .update({ is_published: true, metadata: nextMeta, updated_at: new Date().toISOString() })
        .eq('project_id', id)
        .eq('global_photo_id', photoId)
      if (error) return Response.json({ success: false, error: error.message }, { status: 500 })
      invalidateProjectReadCaches(id)
      return Response.json({ success: true, photoId })
    }

    if (action !== 'retouch_photos' && action !== 'cull_and_retouch' && action !== 'revert_photos')
      return Response.json({ success: false, error: 'Unsupported action' }, { status: 400 })

    // Omitting photoIds explicitly targets the album. An empty or malformed
    // selection must never turn into a request to process every photo.
    const ids = body.photoIds
    if (ids !== undefined && (!Array.isArray(ids) || !ids.length ||
        ids.some(pid => typeof pid !== 'string' || !pid.trim()))) {
      return Response.json({ success: false, error: 'Invalid photoIds' }, { status: 400 })
    }
    const requestedIds = Array.isArray(ids) ? [...new Set<string>(ids)] : undefined
    const screening = action === 'cull_and_retouch'
    const effectiveConfig = body.config
      ? extractProjectAiRetouchConfig({ ai_retouch: { ...currentConfig, ...(asRecord(body.config) ?? {}) } })
      : currentConfig

    if (screening || action==='retouch_photos') {
      if (!(await checkRetouchServiceHealth()).online)
        return Response.json({success:false,error:'Mac engine offline',code:'AI_WORKER_OFFLINE'},{status:503})
      const result = await enqueueManual({
        projectId: id,
        config: effectiveConfig,
        cull: screening,
        retouch: !screening || body.autoRetouchWinners !== false,
        forceRetouch: body.forceRetouch === true,
      }, requestedIds)
      return Response.json({ success: true, ...result }, { status: result.queued ? 202 : 200 })
    }

    const pending = await pendingPhotoIds(id)
    if (requestedIds?.some(pid => pending.has(pid)))
      return Response.json({ success: false, error: 'Photos are already queued.' }, { status: 409 })
    if (action === 'revert_photos') {
      const photoIds = requestedIds ?? []
      if (photoIds.length === 0)
        return Response.json({ success: false, error: 'No photoIds provided' }, { status: 400 })
      const results = []
      for (const pid of photoIds) {
        try {
          results.push(await revertPhotoAiRetouch({ actor: auth.username, projectId: id, photoId: pid }))
        } catch {
          results.push({photoId: pid, reverted: false})
        }
      }
      return Response.json({
        success: true,
        revertedCount: results.filter((r) => r.reverted).length,
        results,
      })
    }

  } catch (err) {
    return Response.json(
      { success: false, error: err instanceof Error ? err.message : 'Server error' },
      { status: 500 },
    )
  }
}
