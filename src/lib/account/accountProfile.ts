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
  // Only display_name is read; any id/username/short_id/role fields in the body are ignored.
  return { ok: true, displayName }
}
