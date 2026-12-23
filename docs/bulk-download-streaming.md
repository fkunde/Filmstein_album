# Large album downloads without VPS memory or disk staging

Candidate: bulk downloads use STORE ZIP / ZIP64, never recompress existing
JPEG/RAW and never assemble a Buffer, Blob, or archive-sized temp file.
The ZIP contains flat UTF-8 filenames, with duplicate names disambiguated.
The writer keeps file metadata + CRC values only and emits ≤64 KiB chunks
with sequential reads and backpressure. ZIP64 size/offset/EOCD fields are
supported; request limit is 1,000 unique photos / 1 TiB declared total.
Metadata queries run in batches of 25, capped at 30,000 file-version rows;
legacy rows missing size can use up to 50 sequential HEAD/stat lookups
(15 seconds each), then request a smaller selection. No bulk HEAD fanout.

## Browser paths

- Chrome/Edge secure contexts with File System Access API: user selects
  destination; authorized metadata plan; fetch each selected source directly
  from R2 using short-lived signed GetObject URLs, in batches of ≤20 and
  ≤512 MiB (one oversized single file allowed). The browser writes the ZIP
  to the chosen local file, not RAM. The server signs URLs only for the
  configured private-bucket objects, after the same authorization/variant
  checks. Links expire after 30 minutes and are acquired on demand.
- If direct CORS/storage access fails before the first ZIP byte is written
  or a source is local/legacy remote, stream the same planned server response
  to the chosen disk file. A later source or version mismatch aborts; no
  silent partial archive. No fallback to a Blob.
- Safari/Firefox/iOS or browser contexts without file-picker support: perform
  authorized metadata preflight and submit a same-origin POST form for the
  native download manager. The server streams sequentially, two concurrent
  archive responses per application process, no temp archive or image cache.
  Cancellation/disconnect aborts the current storage read. HTTP body has
  exact Content-Length, no-store/no-transform and X-Accel-Buffering:no.
  Verify production nginx respects this header and Cloudflare/proxy idle
  timeouts before claiming large fallback transfer is production-tested.

## Permissions and watermark protection

All requests (plan, link batches, native/server actual download) re-check
selected photo availability and manager-project permissions or public
published/share-password/folder-password permissions. A mixed denied
selection fails as a whole; no unauthorized object links. Native form is
same-origin guarded, and client-safe mode permits preview only. Admin
original = camera/first version; full = latest original; preview = latest
display. The selected file IDs and byte lengths are compared to the plan
again before actual server streaming, and each signed browser link must
match the same file ID/length.

Required watermarks are never bypassed. For client-safe watermarked downloads,
only persisted preview matching the latest display version, current watermark
signature and (in production queue mode) the existing read-only
snapflare_watermark.current_preview result is eligible. No real-time bulk
rendering. If a preview is stale/missing, return "watermarked previews are
not ready" and ask the user to retry; never return old/unwatermarked output.

No new DB migration, no CORS/bucket mutations. Existing R2 credentials/peer
access only. Direct signed URLs require allowed cross-origin GET (if missing,
the first-file direct failure automatically uses bounded server streaming).
Candidate tests: small actual ZIP independently read by Python, sparse
10 GiB logical ZIP64 headers/central directory independently recognized
(<1 MiB allocated, no real image payload), route authorization, link batch
limits, watermark readiness, abort/truncation, browser direct/fallback/native
and cancellation. Real production network, browser saver and nginx/Cloudflare
path require controlled acceptance with a synthetic authorized download.

## Production component acceptance (2026-12-23)

Before deployment, a dedicated random 168-byte synthetic R2 object was
conditionally created. Signed HEAD returned the exact size/ETag, signed GET
with Origin `https://snapflare.filmstein.com` returned HTTP 200, exact SHA-256
and byte length, ACAO `*` and exposed `ETag`. Diagnostic OPTIONS returned
204 with GET/HEAD/PUT allowed. The actual GET uses no custom request headers;
Content-Length is CORS-safelisted. Only that synthetic object was conditionally
deleted using its ETag (204), followed by signed HEAD 404. No customer files
or bucket settings were changed. Read-only nginx inspection confirmed both
vhosts use HTTP/1.1 upstream, 300-second proxy read/send timeout and no
`proxy_ignore_headers`, so upstream `X-Accel-Buffering:no` can disable default
proxy buffering. This is component/configuration acceptance, not a live 10 GiB
archive or browser Save-As test. Verify full archive transfer and edge timeouts
after deployment; the earlier logical ZIP64 test is independent evidence.
