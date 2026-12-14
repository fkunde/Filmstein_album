import { verify } from 'node:crypto'
import { Buffer } from 'node:buffer'
import type { Action } from './ops.ts'

export function verifyCommand(body: string, signature: string, publicKey: string, now = Date.now()): Action | null {
  if (!verify(null, Buffer.from(body), publicKey, Buffer.from(signature, 'base64'))) return null
  const msg = JSON.parse(body)
  if (msg.aud !== 'snapflare-blink-v1' || !Number.isSafeInteger(msg.time) || Math.abs(now - msg.time) > 30000) return null
  return msg.command
}
