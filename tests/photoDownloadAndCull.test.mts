import assert from 'node:assert/strict'
import test from 'node:test'

import { selectStrictDownloadFile, type DownloadFileCandidate } from '../src/lib/photoDownloadVariant.ts'
import {
  countAiCullFilters,
  getAiCullBadge,
  matchesAiCullFilter,
  parseBurstSizeFromReason,
} from '../src/lib/aiCullDisplay.ts'

function makeFileRow(partial: Partial<DownloadFileCandidate> & { id: string; branch_type: string; version_no: number }): DownloadFileCandidate {
  return {
    photo_id: 'GP-TEST',
    file_name: `photo_v${partial.version_no}.jpg`,
    original_file_name: 'IMG_0001.JPG',
    object_key: `https://photo.filmstein.com/proj/GP-TEST/${partial.branch_type}/photo_v${partial.version_no}.jpg`,
    storage_provider: 'r2',
    bucket_name: 'filmstein',
    created_at: `2026-12-16T12:00:0${partial.version_no}Z`,
    ...partial,
  }
}

test('P0 strict download selects exact v1 original vs v2 AI display without silent fallback', () => {
  const aiRetouchedRows: DownloadFileCandidate[] = [
    makeFileRow({ id: 'v1-orig', branch_type: 'original', version_no: 1 }),
    makeFileRow({ id: 'v1-disp', branch_type: 'display', version_no: 1 }),
    makeFileRow({ id: 'v1-thumb', branch_type: 'thumb', version_no: 1 }),
    makeFileRow({ id: 'v2-disp', branch_type: 'display', version_no: 2 }),
    makeFileRow({ id: 'v2-thumb', branch_type: 'thumb', version_no: 2 }),
  ]

  const orig = selectStrictDownloadFile(aiRetouchedRows, 'original')
  assert.equal(orig?.file.id, 'v1-orig')
  assert.equal(orig?.versionNo, 1)
  assert.equal(orig?.branch, 'original')

  const curr = selectStrictDownloadFile(aiRetouchedRows, 'current')
  assert.equal(curr?.file.id, 'v2-disp')
  assert.equal(curr?.versionNo, 2)
  assert.equal(curr?.branch, 'display')

  // AI retouch has no v2 original -> must return null instead of silently returning v1 original!
  const retouchedOrig = selectStrictDownloadFile(aiRetouchedRows, 'retouched-original')
  assert.equal(retouchedOrig, null)
})

test('P0 strict download returns null when v1 original is missing instead of falling back to display', () => {
  const displayOnlyRows: DownloadFileCandidate[] = [
    makeFileRow({ id: 'v1-disp', branch_type: 'display', version_no: 1 }),
    makeFileRow({ id: 'v2-disp', branch_type: 'display', version_no: 2 }),
  ]

  assert.equal(selectStrictDownloadFile(displayOnlyRows, 'original'), null)
  assert.equal(selectStrictDownloadFile(displayOnlyRows, 'current')?.file.id, 'v2-disp')
})

test('P0 strict download returns v2 original when manually uploaded retouched original exists', () => {
  const manualRetouchRows: DownloadFileCandidate[] = [
    makeFileRow({ id: 'v1-orig', branch_type: 'original', version_no: 1 }),
    makeFileRow({ id: 'v1-disp', branch_type: 'display', version_no: 1 }),
    makeFileRow({ id: 'v2-orig', branch_type: 'original', version_no: 2 }),
    makeFileRow({ id: 'v2-disp', branch_type: 'display', version_no: 2 }),
  ]

  assert.equal(selectStrictDownloadFile(manualRetouchRows, 'original')?.file.id, 'v1-orig')
  assert.equal(selectStrictDownloadFile(manualRetouchRows, 'retouched-original')?.file.id, 'v2-orig')
  assert.equal(selectStrictDownloadFile(manualRetouchRows, 'current')?.file.id, 'v2-disp')
})

test('P1-A getAiCullBadge distinguishes genuine burst picks from single clean shots', () => {
  assert.equal(getAiCullBadge({ status: 'SELECTED_BEST', reason: 'single_clean_shot' }), null)

  const burstPick = getAiCullBadge({
    status: 'SELECTED_BEST',
    reason: 'best_of_4(score=90.9,eyes=89,sharp=100)',
  })
  assert.deepEqual(burstPick, {
    kind: 'burst_pick',
    labelKey: 'Group pick',
    burstSize: 4,
    tone: 'emerald',
  })

  assert.equal(parseBurstSizeFromReason('best_of_5(score=91)'), 5)
  assert.equal(parseBurstSizeFromReason('single_clean_shot'), undefined)

  assert.equal(getAiCullBadge({ status: 'CULLED_BLINK', reason: 'closed_eye_detected' })?.kind, 'blink')
  assert.equal(getAiCullBadge({ status: 'CULLED_DUPLICATE', reason: 'burst_dup_of_GP-1' })?.kind, 'duplicate')
  assert.equal(getAiCullBadge({ status: 'CULLED_BLUR', reason: 'soft_focus' })?.kind, 'blur')
  assert.equal(getAiCullBadge({ status: 'SELECTED_BEST_FALLBACK', reason: 'all_blinked_rescue' })?.kind, 'burst_fallback')
})

test('P1-A AI filter matching and counting work non-destructively across all categories', () => {
  const photos = [
    { aiCull: { status: 'SELECTED_BEST', reason: 'single_clean_shot' } },
    { aiCull: { status: 'SELECTED_BEST', reason: 'best_of_3(score=92.4)' } },
    { aiCull: { status: 'SELECTED_BEST_FALLBACK', reason: 'all_blinked_rescue' } },
    { aiCull: { status: 'CULLED_BLINK', reason: 'single_shot_closed_eye' } },
    { aiCull: { status: 'CULLED_DUPLICATE', reason: 'burst_dup_of_GP-1' } },
    { aiCull: { status: 'CULLED_BLUR', reason: 'soft_focus' } },
    { aiCull: undefined },
  ]

  assert.deepEqual(countAiCullFilters(photos), {
    all: 7,
    best: 2,
    blink: 1,
    duplicate: 1,
    blur: 1,
  })

  assert.equal(photos.filter((p) => matchesAiCullFilter(p, 'all')).length, 7)
  assert.equal(photos.filter((p) => matchesAiCullFilter(p, 'best')).length, 2)
  assert.equal(photos.filter((p) => matchesAiCullFilter(p, 'blink')).length, 1)
  assert.equal(photos.filter((p) => matchesAiCullFilter(p, 'duplicate')).length, 1)
  assert.equal(photos.filter((p) => matchesAiCullFilter(p, 'blur')).length, 1)
})
