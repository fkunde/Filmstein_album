# Prepared watermark overlay cache (candidate)

The asynchronous media worker already reused up to 8 MiB of raw R2 logo
bytes, but each image still read logo dimensions, resized/encoded a PNG and
encoded again after ensureAlpha. The scratch renderer also read the same
display dimensions twice. This update keeps the existing output pipeline:
validate source metadata once, reuse validated logo aspect ratio, prepare the
overlay once per project, exact watermark generation/signature, authorized
object and logo SHA-256, layout width and opacity. Placement is still calculated
for every photo and the final full-image JPEG is still encoded per photo.

The prepared PNG LRU retains at most 8 MiB / 24 entries for ten minutes; the
raw logo LRU stays at 8 MiB / 8 entries. Total retained encoded logo/overlay
bytes are bounded at 16 MiB per media worker (not a cap on libvips' temporary
render memory). Oversized prepared overlays are rendered but not retained.
Concurrent identical preparation is deduplicated; failed preparation is never
cached. A new generation evicts obsolete entries for that project immediately,
and invalidated in-flight work cannot repopulate them. The digest also isolates
refetched logo bytes if an object unexpectedly changed without a signature
change.

This is an output-preserving optimization: keep the previous Sharp two-stage
resize/PNG/ensureAlpha behavior unchanged, including existing alpha channels.
Do not bump the watermark layout/signature version, and do not weaken privacy
fallbacks. A missing or invalid watermark logo still fails rendering. The
worker still checks the exact generation/lease in the atomic publication
function. No new DB queries or migration, R2 object policy, disk budget or
job-concurrency change.

## Synthetic verification

- Seven tests for isolated scratch rendering plus prepared cache: byte-equal
  JPEGs with RGB PNG, transparent PNG and SVG logos / varying orientation and
  position; size/count limits; generation/content invalidation; dedup and
  cancellation of stale in-flight caching; missing logo fails. TypeScript passes.
- Local benchmark: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types scripts/bench/watermark-overlay-cache.mts`;
  12 synthetic 1920×1080 scenes, 1300×800 RGBA PNG logo (858,401 bytes),
  Sharp one thread, internal Sharp cache off. Old 2,375 ms wall / 2,479 ms CPU;
  cached 2,219 ms wall / 2,291 ms CPU (7% wall / 8% CPU improvement in this
  fixture). Identical output SHA-256, one retained overlay of 227,615 bytes.
  Benchmark is local instrumentation, not a production VPS pressure test.

## Production baseline before prepared-overlay optimization

2026-12-23 15:55:46–16:06:06 CET (current release 56694a6). User enabled
watermark on the 356-photo album from earlier upload stress test. All 356
current-generation jobs completed without failure in 619.27 seconds, about
34.5 photos/minute. Probe activity window 624 seconds, peak/mean host CPU
61.1/47.5%; media worker peak/mean CPU 57.3/44.78%, web peak/mean CPU
4.1/0.33%; peak simultaneous Web+media 313.5 MiB, minimum available 106 MiB,
PG peak 94.5 MiB, scratch peak 1.33 MiB, no OOM or deadlocks. Cumulative
swap-in/out 5646/5536 MiB remains substantial. R2 traffic measured 231.7 MiB RX,
235.4 MiB TX, peaks 9.0/7.5 Mbit/s, consistent with rendering existing
display variants rather than redownloading the 3.61 GiB originals. PostgreSQL
3447 commits, 0 rollback, 653173 tuples returned, 0 physical reads/200117
buffer hits, max observed 8 connections. Probe stopped after final drain.
These are aggregate observational metrics only; re-test a comparable album
after the prepared overlay cache is deployed. The local synthetic benchmark
is not a substitute for production measurement.
