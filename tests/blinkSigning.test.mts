import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blinkPublicKey, signedCommand } from '../src/lib/blinkSigning.ts'
import { verifyCommand } from '../supabase/functions/snapflare-blink/verify.ts'

test('the site signs only time-limited commands and modifications invalidate the signature', () => {
  const dir=mkdtempSync(join(tmpdir(),'snapflare-blink-'))
  const cwd=process.cwd()
  try {
    process.chdir(dir)
    const pub=blinkPublicKey()
    assert.match(pub,/^-----BEGIN PUBLIC KEY-----\s+MCowBQYDK2VwAyEA[A-Za-z0-9+/=]+\s+-----END PUBLIC KEY-----\s*$/)
    const cmd={action:'status',id:'example',revision:null}
    const {body,signature}=signedCommand(cmd)
    assert.deepEqual(verifyCommand(body,signature,pub),cmd)
    assert.equal(verifyCommand(body.replace('status','stop'),signature,pub),null)
    assert.equal(verifyCommand(body,signature,pub,Date.now()+31000),null)
    assert.equal(statSync('storage/blink-signing.pem').mode & 0o077,0)
  } finally {
    process.chdir(cwd)
    rmSync(dir,{recursive:true})
  }
})
