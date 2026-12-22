import 'server-only'
import path from 'node:path'
import { Pool } from 'pg'
let pool:Pool|undefined
export async function executePhotoActionDirect(args:{project:string,actor:string,action:string,items:unknown[],folder:string|null}) {
  const host=process.env.SNAPFLARE_ACTION_DB_SOCKET_DIR
  const database=process.env.SNAPFLARE_ACTION_DB_NAME
  const port=Number(process.env.SNAPFLARE_ACTION_DB_PORT||5432)
  if(!host || !path.isAbsolute(host) || !database || !/^[a-zA-Z0-9_]+$/.test(database) || !Number.isInteger(port) || port<1 || port>65535) throw new Error('Invalid photo action database configuration')
  pool ??= new Pool({host,database,port,user:'snapflare_photo_actions',max:1,idleTimeoutMillis:10000,connectionTimeoutMillis:3000,statement_timeout:15000})
  await pool.query('select public.project_photo_action($1::uuid,$2,$3,$4::jsonb,$5::uuid)',[args.project,args.actor,args.action,JSON.stringify(args.items),args.folder])
}
