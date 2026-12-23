# Watermark queue — isolated candidate, not deployment-ready

Default off; no production installation. The direct media CLI alternates
uploads and watermark work when SNAPFLARE_WATERMARK_QUEUE_ENABLED=true.
The API and worker both need this flag, separate peer identities and the
same authorized R2_PUBLIC_BASE_URL. The API reads progress from PG; projects
predating installation require an authorized initialize_existing(uuid)
call. Uninitialized is not complete. Only same-project managed logos and
same-photo R2 displays are accepted. Generated keys include generation,
source-file ID and job ID. Upload and watermark share the same session lock
and scratch budget. On a missing inline preview, client-render checks access,
raises queue priority, shares a finite wait by photo/signature and redirects
only to a current derivative. Timeout returns 503/no-store; no raw fallback.
Run scripts/test/direct-worker-pg17.sh for a real Sharp+PG17 render against
fake S3, supersession, disable, permission checks and a second idle pass.

Still outstanding: existing-project bootstrap procedure, authenticated
attachment/full-resolution coordination, UI timeout recovery, immutable
logo uploads, and reference-checked R2 garbage collection. Old generated
keys enter a manifest, not an automatic deletion process. Existing copies
require manual review. Keep production off this candidate.

The 060000 migration depends on 050000. The separate 070000 migration adds
conditional publication metadata and a garbage manifest, not object deletion.
On an isolated synthetic PG17 only, run:

```sh
PG_BIN=/path/to/postgresql17/bin bash scripts/test/watermark-queue-pg17.sh
npx vitest run tests/ui/watermarkProgress.test.tsx
```

The API role can execute only the named security-definer functions and must
use a dedicated Unix-socket peer mapping to the app OS account. Database TCP,
password fallback, additional public grants and enabling this example against
production are not part of this candidate. The worker must hold its singleton
advisory lock on one dedicated connection while doing work, abort on connection
loss and use bounded timeouts. Its verified R2 write must happen before the
transactional publication; database metadata alone cannot verify R2 content.

Rollback scripts fail closed while jobs, active work or publication metadata
exist. Stop an isolated worker and explicitly reconcile its objects first;
never erase production data to force rollback. The synthetic test does not
establish real R2 interoperability, web permission parity or deployment safety.

### Headline progress origin (`20261223160000_watermark_progress_origin.sql`)

The existing generation identifies album watermark settings, not why a photo's source changed. A committed AI edit inserts an explicitly marked `display` file (`processing_meta.derived_from = 'ai_retouch'`), which requeues that photo in the same generation. The migration records `jobs.progress_origin` (`album` by default, `ai_retouch` only when an AI-derived display supersedes a completed album job or another AI-origin job). A still-unfinished album job remains album work if AI replaces its source; a new generation (user saves watermark settings/logo), a new upload or a non-AI source update is visible album work. Worker leases, retry logic, R2 publishing and cleanup are unchanged. Existing rows keep the safe `album` default: historical source metadata alone cannot identify origin without risking hiding a real album job.

`progress(project_id)` performs the existing aggregate and also returns `album` (same count fields, generation, enabled) filtered by `progress_origin='album'` in the same scan. The inline album headline uses only `album`; an older backend without this field falls back to the original aggregate. Malformed projections fail closed. The separate AI queue retains its own display. Rollback restores the old function definitions and drops only the metadata field; queued processing is untouched. Apply SQL before publishing the web candidate, and record the usual migration check.

### Renderer version 8: opacity and HD downloads

The alpha fix multiplies each existing RGB(A)/SVG-derived logo's alpha byte
by the selected opacity (instead of `ensureAlpha(opacity)`, which only adds
a missing channel). Transparent holes stay transparent and antialiased edges
retain their proportional alpha. Cached and uncached overlays use the same
rasterization. The v8 signature invalidates v7 previews.

Deploy `20261223170000_watermark_alpha_generation.sql` **only** after backup,
during the authorized maintenance window with the old web and media worker
stopped, active uploads/AI/watermark work drained, and no occupied watermark
lease. It fails closed if the old singleton lock is held, an active lease
remains, or more than 10,000 live photos need regeneration; the operator must
stage larger rollouts. It makes a new generation for existing enabled targets
and queues metadata only, using the existing **one** media worker with normal
scratch/CPU/memory limits. No image bytes are rendered by SQL. Old completed
generation rows and objects remain until a new immutable preview passes
publication checks; the prior object becomes a normal guarded GC candidate.
The migration is idempotent on a repeated run. An old binary cannot understand
v8 signatures; prefer roll-forward. If a binary rollback is unavoidable, stop
web/media and drain work, take a fresh database backup, then execute
`supabase/rollback/20261223170000_watermark_alpha_generation.sql` as the same
authorized PostgreSQL operator before starting v7. It creates fresh v7
generations for currently enabled v8 projects and requeues their latest
displays (same 10,000-photo cap and lease guards), preserves all newer uploads
and edits, and retains the stricter latest-source lookup. Existing v8 objects
are retained until v7 publishes replacements; do not restore a stale whole
database over user changes. Reapplying the forward migration creates new v8
generations again. Legacy existing previews with separate copy records remain
protected by the existing publication guard and may require reviewed cleanup
rather than an automated overwrite.

Published HD attachment requests now select the exact current preview through
the same scoped queue lookup as preview display. HEAD looks at metadata only,
does not prioritize, download the source, or render; it returns 503 while the
preview is unavailable. GET may prioritize this single photo and accepts only
an immutable same-project/same-photo preview key. Current HD attachments
stream that existing R2 object with attachment headers by default (bounded
stream, no full file buffer and no re-encoding). The optional server-only
`SNAPFLARE_WATERMARK_R2_ATTACHMENT_REDIRECT=true` permits a 60-second
presigned GET with response content-disposition, **only after real provider
acceptance**. Do not enable until an actual authorized synthetic download
returns attachment headers; Cloudflare's published S3 compatibility table
does not explicitly list that override. Full-size remains the original
source's independently watermarked JPEG; its HEAD checks source and logo
availability without decoding or compositing, and GET fails closed on failure.
Both modes, including non-watermark, enforce published/share/password/folder
access before storage; the legacy client-safe download forwarding accepts
only share cookies and never forwards them to R2.

### Interim web resource protection

Legacy on-demand watermarked GETs are single-flight across a web process
(no waiting requests); remote/local compressed input is bounded to 12MiB,
Sharp to 24M input pixels, logo to 5MiB/8M pixels, and libvips cache disabled
for that render. Unknown distinct-large metadata and oversized images return
503 with `X-Large-Render-State: resource-limit`, while competing requests
get `busy`/Retry-After. Legacy large output is not retained in the web
memory cache. A true large request never falls back to smaller display bytes.
Known same-HD originals instead use the already-current generated HD key.
Non-watermarked responses stream their authorized source without whole-file
buffers. This is a conservative compatibility guard, not a hard native-memory
isolation boundary; large jobs above the limit require the capped media worker.

### Optional distinct-large watermark worker

`20261223180000_large_watermark_queue.sql` installs a private, on-demand
queue. Both Web and Media worker must receive
`SNAPFLARE_WATERMARK_LARGE_QUEUE_ENABLED=true` only after isolated PG17,
synthetic provider and 45MP memory acceptance. Default is false. Do not roll
out the interim 24MP Web guard alone to customers who require 45MP large
watermarked downloads; enable the verified queue in the same maintenance
window or retain the existing legacy release until ready.

Each authorized request identifies one current project/photo/generation/
original-file/signature; DB validates latest display/original version and
current target before returning a ready temporary derivative. Max eight
queued/processing jobs globally, two attempt limit, existing singleton
media worker, 120MiB compressed source, 48MP input, 64MiB output and
shared scratch reservation. No Web decode/rasterization when the queue is
enabled. Same-HD large requests use the persisted HD; unwatermarked
downloads stream their exact authorized source. Large preview GET may wait
at most eight seconds, then returns 503 with pending state. A single
download action can initiate one preparation and poll metadata at most
three times; HEAD itself never enqueues or decodes. Unsupported/stale
originals fail closed, never display a lower resolution as Large.

R2 keys are immutable `client-large/<generation>/<source>-<job>.jpg` with
a two-hour temporary reservation, not public photo_files variants. Only the
same current identity is reused. Admin bulk callers may read descriptors or
prepare selected missing items after project authorization (requirePublished
false only for that trusted admin path); no full album generation. Ready
lookups require at least 35min remaining so an archive's 30min signed URL
cannot outlive retention. Stage identity/bytes/SHA are recorded before PUT;
old and expired keys are no longer returned. After a grace period the
optional `SNAPFLARE_WATERMARK_LARGE_GC=apply` processes at most one expired
generated key per minute, requires exact job-key prefix + size + SHA + ETag
and a conditional delete with HEAD404 reconciliation. Default dry-run means
no deletion; do not activate GC before actual disposable provider
acceptance. A failed/mismatched provider check holds the object and backs
off 24h, rather than risking deletion of unknown data. Never touches raw,
original, display or ordinary HD objects. Roll back by disabling BOTH
large feature/GC flags, keeping private receipts for later guarded cleanup,
and restarting the previously reviewed version in authorized downtime;
do not drop receipt tables or bulk-delete R2 keys.

Full-size encoding uses quality-92 **baseline JPEG**, not progressive
MozJPEG scan/trellis/Huffman optimization. A synthetic 8192×5464 noisy
JPEG (26MiB input) on Mac measured 503MiB peak RSS / 8.45s with progressive
MozJPEG versus 171MiB / 0.34s with baseline (23MiB versus 27MiB output);
this is an illustrative local benchmark, not an assurance of Linux
cgroup memory. HD's quality-84 MozJPEG stays unchanged. Test actual Linux
45MP baseline, orientation/progressive source cases under the existing
256MiB worker service limit before enabling; a failed/expired job is never
retried indefinitely or silently downgraded.

For portrait 45MP baseline JPEGs, preserve native pixel order (no decoded
full-frame rotation): orient only the small overlay inversely and insert
a minimal EXIF IFD0 Orientation into the resulting baseline JPEG. Browser
orientation and dimensions remain correct; all other source EXIF is removed.
Synthetic orientation 1–8 placement/color tests passed. A 45MP noisy EXIF6
source measured 170.5MiB peak RSS / 0.53s (orientation tag retained) versus
312MiB peak for physically rotating the decoded base. Giant progressive or
CMYK/non-RGB JPEGs over 16MP fail permanently **before** expensive decode;
offer the current HD watermark or allow an authorized camera-original
download, never label the HD result as large. Baseline 45MP RGB is the
supported initial scope.

Actual isolated Linux acceptance: from candidate repository with Node 24 and
dependencies installed, run `bash scripts/test/large-render-cgroup.sh` on
a test machine/CI with cgroup v2 and passwordless sudo (or root). It prepares
a deterministic 45MP noisy EXIF6 JPEG from generated pixels, then runs the
real renderer with worker SDK modules and 32MiB cache ballast, under systemd
MemoryHigh=180MiB / MemoryMax=256MiB / MemorySwapMax=0. It asserts exact
native and displayed dimensions, baseline output and removal of private EXIF.
The fixture is removed afterward. Preparation is outside the cap, may use
~300MiB, so run on isolated CI or an approved idle maintenance test machine,
not in the live photo-processing test. Do not infer this acceptance from the
Mac benchmark alone.

### Management batch downloads including watermarks
The management checkbox defaults to unchecked. Camera originals always bypass
watermark processing. HD with the checkbox uses the persisted current client
preview. “Large” selects the latest proven distinct large original or falls
back to the current HD only when no distinct large exists. For a selected
distinct large requiring watermark, plan preflight checks the private current
large receipt (source UUID, generation, signature, job UUID, bytes and exact
scoped immutable key); it schedules at most eight selected missing outputs per
request, subject to the globally bounded queue. No raw image or HD substitute
is returned for a selected distinct large. The browser retries a pending plan
at most six times (5, 8, 13, 20, 30, 30 s). Cancel stops polling but does not
cancel shared already queued jobs. For very large selections or slow renders,
retry manually or split into smaller batches. Terminal unsupported sources
can be downloaded as HD by explicitly selecting HD instead.

Links and native ZIP requests never enqueue. The manifest binds the immutable
watermarked job/object identity and size; version changes/expiration reject a
stale archive rather than silently substitute a new file. Signed links retain
their existing 30-minute lifetime; native/server fallback plans containing
temporary large outputs are bounded to 30 minutes from stream start (current
receipt requires over 35 minutes of remaining lifetime). Direct browser
downloads revalidate each batch of links; very slow downloads may need to
retry/split if assets expire. Public client-safe ZIP remains HD-only and cannot
disable the album watermark.
