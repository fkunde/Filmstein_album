import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DELETION_CONFIRMATION_TEXT,
  parseAccountDeletionRequest,
  performSelfAccountDeletion,
  type AccountActor,
  type AccountDeletionDeps,
} from '../src/lib/account/selfDelete.ts'

type SyntheticUser = { id: string; username: string; password: string; role: 'admin' | 'super_admin'; isActive: boolean }
type SyntheticProject = { id: string; createdByAdminUserId: string | null }
type SyntheticAssignment = { projectId: string; adminUserId: string; assignedBy: string | null }

function makeSyntheticStore() {
  const users = new Map<string, SyntheticUser>([
    ['u-admin', { id: 'u-admin', username: 'alice', password: 'alice-pw', role: 'admin', isActive: true }],
    ['u-other', { id: 'u-other', username: 'bob', password: 'bob-pw', role: 'admin', isActive: true }],
    ['u-super', { id: 'u-super', username: 'root', password: 'root-pw', role: 'super_admin', isActive: true }],
  ])
  const projects: SyntheticProject[] = [
    { id: 'p-alice-1', createdByAdminUserId: 'u-admin' },
    { id: 'p-bob', createdByAdminUserId: 'u-other' },
    { id: 'p-alice-2', createdByAdminUserId: 'u-admin' },
    { id: 'p-unowned', createdByAdminUserId: null },
  ]
  const assignments: SyntheticAssignment[] = [
    { projectId: 'p-alice-1', adminUserId: 'u-admin', assignedBy: 'u-other' },
    { projectId: 'p-bob', adminUserId: 'u-admin', assignedBy: 'u-super' },
    { projectId: 'p-bob', adminUserId: 'u-other', assignedBy: 'u-admin' },
  ]

  function deleteAccount(actorId: string) {
    const user = users.get(actorId)
    if (!user) throw new Error('ACCOUNT_NOT_FOUND')

    if (user.role === 'super_admin') {
      const activeSuperAdmins = Array.from(users.values()).filter((u) => u.role === 'super_admin' && u.isActive).length
      if (activeSuperAdmins <= 1) throw new Error('LAST_SUPER_ADMIN')
    }

    let releasedProjects = 0
    for (const project of projects) {
      if (project.createdByAdminUserId === actorId) {
        project.createdByAdminUserId = null
        releasedProjects += 1
      }
    }

    for (const assignment of assignments) {
      if (assignment.assignedBy === actorId) assignment.assignedBy = null
    }
    let removedAssignments = 0
    for (let index = assignments.length - 1; index >= 0; index -= 1) {
      if (assignments[index].adminUserId === actorId) {
        assignments.splice(index, 1)
        removedAssignments += 1
      }
    }

    users.delete(actorId)
    return { releasedProjects, removedAssignments }
  }

  return { users, projects, assignments, deleteAccount }
}

function makeDeps(store: ReturnType<typeof makeSyntheticStore>): AccountDeletionDeps {
  return {
    verifyActorPassword: async (actor, password) => {
      const user = store.users.get(actor.id)
      return Boolean(user && user.isActive && user.password === password)
    },
    countActiveSuperAdmins: async () => {
      return Array.from(store.users.values()).filter((u) => u.role === 'super_admin' && u.isActive).length
    },
    deleteAccount: async (actorId) => store.deleteAccount(actorId),
  }
}

function actorFor(store: ReturnType<typeof makeSyntheticStore>, id: string): AccountActor {
  const user = store.users.get(id)
  if (!user) throw new Error('missing synthetic user')
  return { id: user.id, username: user.username, role: user.role, isActive: user.isActive }
}

test('own account deletion removes personal data, keeps studio projects and others data', async () => {
  const store = makeSyntheticStore()
  const outcome = await performSelfAccountDeletion({
    actor: actorFor(store, 'u-admin'),
    body: { password: 'alice-pw', confirm: DELETION_CONFIRMATION_TEXT },
    deps: makeDeps(store),
    now: () => new Date('2026-12-15T00:00:00.000Z'),
  })

  assert.equal(outcome.ok, true)
  assert.equal(outcome.ok && outcome.releasedProjects, 2)
  assert.equal(outcome.ok && outcome.removedAssignments, 2)
  assert.equal(outcome.ok && outcome.deletedAt, '2026-12-15T00:00:00.000Z')

  // Personal data removed
  assert.equal(store.users.has('u-admin'), false)
  // Projects/photos retained, ownership released
  assert.equal(store.projects.length, 4)
  assert.equal(store.projects.find((p) => p.id === 'p-alice-1')?.createdByAdminUserId, null)
  assert.equal(store.projects.find((p) => p.id === 'p-bob')?.createdByAdminUserId, 'u-other')
  assert.equal(store.projects.find((p) => p.id === 'p-unowned')?.createdByAdminUserId, null)
  // Other users untouched
  assert.equal(store.users.has('u-other'), true)
  assert.equal(store.users.has('u-super'), true)
  // Assignments: alice's rows removed; bob's row kept, assigned_by nulled
  assert.equal(store.assignments.some((a) => a.adminUserId === 'u-admin'), false)
  const bobAssignment = store.assignments.find((a) => a.adminUserId === 'u-other')
  assert.equal(bobAssignment?.projectId, 'p-bob')
  assert.equal(bobAssignment?.assignedBy, null)
})

test('re-authentication failure (wrong password) returns 403 and changes nothing', async () => {
  const store = makeSyntheticStore()
  const outcome = await performSelfAccountDeletion({
    actor: actorFor(store, 'u-admin'),
    body: { password: 'not-the-password', confirm: DELETION_CONFIRMATION_TEXT },
    deps: makeDeps(store),
  })
  assert.deepEqual(outcome, { ok: false, status: 403, error: 'Invalid password' })
  assert.equal(store.users.has('u-admin'), true)
  assert.equal(store.projects.length, 4)
  assert.equal(store.assignments.length, 3)
})

test('missing password or wrong confirmation text returns 400 before verify/delete', async () => {
  const store = makeSyntheticStore()
  const deps = makeDeps(store)
  const noPassword = await performSelfAccountDeletion({
    actor: actorFor(store, 'u-admin'),
    body: { confirm: DELETION_CONFIRMATION_TEXT },
    deps,
  })
  assert.equal(noPassword.ok, false)
  assert.equal(!noPassword.ok && noPassword.status, 400)
  assert.equal(!noPassword.ok && noPassword.error, 'Password is required')

  const badConfirm = await performSelfAccountDeletion({
    actor: actorFor(store, 'u-admin'),
    body: { password: 'alice-pw', confirm: 'delete' },
    deps,
  })
  assert.equal(badConfirm.ok, false)
  assert.equal(!badConfirm.ok && badConfirm.status, 400)
  assert.equal(store.users.has('u-admin'), true)
})

test('confirmation text is trimmed and accepted when equal to DELETE', () => {
  const parsed = parseAccountDeletionRequest({ password: 'x', confirm: '  DELETE  ' })
  assert.deepEqual(parsed, { ok: true, password: 'x' })
})

test('unauthenticated or inactive actor returns 401', async () => {
  const store = makeSyntheticStore()
  const deps = makeDeps(store)
  const noActor = await performSelfAccountDeletion({ actor: null, body: {}, deps })
  assert.deepEqual(noActor, { ok: false, status: 401, error: 'Unauthorized' })

  const inactiveActor: AccountActor = { id: 'u-admin', username: 'alice', role: 'admin', isActive: false }
  const inactive = await performSelfAccountDeletion({
    actor: inactiveActor,
    body: { password: 'alice-pw', confirm: DELETION_CONFIRMATION_TEXT },
    deps,
  })
  assert.deepEqual(inactive, { ok: false, status: 401, error: 'Unauthorized' })
  assert.equal(store.users.has('u-admin'), true)
})

test('the last active super_admin cannot delete their own account', async () => {
  const store = makeSyntheticStore()
  const outcome = await performSelfAccountDeletion({
    actor: actorFor(store, 'u-super'),
    body: { password: 'root-pw', confirm: DELETION_CONFIRMATION_TEXT },
    deps: makeDeps(store),
  })
  assert.deepEqual(outcome, { ok: false, status: 409, error: 'Cannot delete the last super admin account' })
  assert.equal(store.users.has('u-super'), true)
})

test('a super_admin can delete when another active super_admin exists', async () => {
  const store = makeSyntheticStore()
  store.users.set('u-super-2', { id: 'u-super-2', username: 'root2', password: 'root2-pw', role: 'super_admin', isActive: true })
  const outcome = await performSelfAccountDeletion({
    actor: actorFor(store, 'u-super'),
    body: { password: 'root-pw', confirm: DELETION_CONFIRMATION_TEXT },
    deps: makeDeps(store),
  })
  assert.equal(outcome.ok, true)
  assert.equal(store.users.has('u-super'), false)
  assert.equal(store.users.has('u-super-2'), true)
})

test('extra target fields in the body are ignored: only the session actor is deleted', async () => {
  const store = makeSyntheticStore()
  const outcome = await performSelfAccountDeletion({
    actor: actorFor(store, 'u-admin'),
    body: { password: 'alice-pw', confirm: DELETION_CONFIRMATION_TEXT, userId: 'u-other', adminUserId: 'u-other', targetId: 'u-super' },
    deps: makeDeps(store),
  })
  assert.equal(outcome.ok, true)
  assert.equal(store.users.has('u-admin'), false)
  assert.equal(store.users.has('u-other'), true)
  assert.equal(store.users.has('u-super'), true)
})

test('database-side guard errors map to 409/401 and generic failures to 500', async () => {
  const store = makeSyntheticStore()
  const actor = actorFor(store, 'u-admin')

  const lastSuper = await performSelfAccountDeletion({
    actor,
    body: { password: 'alice-pw', confirm: DELETION_CONFIRMATION_TEXT },
    deps: { ...makeDeps(store), deleteAccount: async () => { throw new Error('LAST_SUPER_ADMIN') } },
  })
  assert.deepEqual(lastSuper, { ok: false, status: 409, error: 'Cannot delete the last super admin account' })

  const notFound = await performSelfAccountDeletion({
    actor,
    body: { password: 'alice-pw', confirm: DELETION_CONFIRMATION_TEXT },
    deps: { ...makeDeps(store), deleteAccount: async () => { throw new Error('ACCOUNT_NOT_FOUND') } },
  })
  assert.deepEqual(notFound, { ok: false, status: 401, error: 'Unauthorized' })

  const generic = await performSelfAccountDeletion({
    actor,
    body: { password: 'alice-pw', confirm: DELETION_CONFIRMATION_TEXT },
    deps: { ...makeDeps(store), deleteAccount: async () => { throw new Error('connection reset') } },
  })
  assert.deepEqual(generic, { ok: false, status: 500, error: 'Server error' })
})

test('failing super-admin count is treated as unsafe (denies deletion)', async () => {
  const store = makeSyntheticStore()
  const outcome = await performSelfAccountDeletion({
    actor: actorFor(store, 'u-super'),
    body: { password: 'root-pw', confirm: DELETION_CONFIRMATION_TEXT },
    deps: {
      ...makeDeps(store),
      countActiveSuperAdmins: async () => { throw new Error('rpc unavailable') },
    },
  })
  assert.deepEqual(outcome, { ok: false, status: 409, error: 'Cannot delete the last super admin account' })
  assert.equal(store.users.has('u-super'), true)
})
