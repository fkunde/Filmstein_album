-- Freeze upload writers first. Candidate upload endpoints fail closed after this.
BEGIN;
DROP FUNCTION IF EXISTS public.snapflare_upload_claims_ready();
COMMIT;
