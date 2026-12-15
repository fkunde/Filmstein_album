import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DELETION_REQUEST_CONFIRMATION_TEXT,
  mapAccountDeletionRequestError,
  parseAccountDeletionRequestBody,
  performAccountDeletionRequest,
  type AccountActor,
} from '../src/lib/account/accountDeletionRequest.ts'

type SyntheticUser = {
  id: string
  username: string
  password: string
  shortId: string
  role: 'admin' | 'super_admin'
  isActive: boolean
  deletionRequestedAt: string | null
}

type SyntheticRequest = {
  requestId: string
  adminUserId: string
  status: string
  requestedAt: string
  deletionDueAt: string
}

function makeSyntheticStore() {
  const users = new Map<string, SyntheticUser>([
    ['u-admin', { id: 'u-admin', username: 'alice', password: 'alice-pw', shortId: 'ALICE001', role: 'admin', isActive: true, deletionRequestedAt: null }],
    ['u-other', { id: 'u-other', username: 'bob', password: 'bob-pw', shortId: 'BOB00002', role: 'admin', isActive: true, deletionRequestedAt: null }],
    ['u-super', { id: 'u-super', username: 'root', password: 'root-pw', shortId: 'ROOT0001', role: 'super_admin', isActive: true, deletionRequestedAt: null }],
    ['u-banned', { id: 'u-banned', username: 'banned', password: 'banned-pw', shortId: 'BAN00003', role: 'admin', isActive: false, deletionRequestedAt: null }],
  ])
  const requests: SyntheticRequest[] = []
  let sequence = 0

  function countActiveSuperAdmins() {
    return Array.from(users.values()).filter((u) => u.role === 'super_admin' && u.isActive).length
  }

  function submitRequest(username: string, password: string) {
    const user = Array.from(users.values()).find((u) => u.username.toLowerCase() === username.toLowerCase())
    if (!user || user.password !== password) throw new Error('INVALID_CREDENTIALS')

    const existing = requests.find((r) => r.adminUserId === user.id)
    if (existing) return { ...existing, alreadyRequested: true }

    if (!user.isActive) throw new Error('INVALID_CREDENTIALS')
    if (user.role === 'super_admin' && countActiveSuperAdmins() <= 1) throw new Error('LAST_SUPER_ADMIN')

    sequence += 1
    const requestedAt = new Date(Date.UTC(2026, 11, 15, 12, 0, 0)).toISOString()
    const deletionDueAt = new Date(Date.UTC(2026, 11, 29, 12, 0, 0)).toISOString()
    const row: SyntheticRequest = {
      requestId: 'req-' + sequence,
      adminUserId: user.id,
      status: 'pending',
      requestedAt,
      deletionDueAt,
    }
    requests.push(row)
    // Deactivation only: profile fields stay exactly the same.
    user.isActive = false
    user.deletionRequestedAt = requestedAt
    return { ...row, alreadyRequested: false }
  }

  return { users, requests, submitRequest }
}

function actorFromUser(user: SyntheticUser): AccountActor {
  return { id: user.id, username: user.username, role: user.role, isActive: true }
}

function makeDeps(store: ReturnType<typeof makeSyntheticStore>) {
  return {
    verifyActorPassword: async (actor: AccountActor, password: string) => {
      const user = Array.from(store.users.values()).find((u) => u.id === actor.id)
      return Boolean(user && user.isActive && user.password === password)
    },
    submitRequest: async (actor: AccountActor, password: string) => {
      const row = store.submitRequest(actor.username, password)
      return {
        requestId: row.requestId,
        status: row.status,
        requestedAt: row.requestedAt,
        deletionDueAt: row.deletionDueAt,
        alreadyRequested: row.alreadyRequested,
      }
    },
  }
}

test('confirmation text is DELETE and password is required', () => {
  assert.equal(DELETION_REQUEST_CONFIRMATION_TEXT, 'DELETE')
  assert.deepEqual(parseAccountDeletionRequestBody(null), { ok: false, status: 400, error: 'Password is required' })
  assert.deepEqual(parseAccountDeletionRequestBody({ confirm: 'DELETE' }), { ok: false, status: 400, error: 'Password is required' })
  assert.deepEqual(parseAccountDeletionRequestBody({ password: 'pw', confirm: 'CLOSE' }), {
    ok: false,
    status: 400,
    error: 'Confirmation text must be DELETE',
  })
  assert.deepEqual(parseAccountDeletionRequestBody({ password: 'pw', confirm: 'DELETE' }), { ok: true, password: 'pw' })
})

test('target user id fields are ignored', () => {
  const parsed = parseAccountDeletionRequestBody({
    password: 'pw',
    confirm: 'DELETE',
    userId: '11111111-1111-4111-8111-111111111111',
    adminUserId: '22222222-2222-4222-8222-222222222222',
  })
  assert.deepEqual(parsed, { ok: true, password: 'pw' })
})

test('unauthenticated caller is rejected', async () => {
  const store = makeSyntheticStore()
  const outcome = await performAccountDeletionRequest({
    actor: null,
    body: { password: 'alice-pw', confirm: 'DELETE' },
    deps: makeDeps(store),
  })
  assert.deepEqual(outcome, { ok: false, status: 401, error: 'Unauthorized' })
  assert.equal(store.requests.length, 0)
})

test('wrong password does not deactivate or create a request', async () => {
  const store = makeSyntheticStore()
  const actorUser = store.users.get('u-admin')!
  const outcome = await performAccountDeletionRequest({
    actor: actorFromUser(actorUser),
    body: { password: 'wrong', confirm: 'DELETE' },
    deps: makeDeps(store),
  })
  assert.deepEqual(outcome, { ok: false, status: 403, error: 'Invalid password' })
  assert.equal(store.requests.length, 0)
  assert.equal(actorUser.isActive, true)
})

test('successful request deactivates account, keeps profile fields, writes due date', async () => {
  const store = makeSyntheticStore()
  const actorUser = store.users.get('u-admin')!
  const before = { ...actorUser }
  const outcome = await performAccountDeletionRequest({
    actor: actorFromUser(actorUser),
    body: { password: 'alice-pw', confirm: 'DELETE', userId: 'u-super' },
    deps: makeDeps(store),
  })
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  assert.equal(outcome.request.status, 'pending')
  assert.equal(outcome.request.alreadyRequested, false)
  assert.equal(outcome.request.deletionDueAt, '2026-12-29T12:00:00.000Z')
  assert.equal(store.requests.length, 1)
  assert.equal(store.requests[0].adminUserId, 'u-admin')
  assert.equal(actorUser.isActive, false)
  assert.equal(actorUser.username, before.username)
  assert.equal(actorUser.shortId, before.shortId)
  assert.equal(actorUser.password, before.password)
  assert.equal(actorUser.role, before.role)
  // Other accounts are untouched.
  assert.equal(store.users.get('u-other')!.isActive, true)
})

test('duplicate submission returns the same request (no duplicate row / new deadline)', async () => {
  const store = makeSyntheticStore()
  const actorUser = store.users.get('u-admin')!
  const first = store.submitRequest('alice', 'alice-pw')
  // Calling the DB function again directly (same password) is idempotent even though
  // the account is now inactive.
  const second = store.submitRequest('alice', 'alice-pw')
  assert.equal(second.alreadyRequested, true)
  assert.equal(second.requestId, first.requestId)
  assert.equal(second.requestedAt, first.requestedAt)
  assert.equal(second.deletionDueAt, first.deletionDueAt)
  assert.equal(store.requests.length, 1)
  assert.equal(actorUser.isActive, false)
})

test('normally banned account cannot open a deletion request and stays unchanged', async () => {
  const store = makeSyntheticStore()
  const banned = store.users.get('u-banned')!
  assert.throws(() => store.submitRequest('banned', 'banned-pw'), /INVALID_CREDENTIALS/)
  assert.equal(store.requests.length, 0)
  assert.equal(banned.isActive, false)
  assert.equal(banned.deletionRequestedAt, null)
})

test('last active super admin cannot request deletion', async () => {
  const store = makeSyntheticStore()
  const superUser = store.users.get('u-super')!
  const outcome = await performAccountDeletionRequest({
    actor: actorFromUser(superUser),
    body: { password: 'root-pw', confirm: 'DELETE' },
    deps: makeDeps(store),
  })
  assert.deepEqual(outcome, { ok: false, status: 409, error: 'Cannot delete the last active super admin account' })
  assert.equal(store.requests.length, 0)
  assert.equal(superUser.isActive, true)
})

test('super admin can request when another active super admin exists', async () => {
  const store = makeSyntheticStore()
  store.users.set('u-super-2', { id: 'u-super-2', username: 'root2', password: 'root2-pw', shortId: 'ROOT0002', role: 'super_admin', isActive: true, deletionRequestedAt: null })
  const superUser = store.users.get('u-super')!
  const outcome = await performAccountDeletionRequest({
    actor: actorFromUser(superUser),
    body: { password: 'root-pw', confirm: 'DELETE' },
    deps: makeDeps(store),
  })
  assert.equal(outcome.ok, true)
  assert.equal(superUser.isActive, false)
})

test('database error mapping', () => {
  assert.deepEqual(mapAccountDeletionRequestError(new Error('LAST_SUPER_ADMIN')), {
    status: 409,
    error: 'Cannot delete the last active super admin account',
  })
  assert.deepEqual(mapAccountDeletionRequestError(new Error('INVALID_CREDENTIALS')), {
    status: 403,
    error: 'Invalid password',
  })
  assert.deepEqual(mapAccountDeletionRequestError(new Error('function request_own_account_deletion does not exist')), {
    status: 503,
    error: 'Account deletion request is not available on this server',
  })
  assert.deepEqual(mapAccountDeletionRequestError({ code: 'P0001', message: 'LAST_SUPER_ADMIN' }), {
    status: 409,
    error: 'Cannot delete the last active super admin account',
  })
  assert.deepEqual(mapAccountDeletionRequestError(new Error('boom')), { status: 500, error: 'Server error' })
})
