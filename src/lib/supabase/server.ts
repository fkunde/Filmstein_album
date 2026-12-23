import http from 'node:http'
import https from 'node:https'

import { createClient } from '@supabase/supabase-js'
import { SignJWT } from 'jose'
import path from 'node:path'

// CI-only synthetic fallbacks are server-only env names; Next does not inline them.
const databaseMode = process.env.SNAPFLARE_DATABASE_MODE || 'legacy'
const internalSocket = process.env.SNAPFLARE_POSTGREST_SOCKET
if (!['legacy','postgres'].includes(databaseMode)) throw new Error('Invalid database mode')
if (databaseMode === 'postgres' && (!internalSocket || !process.env.SNAPFLARE_BLINK_DB_SOCKET_DIR || !process.env.SNAPFLARE_ACTION_DB_SOCKET_DIR)) throw new Error('Incomplete PostgreSQL backend configuration')
if (internalSocket && (databaseMode !== 'postgres' || !path.isAbsolute(internalSocket) || process.env.SUPABASE_SERVICE_ROLE_KEY)) throw new Error('Invalid internal PostgREST configuration')
const supabaseUrl = (internalSocket ? 'http://snapflare.internal' : process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SNAPFLARE_BUILD_SUPABASE_URL)!
export const hasSupabaseServiceRoleKey = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY)
const supabaseServerKey = (internalSocket ? 'internal-server-only-marker' : process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SNAPFLARE_BUILD_SUPABASE_ANON_KEY)!

function headersToRecord(headers: HeadersInit | undefined) {
  const record: Record<string, string> = {}
  if (!headers) return record
  new Headers(headers).forEach((value, key) => {
    record[key] = value
  })
  return record
}

function responseHeadersToRecord(headers: http.IncomingHttpHeaders) {
  const record: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (Array.isArray(value)) record[key] = value.join(', ')
    else if (typeof value === 'string') record[key] = value
  }
  return record
}

function writeRequestBody(req: http.ClientRequest, body: BodyInit | null | undefined) {
  if (body === undefined || body === null) return
  if (typeof body === 'string') {
    req.write(body)
  } else if (body instanceof URLSearchParams) {
    req.write(body.toString())
  } else if (body instanceof ArrayBuffer) {
    req.write(Buffer.from(body))
  } else if (ArrayBuffer.isView(body)) {
    req.write(Buffer.from(body.buffer, body.byteOffset, body.byteLength))
  } else {
    throw new Error('Unsupported Supabase request body')
  }
}

type LegacyClaimScope = {directOverwrite?:boolean;projectId:string;checksum:string;photoId:string|null}
type CanonicalIntakeScope = {canonicalIntake:true;projectId:string;sessionId:string;actorId:string}
const makeServerFetch = (scope?:LegacyClaimScope|CanonicalIntakeScope): typeof fetch => async (input, init = {}) => {
  const request = input instanceof Request ? input : null
  const url = new URL(request?.url ?? String(input))
  const method = init.method ?? request?.method ?? 'GET'
  const headers = {
    ...headersToRecord(request?.headers),
    ...headersToRecord(init.headers),
  }
  const body = init.body ?? null
  if (scope && (!internalSocket || method.toUpperCase() !== 'POST' ||
    url.pathname !== ('canonicalIntake' in scope ? '/rest/v1/rpc/snapflare_prepare_canonical_original' : '/rest/v1/upload_sessions')))
    throw new Error('Scoped claim refused')
  if (internalSocket) {
    if (url.origin !== 'http://snapflare.internal' || !/^\/rest\/v1(?:\/|$)/.test(url.pathname)) throw new Error('Internal PostgREST origin refused')
    const secret = process.env.SNAPFLARE_POSTGREST_JWT_SECRET
    if (!secret || Buffer.byteLength(secret, 'utf8') < 32) throw new Error('Internal PostgREST secret missing or too short')
    delete headers.authorization
    delete headers.apikey
    headers.authorization = `Bearer ${await new SignJWT({ role: 'anon', ...(scope ? ('canonicalIntake' in scope ? {sf_canonical_intake:{project_id:scope.projectId,session_id:scope.sessionId,actor_id:scope.actorId}} :
      {[scope.directOverwrite ? "sf_direct_overwrite" : "sf_legacy_claim"]:{project_id:scope.projectId,checksum:scope.checksum,photo_id:scope.photoId}}) : {}) }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuedAt().setExpirationTime('60s').sign(new TextEncoder().encode(secret))}`
  }
  const transport = url.protocol === 'http:' ? http : https

  return new Promise<Response>((resolve, reject) => {
    const req = transport.request(url, {
      ...(internalSocket ? { socketPath: internalSocket, path: url.pathname.replace(/^\/rest\/v1(?=\/|$)/, '') + url.search } : {}),
      method,
      headers,
      timeout: 20_000,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      })
      res.on('end', () => {
        const status = res.statusCode ?? 500
        const responseBody = status === 204 || status === 304 ? null : Buffer.concat(chunks)
        resolve(new Response(responseBody, {
          status,
          statusText: res.statusMessage,
          headers: responseHeadersToRecord(res.headers),
        }))
      })
    })

    req.on('timeout', () => {
      req.destroy(new Error('Supabase request timed out'))
    })
    req.on('error', reject)

    try {
      writeRequestBody(req, body)
      req.end()
    } catch (error) {
      req.destroy()
      reject(error)
    }
  })
}

const serverFetch = makeServerFetch()

export function createScopedLegacyClaimClient(scope:LegacyClaimScope) {
  if(!internalSocket || databaseMode !== 'postgres') throw new Error('Scoped claims require the private PostgreSQL bridge')
  return createClient(supabaseUrl, supabaseServerKey, {global:{fetch:makeServerFetch(scope)}})
}

export function createScopedCanonicalIntakeClient(scope:Omit<CanonicalIntakeScope,'canonicalIntake'>) {
  if(!internalSocket || databaseMode !== 'postgres') throw new Error('Canonical intake requires the private PostgreSQL bridge')
  return createClient(supabaseUrl, supabaseServerKey, {global:{fetch:makeServerFetch({...scope,canonicalIntake:true})}})
}

export const supabase = createClient(supabaseUrl, supabaseServerKey, {
  global: {
    fetch: serverFetch,
  },
})

export type SupabaseServerClient = typeof supabase

export function createSupabaseServerClient(headers?: Record<string, string>) {
  return createClient(supabaseUrl, supabaseServerKey, {
    global: {
      fetch: serverFetch,
      headers,
    },
  })
}
