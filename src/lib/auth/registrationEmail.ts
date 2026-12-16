export const REGISTRATION_EMAIL_MAX_LENGTH = 254

export function normalizeRegistrationEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function isValidRegistrationEmail(value: string): boolean {
  const email = normalizeRegistrationEmail(value)
  if (!email || email.length > REGISTRATION_EMAIL_MAX_LENGTH) return false
  const at = email.indexOf('@')
  if (at <= 0 || at !== email.lastIndexOf('@') || at === email.length - 1) return false

  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (local.length > 64 || domain.length > 253) return false
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false
  if (!domain.includes('.')) return false

  const labels = domain.split('.')
  if (labels.some((label) => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) {
    return false
  }
  return /^[a-z]{2,}$/.test(labels[labels.length - 1])
}
