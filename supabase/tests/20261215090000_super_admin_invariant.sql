-- Local SQL regression for the "at least one active super_admin" invariant.
-- Run inside a transaction that is rolled back:
--   psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/20261215090000_super_admin_invariant.sql
-- Synthetic data only; never run against production.

begin;

do $$
declare
  v_raised boolean := false;
  v_count integer;
begin
  -- Synthetic actors
  insert into public.admin_users (id, username, password, short_id, role, is_active)
  values
    ('aaaaaaaa-0000-4000-8000-000000000001', '__inv_test_super_1', md5('x'), 'INVTST01', 'super_admin', true),
    ('aaaaaaaa-0000-4000-8000-000000000002', '__inv_test_super_2', md5('x'), 'INVTST02', 'super_admin', true),
    ('aaaaaaaa-0000-4000-8000-000000000003', '__inv_test_admin_1', md5('x'), 'INVTST03', 'admin', true);

  select count(*) into v_count from public.admin_users where role = 'super_admin' and is_active;
  if v_count < 2 then
    raise exception 'test prerequisite failed: expected at least 2 active super_admin rows, got %', v_count;
  end if;

  -- 1. Demoting one of >=2 active supers is allowed.
  update public.admin_users set role = 'admin' where id = 'aaaaaaaa-0000-4000-8000-000000000001';
  -- 2. Deactivating the remaining synthetic super is allowed only while another active super exists.
  update public.admin_users set is_active = false where id = 'aaaaaaaa-0000-4000-8000-000000000002';
  -- restore active super count for the failure checks
  update public.admin_users set is_active = true, role = 'super_admin' where id = 'aaaaaaaa-0000-4000-8000-000000000002';

  -- 3. Now reduce real active supers to exactly one (the second synthetic one).
  update public.admin_users set role = 'admin' where role = 'super_admin' and id <> 'aaaaaaaa-0000-4000-8000-000000000002';

  -- 4. Removing the last active super via UPDATE must fail.
  v_raised := false;
  begin
    update public.admin_users set role = 'admin' where id = 'aaaaaaaa-0000-4000-8000-000000000002';
  exception when others then
    if sqlerrm = 'LAST_SUPER_ADMIN' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected LAST_SUPER_ADMIN when demoting last super_admin'; end if;

  -- 5. Deactivating the last active super must fail.
  v_raised := false;
  begin
    update public.admin_users set is_active = false where id = 'aaaaaaaa-0000-4000-8000-000000000002';
  exception when others then
    if sqlerrm = 'LAST_SUPER_ADMIN' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected LAST_SUPER_ADMIN when deactivating last super_admin'; end if;

  -- 6. Deleting the last active super must fail.
  v_raised := false;
  begin
    delete from public.admin_users where id = 'aaaaaaaa-0000-4000-8000-000000000002';
  exception when others then
    if sqlerrm = 'LAST_SUPER_ADMIN' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected LAST_SUPER_ADMIN when deleting last super_admin'; end if;

  raise notice 'super_admin invariant tests passed (rolled back)';
end;
$$;

rollback;
