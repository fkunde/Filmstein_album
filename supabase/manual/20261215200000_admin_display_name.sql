-- Independent display name for Snapflare admin accounts.
-- Does NOT rename username/short_id or change password/role/closure-request state.
-- Column is nullable; clients fall back to username when display_name is null.

alter table public.admin_users
  add column if not exists display_name text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'admin_users_display_name_check'
      and conrelid = 'public.admin_users'::regclass
  ) then
    alter table public.admin_users
      add constraint admin_users_display_name_check
      check (
        display_name is null
        or (
          char_length(display_name) between 1 and 80
          and display_name = btrim(display_name)
        )
      );
  end if;
end;
$$;

-- Keep the deletion-request guard protecting display_name too.
create or replace function public.guard_admin_user_deletion_requested()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if OLD.deletion_requested_at is not null then
    if NEW.deletion_requested_at is distinct from OLD.deletion_requested_at
       or NEW.is_active is distinct from OLD.is_active
       or NEW.password is distinct from OLD.password
       or NEW.password_hash is distinct from OLD.password_hash
       or NEW.role is distinct from OLD.role
       or NEW.username is distinct from OLD.username
       or NEW.short_id is distinct from OLD.short_id
       or NEW.display_name is distinct from OLD.display_name then
      raise exception 'ACCOUNT_DELETION_REQUESTED';
    end if;
  end if;
  return NEW;
end;
$fn$;

revoke all on function public.guard_admin_user_deletion_requested() from public, anon, authenticated;

drop trigger if exists admin_users_guard_deletion_requested on public.admin_users;
create trigger admin_users_guard_deletion_requested
  before update on public.admin_users
  for each row
  execute function public.guard_admin_user_deletion_requested();

-- Re-expose authentication / lookup RPCs with display_name. Drop first because the
-- return table shape changes (CREATE OR REPLACE cannot alter return type).
drop function if exists public.authenticate_admin_user(text, text);

create function public.authenticate_admin_user(input_username text, input_password text)
returns table (
  id uuid,
  short_id text,
  username text,
  display_name text,
  password text,
  is_active boolean,
  role text
)
language sql
security definer
set search_path = public
as $$
  select
    au.id,
    au.short_id,
    au.username,
    au.display_name,
    au.password,
    au.is_active,
    au.role
  from public.admin_users au
  where lower(au.username) = lower(input_username)
    and au.is_active = true
    and au.password = md5(input_password)
  limit 1;
$$;

revoke all on function public.authenticate_admin_user(text, text) from public;
grant execute on function public.authenticate_admin_user(text, text) to anon, authenticated, service_role;

drop function if exists public.get_admin_user_by_id(uuid);

create function public.get_admin_user_by_id(input_id uuid)
returns table (
  id uuid,
  short_id text,
  username text,
  display_name text,
  is_active boolean,
  role text
)
language sql
security definer
set search_path = public
as $$
  select
    au.id,
    au.short_id,
    au.username,
    au.display_name,
    au.is_active,
    au.role
  from public.admin_users au
  where au.id = input_id
  limit 1;
$$;

revoke all on function public.get_admin_user_by_id(uuid) from public;
grant execute on function public.get_admin_user_by_id(uuid) to anon, authenticated, service_role;

-- Update only the signed-in account's display_name. The Next route passes the admin id
-- from the verified Bearer/cookie session; this function never changes username,
-- short_id, password/password_hash, role, is_active or deletion-request fields.
create or replace function public.update_own_admin_display_name(
  input_admin_user_id uuid,
  input_display_name text
)
returns table (
  id uuid,
  short_id text,
  username text,
  display_name text,
  is_active boolean,
  role text
)
language plpgsql
security definer
set search_path = public
as $fn$
#variable_conflict use_column
declare
  v_name text := btrim(coalesce(input_display_name, ''));
begin
  if input_admin_user_id is null then
    raise exception 'ACCOUNT_UNAVAILABLE';
  end if;
  if char_length(v_name) < 1 or char_length(v_name) > 80 then
    raise exception 'INVALID_DISPLAY_NAME';
  end if;

  return query
  update public.admin_users au
    set display_name = v_name
    where au.id = input_admin_user_id
      and au.is_active is true
      and au.deletion_requested_at is null
    returning
      au.id,
      au.short_id,
      au.username,
      au.display_name,
      au.is_active,
      au.role;

  if not found then
    raise exception 'ACCOUNT_UNAVAILABLE';
  end if;
end;
$fn$;

revoke all on function public.update_own_admin_display_name(uuid, text) from public, anon, authenticated;
grant execute on function public.update_own_admin_display_name(uuid, text) to anon, service_role;

-- Align migration history after manual execution (optional, run in SQL editor).
insert into supabase_migrations.schema_migrations (version, name, statements)
values ('20261215200000', 'admin_display_name', array[]::text[])
on conflict (version) do update set name = excluded.name;
