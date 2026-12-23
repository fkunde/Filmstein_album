-- Germany private PostgreSQL bridge only. Never apply to public Supabase.
-- Applied in production 2026-12-23 after PR #6; safe to rerun.
BEGIN;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='snapflare_bridge_login' AND rolcanlogin AND NOT rolbypassrls) OR
 NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon' AND NOT rolcanlogin AND NOT rolbypassrls)
 OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.client_selections'::regclass AND relrowsecurity)
 THEN RAISE EXCEPTION 'Private bridge or RLS prerequisites missing'; END IF;
END $$;
GRANT SELECT, INSERT, UPDATE ON public.client_selections TO anon;
DROP POLICY IF EXISTS sf_private_bridge_selection_read ON public.client_selections;
DROP POLICY IF EXISTS sf_private_bridge_selection_insert ON public.client_selections;
DROP POLICY IF EXISTS sf_private_bridge_selection_update ON public.client_selections;
CREATE POLICY sf_private_bridge_selection_read ON public.client_selections FOR SELECT TO anon
 USING (session_user = 'snapflare_bridge_login' AND coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','')='anon');
CREATE POLICY sf_private_bridge_selection_insert ON public.client_selections FOR INSERT TO anon
 WITH CHECK (session_user = 'snapflare_bridge_login' AND coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','')='anon');
CREATE POLICY sf_private_bridge_selection_update ON public.client_selections FOR UPDATE TO anon
 USING (session_user = 'snapflare_bridge_login' AND coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','')='anon')
 WITH CHECK (session_user = 'snapflare_bridge_login' AND coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','')='anon');
DO $$ BEGIN
 IF has_table_privilege('anon','public.client_selections','DELETE') THEN RAISE EXCEPTION 'Unexpected delete permission'; END IF;
END $$;
COMMIT;
NOTIFY pgrst,'reload schema';
