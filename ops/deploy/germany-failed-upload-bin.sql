-- Germany only. Retain the existing invoker RPC and its ACL.
-- No direct upload-session grants or public API permissions are added.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
CREATE SCHEMA snapflare_failed_upload_actions AUTHORIZATION snapflare_restore_owner;
SET LOCAL ROLE snapflare_restore_owner;
REVOKE ALL ON SCHEMA snapflare_failed_upload_actions FROM PUBLIC,anon,authenticated;
CREATE FUNCTION snapflare_failed_upload_actions.lock_failed(project uuid,photo text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE fname text;
BEGIN
  -- Parent RPC holds the photo row. NOWAIT prevents deadlocks with workers
  -- taking session -> photo locks. A retry already in flight is refused.
  SELECT u.file_name INTO fname FROM public.photos p
  JOIN public.upload_sessions u ON u.project_id=p.project_id AND u.target_photo_id=p.global_photo_id
   AND u.id::text=p.metadata#>>'{pending_upload,session_id}'
  WHERE p.project_id=project AND p.global_photo_id=photo
   AND p.metadata#>>'{pending_upload,status}'='failed'
   AND u.status='failed' AND u.classification='new_original' AND u.matched_photo_id IS NULL
   AND NOT EXISTS(SELECT 1 FROM public.photo_files f WHERE f.photo_id=photo)
  FOR UPDATE OF u NOWAIT;
  IF NOT FOUND OR fname IS NULL THEN RAISE EXCEPTION 'missing version'; END IF;
  RETURN fname;
END $$;
REVOKE ALL ON FUNCTION snapflare_failed_upload_actions.lock_failed(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT USAGE ON SCHEMA snapflare_failed_upload_actions TO service_role,snapflare_photo_actions;
GRANT EXECUTE ON FUNCTION snapflare_failed_upload_actions.lock_failed(uuid,text) TO service_role,snapflare_photo_actions;
-- A concurrent/stale retry must not revive a trashed placeholder, even when
-- its earlier retryable_uploads visibility check ran before the trash commit.
CREATE FUNCTION snapflare_failed_upload_actions.guard_retry()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE binned text;
BEGIN
  IF OLD.status='failed' AND NEW.status IS DISTINCT FROM OLD.status THEN
    SELECT p.metadata->>'bin_id' INTO binned FROM public.photos p
    WHERE p.project_id=OLD.project_id AND p.global_photo_id=OLD.target_photo_id
      AND p.metadata#>>'{pending_upload,session_id}'=OLD.id::text FOR UPDATE;
    IF binned IS NOT NULL THEN RAISE EXCEPTION 'failed upload is in recycle bin'; END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION snapflare_failed_upload_actions.guard_retry() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER snapflare_failed_upload_bin_retry_guard BEFORE UPDATE OF status ON public.upload_sessions
FOR EACH ROW WHEN (OLD.status='failed' AND NEW.status IS DISTINCT FROM OLD.status)
EXECUTE FUNCTION snapflare_failed_upload_actions.guard_retry();

create or replace function public.project_photo_action(p_project uuid,p_actor text,p_action text,p_items jsonb,p_folder uuid default null)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare item jsonb; pid text; eid uuid; ver int; fname text; ev public.project_events%rowtype;
begin
 if jsonb_array_length(p_items) not between 1 and 10000 or p_action not in ('trash','restore','publish','unpublish','move') then raise exception 'invalid action'; end if;
 if p_action='move' and p_folder is not null and not exists(select 1 from public.project_folders where project_id=p_project and id=p_folder) then raise exception 'invalid folder'; end if;
 for item in select value from jsonb_array_elements(p_items) order by value->>'photo' loop
   pid:=item->>'photo'; ver:=(item->>'version')::int;
   perform 1 from public.photos where project_id=p_project and global_photo_id=pid and
    (p_action='restore' or metadata->>'bin_id' is null) for update;
   if not found then raise exception 'unavailable photo'; end if;
   if p_action='restore' then
     select * into ev from public.project_events where project_id=p_project and photo_id=pid and id=(item->>'event')::uuid and action='trash' and restored_at is null for update;
     if not found then raise exception 'unavailable entry'; end if;
     update public.photo_files set processing_meta=processing_meta-'bin_id' where photo_id=pid and processing_meta->>'bin_id'=ev.id::text;
     if not found then
       -- A file-less failed upload has a whole-photo bin event, not file rows.
       if ev.version_no is not null or not exists(select 1 from public.photos where project_id=p_project and global_photo_id=pid and metadata->>'bin_id'=ev.id::text) then
         raise exception 'missing files';
       end if;
       perform snapflare_failed_upload_actions.lock_failed(p_project,pid);
     end if;
     update public.photos set metadata=coalesce(metadata,'{}'::jsonb)-'bin_id',is_published=false,updated_at=now() where global_photo_id=pid;
     update public.project_events set restored_at=now() where id=ev.id;
     fname:=ev.file_name; ver:=ev.version_no;
   else
     select coalesce(original_file_name,file_name) into fname from public.photo_files
       where photo_id=pid and processing_meta->>'bin_id' is null and (ver is null or coalesce(version_no,1)=ver)
       order by version_no desc,branch_type in ('original','raw') desc limit 1;
     if not found then
       if p_action <> 'trash' or ver is not null then raise exception 'missing version'; end if;
       fname:=snapflare_failed_upload_actions.lock_failed(p_project,pid);
     end if;
     if p_action='trash' then
       eid:=gen_random_uuid();
       update public.photo_files set processing_meta=coalesce(processing_meta,'{}'::jsonb)||jsonb_build_object('bin_id',eid)
         where photo_id=pid and processing_meta->>'bin_id' is null and (ver is null or coalesce(version_no,1)=ver);
       update public.photos set is_published=false,updated_at=now(),metadata=case when exists(
         select 1 from public.photo_files where photo_id=pid and processing_meta->>'bin_id' is null)
         then metadata else coalesce(metadata,'{}'::jsonb)||jsonb_build_object('bin_id',eid) end where global_photo_id=pid;
     elsif p_action='move' then
       update public.photos set folder_id=p_folder,updated_at=now() where global_photo_id=pid;
     else
       update public.photos set is_published=(p_action='publish'),updated_at=now() where global_photo_id=pid;
     end if;
   end if;
   insert into public.project_events(id,project_id,actor,action,photo_id,file_name,version_no)
    values(case when p_action='trash' then eid else gen_random_uuid() end,p_project,p_actor,p_action,pid,fname,ver);
 end loop;
end $$;
RESET ROLE;
COMMIT;
