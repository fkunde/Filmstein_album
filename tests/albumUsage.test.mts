import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { addAlbumFiles, buildOwnerUsage, emptyAlbumUsage } from '../src/lib/albumUsage.ts'

const album = { addAlbumFiles, buildOwnerUsage, emptyAlbumUsage }
const path = new URL('../app/api/projects/route.ts', import.meta.url)
const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

const creator = 'account-a'
const testRows = [
  { id: 'a', created_by_admin_user_id: creator },
  { id: 'empty', created_by_admin_user_id: creator },
  { id: 'shared', created_by_admin_user_id: 'account-b' },
  { id: 'legacy', created_by_admin_user_id: null },
]

function fixture(opts: { allowed?: string[]; authenticated?: boolean } = {}) {
  const calls: Array<{ table: string; selected: string; id: string }> = []
  const mockSupabase = {
    from(table: string) {
      let selected = '', id = ''
      const q = {
        select(s: string) { selected = s; return q },
        is() { return q },
        eq(_col: string, value: string) { id = value; return q },
        order() { return q },
        in() { return q },
        range() { return q },
        then(resolve: (result: unknown) => void) {
          calls.push({ table, selected, id })
          if (table === 'projects') return resolve({ data: testRows, error: null })
          if (table !== 'photos') return resolve({ data: [], error: null })
          const sample = id === 'a'
            ? [{ file_size_bytes: 100, branch_type: 'original' },
               { file_size_bytes: 240, branch_type: 'raw', uploaded_by: 'collaborator' },
               { file_size_bytes: 40, branch_type: 'display' },
               { file_size_bytes: null, branch_type: 'original' }]
            : id === 'empty' ? [] : [{ file_size_bytes: 90000, branch_type: 'original' }]
          const files = selected.includes('branch_type') ? sample : sample.map(f => ({ file_size_bytes: f.file_size_bytes }))
          resolve({ data: sample.length ? [{ is_published: false, files }] : [], error: null })
        },
      }
      return q
    },
  }

  const modules = {
    'node:crypto': {},
    '@/lib/supabase/server': { supabase: mockSupabase },
    '@/lib/mapProject': { mapRowToProject: (row: unknown) => row },
    '@/lib/auth/session': {
      requireAdminApiAuth: async () => opts.authenticated === false
        ? Response.json({}, { status: 401 })
        : { id: creator, role: 'admin' },
    },
    '@/lib/auth/projectPermissions': { getAccessibleProjectIdsForAdmin: async () => opts.allowed ?? null },
    '@/lib/albumUsage': album,
  }
  const route = {} as { GET(req: Request): Promise<Response> }
  new Function('require', 'exports', compiled)((name: keyof typeof modules) => modules[name], route)
  return { calls, route }
}

test('existing clients get the same listing, explicit usage adds no database calls', async () => {
  const normal = fixture()
  const withUsage = fixture()
  const base = 'http://localhost/api/projects'
  const response = await withUsage.route.GET(new Request(base + '?includeUsage=1'))
  const reported = await response.json()
  const old = await (await normal.route.GET(new Request(base))).json()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(reported.data, old.data)
  assert.equal('usage' in old, false)
  assert.equal(withUsage.calls.length, normal.calls.length)
  assert.equal(normal.calls.some(call => call.selected.includes('branch_type')), false)
  assert.equal(withUsage.calls.some(call => call.id === 'shared' && call.selected.includes('branch_type')), false)
  assert.deepEqual(reported.usage, {
    albumCount: 2, uploadedBytes: 340, estimatedStoredBytes: 380, unknownSizeFileCount: 1,
    albums: [
      { albumId: 'a', uploadedBytes: 340, estimatedStoredBytes: 380, unknownSizeFileCount: 1 },
      { albumId: 'empty', uploadedBytes: 0, estimatedStoredBytes: 0, unknownSizeFileCount: 0 },
    ],
  })
})

test('anonymous callers cannot query usage; logged-in accounts with zero albums get zeros', async () => {
  const req = new Request('http://localhost/api/projects?includeUsage=1')
  const anon = fixture({ authenticated: false })
  assert.equal((await anon.route.GET(req)).status, 401)
  assert.equal(anon.calls.length, 0)
  const none = fixture({ allowed: [] })
  assert.deepEqual((await (await none.route.GET(req)).json()).usage, {
    albumCount: 0, uploadedBytes: 0, estimatedStoredBytes: 0, unknownSizeFileCount: 0, albums: [],
  })
  assert.equal(none.calls.length, 0)
})
