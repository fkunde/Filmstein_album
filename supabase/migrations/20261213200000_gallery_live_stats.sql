create table public.live_viewers (
  project_id uuid not null references public.projects(id) on delete cascade,
  viewer_hash text not null,
  last_seen timestamptz not null default now(),
  primary key(project_id, viewer_hash)
);
create index live_viewers_seen_idx on public.live_viewers(last_seen);
alter table public.live_viewers enable row level security;
revoke all on public.live_viewers from public, anon, authenticated;
grant select,insert,update,delete on public.live_viewers to service_role;

create function public.gallery_live_stats(p_project uuid, p_day timestamptz)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with uploads as (
    select p.global_photo_id, min(f.created_at) as first_upload, max(f.created_at) as last_upload
    from public.photos p join public.photo_files f on f.photo_id=p.global_photo_id
    where p.project_id=p_project and f.branch_type in ('original','raw')
    group by p.global_photo_id
  )
  select jsonb_build_object(
    'today',count(*) filter(where first_upload>=p_day),
    'latest',max(last_upload),
    'total',count(*),
    'pending',(select count(*) from public.photos p where p.project_id=p_project and p.metadata->'pending_upload'->>'status' in ('uploading','uploaded','processing')),
    'online',(select count(*) from public.live_viewers v where v.project_id=p_project and v.last_seen>now()-interval '60 seconds')
  ) from uploads
$$;
revoke all on function public.gallery_live_stats(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.gallery_live_stats(uuid,timestamptz) to service_role;
