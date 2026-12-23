# Optional thumbnail quality calibration

This candidate does **not** disable AI, reject photos, set `ai_cull`, modify
publication status, or delete anything. It produces advisory thumbnail
measurements for a future, explicitly calibrated prefilter.

## Where and cost

Enable only for a controlled calibration run using server-side
`SNAPFLARE_THUMBNAIL_QUALITY_PRECHECK=true`. The default is disabled.
The direct media worker already produces a maximum 400×400 JPEG thumbnail.
The optional precheck decodes that existing derivative (not the uploaded
original, display, R2 object again, or AI output), using bounded Sharp
metadata and raw RGB. It performs two O(width×height) pixel passes with fixed
256-bin histogram and 16 coarse tiles. The JPEG decode RGB buffer is at most
480,000 bytes, luma buffer 160,000 bytes; libvips/Node internals are additional.
The legacy upload path can use the same helper on the already produced
thumbnail buffer; raw-only files are not evaluated.

Results are stored in the immutable thumbnail row, under the namespaced
`photo_files.exif.quality_precheck` field. This is derived telemetry rather
than camera EXIF, placed here because the existing trusted worker publication
already passes each branch's EXIF JSON to the database in its atomic receipt.
No new migration, database update, request, R2 fetch, cache, dependency or
public API field is necessary. A failed or unsupported precheck is omitted;
photo processing continues. Version=1, source=`thumb-jpeg-400`, and
advisoryOnly=true are mandatory. The private server query can select the
first-version thumb when reviewing the original's precheck; do not confuse a
later AI-produced thumb with the original's score. Existing albums are not
backfilled.

A lightweight local synthetic benchmark: 32 400×400 random-noise JPEG samples,
93,749-byte JPEG, after five warmups. Mean wall 3.29 ms, median 2.98 ms, p95
5.60 ms, CPU 4.65 ms per sample on the Mac (during ordinary use, not a VPS
benchmark). This does **not** establish the German 1-core VPS overhead. The
existing aggregate media-timing log has optional `thumbQualityPrecheck`
phase only when enabled; compare CPU, queue time, swap and upload throughput
against the disabled baseline before activation.

## Signals (not classification verdicts)

* Nearly black if 99.9% of pixels have all channels ≤8 and **every** pixel's
  maximum channel is ≤16; nearly white if 99.9% of pixels have all channels
  ≥247 and **every** pixel's minimum channel is ≥239. Smaller than 4096
  pixels is insufficient exposure evidence. Global clipping alone cannot
  distinguish a dark stage with a bright performer or a white product
  backdrop with a tiny object; these conservative additional constraints
  reduce but do not eliminate false positives.
* Report clipped fractions in basis points, luma p01/p50/p99, global
  Laplacian variance and maximum of 16 tile variances. Very-low-detail is
  only an advisory hint when the image is at least 128 px on both axes,
  non-extreme, has tonal range p99−p01 ≥20, global variance <3 and every
  tile variance <8. A single sharp subject region prevents an automatic
  low-detail hint. Tiny, flat, and extreme frames are not evaluated for
  detail. No equivalent of `CULLED_BLUR` is produced.

The tests cover flat near-black/white frames, saturated blue, low-key and
high-key frames with tiny subjects, smooth gradients, detailed checkerboard,
selective sharpness, invalid and oversized inputs, optional disabled state,
and fail-open behavior. These are synthetic guardrails, not a measured
precision/recall score on actual photographs.

## Calibration gate before any AI skipping

1. Run opt-in on a separate album of authorized representative images and
   compare server metrics to the disabled baseline. Include intentional
   silhouettes, low-key stage, black backgrounds, high-key studio, snow,
   skies, smoke, motion blur, intentional bokeh, shallow DOF and distant
   subjects, small images, noisy high ISO and JPEG compression artifacts.
2. Keep the existing AI result and publication workflow enabled, compare
   thumbnail metrics with human-reviewed original-resolution photos and AI
   reports. Quantify false positives and false negatives by scene and camera;
   avoid sampling only obvious failures. Confirm no valuable frame would
   have been skipped and verify threshold stability across JPEG quality.
3. Only after explicit user approval and validation on an independent set
   may a high-confidence catastrophic-exposure signal avoid an expensive AI
   task. Preserve an override/retry route and keep originals accessible.
   Never auto-cull or suppress photos solely from the thumbnail haze/detail
   hint: the previous face/subject-aware scoring remains authoritative.
4. Disable at any time using the same flag, with no migration or cleanup
   required. Version future thresholds so historical calibration remains
   interpretable.
