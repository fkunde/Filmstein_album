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
