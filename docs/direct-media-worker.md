# Direct image worker — review candidate, not approved for deployment

## Repeatable isolation check

With Node 24, dependencies from npm ci, and a local PostgreSQL 17 tool directory:

    PG_BIN=/path/to/postgresql17/bin bash scripts/test/direct-worker-pg17.sh
    npm test
    npm run test:ui
    npx tsc --noEmit

Run as an ordinary user. The harness creates a fresh synthetic cluster on a
private socket, never uses an existing schema or R2 credentials, and stops it
on exit. The fixture runs the real Next completion handler (fixture auth and
query adapter), the built CLI, real Sharp and real PG functions as the worker
role. Only S3 transport is replaced in the worker. It injects a failed PUT,
a late transactional constraint failure, retries, stale target, lost lease,
wrong source hash and a competing process. This does not test actual R2,
Linux release packaging, live grants, or a full production schema.

## Boundaries

* Direct init requires claim guards plus the private work trigger and bucket.
  Completion HEADs storage and conditionally changes initiated to uploaded;
  an AFTER trigger updates the matching placeholder in the same transaction.
  Project views and HTTP recovery calls no longer start an encoder. The
  internal process endpoint reports external scheduling, not fictitious work.
* The separate CLI is disabled unless SNAPFLARE_MEDIA_WORKER=enabled. Pausing
  the service leaves durable work in PostgreSQL. There is no inline fallback.
  Use SNAPFLARE_DATABASE_MODE=postgres, SNAPFLARE_MEDIA_DB_SOCKET_DIR,
  SNAPFLARE_MEDIA_DB_NAME, SNAPFLARE_MEDIA_DB_PORT (default 5432), and
  SNAPFLARE_MEDIA_SCRATCH_ROOT (absolute, private, initially nonexistent).
  A dedicated OS account must have peer access only as snapflare_media_worker
  in this database; no TCP, admin session signing key, PostgREST JWT or DB
  password is required. Supply only bucket-scoped R2 credentials to the worker.
* One dedicated advisory lock and one scratch connection. One job at a time,
  240 s abort deadline, 6 min lease, up to three attempts with 5/10 s backoff.
  Incomplete handshakes expire after 2 h. Stale leases recover on the next
  claim. No automatic retries of failed jobs beyond that bound. Manual retry
  through project operations remains restricted to eligible failed placeholders;
  a failed overwrite requires a fresh authorization. Scratch reserves the actual
  declared source plus 128 MiB aggregate image outputs (zero for RAW) plus
  overhead, inside the existing 500 MiB soft/1 GiB hard accounting and free
  space floor. Cap input at 48 MP; unsupported inputs fail, not downscaled
  behind the user's back. Only a bounded EXIF prefix is read into JS.
* SHA-256 verified originals and generated JPEGs use separate immutable keys,
  conditional PUT, HEAD size and streaming hash verification on conflicts.
  Publishing uses one transaction with a locked baseline of live file IDs,
  a lease and a session/configuration snapshot. Overwrite creates the next
  monotonically numbered version and retires the prior active files to the
  existing recoverable trash event. Copies and objects remain registered.
  Restore the event using project operations; restore does not by itself
  remove the replacement. No permanent deletion or renumbering. RAW-only
  replacements are refused so a visible display cannot disappear.
* A failed staging/transaction does not delete old or staged storage. Receipts
  and failed work retain reconciliation information. No unattended sweeping
  of uploads or failed conditional PUTs; reconcile the staging namespace
  separately from canonical objects. Never run a bucket-wide age policy.

## Future maintenance gate — do not execute on production from this branch

1. Stop intake, drain existing sessions and workers, back up and restore-test.
   Audit project_events RLS, ownership of all business tables, file/copy and
   upload triggers, peer rules, worker connection headroom, private originals,
   and bin filtering with a full synthetic business schema. No automatic DDL
   in the deployer. Apply candidate 010000 through 080000 in order only in a
   disposable DB for now. Configure snapflare_watermark.settings with the
   authorized bucket (fixture example in the harness). Check as anon:
   SELECT public.snapflare_direct_ready(); Require true.
2. Build with node scripts/build-media-worker.mjs on CI. The Linux release
   includes .next/standalone/.next/media-worker.cjs; test the extracted file
   first with SNAPFLARE_MEDIA_WORKER=paused. No installation/build on VPS.
   Later supervise the process under its own OS user with Restart=on-failure,
   explicit memory/CPU caps, UMask=0077 and writable paths limited to the
   scratch parent. Stop before changing release symlink and restart against
   the same release as Web. Keep the canonical web environment unchanged.
3. Before any release, verify actual Linux memory and disk pressure, worker
   restart on deploy/rollback, customer consent and all exposure paths,
   and downstream Blink/AI handoff. The new AI outbox requires migration 09
   and the matching Mac worker (see ai-lab/retouch_service/README.md).
4. To back out, freeze writers again. Preserve receipts, versions and all
   R2 objects. The reverse 080000 script refuses rollback with work/receipts;
   reconcile them first. Never restore an older snapshot over later writes.
   Do not restart an older destructive overwrite path on outstanding jobs.

## Service and remaining acceptance gates

See ops/deploy/snapflare-media.service.example (not installed). Its PartOf
and WantedBy bind stop/start to the existing release switch once explicitly
enabled; a release with no worker file must not start this service. These are
trial limits, not measurements. Confirm the node binary path, OS permissions,
socket group and a narrow peer map, release readability and parent disk quota
in staging. Point SCRATCH_ROOT (full name above) at a new child of
/var/lib/snapflare-media, never at the StateDirectory itself. Do not give the
worker access to the web environment. Validate with the actual Linux artifact
and restart/rollback before approving production. In particular, SIGKILL,
memory pressure and disk exhaustion on a shared 1 GiB host need a maintenance
window. An exhausted scratch root must not be manually cleared while in use.

On synthetic PG17 a competing process was refused, a lost lease recovered,
a simulated 385 MiB available-space input did not spend an attempt, and an
injected dropped reply **after** real SQL commit was reconciled via receipt.
This is not a real disk-fill test. Failed/abandoned R2 staging cleanup still
requires a reference-aware reconciler. The original, prior retouches and old
registered files must never be treated as disposable staging.

## Matching JPEG and deployment order

After the 01–08 media migrations and 09 private AI outbox, while uploads are drained,
apply `psql -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261223100000_upload_display_1600.sql`.
Check the upload_sessions_display_preset_check constraint and test 1600, 4000 and
6000 from direct init through completion, before enabling new clients. The matching
rollback under supabase/rollback refuses to drop 1600 support while those sessions exist.
Do not delete history to force a downgrade. Older clients default to 4000 as before.

A JPEG with the exact selected long edge, three sRGB channels, no color profile
or Adobe transform, and orientation 1 or absent can retain its compressed scans
(including progressive scans) even above 1 MiB. Source label does not grant access.
The direct worker only considers inputs through 120 MiB inside its 128 MiB output
reservation. The full original is always stored separately. Display is a new object
with APP, comments and trailing data removed. A nontrivial orientation, profile,
unknown marker structure, mismatched edge or original-size/retouch mode goes through
Sharp with autorotation instead. The direct worker still creates the thumb and
publishes the display through the regular watermark and permission paths. Files that
cannot be safely decoded fail the job. No implicit downgrade of resolution.

## Compatibility gates before switching

* Standard FTP and multipart new/version submissions keep their synchronous route;
  their asset object keys are now immutable per claim. Failed or ambiguous legacy
  inserts are retained for review, not deleted. Managers are checked against the
  resolved project. Test the actual clients before release.
* The exceptional multipart `uploadCategory=overwrite-original` must specify an
  existing image target (photoId or a recognized embedded ID) and have manager
  credentials. The FTP internal ingest token cannot authorize a replacement.
  The response is **202 uploaded**, not a synchronous 200 display URL. Poll
  GET /api/upload/direct/sessions/{sessionId} for completed/failed with a bound;
  do not retry an uncertain response blindly. RAW-only overwrites are not safe.
  Use direct transfers for large images. The fixture posts an actual multipart
  Request, rejects missing project management permission, then tests processing
  failure and later atomic success with all previous objects preserved.
* The direct Web flow still uses init/PUT/complete. The internal process endpoint
  now authenticates and returns 202/external, not synchronous processing. Verify
  the daemon is active before reopening uploads. Blink's existing blink_claim
  reconciliation picks up eligible new displays (up to three minutes); it is not
  dependent on the old in-process enqueue hint. Check a paired test project.
* AI r2-v2 deliberately retires binary preview and worker proxy, requires a new
  Mac worker, and makes single-photo edits asynchronous. See ios-ai-retouch-api.md.
* Use [media-gc.md](media-gc.md) for migration 11 and dry-run only. Rollback
  order is 11, 10, 09 then earlier dependencies, only when each precondition
  allows it; otherwise leave durable schema and disable consumers. Never roll back
  to a client that could pre-delete existing versions or reactivate a web AI proxy.
