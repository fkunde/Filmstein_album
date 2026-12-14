import type { SupabaseClient } from '@supabase/supabase-js'

type Action =
  | { action: 'claim'; hash: string; limit: number }
  | { action: 'finish'; hash: string; items: unknown[] }
  | { action: 'enqueue'; id: string; file: string }
  | { action: 'status'; id: string; revision: string | null }
  | { action: 'pair'; id: string; hash: string }
  | { action: 'stop' | 'retry'; id: string }

export type { Action }

// The site checks project permissions before signing a command. No client-provided
// table names, filters, URLs or SQL cross this boundary.
export async function executeBlink(db: SupabaseClient, command: Action) {
  if (command.action === 'claim' || command.action === 'finish') {
    const { data, error } = command.action === 'claim'
      ? await db.rpc('blink_claim', { p_hash: command.hash, p_limit: command.limit })
      : await db.rpc('blink_finish', { p_hash: command.hash, p_items: command.items })
    if (error) throw error
    return data
  }
  const { id } = command
  if (!id) throw Error('Missing project')
  switch (command.action) {
    case 'status': {
      const { data, error } = await db.from('blink_projects').select('last_seen,revision').eq('project_id', id).maybeSingle()
      if (error) throw error
      if (!data) return { enabled: false, checks: [] }
      const summary = { enabled: true, revision: data.revision, online: Date.parse(data.last_seen) > Date.now() - 120000 }
      if (command.revision === data.revision) return summary
      const checks = []
      for (let start = 0; ; start += 500) {
        const page = await db.from('blink_checks').select('file_id,state,boxes,source')
          .eq('project_id', id).order('file_id').range(start, start + 499)
        if (page.error) throw page.error
        checks.push(...page.data)
        if (page.data.length < 500) break
      }
      return { ...summary, checks }
    }
    case 'pair': {
      const { error } = await db.from('blink_projects').upsert({
        project_id: id, token_hash: command.hash, last_seen: null, scanned_at: null, revision: crypto.randomUUID(),
      })
      if (error) throw error
      break
    }
    case 'stop': {
      const { error } = await db.from('blink_projects').delete().eq('project_id', id)
      if (error) throw error
      break
    }
    case 'retry': {
      const { error } = await db.from('blink_checks').update({ state: 'queued', attempts: 0, available_at: new Date().toISOString() })
        .eq('project_id', id).eq('state', 'failed')
      if (error) throw error
      const refresh = await db.from('blink_projects').update({ revision: crypto.randomUUID() }).eq('project_id', id)
      if (refresh.error) throw refresh.error
      break
    }
    case 'enqueue': {
      const { error } = await db.rpc('blink_enqueue', { p_project: id, p_file: command.file })
      if (error) throw error
      break
    }
    default: throw Error('Unknown command')
  }
  return true
}
