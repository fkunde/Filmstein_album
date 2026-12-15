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
