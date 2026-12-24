-- Run on an isolated PostgreSQL fixture only. Rolls back synthetic records.
BEGIN;
SET LOCAL ROLE snapflare_restore_owner;
INSERT INTO public.projects(id,name) VALUES ('ca000000-0000-4000-8000-000000000011','__synthetic'),('ca000000-0000-4000-8000-000000000012','__foreign');
INSERT INTO public.project_folders(id,project_id,name,parent_id,access_mode,password_hash) VALUES
 ('ca000000-0000-4000-8000-000000000013','ca000000-0000-4000-8000-000000000011','root',NULL,'public',NULL),
 ('ca000000-0000-4000-8000-000000000014','ca000000-0000-4000-8000-000000000011','child','ca000000-0000-4000-8000-000000000013','public',NULL),
 ('ca000000-0000-4000-8000-000000000015','ca000000-0000-4000-8000-000000000011','hidden',NULL,'hidden',NULL),
 ('ca000000-0000-4000-8000-000000000016','ca000000-0000-4000-8000-000000000012','foreign',NULL,'public',NULL);
INSERT INTO public.photos(global_photo_id,project_id,file_name,folder_id,is_published) VALUES ('__synthetic-hidden','ca000000-0000-4000-8000-000000000011','a.jpg','ca000000-0000-4000-8000-000000000015',true);
RESET ROLE;
SET SESSION AUTHORIZATION snapflare_photo_actions;
DO $$
DECLARE p constant uuid:='ca000000-0000-4000-8000-000000000011'; a constant uuid:='ca000000-0000-4000-8000-000000000013'; b constant uuid:='ca000000-0000-4000-8000-000000000014'; h constant uuid:='ca000000-0000-4000-8000-000000000015'; f constant uuid:='ca000000-0000-4000-8000-000000000016';
BEGIN
 IF (snapflare_folder_actions.reparent(p,b,null)->>'parent_id') IS NOT NULL THEN RAISE EXCEPTION 'root move failed'; END IF;
 IF (snapflare_folder_actions.reparent(p,b,a)->>'parent_id') IS DISTINCT FROM a::text THEN RAISE EXCEPTION 'parent move failed'; END IF;
 BEGIN PERFORM snapflare_folder_actions.reparent(p,a,b); RAISE EXCEPTION 'cycle allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM snapflare_folder_actions.reparent(p,b,f); RAISE EXCEPTION 'foreign allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM snapflare_folder_actions.remove(p,ARRAY[h]); RAISE EXCEPTION 'protected allowed'; EXCEPTION WHEN SQLSTATE 'P0010' THEN NULL; END;
 BEGIN PERFORM snapflare_folder_actions.remove(p,ARRAY[f]); RAISE EXCEPTION 'foreign deletion allowed'; EXCEPTION WHEN no_data_found THEN NULL; END;
 IF cardinality(snapflare_folder_actions.remove(p,ARRAY[a]))<>2 THEN RAISE EXCEPTION 'recursive delete failed'; END IF;
 BEGIN PERFORM 1 FROM public.photos LIMIT 1; RAISE EXCEPTION 'Unexpected table select'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION anon;
DO $$ BEGIN
 BEGIN PERFORM snapflare_folder_actions.remove('ca000000-0000-4000-8000-000000000011',ARRAY['ca000000-0000-4000-8000-000000000015'::uuid]); RAISE EXCEPTION 'anon wrapper allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
