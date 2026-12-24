-- Run only against an isolated, synthetic database as administrator.
-- Test exact deployed RPC, peer role, and retry race guard.
BEGIN;
SET LOCAL ROLE snapflare_restore_owner;
INSERT INTO public.photos(project_id,global_photo_id,metadata,is_published,updated_at)
VALUES ('00000000-0000-0000-0000-000000000001','failed','{"pending_upload":{"status":"failed","session_id":"00000000-0000-0000-0000-000000000011","file_name":"test.jpg"}}',false,now()),
('00000000-0000-0000-0000-000000000001','active','{"pending_upload":{"status":"failed","session_id":"00000000-0000-0000-0000-000000000012"}}',false,now()),
('00000000-0000-0000-0000-000000000001','good','{}',true,now()),
('00000000-0000-0000-0000-000000000002','outside','{}',false,now());
INSERT INTO public.upload_sessions(id,project_id,target_photo_id,status,classification,file_name)
VALUES ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','failed','failed','new_original','test.jpg'),
('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000001','active','uploaded','new_original','active.jpg');
INSERT INTO public.photo_files(photo_id,version_no,processing_meta,file_name) VALUES ('good',1,'{}','good.jpg');
RESET ROLE;
SET LOCAL ROLE snapflare_photo_actions;
DO $$
DECLARE p uuid:='00000000-0000-0000-0000-000000000001'; ev uuid;
BEGIN
 BEGIN
  PERFORM public.project_photo_action(p,'tester','trash','[{"photo":"good"},{"photo":"active"}]',NULL);
  RAISE EXCEPTION 'expected active failure' USING ERRCODE='XX000';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 IF (SELECT metadata->>'bin_id' IS NOT NULL FROM public.photos WHERE global_photo_id='good') THEN RAISE EXCEPTION 'partial trash'; END IF;
 BEGIN
  PERFORM public.project_photo_action(p,'tester','trash','[{"photo":"outside"}]',NULL);
  RAISE EXCEPTION 'expected project denial' USING ERRCODE='XX000';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 PERFORM public.project_photo_action(p,'tester','trash','[{"photo":"failed"},{"photo":"good"}]',NULL);
 SELECT id INTO STRICT ev FROM public.project_events WHERE photo_id='failed' AND action='trash';
 IF NOT EXISTS(SELECT FROM public.photos WHERE global_photo_id='failed' AND metadata->>'bin_id'=ev::text AND NOT is_published)
 OR NOT EXISTS(SELECT FROM public.photo_files WHERE photo_id='good' AND processing_meta->>'bin_id' IS NOT NULL) THEN RAISE EXCEPTION 'mixed trash failed'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE snapflare_restore_owner;
DO $$ BEGIN
 BEGIN
 UPDATE public.upload_sessions SET status='uploaded' WHERE target_photo_id='failed';
 RAISE EXCEPTION 'expected retry refusal' USING ERRCODE='XX000';
 EXCEPTION WHEN raise_exception THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE snapflare_photo_actions;
DO $$
DECLARE ev uuid;
BEGIN
 SELECT id INTO STRICT ev FROM public.project_events WHERE photo_id='failed' AND action='trash';
 PERFORM public.project_photo_action('00000000-0000-0000-0000-000000000001','tester','restore',jsonb_build_array(jsonb_build_object('photo','failed','event',ev)),NULL);
 IF NOT EXISTS(SELECT FROM public.photos WHERE global_photo_id='failed' AND metadata->>'bin_id' IS NULL AND metadata#>>'{pending_upload,status}'='failed' AND NOT is_published)
 OR NOT EXISTS(SELECT FROM public.project_events WHERE id=ev AND restored_at IS NOT NULL) THEN RAISE EXCEPTION 'failed restore'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE snapflare_restore_owner;
UPDATE public.upload_sessions SET status='uploaded' WHERE target_photo_id='failed';
RESET ROLE;
DO $$ BEGIN
 IF has_function_privilege('anon','snapflare_failed_upload_actions.lock_failed(uuid,text)','EXECUTE') OR has_function_privilege('authenticated','public.project_photo_action(uuid,text,text,jsonb,uuid)','EXECUTE')
 OR has_table_privilege('snapflare_photo_actions','public.upload_sessions','SELECT') THEN RAISE EXCEPTION 'unexpected privilege'; END IF;
END $$;
ROLLBACK;
