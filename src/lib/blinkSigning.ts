import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function loadKey() {
  const dir = join(process.cwd(), 'storage')
  const file = join(dir, 'blink-signing.pem')
  mkdirSync(dir, {recursive:true})
  try {
    return createPrivateKey(readFileSync(file))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  const {privateKey} = generateKeyPairSync('ed25519')
  try {
    writeFileSync(file, privateKey.export({format:'pem', type:'pkcs8'}), {mode:0o600, flag:'wx'})
    return privateKey
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    return createPrivateKey(readFileSync(file))
  }
}

let key: ReturnType<typeof loadKey> | undefined
export function blinkPublicKey() {
  return createPublicKey(key ??= loadKey()).export({type:'spki',format:'pem'}).toString()
}
export function signedCommand(command: unknown) {
  const body = JSON.stringify({aud:'snapflare-blink-v1', time:Date.now(), nonce:randomUUID(), command})
  const signature = sign(null, Buffer.from(body), key ??= loadKey()).toString('base64')
  return {body, signature}
}
