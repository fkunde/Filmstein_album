import 'server-only'
import path from 'node:path'
import {Pool} from 'pg'
import type {ScratchBudget,ScratchReservation} from './mediaScratch'

let pool:Pool|undefined

/** Dedicated least-privilege PostgreSQL peer role; never falls back to TCP. */
export function createMediaScratchBudget():ScratchBudget {
  const host=process.env.SNAPFLARE_MEDIA_DB_SOCKET_DIR
  const database=process.env.SNAPFLARE_MEDIA_DB_NAME
  const port=Number(process.env.SNAPFLARE_MEDIA_DB_PORT || 5432)
  if(!host || !path.isAbsolute(host) || !database || !/^[a-zA-Z0-9_]+$/.test(database) || !Number.isInteger(port) || port<1 || port>65535) throw new Error('Invalid media scratch database configuration')
  pool ??= new Pool({host,database,port,user:'snapflare_media_worker',max:1,idleTimeoutMillis:10000,connectionTimeoutMillis:3000,statement_timeout:15000})
  const activePool=pool
  return {
    async reserve(r:ScratchReservation){const result=await activePool.query('select snapflare_media_scratch.reserve($1::uuid,$2::uuid,$3::int,$4::text,$5::text,$6::bigint,$7::bigint) as ok',[r.jobId,r.token,r.pid,r.namespace,r.workspace,r.sourceBytes,r.outputBytes]);return result.rows[0]?.ok===true},
    async release(jobId:string,token:string){const result=await activePool.query('select snapflare_media_scratch.release($1::uuid,$2::uuid) as ok',[jobId,token]);return result.rows[0]?.ok===true},
    async list(){const result=await activePool.query('select * from snapflare_media_scratch.list_reservations()');return result.rows.map(row=>({jobId:String(row.job_id),token:String(row.owner_token),pid:Number(row.owner_pid),namespace:String(row.pid_namespace),workspace:String(row.workspace),sourceBytes:Number(row.source_bytes),outputBytes:Number(row.output_bytes)}))},
  }
}
