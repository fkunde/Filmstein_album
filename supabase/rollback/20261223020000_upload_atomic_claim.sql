-- Only after the new upload writers have stopped and 03..11 were reversed.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE public.upload_sessions IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT FROM public.upload_sessions WHERE status IN ('initiated','processing','uploaded')) THEN
  RAISE EXCEPTION 'drain active uploads before removing claims';
 END IF;
END $$;
DROP TRIGGER snapflare_guard_upload_claim_v1 ON public.upload_sessions;
DROP FUNCTION public.snapflare_guard_upload_claim_v1();
COMMIT;
