-- Only roll back unused installation. Once any signed direct-original
-- capability was bound, retain provenance and compatible worker indefinitely.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $$ BEGIN
 IF EXISTS(SELECT FROM snapflare_direct.canonical_intake) THEN
   RAISE EXCEPTION 'canonical intake has durable bindings; disable intake instead of rollback';
 END IF;
END $$;
DROP VIEW snapflare_direct.canonical_recovery_candidates;
DROP TRIGGER snapflare_canonical_intake_registered ON snapflare_direct.receipts;
DROP TRIGGER snapflare_canonical_intake_frozen ON public.upload_sessions;
DROP FUNCTION snapflare_direct.register_canonical_intake();
DROP FUNCTION snapflare_direct.freeze_canonical_intake();
DROP FUNCTION snapflare_direct.assert_canonical_source(uuid,uuid);
DROP FUNCTION public.snapflare_prepare_canonical_original(uuid,uuid,uuid);
DROP TABLE snapflare_direct.canonical_intake;
COMMIT;
NOTIFY pgrst,'reload schema';
