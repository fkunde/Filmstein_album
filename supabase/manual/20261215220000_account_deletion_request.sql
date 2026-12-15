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
-- Hardening (no new key, no service_role):
-- * Credential verification happens inside the database function (md5, same as the
--   existing authenticate_admin_user RPC), in the same transaction as the request write.
-- * DB-side rate limiting per normalized username (hashed key): max 8 failed attempts
--   in a 15-minute window, then a 15-minute lock. Unknown usernames, wrong passwords,
--   inactive/banned accounts and locked accounts all return the same generic
--   "invalid_credentials" outcome so callers cannot enumerate accounts.
-- * Failure outcomes are returned as a normal row (not RAISE EXCEPTION) so the attempt
--   counter write is committed; an exception would roll the attempt back.
-- * Only the signed-in account itself can be acted on; the RPC takes username/password
--   and never a target user id. The public anon key alone cannot trigger it.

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

-- Private bookkeeping for DB-side authentication throttling. No user ids or usernames
-- are stored in clear text: username_key is md5('snapflare:account-deletion-request:' ||
-- lower(trim(username))). Table is not readable/writable by anon/authenticated.
create table if not exists public.account_deletion_auth_attempts (
  username_key text primary key,
  failed_count integer not null default 0,
  first_failed_at timestamptz not null default now(),
  last_failed_at timestamptz not null default now(),
  locked_until timestamptz null
);

alter table public.account_deletion_auth_attempts enable row level security;
revoke all on table public.account_deletion_auth_attempts from public, anon, authenticated;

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
       or NEW.short_id is distinct from OLD.short_id
       or (to_jsonb(NEW)->>'display_name') is distinct from (to_jsonb(OLD)->>'display_name') then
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

-- Internal helper to count a failed authentication attempt for a hashed username key.
-- Caller (request_own_account_deletion) holds an advisory lock for the same key.
create or replace function public.record_account_deletion_auth_failure(
  input_key text,
  input_now timestamptz
)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_attempt public.account_deletion_auth_attempts%rowtype;
  v_window constant interval := interval '15 minutes';
  v_max_attempts constant integer := 8;
begin
  select *
    into v_attempt
    from public.account_deletion_auth_attempts a
    where a.username_key = input_key
    for update;

  if v_attempt.username_key is null then
    insert into public.account_deletion_auth_attempts (
      username_key, failed_count, first_failed_at, last_failed_at
    ) values (input_key, 1, input_now, input_now);
    return;
  end if;

  if v_attempt.first_failed_at < input_now - v_window then
    update public.account_deletion_auth_attempts a
      set failed_count = 1,
          first_failed_at = input_now,
          last_failed_at = input_now,
          locked_until = null
      where a.username_key = input_key;
    return;
  end if;

  update public.account_deletion_auth_attempts a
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

revoke all on function public.record_account_deletion_auth_failure(text, timestamptz) from public, anon, authenticated;

-- Drop first so an earlier local variant with a different return shape can be replaced
-- cleanly (return type changes are not allowed by CREATE OR REPLACE).
drop function if exists public.request_own_account_deletion(text, text);

create or replace function public.request_own_account_deletion(
  input_username text,
  input_password text
)
returns table (
  outcome text,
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
  v_attempt public.account_deletion_auth_attempts%rowtype;
  v_super_admins integer;
  v_key text;
  v_now timestamptz := now();
begin
  if coalesce(btrim(input_username), '') = '' or coalesce(input_password, '') = '' then
    return query
      select 'invalid_credentials'::text, null::uuid, null::text, null::timestamptz, null::timestamptz, false;
    return;
  end if;

  v_key := md5('snapflare:account-deletion-request:' || lower(btrim(input_username)));

  -- Serialize attempts for this username key so concurrent guesses cannot bypass the
  -- failure counter. The same advisory lock is released at transaction end.
  perform pg_advisory_xact_lock(hashtext(v_key));

  select *
    into v_attempt
    from public.account_deletion_auth_attempts a
    where a.username_key = v_key;

  -- Locked accounts get the same generic failure as bad credentials. The lock expires
  -- after the 15-minute window; the next failed attempt after expiry resets the counter.
  if v_attempt.username_key is not null
     and v_attempt.locked_until is not null
     and v_attempt.locked_until > v_now then
    return query
      select 'invalid_credentials'::text, null::uuid, null::text, null::timestamptz, null::timestamptz, false;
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
     or v_user.password <> md5(input_password) then
    perform public.record_account_deletion_auth_failure(v_key, v_now);
    return query
      select 'invalid_credentials'::text, null::uuid, null::text, null::timestamptz, null::timestamptz, false;
    return;
  end if;

  -- Duplicate submissions return the existing request unchanged (no new deadline,
  -- no second row). The password above is still required.
  select *
    into v_request
    from public.account_deletion_requests r
    where r.admin_user_id = v_user.id;

  if v_request.id is not null then
    delete from public.account_deletion_auth_attempts a where a.username_key = v_key;
    return query
      select 'ok'::text, v_request.id, v_request.status, v_request.requested_at,
             v_request.deletion_due_at, true;
    return;
  end if;

  -- Only an active account may open a new request. An account that was banned
  -- normally (is_active=false without a request row) gets the same generic outcome
  -- as a bad password and cannot self-request while suspended.
  if v_user.is_active is not true then
    perform public.record_account_deletion_auth_failure(v_key, v_now);
    return query
      select 'invalid_credentials'::text, null::uuid, null::text, null::timestamptz, null::timestamptz, false;
    return;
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
      delete from public.account_deletion_auth_attempts a where a.username_key = v_key;
      return query
        select 'last_super_admin'::text, null::uuid, null::text, null::timestamptz, null::timestamptz, false;
      return;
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

  delete from public.account_deletion_auth_attempts a where a.username_key = v_key;

  return query
    select 'ok'::text, v_request.id, v_request.status, v_request.requested_at,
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
values ('20261215220000', 'account_deletion_request', array[]::text[])
on conflict (version) do update set name = excluded.name;
