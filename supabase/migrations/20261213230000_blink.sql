-- Opt-in. Revoking a project key also purges its results.
create table public.blink_projects (
  project_id uuid primary key references public.projects(id) on delete cascade,
  token_hash text unique not null,
  last_seen timestamptz,
  revision uuid not null default gen_random_uuid(),
  scanned_at timestamptz
);
create table public.blink_checks (
  project_id uuid not null references public.blink_projects on delete cascade,
  file_id uuid not null references public.photo_files(id) on delete cascade,
  state text not null default 'queued' check (state in ('queued','running','failed','closed','review','clear','none')),
  attempts smallint not null default 0,
  lease uuid,
  available_at timestamptz not null default now(),
  boxes jsonb not null default '[]',
  source text check(source in ('local','r2')),
  primary key (project_id,file_id)
);
create index blink_by_file on public.blink_checks(file_id);
create index blink_ready on public.blink_checks(project_id,available_at,file_id)
  where state in ('queued','running');
alter table public.blink_projects enable row level security;
alter table public.blink_checks enable row level security;

-- A display belongs to exactly one active revision. Never send deleted/QR images.
create view public.blink_inputs with (security_invoker = true) as
select p.project_id, f.id as file_id, f.photo_id, f.object_key, f.bucket_name,
       f.original_file_name, f.version_no, f.checksum_sha256 as display_sha
from public.photos p join public.photo_files f on f.photo_id=p.global_photo_id
where f.id = (
  select a.id from public.photo_files a where a.photo_id=p.global_photo_id
    and a.processing_meta->>'bin_id' is null
  order by a.version_no desc, (a.branch_type='display') desc, a.created_at desc, a.id
  limit 1
)
and p.upload_source in ('admin','ftp') and p.metadata->'pending_upload' is null
and p.metadata->>'bin_id' is null and f.branch_type='display' and f.storage_provider='r2';

-- Called separately only after a successful upload. Periodic reconciliation also
-- covers historical files, restored versions and missed notifications.
create function public.blink_enqueue(p_project uuid,p_file uuid) returns void
language sql security invoker set search_path='' as $$
  insert into public.blink_checks(project_id,file_id)
  select i.project_id,i.file_id from public.blink_projects b
  join public.blink_inputs i using(project_id)
  where i.project_id=p_project and i.file_id=p_file on conflict do nothing
$$;

create function public.blink_claim(p_hash text,p_limit integer default 20) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  pair public.blink_projects%rowtype;
  jobs jsonb;
begin
  select * into pair from public.blink_projects where token_hash=p_hash for update;
  if not found then return null; end if;
  if pair.last_seen is null or pair.last_seen<now()-interval '30 seconds' then
    update public.blink_projects set last_seen=now() where project_id=pair.project_id;
  end if;
  if pair.scanned_at is null or pair.scanned_at < now()-interval '3 minutes' then
    insert into public.blink_checks(project_id,file_id)
    select project_id,file_id from public.blink_inputs where project_id=pair.project_id
    on conflict do nothing;
    update public.blink_projects set scanned_at=now() where project_id=pair.project_id;
    delete from public.blink_checks c where c.project_id=pair.project_id
      and not exists (select 1 from public.blink_inputs i where i.file_id=c.file_id and i.project_id=c.project_id);
  end if;
  update public.blink_checks set state='failed',lease=null
    where project_id=pair.project_id and state='running' and available_at<=now() and attempts>=3;
  if found then update public.blink_projects set revision=gen_random_uuid() where project_id=pair.project_id; end if;
  with ready as (
    select c.file_id from public.blink_checks c
    join public.blink_inputs i using(project_id,file_id)
    where c.project_id=pair.project_id and c.state in ('queued','running') and c.available_at<=now()
    order by c.available_at,c.file_id limit least(20,greatest(1,p_limit)) for update of c skip locked
  ), taken as (
    update public.blink_checks c set state='running',lease=gen_random_uuid(),attempts=attempts+1,
      available_at=now()+interval '3 minutes' from ready
    where c.project_id=pair.project_id and c.file_id=ready.file_id returning c.file_id,c.lease,c.project_id
  )
  select coalesce(jsonb_agg(to_jsonb(i)||jsonb_build_object('lease',t.lease,'original_sha',(
    select a.checksum_sha256 from public.photo_files a where a.photo_id=i.photo_id and a.version_no=i.version_no
    and a.branch_type='original' and a.processing_meta->>'bin_id' is null order by a.created_at desc limit 1
  )) order by t.file_id),'[]'::jsonb) into jobs
  from taken t join public.blink_inputs i using(project_id,file_id);
  if jsonb_array_length(jobs)>0 or pair.scanned_at is null or pair.scanned_at<now()-interval '3 minutes' then
    update public.blink_projects set revision=gen_random_uuid() where project_id=pair.project_id;
  end if;
  return jobs;
end $$;

create function public.blink_finish(p_hash text,p_items jsonb)
returns integer language plpgsql security invoker set search_path='' as $$
declare pid uuid; n integer;
begin
  select project_id into pid from public.blink_projects where token_hash=p_hash for update;
  if not found then return null; end if;
  if jsonb_array_length(p_items) not between 1 and 20 then raise exception 'invalid batch'; end if;
  update public.blink_checks c set
    state=case when x.state='failed' and attempts<3 then 'queued' else x.state end,
    boxes=x.boxes,source=x.source,lease=null,available_at=now()+interval '30 seconds'
    from jsonb_to_recordset(p_items) as x(file uuid,lease uuid,state text,boxes jsonb,source text)
    where c.project_id=pid and c.file_id=x.file and c.state='running' and c.lease=x.lease and c.available_at>now()
    and x.state in ('failed','closed','review','clear','none')
    and exists (select 1 from public.blink_inputs i where i.file_id=x.file and i.project_id=pid);
  get diagnostics n = row_count;
  if n>0 then update public.blink_projects set revision=gen_random_uuid() where project_id=pid; end if;
  return n;
end $$;

revoke all on public.blink_projects,public.blink_checks,public.blink_inputs from public,anon,authenticated;
grant select,insert,update,delete on public.blink_projects,public.blink_checks to service_role;
grant select on public.blink_inputs to service_role;
revoke all on function public.blink_claim(text,integer),public.blink_finish(text,jsonb),public.blink_enqueue(uuid,uuid) from public,anon,authenticated;
grant execute on function public.blink_claim(text,integer),public.blink_finish(text,jsonb),public.blink_enqueue(uuid,uuid) to service_role;
