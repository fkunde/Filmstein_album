# Snapflare Mac Worker — r2-v2

The web process handles control messages only. The standalone HTTP service retains diagnostics;
image POSTs (including the old burst and instant-preview APIs) are retired. Upgrade the Mac
worker and use album jobs, not a local JPEG proxy. Do not configure a fallback URL.

## Order for an approved deployment

1. Stop polling. Back up the DB, persistent photo jobs directory (private, mode 0700) and canonical
   service environment. Drain active direct uploads. Apply the media migrations through
   20261223080000 in order and set the one authorized bucket in snapflare_watermark.settings.
   On the intended **private** PG17 database, with the migration administrator:
   `psql -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261223090000_ai_worker_publish.sql`.
   No deploy hook runs SQL. Migration 09 installs an upload receipt outbox and a private
   schema; no HTTP RPC, anon grants, database password or TCP listener.
2. Restrict snapflare_ai_api to the web OS account via the existing peer-only Unix socket.
   Example pg_ident line: `sf_ai filmstein snapflare_ai_api`. In pg_hba before wider rules:
   `local <actual_album_database> snapflare_ai_api peer map=sf_ai`, then
   `local all snapflare_ai_api reject`. Verify effective rules and reload. Confirm the role has no
   table DML and no membership in elevated roles. Keep the web app single-instance with the same
   absolute SNAPFLARE_PHOTO_JOBS_DIR across releases. Use canonical SNAPFLARE_DATABASE_MODE=postgres,
   SNAPFLARE_MEDIA_DB_SOCKET_DIR/NAME/PORT and private PostgREST configuration as for the media
   worker. Preserve session secrets; no DB or account credentials on Mac.
3. Deploy matching app + worker. SNAPFLARE_RETOUCH_DISABLED=1 pauses claims and result acceptance;
   the outbox retains direct jobs. Unset or 0 enables pull only, never HTTP fallback. Use the
   super-admin Worker Key UI and interactive prompt (not a command-line key); use an isolated Python
   ML environment with project dependencies, Pillow and locally installed models:
   `PYTHONPATH=ai-lab python3 -m retouch_service.worker --server https://your-album.example --once`.
   Remove --once for normal polling. Legacy workers receive 426. Missing/non-R2/unsupported originals
   must be migrated and registered first. Check pending jobs, failed runs, disabled state and
   synthetic authorized album before permitting customer traffic.
4. Only immutable R2 outputs under three independent random keys are signed. GET/PUT validity
   at most 600/180 seconds. Never log the responses. Worker verifies available source SHA-256,
   derives original/edit, metadata-free display and thumb, PUTs with signed length, checksum and
   create-only precondition. Web HEAD checks each; a transaction rechecks worker identity, lease,
   current version and live files, then registers all three or none. The trusted worker is responsible
   for actual pixel inspection. Display insertion drives the existing watermark queue, not a bypass.
   Check conditional PUT, SHA-256 and HEAD metadata support against an isolated R2 bucket before release.
5. Leases expire in 4–10 minutes. Four total delivery attempts per queued target; manual failures
   appear in run progress, automatic terminal failures are private .failed files (resubmit manually).
   Completed receipts deduplicate retries. Unreferenced immutable keys remain in task manifests
   for later reference-aware GC, never delete an original. On rollback pause polling and disable
   AI, keep new rows and objects, and revert only to a compatible non-proxy app. Empty installation
   only: `psql -X -v ON_ERROR_STOP=1 -f supabase/rollback/20261223090000_ai_worker_publish.sql`.
   Populated rollback refuses until separate reconciliation. No blanket object deletion.

## Synthetic regression

`PG_BIN=/absolute/path/to/pg17/bin bash scripts/test/direct-worker-pg17.sh` (non-root; private
disposable cluster, Python Pillow, fake S3, synthetic engine, real HTTP handlers and worker code);
`python3 ai-lab/retouch_service/test_service.py`;
`python3 -m unittest discover -s tests/python -p 'test_worker*.py'` (NumPy).
These tests do not certify live R2, recognition quality, Linux packaging or production resources.
Separate 500-item tests compare paged burst grouping to a continuous baseline and exercise 36 HTTP claims with synthetic decisions.
