import 'server-only'
import path from 'node:path'
import { Pool } from 'pg'
let pool:Pool|undefined
function actionPool() {
  const host=process.env.SNAPFLARE_ACTION_DB_SOCKET_DIR
  const database=process.env.SNAPFLARE_ACTION_DB_NAME
  const port=Number(process.env.SNAPFLARE_ACTION_DB_PORT||5432)
  if(!host || !path.isAbsolute(host) || !database || !/^[a-zA-Z0-9_]+$/.test(database) || !Number.isInteger(port) || port<1 || port>65535) throw new Error('Invalid photo action database configuration')
  pool ??= new Pool({host,database,port,user:'snapflare_photo_actions',max:1,idleTimeoutMillis:10000,connectionTimeoutMillis:3000,statement_timeout:15000})
  return pool
}
export async function executePhotoActionDirect(args:{project:string,actor:string,action:string,items:unknown[],folder:string|null}) {
  await actionPool().query('select public.project_photo_action($1::uuid,$2,$3,$4::jsonb,$5::uuid)',[args.project,args.actor,args.action,JSON.stringify(args.items),args.folder])
}

// The existing peer-authenticated backend connection has EXECUTE only on the two
// private wrappers, not the public PostgREST operations or underlying tables.
export async function reparentFolderDirect(project:string,folder:string,parent:string|null) {
  const result=await actionPool().query<{data:unknown}>('select snapflare_folder_actions.reparent($1::uuid,$2::uuid,$3::uuid) as data',[project,folder,parent])
  return result.rows[0]?.data
}
export async function deleteFoldersDirect(project:string,folders:string[]) {
  const result=await actionPool().query<{data:string[]}>('select snapflare_folder_actions.remove($1::uuid,$2::uuid[]) as data',[project,folders])
  return result.rows[0]?.data
}
