-- Stop workers, freeze settings/photo writers, back up and reconcile queue first.
-- This never deletes R2 objects. 070000 must already be rolled back.
BEGIN;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM snapflare_watermark.jobs) OR EXISTS(SELECT 1 FROM snapflare_watermark.worker_slot WHERE job_id IS NOT NULL) THEN RAISE EXCEPTION 'watermark jobs or active slot remain; archive and reconcile before rollback'; END IF;
END $$;
DROP TRIGGER IF EXISTS snapflare_watermark_project_changed ON public.projects;
DROP TRIGGER IF EXISTS snapflare_watermark_photo_changed ON public.photos;
DROP TRIGGER IF EXISTS snapflare_watermark_display_changed ON public.photo_files;
DROP SCHEMA snapflare_watermark CASCADE;
DO $$ BEGIN EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM snapflare_watermark_api',current_database()); END $$;
DROP ROLE snapflare_watermark_api;
COMMIT;
