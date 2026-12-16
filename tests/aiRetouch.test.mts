import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_AI_RETOUCH_CONFIG,
  buildRetouchServiceHeaders,
  extractProjectAiRetouchConfig,
  getCandidateLocalPaths,
} from '../src/lib/aiRetouchConfig.ts'

test('extractProjectAiRetouchConfig defaults safely when visual_settings is empty', () => {
  const cfg = extractProjectAiRetouchConfig(null)
  assert.deepEqual(cfg, DEFAULT_AI_RETOUCH_CONFIG)
  assert.equal(cfg.enabled, false)
  assert.equal(cfg.auto_on_upload, false)
})

test('extractProjectAiRetouchConfig clamps intensity and skin_smooth_strength bounds', () => {
  const cfg = extractProjectAiRetouchConfig({
    ai_retouch: {
      enabled: true,
      auto_on_upload: true,
      intensity: 9.9,
      skin_smooth_strength: -0.5,
      enable_crop_2a: false,
    },
  })
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.auto_on_upload, true)
  assert.equal(cfg.intensity, 1.5)
  assert.equal(cfg.skin_smooth_strength, 0)
  assert.equal(cfg.enable_crop_2a, false)
  assert.equal(cfg.enable_screen_moire, true)
})

test('buildRetouchServiceHeaders omits secret header when empty and attaches trimmed secret when set', () => {
  assert.deepEqual(buildRetouchServiceHeaders(undefined, { 'Content-Type': 'application/json' }), {
    'Content-Type': 'application/json',
  })
  assert.deepEqual(buildRetouchServiceHeaders('   '), {})
  assert.deepEqual(
    buildRetouchServiceHeaders('  my-secret-token  ', { 'Content-Type': 'image/jpeg' }),
    {
      'Content-Type': 'image/jpeg',
      'X-Snapflare-Retouch-Secret': 'my-secret-token',
    },
  )
})

test('getCandidateLocalPaths remaps stale release paths to active cwd and shared storage', () => {
  const candidates = getCandidateLocalPaths(
    '/opt/filmstein_album/releases/.actions-bxui8h18/storage/originals/proj-1/GP-1/original/IMG_001_v1.jpg',
    '/opt/filmstein_album/current',
  )
  assert.deepEqual(candidates, [
    '/opt/filmstein_album/releases/.actions-bxui8h18/storage/originals/proj-1/GP-1/original/IMG_001_v1.jpg',
    '/opt/filmstein_album/current/storage/originals/proj-1/GP-1/original/IMG_001_v1.jpg',
    '/opt/filmstein_album/shared/storage/originals/proj-1/GP-1/original/IMG_001_v1.jpg',
    '/opt/filmstein_album/storage/originals/proj-1/GP-1/original/IMG_001_v1.jpg',
  ])
})

test('getCandidateLocalPaths blocks path traversal tails', () => {
  const candidates = getCandidateLocalPaths(
    '/opt/filmstein_album/releases/r1/storage/originals/../../etc/passwd',
    '/opt/filmstein_album/current',
  )
  assert.deepEqual(candidates, [
    '/opt/filmstein_album/releases/r1/storage/originals/../../etc/passwd',
  ])
})
