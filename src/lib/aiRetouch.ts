import {DEFAULT_AI_RETOUCH_CONFIG,extractProjectAiRetouchConfig} from './aiRetouchConfig'
import {invalidateProjectReadCaches} from './projectReadCache'
import {getPullWorkerStatus} from './retouchWorkerStore'
import {supabase} from './supabase/server'
export {DEFAULT_AI_RETOUCH_CONFIG,extractProjectAiRetouchConfig}

export async function checkRetouchServiceHealth(){
  const disabled=process.env.SNAPFLARE_RETOUCH_DISABLED==='1'
  const state=getPullWorkerStatus()
  return {...state,online:!disabled && state.online,disabled,baseUrl:'mac-worker',mode:'pull',
    availablePresets:['clean_tech_cool','natural_commercial','clean_editorial']}
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export async function revertPhotoAiRetouch(params: {
  actor: string
  projectId: string
  photoId: string
}): Promise<{ photoId: string; reverted: boolean }> {
  const [{ data: photoRow }, { data: fileRows }] = await Promise.all([
    supabase
      .from('photos')
      .select('global_photo_id, metadata, original_file_id')
      .eq('project_id', params.projectId)
      .eq('global_photo_id', params.photoId)
      .maybeSingle(),
    supabase
      .from('photo_files')
      .select('id, branch_type, version_no, processing_meta')
      .is('processing_meta->>bin_id', null)
      .eq('photo_id', params.photoId),
  ])

  if (!photoRow || !fileRows || asRecord(photoRow.metadata)?.bin_id) return { photoId: params.photoId, reverted: false }

  const aiFiles = fileRows.filter((row) => asRecord(row.processing_meta)?.derived_from === 'ai_retouch')
  if (aiFiles.length === 0) return { photoId: params.photoId, reverted: false }

  const remaining = fileRows.filter((row) => asRecord(row.processing_meta)?.derived_from !== 'ai_retouch')
  remaining.sort((a, b) => Number(b.version_no) - Number(a.version_no))
  const fallbackDisplay =
    remaining.find((r) => r.branch_type === 'display') ??
    remaining.find((r) => r.branch_type === 'original') ??
    null

  const versions = [...new Set(aiFiles.map(row => Number(row.version_no)))]
  if (!remaining.some(row => row.branch_type === 'original') ||
      remaining.some(row => versions.includes(Number(row.version_no)))) throw new Error('Mixed photo versions')
  const { error: archiveError } = await supabase.rpc('project_photo_action', {
    p_project: params.projectId, p_actor: params.actor, p_action: 'trash',
    p_items: versions.map(version => ({photo: params.photoId, version})), p_folder: null,
  })
  if (archiveError) throw archiveError
  const existingMeta = { ...(asRecord(photoRow.metadata) ?? {}) }
  delete existingMeta.ai_retouch

  const { error: updateError } = await supabase
    .from('photos')
    .update({
      retouched_file_id: fallbackDisplay?.id ?? photoRow.original_file_id ?? null,
      metadata: existingMeta,
      updated_at: new Date().toISOString(),
    })
    .eq('global_photo_id', params.photoId)
    .eq('project_id', params.projectId)
    .select('global_photo_id').single()
  if (updateError) throw new Error(updateError.message)

  invalidateProjectReadCaches(params.projectId)
  return { photoId: params.photoId, reverted: true }
}
