-- ============================================================================
-- Snapflare — manual Supabase SQL: self-service account deletion + last
-- active super_admin invariant (App Store guideline 5.1.1 support)
--
-- File: supabase/manual/20261215090000_admin_account_self_delete.sql
-- Repository migration: supabase/migrations/20261215090000_admin_account_self_delete.sql
-- Status: TESTED ONLY against the isolated local PostgreSQL 18 harness
--         (real RPC SQL, synthetic data). NOT applied to production by the agent.
--
-- APPLY ONLY AFTER these migrations are already applied (preconditions):
--   * 20260513001500_admin_users_db_only_md5_compat.sql   (admin_users.password/short_id/role/is_active)
--   * 20260512184500_admin_roles_and_project_assignments.sql (projects.created_by_admin_user_id, project_admin_assignments)
--   * 20260513003000_admin_auth_rpc_without_service_role.sql (authenticate_admin_user, get_admin_user_by_id)
--   * 20260522113000_admin_invite_codes.sql               (admin_invite_codes, is_super_admin_user, update_admin_user_for_super_admin)
--   * 20261211153000_multi_use_invite_codes.sql          (admin_invite_code_uses)
-- Quick precondition check (should return 1 row with all true):
--   select
--     to_regclass('public.admin_users') is not null as has_admin_users,
--     exists (select 1 from information_schema.columns where table_schema='public' and table_name='admin_users' and column_name='role') as has_role,
--     exists (select 1 from information_schema.columns where table_schema='public' and table_name='admin_users' and column_name='is_active') as has_is_active,
--     to_regclass('public.project_admin_assignments') is not null as has_assignments,
--     to_regclass('public.admin_invite_codes') is not null as has_invite_codes,
--     to_regprocedure('public.authenticate_admin_user(text,text)') is not null as has_auth_rpc;
--
-- WHAT THIS FILE CREATES (idempotent: create or replace / drop trigger if exists)
--   1. public.get_admin_account_deletion_impact(uuid)  -- impact counts (service_role only)
--   2. public.delete_own_admin_account(uuid)           -- deletes one admin_users row,
--      releases project ownership (projects.created_by_admin_user_id = null, projects/photos retained),
--      removes that user's project_admin_assignments, nulls assigned_by. (service_role only)
--   3. public.enforce_active_super_admin_invariant() + trigger
--      admin_users_enforce_active_super_admin BEFORE UPDATE OR DELETE ON public.admin_users
--      -- guarantees at least one ACTIVE super_admin can never be removed/demoted/deactivated,
--         including concurrent transactions (advisory xact lock + SELECT ... FOR SHARE re-check).
--      -- Covers every mutation path: self-delete RPC, update_admin_user_for_super_admin RPC,
--         direct service-role updates, manual SQL.
--   Permissions: EXECUTE on (1)(2) granted to service_role only (revoked from public/anon/authenticated);
--   trigger function revoked from public/anon/authenticated. The Next.js routes call (1)(2) with
--   SUPABASE_SERVICE_ROLE_KEY; without that key they return 503 and no anon-callable path exists.
--
-- APPLYING IT (Supabase SQL editor or psql): paste and run the whole file once.
--   After it succeeds, align migration history so a future `supabase db push` does not
--   re-apply or diverge (the migration is idempotent anyway). Supabase CLI stores applied
--   migrations in schema supabase_migrations, table schema_migrations(version text primary key,
--   name text, statements text[]). The version is the filename timestamp (14 digits):
--     insert into supabase_migrations.schema_migrations (version, name, statements)
--     values ('20261215090000', 'admin_account_self_delete', array[]::text[])
--     on conflict (version) do update set name = excluded.name;
--   (If your project does not expose that table/schema, skip this step; `supabase migration list`
--    will simply show the migration as pending, and re-running this idempotent file is harmless.)
--
-- POST-RUN VERIFICATION (read-only):
--   select proname from pg_proc where pronamespace = 'public'::regnamespace
--     and proname in ('get_admin_account_deletion_impact','delete_own_admin_account','enforce_active_super_admin_invariant');
--   select tgname from pg_trigger where tgname = 'admin_users_enforce_active_super_admin';
--   select has_function_privilege('anon','public.delete_own_admin_account(uuid)','execute') as anon_exec,   -- expect false
--          has_function_privilege('service_role','public.delete_own_admin_account(uuid)','execute') as service_exec; -- expect true
--   select count(*) as active_super_admins from public.admin_users where role = 'super_admin' and is_active; -- expect >= 1
--
-- ============================================================================

-- App Store guideline 5.1.1: self-service deletion for registered admin accounts.
-- Only granted to service_role; the Next.js route calls these with the server-side
-- SUPABASE_SERVICE_ROLE_KEY after re-authenticating the current account.
-- No anon/authenticated grant on purpose: these functions act on an arbitrary
-- user id supplied by the caller.

create or replace function public.get_admin_account_deletion_impact(input_admin_user_id uuid)
returns table (owned_projects integer, assigned_projects integer, active_super_admins integer)
language plpgsql
security definer
set search_path = public
as $fn$
begin
  return query
  select
    (select count(*)::int from public.projects p where p.created_by_admin_user_id = input_admin_user_id),
    (select count(*)::int from public.project_admin_assignments a where a.admin_user_id = input_admin_user_id),
    (select count(*)::int from public.admin_users u where u.role = 'super_admin' and u.is_active = true);
end;
$fn$;

revoke all on function public.get_admin_account_deletion_impact(uuid) from public, anon, authenticated;
grant execute on function public.get_admin_account_deletion_impact(uuid) to service_role;

create or replace function public.delete_own_admin_account(input_admin_user_id uuid)
returns table (released_projects integer, removed_assignments integer)
language plpgsql
security definer
set search_path = public
as $fn$
#variable_conflict use_column
declare
  v_user public.admin_users%rowtype;
  v_super_admins integer;
  v_released integer := 0;
  v_removed integer := 0;
begin
  select * into v_user from public.admin_users u where u.id = input_admin_user_id for update;
  if v_user.id is null then
    raise exception 'ACCOUNT_NOT_FOUND';
  end if;

  if v_user.role = 'super_admin' then
    select count(*)::int into v_super_admins
      from public.admin_users u
      where u.role = 'super_admin' and u.is_active = true;
    if v_super_admins <= 1 then
      raise exception 'LAST_SUPER_ADMIN';
    end if;
  end if;

  -- Personal data: the admin_users row (username, password, short_id, role) is removed.
  -- Studio/team media is retained: projects and photos are not deleted.
  -- Ownership of projects is released and assignment records are removed.
  update public.projects p
    set created_by_admin_user_id = null
    where p.created_by_admin_user_id = input_admin_user_id;
  get diagnostics v_released = row_count;

  update public.project_admin_assignments a
    set assigned_by = null
    where a.assigned_by = input_admin_user_id;

  delete from public.project_admin_assignments a
    where a.admin_user_id = input_admin_user_id;
  get diagnostics v_removed = row_count;

  delete from public.admin_users u where u.id = input_admin_user_id;

  return query select v_released, v_removed;
end;
$fn$;

revoke all on function public.delete_own_admin_account(uuid) from public, anon, authenticated;
grant execute on function public.delete_own_admin_account(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Invariant: at least one ACTIVE super_admin must always remain.
-- Enforced by a row trigger on admin_users so every mutation path is covered:
--   * delete_own_admin_account() (self-service deletion)
--   * update_admin_user_for_super_admin() (no-service-role path)
--   * direct .from('admin_users').update() (service-role path)
--   * manual SQL / any future writer.
-- Concurrency: pg_advisory_xact_lock serializes mutations, and the count uses
-- SELECT ... FOR SHARE so rows concurrently deleted/updated by another
-- committed transaction are re-checked (the statement snapshot alone could be
-- stale). Concurrent attempts that would remove both super admins either see
-- the committed change and raise LAST_SUPER_ADMIN or abort on deadlock.
-- ---------------------------------------------------------------------------
create or replace function public.enforce_active_super_admin_invariant()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_remaining integer;
begin
  if TG_OP = 'INSERT' then
    return NEW;
  end if;

  if TG_OP = 'UPDATE' then
    -- Fast path: the row was not an active super_admin, or remains one.
    if not (OLD.role = 'super_admin' and OLD.is_active is true) then
      return NEW;
    end if;
    if NEW.role = 'super_admin' and NEW.is_active is true then
      return NEW;
    end if;
  elsif TG_OP = 'DELETE' then
    if not (OLD.role = 'super_admin' and OLD.is_active is true) then
      return OLD;
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('snapflare.admin_users.active_super_admin_invariant'));

  select count(*)::int
    into v_remaining
  from (
    select u.id
    from public.admin_users u
    where u.role = 'super_admin'
      and u.is_active is true
      and u.id <> OLD.id
    for share
  ) s;

  if v_remaining < 1 then
    raise exception 'LAST_SUPER_ADMIN';
  end if;

  if TG_OP = 'DELETE' then
    return OLD;
  end if;
  return NEW;
end;
$fn$;

revoke all on function public.enforce_active_super_admin_invariant() from public, anon, authenticated;

drop trigger if exists admin_users_enforce_active_super_admin on public.admin_users;

create trigger admin_users_enforce_active_super_admin
  before update or delete on public.admin_users
  for each row
  execute function public.enforce_active_super_admin_invariant();
