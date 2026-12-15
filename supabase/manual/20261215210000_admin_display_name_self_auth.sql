-- Standalone independent display name for Snapflare admin accounts (self-auth only).
-- IMPORTANT: display-name ONLY. Does not create/grant/enable any account-deletion
-- request RPC/table/column, and does not modify or delete existing account rows.
-- It also does NOT redefine or expand authenticate_admin_user or get_admin_user_by_id.
--
-- Changes:
-- 1. admin_users.display_name (nullable, trim/1-80 constraint)
-- 2. Private rate-limit table/helper for display-name password re-verification
-- 3. New hash-free credential login RPC authenticate_admin_public_profile(username,password)
--    returning only public fields (id, short_id, username, display_name, is_active, role)
-- 4. Narrow existing authenticate_admin_user: revoke anon/authenticated execute so the
--    password hash is no longer returned to API clients (service_role grant preserved;
--    the new app login uses authenticate_admin_public_profile).
-- 5. Secure update_own_admin_display_name(username,password,display_name): DB verifies
--    the account's own current password with throttling; updates ONLY display_name.
-- No new keys; no service_role requirement.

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

create table if not exists public.admin_display_name_auth_attempts (
  username_key text primary key,
  failed_count integer not null default 0,
  first_failed_at timestamptz not null default now(),
  last_failed_at timestamptz not null default now(),
  locked_until timestamptz null
);

alter table public.admin_display_name_auth_attempts enable row level security;
revoke all on table public.admin_display_name_auth_attempts from public, anon, authenticated;

create or replace function public.record_admin_display_name_auth_failure(
  input_key text,
  input_now timestamptz
)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_attempt public.admin_display_name_auth_attempts%rowtype;
  v_window constant interval := interval '15 minutes';
  v_max_attempts constant integer := 8;
begin
  select *
    into v_attempt
    from public.admin_display_name_auth_attempts a
    where a.username_key = input_key
    for update;

  if v_attempt.username_key is null then
    insert into public.admin_display_name_auth_attempts (
      username_key, failed_count, first_failed_at, last_failed_at
    ) values (input_key, 1, input_now, input_now);
    return;
  end if;

  if v_attempt.first_failed_at < input_now - v_window then
    update public.admin_display_name_auth_attempts a
      set failed_count = 1,
          first_failed_at = input_now,
          last_failed_at = input_now,
          locked_until = null
      where a.username_key = input_key;
    return;
  end if;

  update public.admin_display_name_auth_attempts a
    set failed_count = v_attempt.failed_count + 1,
        last_failed_at = input_now,
        locked_until = case
          when v_attempt.failed_count + 1 >= v_max_attempts
            then input_now + v_window
          else a.locked_until
        end
    where a.username_key = input_key;
end;
$fn$;

revoke all on function public.record_admin_display_name_auth_failure(text, timestamptz) from public, anon, authenticated;

-- Hash-free login credential check for the web/app login routes. It only returns the
-- account's public profile after verifying the current password; it never returns
-- password/password_hash and never accepts a caller-supplied user id.
drop function if exists public.authenticate_admin_public_profile(text, text);
create function public.authenticate_admin_public_profile(
  input_username text,
  input_password text
)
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
  where lower(au.username) = lower(input_username)
    and au.is_active = true
    and au.password = md5(input_password)
  limit 1;
$$;

revoke all on function public.authenticate_admin_public_profile(text, text) from public, anon, authenticated;
grant execute on function public.authenticate_admin_public_profile(text, text) to anon, service_role;

-- Stop exposing the password hash through the legacy auth RPC. Do not redefine it;
-- only remove client-role execute. service_role grant is preserved for server-only use.
revoke all on function public.authenticate_admin_user(text, text) from public, anon, authenticated;

drop function if exists public.update_own_admin_display_name(uuid, text);
drop function if exists public.update_own_admin_display_name(text, text, text);

create function public.update_own_admin_display_name(
  input_username text,
  input_password text,
  input_display_name text
)
returns table (
  outcome text,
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
  v_user public.admin_users%rowtype;
  v_attempt public.admin_display_name_auth_attempts%rowtype;
  v_updated public.admin_users%rowtype;
  v_key text;
  v_name text := btrim(coalesce(input_display_name, ''));
  v_now timestamptz := now();
begin
  if char_length(v_name) < 1 or char_length(v_name) > 80 then
    return query
      select 'invalid_display_name'::text, null::uuid, null::text, null::text, null::text,
             null::boolean, null::text;
    return;
  end if;

  if coalesce(btrim(input_username), '') = '' or coalesce(input_password, '') = '' then
    return query
      select 'invalid_credentials'::text, null::uuid, null::text, null::text, null::text,
             null::boolean, null::text;
    return;
  end if;

  v_key := md5('snapflare:profile-update:' || lower(btrim(input_username)));
  perform pg_advisory_xact_lock(hashtext(v_key));

  select *
    into v_attempt
    from public.admin_display_name_auth_attempts a
    where a.username_key = v_key;

  if v_attempt.username_key is not null
     and v_attempt.locked_until is not null
     and v_attempt.locked_until > v_now then
    return query
      select 'invalid_credentials'::text, null::uuid, null::text, null::text, null::text,
             null::boolean, null::text;
    return;
  end if;

  select *
    into v_user
    from public.admin_users au
    where lower(au.username) = lower(btrim(input_username))
    limit 1
    for update;

  if v_user.id is null
     or v_user.password is null
     or v_user.password <> md5(input_password)
     or v_user.is_active is not true then
    perform public.record_admin_display_name_auth_failure(v_key, v_now);
    return query
      select 'invalid_credentials'::text, null::uuid, null::text, null::text, null::text,
             null::boolean, null::text;
    return;
  end if;

  update public.admin_users au
    set display_name = v_name
    where au.id = v_user.id
    returning au.* into v_updated;

  if v_updated.id is null then
    perform public.record_admin_display_name_auth_failure(v_key, v_now);
    return query
      select 'invalid_credentials'::text, null::uuid, null::text, null::text, null::text,
             null::boolean, null::text;
    return;
  end if;

  delete from public.admin_display_name_auth_attempts a where a.username_key = v_key;

  return query
    select 'ok'::text, v_updated.id, v_updated.short_id, v_updated.username,
           v_updated.display_name, v_updated.is_active, v_updated.role;
end;
$fn$;

revoke all on function public.update_own_admin_display_name(text, text, text) from public, anon, authenticated;
grant execute on function public.update_own_admin_display_name(text, text, text) to anon, service_role;

-- Align migration history after manual execution (optional, run in SQL editor).
insert into supabase_migrations.schema_migrations (version, name, statements)
values ('20261215210000', 'admin_display_name_self_auth', array[]::text[])
on conflict (version) do update set name = excluded.name;
