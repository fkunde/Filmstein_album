create table public.project_events (
 id uuid primary key default gen_random_uuid(),
 project_id uuid not null references public.projects(id) on delete cascade,
 actor text not null, action text not null, photo_id text, file_name text,
 version_no integer, created_at timestamptz not null default now(), restored_at timestamptz
);
alter table public.project_events enable row level security;
revoke all on public.project_events from public, anon, authenticated;
grant select,insert,update on public.project_events to service_role;
create index project_events_by_time on public.project_events(project_id,created_at desc,id);
create index project_events_bin on public.project_events(project_id,created_at desc) where action='trash' and restored_at is null;

-- Lock in a consistent order. The files stay registered so storage cleanup cannot orphan them.
create function public.project_photo_action(p_project uuid,p_actor text,p_action text,p_items jsonb,p_folder uuid default null)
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
     if not found then raise exception 'missing files'; end if;
     update public.photos set metadata=coalesce(metadata,'{}'::jsonb)-'bin_id',is_published=false,updated_at=now() where global_photo_id=pid;
     update public.project_events set restored_at=now() where id=ev.id;
     fname:=ev.file_name; ver:=ev.version_no;
   else
     select coalesce(original_file_name,file_name) into fname from public.photo_files
       where photo_id=pid and processing_meta->>'bin_id' is null and (ver is null or coalesce(version_no,1)=ver)
       order by version_no desc,branch_type in ('original','raw') desc limit 1;
     if not found then raise exception 'missing version'; end if;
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
revoke all on function public.project_photo_action(uuid,text,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.project_photo_action(uuid,text,text,jsonb,uuid) to service_role;

create function public.log_completed_upload() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.status='completed' and old.status is distinct from new.status and new.classification<>'duplicate_original' then
   insert into public.project_events(project_id,actor,action,photo_id,file_name)
   values(new.project_id,coalesce((select username from public.admin_users where id=new.created_by_admin_user_id),new.upload_source::text,'—'),'upload',new.result_photo_id,new.file_name);
 end if;
 return new;
end $$;
revoke all on function public.log_completed_upload() from public,anon,authenticated;
create trigger project_upload_log after update of status on public.upload_sessions for each row execute function public.log_completed_upload();

-- Only retry failed placeholder jobs. Never retry overwrites or partially committed versions.
create view public.retryable_uploads with (security_invoker=true) as
 select u.project_id,u.id,u.target_photo_id,u.file_name from public.upload_sessions u
 join public.photos p on p.project_id=u.project_id and p.global_photo_id=u.target_photo_id
 where u.status='failed' and u.classification='new_original' and u.matched_photo_id is null
 and u.upload_decision is distinct from 'overwrite' and u.upload_category is distinct from 'overwrite-original'
 and u.source_object_key is not null and u.source_bucket_name is not null
 and p.metadata->'pending_upload'->>'session_id'=u.id::text and p.metadata->>'bin_id' is null
 and not exists(select 1 from public.photo_files f where f.photo_id=p.global_photo_id);
revoke all on public.retryable_uploads from public,anon,authenticated;
grant select on public.retryable_uploads to service_role;

create function public.retry_project_upload(p_project uuid,p_session uuid,p_actor text)
returns void language plpgsql security invoker set search_path='' as $$
begin
 update public.upload_sessions set status='uploaded',processing_error=null,updated_at=now()
 where project_id=p_project and id=p_session and status='failed' and id in (select id from public.retryable_uploads where project_id=p_project);
 if not found then raise exception 'not retryable'; end if;
 insert into public.project_events(project_id,actor,action,photo_id,file_name)
 select project_id,p_actor,'retry',target_photo_id,file_name from public.upload_sessions where id=p_session;
end $$;
revoke all on function public.retry_project_upload(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.retry_project_upload(uuid,uuid,text) to service_role;

create function public.project_monitor(p_project uuid,p_day timestamptz)
returns jsonb language sql stable security invoker set search_path='' as $$
 with active as (select * from public.photos where project_id=p_project and metadata->>'bin_id' is null),
 uploads as (select p.global_photo_id,min(f.created_at) first_at,max(f.created_at) latest,
 coalesce(a.username,p.upload_source::text,'—') as actor
 from active p join public.photo_files f on f.photo_id=p.global_photo_id and f.branch_type in ('original','raw') and f.processing_meta->>'bin_id' is null
 left join public.upload_sessions u on u.result_original_file_id=f.id
 left join public.admin_users a on a.id=u.created_by_admin_user_id
 group by p.global_photo_id,coalesce(a.username,p.upload_source::text,'—')),
 failures as (
 select u.file_name,u.updated_at,r.id retry from public.upload_sessions u left join public.retryable_uploads r on r.id=u.id
 where u.project_id=p_project and u.status='failed' and u.updated_at>=p_day
 union all select 'FTP · '||buffer_job_id::text,updated_at,null::uuid from public.ftp_ingest_import_jobs
 where project_id=p_project and status in ('failed','confirm_failed') and updated_at>=p_day
 ),
 people as (select actor,count(distinct global_photo_id) amount,max(latest) latest from uploads where latest>=p_day group by actor)
 select jsonb_build_object('total',(select count(*) from active),'published',(select count(*) from active where is_published),
 'today',(select count(distinct global_photo_id) from uploads where first_at>=p_day),'latest',(select max(latest) from uploads),
 'pending',(select count(*) from active where metadata->'pending_upload'->>'status' in ('uploading','uploaded','processing')),
 'online',(select count(*) from public.live_viewers where project_id=p_project and last_seen>now()-interval '60 seconds'),
 'sources',coalesce((select jsonb_agg(people order by latest desc) from people),'[]'),
 'failed',(select count(*) from failures),
 'failures',coalesce((select jsonb_agg(x) from (select * from failures order by updated_at desc limit 20)x),'[]'))
$$;
revoke all on function public.project_monitor(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.project_monitor(uuid,timestamptz) to service_role;
