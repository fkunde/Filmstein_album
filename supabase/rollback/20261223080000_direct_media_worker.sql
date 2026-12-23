-- Stop consumers and writers first. Preserve R2 and the receipt ledger.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE public.upload_sessions IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM snapflare_direct.work) OR EXISTS(SELECT 1 FROM snapflare_direct.receipts) THEN
   RAISE EXCEPTION 'reconcile and archive jobs and receipts before rollback';
 END IF;
END $$;
DROP FUNCTION public.snapflare_direct_ready();
REVOKE EXECUTE ON FUNCTION public.snapflare_upload_claims_ready() FROM snapflare_restore_owner;
DROP TRIGGER snapflare_direct_capture ON public.upload_sessions;
DROP FUNCTION snapflare_direct.publish(uuid,uuid,jsonb,boolean),snapflare_direct.claim(uuid,bigint),snapflare_direct.fail(uuid,uuid,boolean),snapflare_direct.capture(),snapflare_direct.assert_worker(),snapflare_direct.live_ids(text);
DROP TABLE snapflare_direct.work,snapflare_direct.receipts;
DROP SCHEMA snapflare_direct;
CREATE OR REPLACE FUNCTION public.snapflare_guard_upload_claim_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status NOT IN ('initiated','uploaded','processing') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.status IN ('initiated','uploaded','processing') THEN RETURN NEW; END IF;
  -- Same ordering for every caller; a hash collision merely serializes extra work.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.project_id::text || ':' || NEW.checksum_sha256, 0));
  IF EXISTS (SELECT 1 FROM public.upload_sessions s WHERE s.project_id=NEW.project_id AND s.checksum_sha256=NEW.checksum_sha256 AND s.id IS DISTINCT FROM NEW.id AND s.status IN ('initiated','uploaded','processing')) THEN
    RAISE EXCEPTION 'active upload already exists' USING ERRCODE='23505', CONSTRAINT='upload_active_checksum_claim';
  END IF;
  -- Check after active sessions: completed sessions have already published their
  -- file row, so a completion occurring between the two checks is safe.
  IF NOT (COALESCE(NEW.upload_source,'')='ftp' AND COALESCE(NEW.upload_category,'')='legacy-explicit-existing' AND COALESCE(COALESCE(NULLIF(current_setting('request.jwt.claims',true),''),'{}')::jsonb->'sf_legacy_claim' = jsonb_build_object('project_id', NEW.project_id::text, 'checksum', NEW.checksum_sha256, 'photo_id', NEW.matched_photo_id), false)) AND EXISTS (SELECT 1 FROM public.photo_files f JOIN public.photos p ON p.global_photo_id=f.photo_id WHERE p.project_id=NEW.project_id AND f.checksum_sha256=NEW.checksum_sha256 AND (f.processing_meta->>'bin_id') IS NULL) THEN
    RAISE EXCEPTION 'checksum already exists' USING ERRCODE='23505', CONSTRAINT='upload_canonical_checksum_claim';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.snapflare_guard_upload_claim_v1() FROM PUBLIC;
COMMIT;
