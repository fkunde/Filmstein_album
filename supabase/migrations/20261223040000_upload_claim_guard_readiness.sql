-- Fail-closed capability probe. Run after 010000, 020000 and 030000.
BEGIN;
CREATE OR REPLACE FUNCTION public.snapflare_upload_claims_ready()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
 SELECT
   COALESCE((SELECT i.indisvalid AND i.indisready AND i.indisunique
      AND pg_get_indexdef(i.indexrelid) LIKE '%(project_id, checksum_sha256)%'
      AND pg_get_expr(i.indpred,i.indrelid) LIKE '%initiated%'
      AND pg_get_expr(i.indpred,i.indrelid) LIKE '%uploaded%'
      AND pg_get_expr(i.indpred,i.indrelid) LIKE '%processing%'
      FROM pg_index i WHERE i.indexrelid=to_regclass('public.upload_sessions_active_project_checksum_uq')
       AND i.indrelid=to_regclass('public.upload_sessions')),false)
   AND COALESCE((SELECT i.indisvalid AND i.indisready AND i.indisunique
      AND pg_get_indexdef(i.indexrelid) LIKE '%(project_id, matched_photo_id)%'
      AND pg_get_expr(i.indpred,i.indrelid) LIKE '%initiated%'
      AND pg_get_expr(i.indpred,i.indrelid) LIKE '%uploaded%'
      AND pg_get_expr(i.indpred,i.indrelid) LIKE '%processing%'
      FROM pg_index i WHERE i.indexrelid=to_regclass('public.upload_sessions_active_project_match_uq')
       AND i.indrelid=to_regclass('public.upload_sessions')),false)
   AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid=to_regclass('public.upload_sessions')
      AND t.tgname='snapflare_guard_upload_claim_v1' AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
      AND t.tgfoid=to_regprocedure('public.snapflare_guard_upload_claim_v1()')
      AND pg_get_functiondef(t.tgfoid) LIKE '%sf_legacy_claim%')
$$;
REVOKE ALL ON FUNCTION public.snapflare_upload_claims_ready() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.snapflare_upload_claims_ready() TO anon;
COMMIT;
