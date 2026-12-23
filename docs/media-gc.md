# Private media cleanup — operator runbook

## Scope and proof

No bucket listing, prefix sweep, direct photo deletion or general orphan cleanup.
Only the private media worker has execution grants, not anon, the AI role, the web
application or a public route. The new one-shot command never runs on startup.

* **Generated previews:** only superseded_generated, previous completed job,
  exact generation/display/job key, attested prior size and SHA from the replacement
  transaction, at least one hour old and past not_before. Requires a different
  current completed job for the same display and a registered current preview.
  No disabled-only, abandoned, legacy, unattested or changed-source reclamation.
* **Staging:** only exact uploads/project/session/sanitized-name paths from a
  direct worker receipt, completed at least 24 h ago (PUT signatures: 15 min).
  Requires a separate live original/raw of the same version, source session,
  checksum and size. No active work, failed or retryable uploads. Never touch
  any original, RAW, display, thumb, AI version, pending AI output or legacy stage.
* Migration 11 installs an indexed count per generated suffix/session namespace,
  seeded once and maintained by ALWAYS triggers. It covers photos, files (including
  binned), copies, sessions, projects (cover/assets/settings), folders, and installed
  print, storage, FTP and Blink job tables listed in the migration. Raw paths,
  CDN URLs and ASCII percent-encoded paths count. This is not a scanner for arbitrary
  app-specific aliases, externally saved URLs, or unknown new tables. Review new
  reference-bearing tables/URL formats before enabling. Never bypass these triggers;
  after a restore, bulk load, trigger change or schema change keep GC off pending
  a ledger reconciliation. No blanket deletion of historical objects.
* The singleton and empty worker slot exclude publication. Before deletion PG
  rechecks the exact plan, clears only completed staging source links (the receipt
  remains), then commits a permanent anti-reference fence. The same row serializes
  late references and concurrent GC. No transaction spans network I/O. Old links
  cannot be resurrected on timeout. A sealed-but-unconfirmed key retries with the
  same ETag only. A 404 is acknowledged only after sealing. Unconfirmed outcomes
  stop the run; no unconditional DeleteObject, no automatic retries.
* HEAD must verify replacement size + SHA-256. Prior previews must match SHA.
  For an old browser upload with no SHA header only, require single-part ETag
  equality with the separately verified original. Victim needs a strong quoted ETag
  and sufficient LastModified age. Missing evidence, multipart tags, change or
  mismatch: hold for review. Dry-run counts DB candidates only, not HEAD success.

## Approved maintenance only, after 01–10

1. Preserve canonical env/session secrets. Back up PG and object recovery inventory.
   Stop the media consumer and drain writers during initial trigger installation;
   verify the private target DB, table ownership, RLS visibility and peer identities.
   As the migration operator connected to that database, not the web or GC role:
   `psql -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261223110000_media_gc.sql`.
   Inspect aggregate checks only:
   `SELECT snapflare_gc.ready(); SELECT count(*) FROM snapflare_gc.watched;`
   and `SELECT count(*) FILTER(WHERE refs<0 OR sealed_at IS NOT NULL AND refs<>0) AS invalid FROM snapflare_gc.gate;`
   (expect zero invalid). No release hook applies SQL.
2. Run as the dedicated media OS peer with its existing private PG configuration
   (see [direct worker](direct-media-worker.md)), from the installed standalone directory:
   `node .next/media-worker.cjs --gc --limit=5`. Default limit 1; valid range 1–5.
   No flags on the ordinary daemon cause cleanup. No object names in output.
3. **Keep dry-run until a dedicated test bucket/prefix passes**: create synthetic
   objects only, verify SHA HEAD, verify a stale If-Match DELETE is rejected and
   the object survives, then confirm matched conditional delete and 404. Reject
   unsupported/ignored conditions. Test recovery procedures and ensure no other
   writer can reuse these key namespaces. This checkout did not run live tests.
4. Only after independent approval, use the authorized bucket and verified endpoint.
   Stop the normal media worker first (busy lock refuses apply); use a separately
   controlled operator environment, never persist apply in canonical env:
   `SNAPFLARE_MEDIA_GC=apply node .next/media-worker.cjs --gc --apply --limit=1`.
   Max 45 s run signal, 8 s per candidate network deadline, no SDK retries. Inspect
   held/removed/reconciled counts and log only aggregates. Restart the consumer
   in a finally step even on failure. Failed/held entries require review, not a loop.
5. Rollback: stop scheduling the command, unset apply, keep objects and guards.
   Before any sealing only, `psql -X -v ON_ERROR_STOP=1 -f supabase/rollback/20261223110000_media_gc.sql`
   reverses migration 11. After sealing this intentionally refuses: leave tombstones
   and receipt state in place across app rollback. Never restore pre-GC pointers
   without reconciling removed objects first. A DB rollback does not undelete R2.

## Local validation

`PG_BIN=/absolute/path/to/pg17/bin bash scripts/test/direct-worker-pg17.sh`
runs the packaged CLI bundle against a synthetic private PG cluster and fake S3.
It exercises migration/empty rollback/reinstall, competing singleton, quota,
legacy and binned protection, encoded copy/project refs, late references, disabled
guard, bad SHA, conditional failure, lost ACK, retry, and unsafe rollback refusal.
