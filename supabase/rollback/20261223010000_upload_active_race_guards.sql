-- Only after disabling parallel transport and checking these indexes did not predate 01.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE public.upload_sessions IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT FROM public.upload_sessions WHERE status IN ('initiated','processing','uploaded'))
    OR to_regprocedure('public.snapflare_guard_upload_claim_v1()') IS NOT NULL THEN
  RAISE EXCEPTION 'drain active uploads and roll back claims first';
 END IF;
END $$;
DROP INDEX public.upload_sessions_active_project_checksum_uq, public.upload_sessions_active_project_match_uq,
 public.photo_files_active_checksum_idx, public.photo_files_active_original_name_idx;
COMMIT;
