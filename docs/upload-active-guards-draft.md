# Active upload guards — draft, not release approval

Migration `20261223010000_upload_active_race_guards.sql` creates partial unique indices for active sessions by project+checksum and project+matched photo, plus indices matching existing checksum/name filters. Existing duplicated active rows cause the transaction to fail; no historical rows are deleted or altered. Plan maintenance and resource checks: these builds are not concurrent.

This alone does not provide idempotent init, safe retries, protection for simultaneously allocated same-name new photos, full album-scoped semantics, crash recovery, or five-way uploads. Do not enable the browser scheduler or deploy this migration as a complete solution. Existing API queries use project scope, not necessarily album scope; changing it requires API compatibility review.

Read-only preflight (summaries only):

```sql
SELECT count(*) AS duplicate_hash_groups FROM (SELECT project_id, checksum_sha256 FROM public.upload_sessions WHERE status IN ('initiated','uploaded','processing') GROUP BY 1,2 HAVING count(*)>1) s;
SELECT count(*) AS duplicate_photo_groups FROM (SELECT project_id, matched_photo_id FROM public.upload_sessions WHERE status IN ('initiated','uploaded','processing') AND matched_photo_id IS NOT NULL GROUP BY 1,2 HAVING count(*)>1) s;
```

Both must be zero; investigate live writers and stuck sessions, never blindly delete. The migration fails if either changes before index creation. Rollback after freezing writers: `DROP INDEX IF EXISTS public.upload_sessions_active_project_checksum_uq; DROP INDEX IF EXISTS public.upload_sessions_active_project_match_uq; DROP INDEX IF EXISTS public.photo_files_active_checksum_idx; DROP INDEX IF EXISTS public.photo_files_active_original_name_idx;` This removes guards, so parallel transport must be disabled first. Prior backups and recovery are required.

## Atomic claim candidate

`20261223020000_upload_atomic_claim.sql` follows the first migration. It installs an invoker-rights trigger taking a project/checksum transaction advisory lock, checking active sessions **before** checking existing non-binned photo files, then allowing the original insert only if neither exists. It does not grant any role access. If the inserting role cannot read the required tables, inserts fail closed. Rollback, with writers frozen: `DROP TRIGGER IF EXISTS snapflare_guard_upload_claim_v1 ON public.upload_sessions; DROP FUNCTION IF EXISTS public.snapflare_guard_upload_claim_v1();` then use the first migration's rollback only after disabling parallel transport.

This is not yet a full cross-entry-point proof: the legacy direct upload route and any writer that inserts photo files outside upload sessions must be brought under the same claim protocol. Do not enable five-way upload or deploy until legacy writer coordination, correct API error mapping, and route-level recovery tests pass. No permanent completed-session checksum reservation is used, so an actually deleted/binned asset is not blocked forever solely by history.

## Legacy route candidate and scoped compatibility

Source inspection shows `src/lib/ftpIngest.ts` calls `/api/upload`; this is a real code dependency, although production activity was not checked. The candidate legacy handler now creates an active upload session before creating a new photo and releases it on success or failure. Deliberate legacy overwrite/system-ID version handling can request an exact-existing exception, but only through a private-bridge JWT signed for that one project, checksum and target photo; normal bridge requests cannot supply this claim. The PostgREST socket and signing secret must remain server-only. The ordinary API must not forward arbitrary caller JWT claims. PostgreSQL still enforces the active claim and target indices. Legacy mode without the private PostgreSQL bridge fails closed for this exception; there is no silent permissive fallback.

Apply the `010000`, `020000`, then `030000` migrations in that order. `030000` replaces the guard function while retaining its trigger; rollback `030000` with `supabase/rollback/20261223030000_upload_scoped_legacy_claim.sql` after freezing writers. Reverting it disables the explicit legacy exception. No roles or privileges are added. The role used for inserts must have existing SELECT rights on sessions, photos and photo_files, or inserts fail closed. An interrupted legacy process can leave a processing claim requiring operator inspection; do not automatically delete it.

PG17 synthetic tests cover simultaneous claimants, canonical completion, binned-file handling, and missing/mismatched scoped claims. A mock Unix-socket PostgREST test verifies per-request signing and scope isolation. They do **not** prove FTP HTTP integration, legacy overwrite rollback, every external writer, full authorization, or production performance. Do not enable five-lane transport or deploy until those checks and the remaining modules pass.

## Readiness probe and rollout

Apply `20261223040000_upload_claim_guard_readiness.sql` after `030000`. It grants `anon` only execution of a boolean catalog probe; it does not grant data access. The three upload entry points fail closed with HTTP 503 if the required active unique indexes or scoped claim trigger are unavailable. After freezing upload writers, rollback starts with `supabase/rollback/20261223040000_upload_claim_guard_readiness.sql`, then the scoped rollback and earlier index/trigger rollback steps. Removing the probe while the candidate app is running intentionally pauses new uploads.

The Web component now calls the keyed scheduler with five slots and a 100 ms stagger; each slot waits for an `uploaded`, `processing`, or `completed` database acknowledgement, not preview completion. Initial/complete requests and PUT retry are bounded; same-session replay checks object presence. Same-batch hash/name/target keys serialize locally. This is a candidate: migrations, public/FTP compatibility and crash recovery require isolated route tests and deployment review; browser serialization is not a substitute for DB claims.

## Isolated UI/route test evidence

`npm run test:ui` mounts the real `UploadPanel` and calls the real batch-analysis, direct-init and direct-complete route handlers through an in-memory PostgREST/R2/XHR fixture. In one run, 100 synthetic files observed peak 5 PUTs, 101 PUT attempts (one deliberately failed twice), and 99 durable status acknowledgements; 200 observed peak 5 PUTs, 201 attempts and 199 acknowledgements. A lost complete response was retried without another PUT. Separate cases covered eight versions of the same photo (peak one PUT for that target), no-guard 503, and a direct claim conflicting with the legacy FTP route. The component could be unmounted after ACK with fixture session states retained.

These mocks do not prove physical R2 durability, actual worker restart/recovery, cross-process filesystem budget, or complete FTP overwrite rollback; PG17 race/rollback tests are separate. Five lanes must remain unapproved for production until the complete release is reviewed and the worker/queue and storage safety gates pass.
