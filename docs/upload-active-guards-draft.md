# Active upload guards — draft, not release approval

Migration `20261223010000_upload_active_race_guards.sql` creates partial unique indices for active sessions by project+checksum and project+matched photo, plus indices matching existing checksum/name filters. Existing duplicated active rows cause the transaction to fail; no historical rows are deleted or altered. Plan maintenance and resource checks: these builds are not concurrent.

This alone does not provide idempotent init, safe retries, protection for simultaneously allocated same-name new photos, full album-scoped semantics, crash recovery, or five-way uploads. Do not enable the browser scheduler or deploy this migration as a complete solution. Existing API queries use project scope, not necessarily album scope; changing it requires API compatibility review.

Read-only preflight (summaries only):

```sql
SELECT count(*) AS duplicate_hash_groups FROM (SELECT project_id, checksum_sha256 FROM public.upload_sessions WHERE status IN ('initiated','uploaded','processing') GROUP BY 1,2 HAVING count(*)>1) s;
SELECT count(*) AS duplicate_photo_groups FROM (SELECT project_id, matched_photo_id FROM public.upload_sessions WHERE status IN ('initiated','uploaded','processing') AND matched_photo_id IS NOT NULL GROUP BY 1,2 HAVING count(*)>1) s;
```

Both must be zero; investigate live writers and stuck sessions, never blindly delete. The migration fails if either changes before index creation. Rollback after freezing writers: `DROP INDEX IF EXISTS public.upload_sessions_active_project_checksum_uq; DROP INDEX IF EXISTS public.upload_sessions_active_project_match_uq; DROP INDEX IF EXISTS public.photo_files_active_checksum_idx; DROP INDEX IF EXISTS public.photo_files_active_original_name_idx;` This removes guards, so parallel transport must be disabled first. Prior backups and recovery are required.
