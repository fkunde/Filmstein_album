# Basic thumbnail screening (advisory review)

This candidate does **not** disable AI, reject photos, set `ai_cull`, modify
publication status, or delete anything. It produces advisory thumbnail
measurements and private review tags, independent from Mac smart screening.

## Where and cost

The global availability is on unless server-side
`SNAPFLARE_THUMBNAIL_QUALITY_PRECHECK=false`. Each album must explicitly opt in
with `visual_settings.ai_retouch.basic_screen_on_upload=true`; default is off,
including existing albums with smart culling enabled. Settings are independent
from Mac online state, smart culling or retouch. New smart opt-in requires the
Mac online; existing configuration is not changed on a disconnect.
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
No migration, extra per-image database update/request, R2 fetch, cache,
new dependency or public API field is necessary. Management album API exposes
only the versioned categorical review signal; public/client payloads omit it. A failed or unsupported precheck is omitted;
photo processing continues. Version=2, source=`thumb-jpeg-400`, and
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
against the disabled baseline when the user explicitly enables an album.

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
  non-extreme, has tonal range p99−p01 ≥20, global variance <60 and every
  tile variance <250. A single sharp subject region prevents an automatic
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

## Authorized album calibration, 2026-12-23

Read-only metadata identified the named test album with 106 photos. Mac queried
only that album's current thumbnail rows and downloaded 106/106 bounded JPEG
thumbnails straight from R2; no source/HD images, VPS media relay or photo
mutations. Initial strict detail threshold 3/8 flagged 0/106. The 106-photo
contact sheet (checked locally) contained one unequivocally whole-frame blurred
frame (sample 74; global Laplacian variance 42.0 and largest tile 202.5). The
next lowest global variance was 110.7 with localized detail (tile 591.9).
Version 2's global <60, max tile <250 marks sample 74 alone; the other 105 were
not obviously wholly blurred at thumbnail resolution. In-sample coarse visual
comparison: 1 detected obvious blur, 0 observed obvious false positives, 105
not flagged; this is calibration on the same set, not unbiased precision/recall
or a validated autofocus measure. No whole-frame near-black/near-white positive
was visible; several intentional dark stage/low-key frames remained unflagged.
Exposure sensitivity is not measured on real positive examples. Partial focus
errors, intentional motion/bokeh, subtle face blur, and moderate underexposure
require human or smart review. Synthetic tests validate catastrophic exposure.
No thresholds automatically hide, alter, discard or skip AI for an image.
