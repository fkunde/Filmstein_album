# Next media performance work (2026-12-23)

The 356-photo production test (all complete) is documented in
[germany-postgres-developer-handoff.md](germany-postgres-developer-handoff.md).
Compare per-phase metrics and outputs, not just wall time across different photos.
Keep one worker, current 65% CPU / 180 MiB memory-high cap until measured.
The worker was throttled in ~41–42% of active cgroup periods; it averaged
35–38% CPU during transfer/drain and crossed memory.high frequently. Raising
concurrency is not the first optimization on this 954 MiB, 1-vCPU host.

## Highest ROI: original R2 publication
Browser uploads to a staged key through a signed URL. Worker downloads,
verifies, derives and currently PUTs the same original to a canonical key.
All 356 JPEG sources totaled 3695 MiB, generated 4000px display 219.7 MiB,
thumbnail 6.7 MiB. Original was 94.2% of object output bytes. R2 internal
copy could eliminate this egress from VPS, not the download needed to render.
Do not collapse staging and publication; source immutability, conditional
creation of target, checksum and durable receipts are necessary.

Cloudflare documents source and destination conditional CopyObject operations:
https://developers.cloudflare.com/r2/api/s3/conditional-operations/
and https://developers.cloudflare.com/r2/api/s3/extensions/ .
Destination copy condition is beta, and CopyObject checksum algorithm
header is not supported. Validate isolated random source/destination only:
create-only source PUT with known SHA, GET verified ETag and streaming SHA,
CopySourceIfMatch, atomic destination create-only header, trusted metadata,
HEAD length/identity and full GET digest; wrong source ETag, wrong/current
destination, concurrent copy race, lost response, mutable source attempt;
preserve staging until durable receipt and existing GC / reconciliation.
If any requirement fails, retain current conditional stream PUT. No production
copy rollout or bucket changes until isolated acceptance passes.

## Safe near-term work
- Hash SHA-256 during R2 scratch write and reuse only if private workspace,
  file identity and bytes are proven unchanged; keep upload integrity and
  idempotency verification. Record sampled per-stage timings and encode reuse.
- Resize/compress only as needed. Of 356 photos, 112 max edge <4000,
  86 exactly 4000, 158 >4000; many smaller images carry ICC, so preserve
  color/orientation and privacy. Only ~13 immediately satisfy safe <=1 MiB
  source rule; benchmark MozJPEG vs libjpeg-turbo at matched size/quality.
- Cache prepared watermark overlays by generation/width/opacity, bounded
  bytes and invalidated on new settings, not just raw logo. Avoid repeated
  logo and display metadata decode. Verify visual equality.
- Existing legacy multipart and batch ZIP paths can buffer large files.
  Prefer direct signed permitted R2 downloads, locally stream STORE ZIP64,
  or server stream sequentially (no whole archive/whole-file memory or disk
  buffer). Preserve published/variant/download authorization, source privacy,
  safe filename and cancellation; test >4GB logical synthetic streams.
