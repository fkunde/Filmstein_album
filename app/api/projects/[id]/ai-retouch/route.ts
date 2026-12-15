import { pendingPhotoIds } from '@/lib/automaticRetouch'
import { requireAdminApiAuth } from '@/lib/auth/session'
import { getProjectPermissionContext } from '@/lib/auth/projectPermissions'
import {
  checkRetouchServiceHealth,
  cullAndRetouchProjectPhotos,
  extractProjectAiRetouchConfig,
  retouchSinglePhoto,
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

export async function GET(_req: Request, context: RouteContext) {
  const auth = await requireAdminApiAuth()
  if (auth instanceof Response) return auth

  try {
    const { id } = await context.params
    const permission = await getProjectPermissionContext(auth, id, { includeProjectRow: true })
    if (!permission.exists) return Response.json({ success: false, error: 'Not found' }, { status: 404 })
    if (!permission.canAccessProject)
      return Response.json({ success: false, error: 'Forbidden' }, { status: 403 })

    const [serviceHealth, pending, stats] = await Promise.all([
      checkRetouchServiceHealth(),
      pendingPhotoIds(id),
      photoStats(id),
    ])
    const config = extractProjectAiRetouchConfig(permission.projectRow?.visual_settings)
    return Response.json(
      { success: true, serviceHealth, config, stats: { ...stats, pending: pending.size } },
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

    const body = (await req.json()) as Record<string, unknown>
    const action = String(body.action || '')
    const existingVisual = asRecord(permission.projectRow?.visual_settings) ?? {}
    const currentConfig = extractProjectAiRetouchConfig(existingVisual)

    if (action === 'save_config') {
      const nextConfig = extractProjectAiRetouchConfig({
        ai_retouch: { ...currentConfig, ...(asRecord(body.config) ?? {}) },
      })
      const nextVisual = {
        ...existingVisual,
        ai_retouch: nextConfig,
        last_edited_at: new Date().toISOString(),
      }
      const { error } = await supabase.from('projects').update({ visual_settings: nextVisual }).eq('id', id)
      if (error) return Response.json({ success: false, error: error.message }, { status: 500 })
      invalidateProjectReadCaches(id)
      return Response.json({ success: true, config: nextConfig })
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

    const pending = await pendingPhotoIds(id)
    if (Array.isArray(body.photoIds) && body.photoIds.some((pid) => pending.has(pid))) {
      return Response.json({ success: false, error: 'Photos are already queued.' }, { status: 409 })
    }
    if (action === 'revert_photos') {
      const photoIds = Array.isArray(body.photoIds)
        ? body.photoIds.filter((v): v is string => typeof v === 'string' && v.length > 0)
        : []
      if (photoIds.length === 0)
        return Response.json({ success: false, error: 'No photoIds provided' }, { status: 400 })
      const results = []
      for (const pid of photoIds.slice(0, 50)) {
        results.push(await revertPhotoAiRetouch({ projectId: id, photoId: pid }))
      }
      return Response.json({
        success: true,
        revertedCount: results.filter((r) => r.reverted).length,
        results,
      })
    }

    const effectiveConfig = body.config
      ? extractProjectAiRetouchConfig({ ai_retouch: { ...currentConfig, ...(asRecord(body.config) ?? {}) } })
      : currentConfig

    const health = await checkRetouchServiceHealth()
    if (!health.online) {
      return Response.json(
        {
          success: false,
          error: `本地 AI 修图服务未启动 (${health.baseUrl})。请先运行 retouch_service 后重试。`,
          serviceHealth: health,
        },
        { status: 503 },
      )
    }

    const requestedIds = Array.isArray(body.photoIds)
      ? [...new Set(body.photoIds.filter((v): v is string => typeof v === 'string' && v.length > 0))]
      : []
    const screening = action === 'cull_and_retouch'
    const limit = screening ? 40 : 30
    const targetIds = requestedIds.slice(0, limit)
    if (!Array.isArray(body.photoIds) && (screening || action === 'retouch_photos')) {
      // Keep looking past queued and hidden items, including in albums larger than one API page.
      const pageSize = 100
      for (let offset = 0; targetIds.length < limit; offset += pageSize) {
        const { data, error } = await supabase
          .from('photos')
          .select('global_photo_id,decision:metadata->ai_cull->>status')
          .eq('project_id', id)
          .is('metadata->>bin_id', null)
          .not('original_file_id', 'is', null)
          .or('upload_source.is.null,upload_source.neq.customer_qr')
          .is(screening ? 'metadata->ai_cull->>status' : 'metadata->ai_retouch->>engine_version', null)
          .order('updated_at')
          .order('global_photo_id')
          .range(offset, offset + pageSize - 1)
        if (error) throw error
        for (const row of data) {
          if (pending.has(row.global_photo_id) || row.decision?.startsWith('CULLED_')) continue
          targetIds.push(row.global_photo_id)
          if (targetIds.length === limit) break
        }
        if (data.length < pageSize) break
      }
    }

    if (action === 'retouch_photos') {
      const results = []
      const errors: Array<{ photoId: string; error: string }> = []
      for (const pid of targetIds.slice(0, 30)) {
        try {
          results.push(
            await retouchSinglePhoto({
              projectId: id,
              photoId: pid,
              config: effectiveConfig,
              sessionId: `project-${id}`,
            }),
          )
        } catch (err) {
          errors.push({ photoId: pid, error: err instanceof Error ? err.message : 'Retouch failed' })
        }
      }
      return Response.json({
        success: true,
        processed: results.length,
        results,
        errors,
      })
    }

    if (action === 'cull_and_retouch') {
      const summary = await cullAndRetouchProjectPhotos({
        projectId: id,
        photoIds: targetIds.slice(0, 40),
        config: effectiveConfig,
        autoRetouchWinners: body.autoRetouchWinners !== false,
        forceRetouch: body.forceRetouch === true,
      })
      return Response.json({ success: true, summary })
    }

    return Response.json({ success: false, error: `Unsupported action: ${action}` }, { status: 400 })
  } catch (err) {
    return Response.json(
      { success: false, error: err instanceof Error ? err.message : 'Server error' },
      { status: 500 },
    )
  }
}
