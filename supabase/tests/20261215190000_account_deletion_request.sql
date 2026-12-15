-- Local SQL regression for two-phase account deletion request (20261215190000).
-- Run inside a transaction that is rolled back; synthetic rows only.
--   psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/20261215190000_account_deletion_request.sql

begin;

do $$
declare
  v_row record;
  v_first record;
  v_count integer;
  v_raised boolean;
  v_super_remaining integer;
begin
  -- Synthetic accounts (unique ids/usernames).
  insert into public.admin_users (id, username, password, short_id, role, is_active)
  values
    ('bbbbbbbb-0000-4000-8000-000000000001', '__req_super_a', md5('super-a-pw'), 'REQSUP01', 'super_admin', true),
    ('bbbbbbbb-0000-4000-8000-000000000002', '__req_super_b', md5('super-b-pw'), 'REQSUP02', 'super_admin', true),
    ('bbbbbbbb-0000-4000-8000-000000000003', '__req_admin_a', md5('admin-a-pw'), 'REQADM01', 'admin', true),
    ('bbbbbbbb-0000-4000-8000-000000000004', '__req_admin_b', md5('admin-b-pw'), 'REQADM02', 'admin', false);

  -- Album/photo rows linked to the requesting admin must survive.
  insert into public.projects (id, name, created_by_admin_user_id)
  values ('bbbbbbbb-1111-4000-8000-000000000001', 'SYNTHETIC RETENTION ALBUM', 'bbbbbbbb-0000-4000-8000-000000000003');
  insert into public.photos (global_photo_id, project_id, file_name)
  values ('GP-REQTEST0001', 'bbbbbbbb-1111-4000-8000-000000000001', 'REQ_TEST_0001.jpg');

  -- 1. Wrong password and blank input fail without side effects.
  v_raised := false;
  begin
    perform * from public.request_own_account_deletion('__req_admin_a', 'wrong-pw');
  exception when others then
    if sqlerrm = 'INVALID_CREDENTIALS' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected INVALID_CREDENTIALS for wrong password'; end if;

  v_raised := false;
  begin
    perform * from public.request_own_account_deletion('__req_admin_a', '');
  exception when others then
    if sqlerrm = 'INVALID_CREDENTIALS' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected INVALID_CREDENTIALS for empty password'; end if;

  select count(*) into v_count from public.account_deletion_requests where admin_user_id = 'bbbbbbbb-0000-4000-8000-000000000003';
  if v_count <> 0 then raise exception 'wrong password created a deletion request'; end if;

  -- 2. Normally banned account (no request) cannot self-request.
  v_raised := false;
  begin
    perform * from public.request_own_account_deletion('__req_admin_b', 'admin-b-pw');
  exception when others then
    if sqlerrm = 'INVALID_CREDENTIALS' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected INVALID_CREDENTIALS for normally banned account'; end if;

  -- 3. Ordinary ban is a different state: it can still be reactivated.
  update public.admin_users set is_active = true where id = 'bbbbbbbb-0000-4000-8000-000000000004';
  if (select is_active from public.admin_users where id = 'bbbbbbbb-0000-4000-8000-000000000004') is not true then
    raise exception 'ordinary ban should remain reactivatable';
  end if;
  update public.admin_users set is_active = false where id = 'bbbbbbbb-0000-4000-8000-000000000004';

  -- 4. Successful request: deactivates, keeps profile fields, writes 14-day request.
  select * into v_first from public.request_own_account_deletion('__req_admin_a', 'admin-a-pw');
  if v_first.status <> 'pending' or v_first.already_requested is not false then
    raise exception 'unexpected first request result: %', row_to_json(v_first);
  end if;
  if v_first.deletion_due_at <> v_first.requested_at + interval '14 days' then
    raise exception 'deletion_due_at is not requested_at + 14 days';
  end if;

  select username, password, short_id, role, is_active, deletion_requested_at
    into v_row
    from public.admin_users
    where id = 'bbbbbbbb-0000-4000-8000-000000000003';
  if v_row.username <> '__req_admin_a'
     or v_row.password <> md5('admin-a-pw')
     or v_row.short_id <> 'REQADM01'
     or v_row.role <> 'admin'
     or v_row.is_active is not false
     or v_row.deletion_requested_at is null then
    raise exception 'profile fields were unexpectedly changed or deactivation missing: %', row_to_json(v_row);
  end if;

  -- 5. Duplicate submission is idempotent: same id/timestamps, still one row.
  select * into v_row from public.request_own_account_deletion('__req_admin_a', 'admin-a-pw');
  if v_row.request_id <> v_first.request_id
     or v_row.requested_at <> v_first.requested_at
     or v_row.deletion_due_at <> v_first.deletion_due_at
     or v_row.already_requested is not true then
    raise exception 'duplicate request was not idempotent: %', row_to_json(v_row);
  end if;
  select count(*) into v_count from public.account_deletion_requests
    where admin_user_id = 'bbbbbbbb-0000-4000-8000-000000000003';
  if v_count <> 1 then raise exception 'duplicate request rows created: %', v_count; end if;

  -- 6. Guard blocks reactivation/password/role/username/short_id changes after request.
  v_raised := false;
  begin
    update public.admin_users set is_active = true where id = 'bbbbbbbb-0000-4000-8000-000000000003';
  exception when others then
    if sqlerrm = 'ACCOUNT_DELETION_REQUESTED' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected ACCOUNT_DELETION_REQUESTED on reactivation'; end if;

  v_raised := false;
  begin
    perform * from public.update_admin_user_for_super_admin(
      'bbbbbbbb-0000-4000-8000-000000000001',
      'bbbbbbbb-0000-4000-8000-000000000003',
      'admin', true);
  exception when others then
    if sqlerrm = 'ACCOUNT_DELETION_REQUESTED' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected ACCOUNT_DELETION_REQUESTED from update_admin_user_for_super_admin'; end if;

  v_raised := false;
  begin
    update public.admin_users set password = md5('new-pw') where id = 'bbbbbbbb-0000-4000-8000-000000000003';
  exception when others then
    if sqlerrm = 'ACCOUNT_DELETION_REQUESTED' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected ACCOUNT_DELETION_REQUESTED on password change'; end if;

  -- 7. Albums/photos/assignments and the internal FK are retained.
  select count(*) into v_count from public.projects where created_by_admin_user_id = 'bbbbbbbb-0000-4000-8000-000000000003';
  if v_count <> 1 then raise exception 'project ownership was changed'; end if;
  select count(*) into v_count from public.photos where project_id = 'bbbbbbbb-1111-4000-8000-000000000001';
  if v_count <> 1 then raise exception 'photo rows were changed'; end if;

  -- 8. Last active super_admin cannot request deletion (no request row, stays active).
  -- Make sure exactly one active super_admin remains globally (synthetic super_a).
  update public.admin_users set role = 'admin'
    where role = 'super_admin' and is_active is true
      and id <> 'bbbbbbbb-0000-4000-8000-000000000001';
  select count(*) into v_super_remaining from public.admin_users where role = 'super_admin' and is_active is true;
  if v_super_remaining <> 1 then raise exception 'test prerequisite: expected 1 active super_admin, got %', v_super_remaining; end if;

  v_raised := false;
  begin
    perform * from public.request_own_account_deletion('__req_super_a', 'super-a-pw');
  exception when others then
    if sqlerrm = 'LAST_SUPER_ADMIN' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected LAST_SUPER_ADMIN for last active super_admin'; end if;
  if (select is_active from public.admin_users where id = 'bbbbbbbb-0000-4000-8000-000000000001') is not true then
    raise exception 'last active super_admin was deactivated';
  end if;
  select count(*) into v_count from public.account_deletion_requests
    where admin_user_id = 'bbbbbbbb-0000-4000-8000-000000000001';
  if v_count <> 0 then raise exception 'last super_admin request row was written'; end if;

  -- 9. With two active supers, one may request deletion.
  update public.admin_users set role = 'super_admin', is_active = true
    where id = 'bbbbbbbb-0000-4000-8000-000000000002';
  select * into v_row from public.request_own_account_deletion('__req_super_a', 'super-a-pw');
  if v_row.status <> 'pending' or v_row.already_requested is not false then
    raise exception 'super_admin request failed unexpectedly: %', row_to_json(v_row);
  end if;
  if (select is_active from public.admin_users where id = 'bbbbbbbb-0000-4000-8000-000000000001') is not false then
    raise exception 'super_admin should be inactive after request';
  end if;
  if (select is_active from public.admin_users where id = 'bbbbbbbb-0000-4000-8000-000000000002') is not true then
    raise exception 'remaining super_admin should stay active';
  end if;

  -- 10. Function permissions: anon can execute (app uses anon key); authenticated cannot;
  --     the requests table is not readable by anon/authenticated.
  if has_function_privilege('anon', 'public.request_own_account_deletion(text, text)', 'execute') is not true then
    raise exception 'anon must be able to execute the request RPC';
  end if;
  if has_function_privilege('authenticated', 'public.request_own_account_deletion(text, text)', 'execute') is not false then
    raise exception 'authenticated must not execute the request RPC directly';
  end if;
  if has_table_privilege('anon', 'public.account_deletion_requests', 'select') is not false
     or has_table_privilege('authenticated', 'public.account_deletion_requests', 'select') is not false then
    raise exception 'request table must not be readable by anon/authenticated';
  end if;

  -- 11. Old service_role deletion functions were removed.
  if to_regprocedure('public.delete_own_admin_account(uuid)') is not null
     or to_regprocedure('public.get_admin_account_deletion_impact(uuid)') is not null then
    raise exception 'old account deletion functions still exist';
  end if;

  raise notice 'account deletion request SQL tests passed (rolled back)';
end;
$$;

rollback;
