-- Two-phase self-service account deletion REQUEST (no data deletion, no media/R2 changes).
-- Phase 1 (this migration): an authenticated account owner re-authenticates with the
-- current password; the account is immediately deactivated (is_active=false, sessions
-- fail), and a persistent request with a 14-day deletion due date is recorded.
-- This migration NEVER deletes or edits account profile fields (username, short_id,
-- password, password_hash, role), albums, photos, assignments or R2 objects, and there
-- is no automatic cleanup/scheduler.
-- Phase 2 (manual, out of scope of this feature): a human operator reviews and deletes
-- account personal data after the due date. No admin UI is added here.
--
-- Trust model (no new key, no service_role): the RPC verifies the account's current
-- password itself (md5, same as the existing authenticate_admin_user RPC) and acts
-- only on that username; it never accepts a target user id. The public anon key
-- alone cannot trigger it without the current password.

alter table public.admin_users
  add column if not exists deletion_requested_at timestamptz;

create table if not exists public.account_deletion_requests (
  id uuid primary key default gen_random_uuid(),
  admin_user_id uuid not null unique references public.admin_users(id) on delete cascade,
  status text not null default 'pending',
  requested_at timestamptz not null default now(),
  deletion_due_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint account_deletion_requests_status_check check (status in ('pending', 'completed'))
);

alter table public.account_deletion_requests enable row level security;
revoke all on table public.account_deletion_requests from public, anon, authenticated;

-- Guard: once a deletion request has been recorded, nobody (including a super admin
-- through update_admin_user_for_super_admin or a direct update) can reactivate the
-- account, reset its password, change its role or alter its identity fields.
-- DELETE is intentionally not blocked here so the future manual phase-2 cleanup can
-- remove the row by hand; no app/admin API exposes account deletion.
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
       or NEW.short_id is distinct from OLD.short_id then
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

create or replace function public.request_own_account_deletion(
  input_username text,
  input_password text
)
returns table (
  request_id uuid,
  status text,
  requested_at timestamptz,
  deletion_due_at timestamptz,
  already_requested boolean
)
language plpgsql
security definer
set search_path = public
as $fn$
#variable_conflict use_column
declare
  v_user public.admin_users%rowtype;
  v_request public.account_deletion_requests%rowtype;
  v_super_admins integer;
  v_now timestamptz := now();
begin
  if coalesce(btrim(input_username), '') = '' or coalesce(input_password, '') = '' then
    raise exception 'INVALID_CREDENTIALS';
  end if;

  select *
    into v_user
    from public.admin_users au
    where lower(au.username) = lower(btrim(input_username))
    limit 1
    for update;

  if v_user.id is null
     or v_user.password is null
     or v_user.password <> md5(input_password) then
    raise exception 'INVALID_CREDENTIALS';
  end if;

  -- Duplicate submissions return the existing request unchanged (no new deadline,
  -- no second row). The password above is still required.
  select *
    into v_request
    from public.account_deletion_requests r
    where r.admin_user_id = v_user.id;

  if v_request.id is not null then
    return query
      select v_request.id, v_request.status, v_request.requested_at,
             v_request.deletion_due_at, true;
    return;
  end if;

  -- Only an active account may open a new request. An account that was banned
  -- normally (is_active=false without a request row) gets the same generic error
  -- as a bad password and cannot self-request while suspended.
  if v_user.is_active is not true then
    raise exception 'INVALID_CREDENTIALS';
  end if;

  -- Preserve the last active super_admin invariant (also enforced by the
  -- admin_users_enforce_active_super_admin trigger installed with 20261215090000).
  if v_user.role = 'super_admin' then
    perform pg_advisory_xact_lock(hashtext('snapflare.admin_users.active_super_admin_invariant'));
    select count(*)::int
      into v_super_admins
      from public.admin_users au
      where au.role = 'super_admin'
        and au.is_active is true;
    if v_super_admins <= 1 then
      raise exception 'LAST_SUPER_ADMIN';
    end if;
  end if;

  insert into public.account_deletion_requests (
    admin_user_id, status, requested_at, deletion_due_at
  ) values (
    v_user.id, 'pending', v_now, v_now + interval '14 days'
  )
  returning * into v_request;

  -- Immediate deactivation + request marker only. Profile fields (username,
  -- short_id, password, password_hash, role) and every other table stay untouched.
  update public.admin_users au
    set is_active = false,
        deletion_requested_at = v_now
    where au.id = v_user.id;

  return query
    select v_request.id, v_request.status, v_request.requested_at,
           v_request.deletion_due_at, false;
end;
$fn$;

revoke all on function public.request_own_account_deletion(text, text) from public, anon, authenticated;
grant execute on function public.request_own_account_deletion(text, text) to anon, service_role;

-- Retire the earlier service_role self-deletion RPCs (admin deletion is postponed).
drop function if exists public.get_admin_account_deletion_impact(uuid);
drop function if exists public.delete_own_admin_account(uuid);

-- Align migration history after manual execution (optional, run in SQL editor).
insert into supabase_migrations.schema_migrations (version, name, statements)
values ('20261215190000', 'account_deletion_request', array[]::text[])
on conflict (version) do update set name = excluded.name;
