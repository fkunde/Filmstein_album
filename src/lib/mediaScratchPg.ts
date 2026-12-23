import 'server-only'
import type {Client} from 'pg'
import type {ScratchBudget,ScratchReservation} from './mediaScratch'

/** One serialized consumer, one peer session (also owns the singleton lock).
 * Reserve/release are independent autocommit statements; no TX spans R2 I/O. */
export function createMediaScratchBudget(client:Client):ScratchBudget {
  return {
    async reserve(r:ScratchReservation){const result=await client.query('select snapflare_media_scratch.reserve($1::uuid,$2::uuid,$3::int,$4::text,$5::text,$6::bigint,$7::bigint) as ok',[r.jobId,r.token,r.pid,r.namespace,r.workspace,r.sourceBytes,r.outputBytes]);return result.rows[0]?.ok===true},
    async release(jobId:string,token:string){const result=await client.query('select snapflare_media_scratch.release($1::uuid,$2::uuid) as ok',[jobId,token]);return result.rows[0]?.ok===true},
    async list(){const result=await client.query('select * from snapflare_media_scratch.list_reservations()');return result.rows.map(row=>({jobId:String(row.job_id),token:String(row.owner_token),pid:Number(row.owner_pid),namespace:String(row.pid_namespace),workspace:String(row.workspace),sourceBytes:Number(row.source_bytes),outputBytes:Number(row.output_bytes)}))},
  }
}
