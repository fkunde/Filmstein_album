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

## Release gates and isolated CI

* On the candidate branch only, `.github/workflows/media-candidate.yml` runs
  on Ubuntu x64 with contents:read, no private config and no artifact upload.
  Node 24 runs `npm ci` and `scripts/ci/check-media-candidate.sh`. Node 20.20.2
  uses the same Linux builder, exact SHA, lock, native binary and bounded
  extractor checks as release. `python3 scripts/ci/check-media-package.py`
  then runs the extracted worker copy and HTTP server, using fake credentials,
  nonexistent PG sockets and paused AI. This tests packaging/auth boundaries,
  not a working business DB or systemd. The main release trigger is unchanged.
* Locally, use a fresh checkout with no .env files except .env.example, Node
  24, Python with NumPy/Pillow and PG17. After `npm ci`, run
  `env -i HOME="$HOME" PATH="$PATH" PG_BIN=/path/to/pg17/bin bash scripts/ci/check-media-candidate.sh`.
  For a native smoke (not Linux provenance), run
  `SNAPFLARE_BUILD_ARTIFACT=1 SNAPFLARE_BUILD_SUPABASE_URL=http://127.0.0.1:35991 SNAPFLARE_BUILD_SUPABASE_ANON_KEY=snapflare-ci-build-marker-only npm run build && node scripts/build-media-worker.mjs && python3 scripts/ci/check-media-package.py --local`.
* Before any main merge, suspend automated intake in an approved window,
  install/review the updated external fetcher separately (git alone does not
  update the installed copy), and keep writers/AI drained until synchronization,
  migrations 01–11, permission checks and a private staging rehearsal pass.
  Provision the service example, worker-only env, PostgreSQL peer, writable
  scratch parent, dedicated user/group snapflare-media and ACL utilities.
  Grant search only on ancestor directories of releases, not membership in
  filmstein. Verify the unit is enabled via WantedBy and that the web user
  cannot change current or releases. Keep GC in dry-run.
* The operator opt-in is the root-owned empty file
  `/var/lib/snapflare-deploy/require-media-worker` outside the repo. Install it
  only after staging. With the updated fetcher a worker package without this
  marker, or a marker without an enabled service and valid worker, cannot
  replace the live release. Old releases without either still work.
  With the marker the release root is root:filmstein 0750 plus a named
  search-only worker ACL; the isolated .media-runtime is root:snapflare-media
  0750 with its own copy of the bundled CLI and traced dependencies. Budget
  this additional tree for each retained release. The fetcher tests that
  .env.production is unreadable to the worker, runs paused as that account,
  and checks worker service state after web health and before reopening.
  Keep maintenance in place independently during initial rollout. An active
  service alone does not prove queue throughput: verify a synthetic upload,
  queue drain, restart and correct watermark before reopening. Never activate
  a release using the pre-change fetcher.
* On failure the fetcher reverts the symlink and restarts the previous service,
  checking its consumer if present. For manual downgrade to a pre-worker build,
  keep uploads and AI disabled, stop and disable the consumer and remove the
  marker only under maintenance after reconciling receipts. Retain canonical
  env, previous release and data. A code rollback is not a storage rollback;
  see [GC guardrails](media-gc.md). Do not downgrade into destructive overwrite
  or image proxy behavior.

## 2026-12-23 maintenance-preflight acceptance (no production writes)

- The complete 28-table Germany PostgreSQL 17 schema-only export was restored on
  an isolated local cluster and the public catalog (owners, ACL, constraints,
  RLS) compared before migrations 01–11, after rollback 11–01, and after reapply.
  The catalog comparisons and full-schema worker/AI synthetic fixtures passed.
  Run `PG_BIN=/path/to/pg17/bin bash scripts/test/rehearse-schema-only.sh /absolute/path/to/trusted-schema-only.dump`.
  The private export and credentials must never be committed. A fresh live
  catalog/drained-upload check, backup, roles and grants still precede application.
- To limit the 10-connection German cluster, share the media peer's serialized
  client for scratch reservations and bound the web AI peer pool to one connection.
  Full-schema fixtures and 139 unit, 17 UI, and TypeScript checks passed after
  these changes. This does not substitute for production concurrency observation.
- A dedicated randomly named synthetic 24×16 JPEG in the configured R2 bucket
  passed signed PUT, checksum/HEAD/metadata, duplicate conditional PUT (412),
  signed GET SHA, mismatched ETag DELETE (412), matching ETag DELETE and HEAD 404.
  Only this synthetic object was touched; no user data was read or removed.
  Keep actual GC in dry-run until the operator explicitly enables it.

### AI queue controls (candidate, not deployed)
The gallery only offers manual AI culling/retouch when the authenticated Mac
worker heartbeat is online; the server also rejects manual enqueue offline.
Revert-original and queue/worker management remain accessible. The queue lists
waiting and leased items for the current project. Cancel one or clear currently
waiting tasks; running leases and photos/R2/publication state are not modified.
New uploads can introduce fresh automatic tasks. A private, read-only
snapflare_ai.active_photos(uuid) function in migration 20261223120000 protects
durable leases across web restarts; apply and verify it before deploying this
candidate. Claim and cancellation share a server lock. Rollback removes only
this function after rolling back the candidate application.
### Duplicate preflight and active uploads

The admin upload analysis checks exact SHA-256 against both the existing canonical
file rows and active upload sessions, scoped to the current project. No image
download or full-album scan is required. An `uploaded` or `processing` claim has
an acknowledged transfer, so a second selection is skipped as an already-queued
duplicate. An `initiated` claim has not acknowledged the original; it is shown as
an in-progress overlap for retry rather than silently discarding the new
selection. Failed and completed-only session history are not evidence of an
existing file; completed uploads are checked via their live file rows.

The direct init route rechecks the exact hash after an atomic claim conflict.
Only a confirmed exact duplicate gets `EXACT_DUPLICATE`. An unconfirmed transfer
gets `EXACT_UPLOAD_PENDING` and bounded retry, while a different hash targeting
the same photo remains an explicit conflict. The existing unique index and
transactional claim guard are unchanged. Same-name, different-content matches are
never treated as exact duplicates, and ambiguous original filenames still
require an explicit decision.
### Source stream SHA and phase timing candidate

The scratch writer computes SHA-256 while streaming the source to its private
file, and captures the actual write descriptor stat before it closes. An
in-process, workspace-scoped attestation contains the digest and device,
inode, byte count, owner, mode, link count, nanosecond mtime and ctime; it
is cleared before workspace cleanup. The direct worker compares that digest
against the session's existing checksum before image decoding. Publication
opens the verified file with `O_NOFOLLOW` and uses bounded, descriptor-pinned
64 KiB reads; the source attestation is accepted only when the descriptor
stat still matches. Files without attestation and all rendered outputs
retain their independent SHA pass. File identity is rechecked before and
after transfer; the conditional single-part PUT still submits
`ChecksumSHA256`, and size/conditional-conflict GET SHA verification and
DB receipt semantics do not change. This avoids one full scratch read for
each authenticated original (3.61 GiB across the previous 356-photo batch);
there is no change to R2 network transfer or encoding quality.

The worker now emits a single `[snapflare-media-timing]` JSON aggregate every
20 direct attempts (including retries). Measurements are monotonic: count,
mean and max milliseconds per stage (GET/spool including reservation,
source verification, metadata, original PUT/HEAD, thumbnail and display
render and publish, stage including cleanup, DB publish, total job), plus
source bytes, success/failure counts and counts of actual JPEG encodes,
display reuse and second-pass encoding. No project ID, filename, photo ID,
R2 key, error text or image content is logged. A partial batch can remain
unreported on shutdown. Use these measurements with the existing cgroup
and DB probes to identify the next bottleneck rather than guessing.

Synthetic acceptance includes source SHA mismatch, same-size rewrite with
restored mtime, inode replacement, mutation during PUT, bounded reads,
lost PUT acknowledgement with matching conditional replay, conflicting
object readback, scratch cleanup, existing real Sharp output tests and
fake SDK boundary tests. No production R2 or DB changes are required.
