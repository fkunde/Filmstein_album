-- Germany PostgreSQL only. No public grants, table grants, or role creation.
-- Apply after the existing folder tree functions, before enabling the updated routes.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='snapflare_restore_owner' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls)
 OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='snapflare_photo_actions' AND rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole)
 OR EXISTS (SELECT 1 FROM pg_proc WHERE oid IN ('public.reparent_project_folder(uuid,uuid,uuid)'::regprocedure,'public.delete_project_folders(uuid,uuid[])'::regprocedure)
           AND (pg_get_userbyid(proowner)<>'snapflare_restore_owner' OR prosecdef OR NOT coalesce(proconfig @> ARRAY['search_path=""'],false)))
 THEN RAISE EXCEPTION 'Unexpected existing folder RPC or action role'; END IF;
 IF EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='snapflare_folder_actions' AND pg_get_userbyid(nspowner)<>'snapflare_restore_owner')
 THEN RAISE EXCEPTION 'Unexpected folder action schema owner'; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS snapflare_folder_actions AUTHORIZATION snapflare_restore_owner;
SET LOCAL ROLE snapflare_restore_owner;
REVOKE ALL ON SCHEMA snapflare_folder_actions FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION snapflare_folder_actions.reparent(project uuid,folder uuid,parent uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF session_user <> 'snapflare_photo_actions' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Folder action denied'; END IF;
 IF project IS NULL OR folder IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid folder'; END IF;
 RETURN public.reparent_project_folder(project,folder,parent);
END $$;
CREATE OR REPLACE FUNCTION snapflare_folder_actions.remove(project uuid,folders uuid[])
RETURNS uuid[] LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF session_user <> 'snapflare_photo_actions' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Folder action denied'; END IF;
 IF project IS NULL OR folders IS NULL OR cardinality(folders)<1 OR cardinality(folders)>10000 OR array_position(folders,NULL) IS NOT NULL
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid folders'; END IF;
 RETURN public.delete_project_folders(project,folders);
END $$;
REVOKE ALL ON FUNCTION snapflare_folder_actions.reparent(uuid,uuid,uuid),snapflare_folder_actions.remove(uuid,uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA snapflare_folder_actions TO snapflare_photo_actions;
GRANT EXECUTE ON FUNCTION snapflare_folder_actions.reparent(uuid,uuid,uuid),snapflare_folder_actions.remove(uuid,uuid[]) TO snapflare_photo_actions;
RESET ROLE;
DO $$
DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF has_schema_privilege(r,'snapflare_folder_actions','USAGE') OR has_function_privilege(r,'snapflare_folder_actions.reparent(uuid,uuid,uuid)','EXECUTE') OR has_function_privilege(r,'snapflare_folder_actions.remove(uuid,uuid[])','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected access to private folder actions'; END IF;
 END LOOP;
 IF has_function_privilege('anon','public.reparent_project_folder(uuid,uuid,uuid)','EXECUTE') OR has_function_privilege('anon','public.delete_project_folders(uuid,uuid[])','EXECUTE') OR has_function_privilege('authenticated','public.reparent_project_folder(uuid,uuid,uuid)','EXECUTE') OR has_function_privilege('authenticated','public.delete_project_folders(uuid,uuid[])','EXECUTE')
 THEN RAISE EXCEPTION 'Public RPC unexpectedly accessible'; END IF;
 IF NOT has_schema_privilege('snapflare_photo_actions','snapflare_folder_actions','USAGE') OR NOT has_function_privilege('snapflare_photo_actions','snapflare_folder_actions.reparent(uuid,uuid,uuid)','EXECUTE') OR NOT has_function_privilege('snapflare_photo_actions','snapflare_folder_actions.remove(uuid,uuid[])','EXECUTE')
 THEN RAISE EXCEPTION 'Backend RPC grant missing'; END IF;
END $$;
COMMIT;
