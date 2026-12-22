import 'server-only'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import type { Action } from '../../supabase/functions/snapflare-blink/ops.ts'

let pool: Pool | undefined
function getPool() {
  const host=process.env.SNAPFLARE_BLINK_DB_SOCKET_DIR
  const database=process.env.SNAPFLARE_BLINK_DB_NAME
  const port=Number(process.env.SNAPFLARE_BLINK_DB_PORT || 5432)
  if(!host || !path.isAbsolute(host) || !database || !/^[a-zA-Z0-9_]+$/.test(database) || !Number.isInteger(port) || port<1 || port>65535) throw new Error('Invalid internal Blink database configuration')
  pool ??= new Pool({host,database,port,user:'snapflare_blink_worker',max:1,idleTimeoutMillis:10000,connectionTimeoutMillis:3000,statement_timeout:10000})
  return pool
}
export async function executeBlinkDirect(command: Action):Promise<unknown> {
  const db=getPool()
  if(command.action==='claim') return (await db.query('select public.blink_claim($1,$2) as result',[command.hash,command.limit])).rows[0].result
  if(command.action==='finish') return (await db.query('select public.blink_finish($1,$2::jsonb) as result',[command.hash,JSON.stringify(command.items)])).rows[0].result
  if(!command.id) throw new Error('Missing project')
  if(command.action==='enqueue') { await db.query('select public.blink_enqueue($1::uuid,$2::uuid)',[command.id,command.file]);return true }
  if(command.action==='pair') { await db.query('insert into public.blink_projects (project_id,token_hash,last_seen,scanned_at,revision) values ($1::uuid,$2,null,null,$3::uuid) on conflict (project_id) do update set token_hash=excluded.token_hash,last_seen=null,scanned_at=null,revision=excluded.revision',[command.id,command.hash,randomUUID()]);return true }
  if(command.action==='stop') { await db.query('delete from public.blink_projects where project_id=$1::uuid',[command.id]);return true }
  if(command.action==='retry') {const c=await db.connect();try{await c.query('begin');await c.query("update public.blink_checks set state='queued',attempts=0,available_at=now() where project_id=$1::uuid and state='failed'",[command.id]);await c.query('update public.blink_projects set revision=$2::uuid where project_id=$1::uuid',[command.id,randomUUID()]);await c.query('commit');return true}catch(e){await c.query('rollback');throw e}finally{c.release()}}
  if(command.action==='status') {const p=(await db.query('select last_seen,revision from public.blink_projects where project_id=$1::uuid',[command.id])).rows[0];if(!p)return {enabled:false,checks:[]};const summary={enabled:true,revision:p.revision,online:p.last_seen!=null && new Date(p.last_seen).getTime()>Date.now()-120000};if(command.revision===p.revision)return summary;const checks=(await db.query('select file_id,state,boxes,source from public.blink_checks where project_id=$1::uuid order by file_id',[command.id])).rows;return {...summary,checks}}
  throw new Error('Unknown command')
}
