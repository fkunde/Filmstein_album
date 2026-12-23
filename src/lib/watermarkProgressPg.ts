import 'server-only'
import path from 'node:path'
import { Pool } from 'pg'

let pool: Pool | undefined
/** This role can only execute explicitly granted queue functions over a peer-authenticated socket. */
export async function readWatermarkProgress(projectId: string): Promise<unknown> {
  const host = process.env.SNAPFLARE_WATERMARK_DB_SOCKET_DIR
  const database = process.env.SNAPFLARE_WATERMARK_DB_NAME
  const port = Number(process.env.SNAPFLARE_WATERMARK_DB_PORT || 5432)
  if (!host || !path.isAbsolute(host) || !database || !/^[a-zA-Z0-9_]+$/.test(database) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid watermark database configuration')
  pool ??= new Pool({ host, database, port, user: 'snapflare_watermark_api', max: 1, idleTimeoutMillis: 10000, connectionTimeoutMillis: 3000, statement_timeout: 5000 })
  const result = await pool.query('select snapflare_watermark.progress($1::uuid) as progress', [projectId])
  return result.rows[0]?.progress
}
