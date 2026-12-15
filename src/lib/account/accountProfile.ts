export const DISPLAY_NAME_MAX_LENGTH = 80

export type DisplayNameValidation =
  | { ok: true; displayName: string }
  | { ok: false; status: 400; error: string }

export function validateDisplayNameInput(body: unknown): DisplayNameValidation {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'Display name is required' }
  }
  const record = body as Record<string, unknown>
  if (typeof record.display_name !== 'string') {
    return { ok: false, status: 400, error: 'Display name is required' }
  }
  const displayName = record.display_name.trim()
  if (!displayName) {
    return { ok: false, status: 400, error: 'Display name is required' }
  }
  if (Array.from(displayName).length > DISPLAY_NAME_MAX_LENGTH) {
    return { ok: false, status: 400, error: `Display name must be ${DISPLAY_NAME_MAX_LENGTH} characters or fewer` }
  }
  // Only display_name and current password are read; id/username/short_id/role in the
  // body are ignored (the account comes from the verified session, and the DB RPC
  // re-verifies the current password itself).
  return { ok: true, displayName }
}

export type ProfileUpdateValidation =
  | { ok: true; displayName: string; password: string }
  | { ok: false; status: 400; error: string }

export function parseAccountProfileUpdate(body: unknown): ProfileUpdateValidation {
  const display = validateDisplayNameInput(body)
  if (!display.ok) return display
  const record = body as Record<string, unknown>
  const password = typeof record.password === 'string' ? record.password : ''
  if (!password) {
    return { ok: false, status: 400, error: 'Password is required' }
  }
  return { ok: true, displayName: display.displayName, password }
}
