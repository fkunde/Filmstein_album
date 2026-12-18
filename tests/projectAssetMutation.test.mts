import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mergeSplashPosterDuration, modifyProjectAssets, parseSplashPosterDuration, ProjectAssetMutationError,
} from '../src/lib/projectAssetMutation.ts'

test('poster duration accepts only its own field and a finite number in range', () => {
  for (const bad of [null, 3, '3', {}, {assetType:'banner',durationSeconds:3}, {assetType:'splash_poster', durationSeconds:'3'},
    {assetType:'splash_poster',durationSeconds:0}, {assetType:'splash_poster',durationSeconds:Infinity},
    {assetType:'splash_poster',durationSeconds:61}, {assetType:'splash_poster',durationSeconds:1,url:'forbidden'}]) {
    assert.throws(() => parseSplashPosterDuration(bad), { status: 400 })
  }
  assert.equal(parseSplashPosterDuration({assetType:'splash_poster',durationSeconds:3.5}), 3.5)
  assert.equal(parseSplashPosterDuration({assetType:'splash_poster',durationSeconds:60}), 60)
})

test('poster duration leaves other assets, poster metadata, and the original snapshot untouched', () => {
  const assets = { banner:{url:'/banner.jpg'}, splash_poster:{url:'/poster.jpg', version_token:'revision', extra: 42} }
  const changed = mergeSplashPosterDuration(assets, 3.5)
  assert.deepEqual(changed, {banner:{url:'/banner.jpg'}, splash_poster:{url:'/poster.jpg',version_token:'revision',extra:42,duration_seconds:3.5}})
  assert.equal(changed.banner, assets.banner)
  assert.equal(mergeSplashPosterDuration(changed, 3.5), changed)
  assert.equal((assets.splash_poster as Record<string, unknown>).duration_seconds, undefined)
  assert.throws(() => mergeSplashPosterDuration({}, 3), {status:409})
})

test('concurrent asset replacement is merged, never restored from a stale snapshot', async () => {
  let assets = { splash_poster:{url:'/old.jpg'}, banner:{url:'/banner.jpg'} }
  let attempts = 0
  await modifyProjectAssets(
    async () => ({project_assets:assets}),
    async (old, next) => {
      if (++attempts === 1) assets = { splash_poster:{url:'/new.jpg'}, banner:{url:'/replacement.jpg'} }
      if (old !== assets) return false
      assets = next as typeof assets
      return true
    },
    snapshot => mergeSplashPosterDuration(snapshot, 2),
  )
  assert.equal(attempts, 2)
  assert.deepEqual(assets, { splash_poster:{url:'/new.jpg',duration_seconds:2}, banner:{url:'/replacement.jpg'} })
})

test('conflicts are bounded and missing or removed albums fail closed', async () => {
  let writes = 0
  await assert.rejects(modifyProjectAssets(
    async () => ({project_assets:{splash_poster:{url:'/x.jpg'}}}),
    async () => { writes++; return false },
    snapshot => mergeSplashPosterDuration(snapshot, 2),
  ), {status:409})
  assert.equal(writes, 3)
  await assert.rejects(modifyProjectAssets(async () => null, async () => true, snapshot => snapshot),
    (e: unknown) => e instanceof ProjectAssetMutationError && e.status === 404)
})
