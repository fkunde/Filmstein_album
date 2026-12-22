-- DRAFT: user-executed after restore verification; never on source database.
-- Three logins have no password and require restricted peer-mapped Unix sockets.
-- Policies are scoped to service roles and grant no additional privileges to anon.
\set ON_ERROR_STOP on
\set bridge_login snapflare_bridge_login
BEGIN;
DO $check$
BEGIN
 IF current_database()<>'snapflare_stage' THEN RAISE EXCEPTION 'wrong database'; END IF;
 IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r')<>28 THEN RAISE EXCEPTION 'public restore not ready'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls) THEN RAISE EXCEPTION 'anon role missing or unsafe'; END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('snapflare_bridge_login','snapflare_blink_worker','snapflare_photo_actions')) THEN RAISE EXCEPTION 'runtime role already exists'; END IF;
END $check$;
-- DRAFT: validated only on isolated PG17; not a complete target authorization migration.
-- Run manually in psql ONLY after creating and reviewing the target's anon role,
-- original ACLs/RLS, socket-only listener, peer map, and rollback plan.
-- Required: psql -v ON_ERROR_STOP=1 -v bridge_login=snapflare_bridge_login -f FILE
-- This script grants no table/function privileges directly and does not create anon.
-- LOGIN has no password and must be restricted by pg_hba.conf peer mapping.
DO $check$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls) THEN
   RAISE EXCEPTION 'A reviewed NOLOGIN, NOSUPERUSER, NOBYPASSRLS anon role is required';
 END IF;
END
$check$;
CREATE ROLE :"bridge_login" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL;
GRANT anon TO :"bridge_login";
-- DRAFT: isolate first; psql user must review target schema and execute manually.
-- This role requires peer-authenticated Unix-socket access via a restricted pg_hba map.
-- No permissions are added to anon/authenticated and no BYPASSRLS is granted.
CREATE ROLE snapflare_blink_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL;
GRANT USAGE ON SCHEMA public TO snapflare_blink_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.blink_projects, public.blink_checks TO snapflare_blink_worker;
GRANT SELECT ON public.blink_inputs TO snapflare_blink_worker;
GRANT SELECT (project_id, global_photo_id, upload_source, metadata) ON public.photos TO snapflare_blink_worker;
GRANT SELECT (id, photo_id, object_key, bucket_name, original_file_name, version_no, checksum_sha256, processing_meta, branch_type, storage_provider, created_at) ON public.photo_files TO snapflare_blink_worker;
GRANT EXECUTE ON FUNCTION public.blink_claim(text,integer), public.blink_finish(text,jsonb), public.blink_enqueue(uuid,uuid) TO snapflare_blink_worker;
CREATE POLICY snapflare_blink_worker_projects ON public.blink_projects TO snapflare_blink_worker USING (true) WITH CHECK (true);
CREATE POLICY snapflare_blink_worker_checks ON public.blink_checks TO snapflare_blink_worker USING (true) WITH CHECK (true);
-- DRAFT: isolate first; target execution only by the authorized database operator.
-- Strict peer-mapped Unix socket required. No grants to anon or authenticated.
CREATE ROLE snapflare_photo_actions LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL;
GRANT USAGE ON SCHEMA public TO snapflare_photo_actions;
GRANT SELECT, UPDATE ON public.photos, public.photo_files TO snapflare_photo_actions;
GRANT SELECT ON public.project_folders TO snapflare_photo_actions;
GRANT SELECT, INSERT, UPDATE ON public.project_events TO snapflare_photo_actions;
GRANT EXECUTE ON FUNCTION public.project_photo_action(uuid,text,text,jsonb,uuid) TO snapflare_photo_actions;
CREATE POLICY snapflare_photo_actions_events ON public.project_events TO snapflare_photo_actions USING (true) WITH CHECK (true);
GRANT CONNECT ON DATABASE snapflare_stage TO snapflare_bridge_login, snapflare_blink_worker, snapflare_photo_actions;
COMMIT;
