# Snapflare PostgreSQL developer handoff

The operator reports that on 2026-12-22 Germany switched to PostgreSQL 17 and
PostgREST 16.8 on private Unix sockets. This note does not independently verify
the live configuration. GitHub main fetched for this branch was `a650a6c`;
this optimization branch is not production-ready and must not be deployed.

## Local development

Use `.env.example` with fictional local-only credentials and an isolated local
schema. Its default `SNAPFLARE_DATABASE_MODE=legacy` intentionally cannot switch
production on deployment. For an explicitly prepared PostgreSQL test environment
use `SNAPFLARE_DATABASE_MODE=postgres`, `SNAPFLARE_POSTGREST_SOCKET` and a private
`SNAPFLARE_POSTGREST_JWT_SECRET`. Blink and project actions additionally use the
`SNAPFLARE_BLINK_DB_SOCKET_DIR`, `_NAME`, `_PORT` and corresponding
`SNAPFLARE_ACTION_DB_SOCKET_DIR`, `_NAME`, `_PORT` variables. A DATABASE_URL
alone is not the application's complete configuration. Never put real secrets
in source control or expose PostgreSQL or the bridge publicly. A successful
login smoke test does not provide a complete business schema or prove upload,
worker, permission, and watermark functionality.

## Migrations and recovery

The tracked deployer does not apply SQL migrations. Maintain a separately
reviewed migration ledger and explicit ordering; never infer production schema
from Git history alone. Back up, verify restoration in isolation, record the
current schema and role/ACL/RLS state, then apply only reviewed migrations in
order and verify both schema and application behaviour. Supply a tested
rollback and handle new writes before restoring an older snapshot; rollback of
code alone cannot reverse database writes. The optimization migrations numbered
20261223010000–070000 are candidates and must not be applied until their
individual dependencies and end-to-end acceptance have been completed. The
050000–070000 media and watermark changes in particular are incomplete.

The canonical production environment is `/etc/filmstein_album/filmstein.env`;
release packaging must preserve it rather than copying stale release settings.
Preserve the existing `ADMIN_SESSION_SECRET`, webhook and R2 credentials and
session semantics; never log their values. Verify runtime environment sources
and any build-time `NEXT_PUBLIC_*` inlining during a simulated deployment before
release. Consult `docs/postgres-transition.md` for the existing transition details.

## Production bridge correction (2026-12-23, PR #6)
Release 56694a6 is deployed on Germany PostgreSQL. Eleven media migrations
20261223010000 through 20261223110000 were applied after a verified fresh
backup; media worker runs separately with CPU/memory/scratch bounds, GC stays
dry-run, canonical backend ENV is persistent across release changes.

A signed private PostgREST RPC returned PGRST202 despite both DB guard functions
existing and returning true: PostgREST had an old schema cache. This rejected
upload initiation before any upload rows or R2 objects were created. Reload
the private bridge schema cache (NOTIFY pgrst, 'reload schema'; or on the
existing Germany systemd service, SIGUSR1). Verify **through the actual
private socket with the app's signed internal JWT** that both
snapflare_direct_ready and snapflare_upload_claims_ready return HTTP 200
and boolean true before opening a maintenance window to traffic. SQL-only
checks are insufficient. Never disable the guard to get uploads working.

The selection panel also returned 42501: the original Supabase
client_selections migration grants only service_role, whereas this private
bridge signs short-lived anon-role JWTs. Germany-only repair:
ops/deploy/germany-client-selections-bridge.sql. It preserves RLS, requires
the bridge session identity and signed JWT role claim, and grants only
SELECT/INSERT/UPDATE (no DELETE). The bridge Unix socket is readable only
by its dedicated OS identity and is not public; app-level project/share
authorization still applies. Never install this script on hosted Supabase
or expose PostgREST publicly. Rollback is the neighboring rollback file.
Production verification: both readiness RPCs HTTP 200 true; actual selection
fields query HTTP 200 empty array for the test project; no delete privilege.
No customer photo or selection records were modified.

### Production pressure test 2026-12-23 (56694a6)

Actual multiple web batches, 356 acknowledged originals totaling 3,695 MiB
(3.61 GiB), all 356 completed. No failed *accepted* upload sessions, OOM kills,
database deadlocks or temporary database bytes. Before the bridge fix, the
guard rejected a 308-file attempt before creating sessions; later duplicate
attempts rejected by the active-claim guard are not counted as accepted jobs.
Those duplicate preflight cases are covered by the follow-up candidate.

Observed activity 14:29:00–14:48:14 UTC, first session 14:29:12, final session
created 14:41:51, all originals acknowledged by the 14:42:10 sample and final
render 14:48:11. Two lightweight probe files were joined by absolute timestamp,
discarding the 11-second overlap; no probe restart of production services.
VPS 1 vCPU, 954 MiB RAM. Samples for actual old 88-photo test span
2026-12-22 21:08:36–21:17:24 UTC.

| Metric | Old 88 | New 356 |
|---|---:|---:|
| Active sample window seconds | 528 | 1153 |
| Photos/minute (including transfer overlap) | 10.0 | 18.5 |
| Max simultaneous app + media cgroup MiB | 583 | 320.5 |
| Minimum available system memory MiB | 43.6 | 110.8 |
| Host CPU peak / mean (%) | 100 / 60.1 | 78.7 / 42.1 |
| PG cgroup peak MiB | 85.3 | 88.9 |
| DB transaction commits | 3518 | 10696 |
| Tuples returned | 2405098 | 1172673 |
| Physical block reads / cache hits | 137 / 262077 | 10 / 518991 |
| Peak observed DB connections | 5 | 8 |
| Cumulative swap-in/out MiB | 4066 / 3686 | 5203 / 5239 |
| Scratch peak MiB | n/a | 25.5 |
| Network peak RX/TX Mbit/s | 52.7 / 8.4 | 109.1 / 106.9 |

The two batches differ in file count and sizes; rates are observational, not
a controlled benchmark. App alone peaked at 142.8 MiB, worker at 180 MiB and
65% CPU (intentional cap). Combined peak memory lower ~45%; tuples returned
per accepted photo lower ~88%, swap-in per photo lower ~68%; absolute swap
traffic remains substantial. Keep the CPU cap to preserve web/DB responsiveness.
R2 remains authoritative, local scratch low and bounded. PostgreSQL not the
primary bottleneck; avoid adding image traffic to the web process. The probe
was stopped after the final drain; results are aggregates, no photos or
credentials in this document.

### Follow-up UI release 2026-12-23 (PR #7, 04c309a)

Executed Germany-only 20261223120000 (read-only active AI lease lookup for
the restricted peer) and 20261223130000 (preserve immutable gallery
upload ordering on pending-to-published metadata transitions). A fresh
2,099,028-byte full database backup passed SHA and archive table-list
checks before the migrations. Isolated PG17 migration and rollback checks,
151 Node tests, PR UI CI and Linux release build passed. While the user
was testing we paused deployment; once all active upload/watermark/AI
leases drained, switched at 16:17 CET using the existing authenticated
automatic artifact deployer. Canonical ENV matched release ENV, application
and media worker active (zero restart counts), private PostgREST connected
only to snapflare_final; actual signed readiness RPCs HTTP 200 true,
selection read HTTP 200, direct AI peer function returned 0 for test UUID,
login HTTP 200 and anonymous worker claim HTTP 401. Automatic deploy cron
restored. No database rows/photos deleted or rollback over live writes.

### Next candidate (not executed in production)

Migration `20261223140000_direct_canonical_intake.sql` is required before
explicitly enabling canonical R2 intake. Migration
`20261223150000_ai_worker_active_capacity.sql` adds the private bounded worker
capacity lookup and index; apply before releasing rolling AI completion.
Use a fresh verified PostgreSQL backup, stop active leases and upload/render
work, and run migrations with ON_ERROR_STOP against Germany only. Verify
private peer access, signed bridge readiness, compatibility with old workers,
and the explicit per-job partial completion capability before testing the
new Mac worker. See `docs/ai-worker-r2-isolation-draft.md` and
`docs/direct-canonical-original-intake.md`. Do not roll back an active
canonical binding or restore over newer writes.

Migration `20261223160000_watermark_progress_origin.sql` marks per-job
progress origin and exposes a nested album-only projection from the existing
progress function. Existing jobs conservatively stay album work; AI-only
invalidation never suppresses previously pending album work. Apply before
releasing Web; top-level counts and the media worker remain unchanged.

## Subalbum hierarchy operations

PR #4 permits authorized project managers to reparent or delete subalbums using
the atomic folder-tree functions. The Germany PostgreSQL mode does not grant
those public RPCs to the bridge role. Apply `ops/deploy/germany-folder-actions.sql`
after the public folder-tree migration, before deploying the matching route.
It grants only EXECUTE on two private-schema wrappers to the existing
peer-authenticated backend action role. No anonymous grants, service key,
new credentials, table grants or public listener are added. Legacy mode keeps
the original service-role RPC route. SQL errors are mapped to client-safe
conflict statuses; protected albums with photos or pending uploads remain
blocked. For rollback, revert the release before applying the neighboring
rollback SQL; no originals or customer objects are copied/deleted. Verify
the role ACL and peer connection, authenticated manager route and denied
non-manager route in tests. Do not apply the Germany-only wrapper on hosted
Supabase. Keep the migration/rollback in source control.

### Failed upload placeholders in recycle bin (2026-12-24)

Apply `ops/deploy/germany-failed-upload-bin.sql` once as the database operator before testing whole-photo deletion. It preserves the existing invoker RPC and ACL, permits only terminal failed new-original placeholders with no file rows, logs a standard whole-photo recycle-bin event, and preserves upload metadata when restored. The private helper locks the exact failed session with NOWAIT; a retry trigger rejects resurrection while binned. No R2 objects are deleted, no active uploads are cancelled, and no table or anonymous grants change. Restore any affected placeholder bin entries before using the paired rollback script if they need to be visible while the fix is rolled back.
