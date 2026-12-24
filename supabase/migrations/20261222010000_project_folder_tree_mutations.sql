begin;

-- Serialize moves and deletes within one project. The Next route authenticates
-- the caller and checks canManageProject; only the server role can invoke these.
create function public.reparent_project_folder(p_project uuid, p_folder uuid, p_parent uuid)
returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  moved public.project_folders;
  invalid_parent boolean;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('snapflare-folder-tree:' || p_project::text, 0));

  perform 1 from public.project_folders where project_id = p_project and id = p_folder;
  if not found then raise exception using errcode = 'P0002', message = 'folder not found'; end if;

  if p_parent is not null then
    -- Follow only ancestors, rather than reading the whole project tree.
    with recursive ancestors(id, parent_id, path, cycle) as (
      select f.id, f.parent_id, array[f.id], false
      from public.project_folders f where f.project_id = p_project and f.id = p_parent
      union all
      select f.id, f.parent_id, a.path || f.id, f.id = any(a.path)
      from ancestors a join public.project_folders f on f.id = a.parent_id and f.project_id = p_project
      where not a.cycle
    )
    select not exists(select 1 from ancestors where parent_id is null)
      or exists(select 1 from ancestors where id = p_folder or cycle) into invalid_parent;

    if invalid_parent then raise exception using errcode = '22023', message = 'invalid parent folder'; end if;
  end if;

  update public.project_folders
  set parent_id = p_parent
  where project_id = p_project and id = p_folder
  returning * into moved;
  if not found then raise exception using errcode = 'P0002', message = 'folder not found'; end if;
  return pg_catalog.to_jsonb(moved);
end
$$;

create function public.delete_project_folders(p_project uuid, p_folders uuid[])
returns uuid[]
language plpgsql volatile security invoker set search_path = '' as $$
declare
  targets uuid[];
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('snapflare-folder-tree:' || p_project::text, 0));

  if exists (
    select 1 from unnest(p_folders) as seed(id)
    where not exists (select 1 from public.project_folders f where f.project_id = p_project and f.id = seed.id)
  ) then raise exception using errcode = 'P0002', message = 'folder not found'; end if;

  with recursive tree(id) as (
    select f.id from public.project_folders f where f.project_id = p_project and f.id = any(p_folders)
    union
    select f.id from public.project_folders f join tree t on f.parent_id = t.id where f.project_id = p_project
  )
  select coalesce(array_agg(id order by id), array[]::uuid[]) into targets from tree;

  -- Hold folder rows stable so a simultaneous visibility edit or a new reference
  -- cannot bypass the protected-photo check. No photo assets are removed here.
  perform 1 from public.project_folders f where f.project_id = p_project and f.id = any(targets)
  order by f.id for update;
  if exists (
    select 1 from public.project_folders f
    where f.project_id = p_project and f.parent_id = any(targets) and not (f.id = any(targets))
  ) then raise exception using errcode = '23503', message = 'folder tree changed'; end if;

  perform 1 from public.photos p where p.project_id = p_project and p.folder_id = any(targets)
  order by p.global_photo_id for update;
  if exists (
    select 1 from public.photos p
    join public.project_folders f on f.id = p.folder_id and f.project_id = p_project
    where p.project_id = p_project and p.folder_id = any(targets)
      and f.access_mode in ('hidden', 'password_protected')
  ) then
    raise exception using errcode = 'P0010', message = 'protected album has photos';
  end if;

  -- Upload sessions use ON DELETE SET NULL, and a background finisher can
  -- then create a photo in the public root. Failed sessions with an R2 source
  -- also matter: both completion routes allow a failed upload to finish again.
  if exists (
    select 1 from public.upload_sessions u
    join public.project_folders f on f.id = u.folder_id and f.project_id = p_project
    where u.project_id = p_project and u.folder_id = any(targets)
      and f.access_mode in ('hidden', 'password_protected')
      and (u.status in ('initiated', 'uploaded', 'processing')
        or (u.status = 'failed' and nullif(u.source_bucket_name, '') is not null and nullif(u.source_object_key, '') is not null))
  ) then
    raise exception using errcode = 'P0011', message = 'protected album has pending uploads';
  end if;

  update public.photos set folder_id = null where project_id = p_project and folder_id = any(targets);
  delete from public.project_folders where project_id = p_project and id = any(targets);
  return targets;
end
$$;

revoke all on function public.reparent_project_folder(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.delete_project_folders(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.reparent_project_folder(uuid, uuid, uuid) to service_role;
grant execute on function public.delete_project_folders(uuid, uuid[]) to service_role;

commit;
