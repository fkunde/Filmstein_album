-- Local SQL regression for two-phase account deletion request (20261215220000 launch).
-- Run inside a transaction that is rolled back; synthetic rows only.
--   psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/20261215220000_account_deletion_request.sql

begin;

do $$
declare
  v_row record;
  v_first record;
  v_dup record;
  v_count integer;
  v_attempts integer;
  v_raised boolean;
  v_super_remaining integer;
  v_locked timestamptz;
  v_key text;
  v_result text;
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

  v_key := md5('snapflare:account-deletion-request:' || lower('__req_admin_a'));

  -- 1. Wrong password returns the same generic outcome (no exception), records one
  --    failed attempt, and creates no request. Normal return is required so the
  --    attempt write commits (RAISE would roll it back).
  select * into v_row from public.request_own_account_deletion('__req_admin_a', 'wrong-pw');
  if v_row.outcome <> 'invalid_credentials' then
    raise exception 'expected invalid_credentials for wrong password, got %', v_row.outcome;
  end if;
  select failed_count into v_attempts from public.account_deletion_auth_attempts where username_key = v_key;
  if v_attempts is distinct from 1 then
    raise exception 'expected 1 recorded failed attempt after wrong password, got %', v_attempts;
  end if;
  select count(*) into v_count from public.account_deletion_requests
    where admin_user_id = 'bbbbbbbb-0000-4000-8000-000000000003';
  if v_count <> 0 then raise exception 'wrong password created a deletion request'; end if;

  -- Empty credentials also return generic invalid_credentials (no attempt key).
  select * into v_row from public.request_own_account_deletion('__req_admin_a', '');
  if v_row.outcome <> 'invalid_credentials' then
    raise exception 'expected invalid_credentials for empty password';
  end if;

  -- Unknown username has the same generic outcome and is counted as a failed attempt
  -- just like a real account (no enumeration difference).
  select * into v_row from public.request_own_account_deletion('__no_such_user__', 'whatever-pw');
  if v_row.outcome <> 'invalid_credentials' then
    raise exception 'expected invalid_credentials for unknown username';
  end if;
  select count(*) into v_count from public.account_deletion_auth_attempts
    where username_key = md5('snapflare:account-deletion-request:__no_such_user__') and failed_count = 1;
  if v_count <> 1 then raise exception 'unknown username failures are not counted'; end if;

  -- 2. Eight failures in the window lock the username; even the correct password is
  --    rejected (generic invalid_credentials) while locked.
  for v_count in 2..8 loop
    select * into v_row from public.request_own_account_deletion('__req_admin_a', 'wrong-pw');
    if v_row.outcome <> 'invalid_credentials' then
      raise exception 'expected invalid_credentials at failed attempt %', v_count;
    end if;
  end loop;
  select failed_count, locked_until
    into v_attempts, v_locked
    from public.account_deletion_auth_attempts
    where username_key = v_key;
  if v_attempts <> 8 or v_locked is null or v_locked <= now() then
    raise exception 'expected failed_count=8 and active lock after 8 failures, got % / %', v_attempts, v_locked;
  end if;

  select * into v_row from public.request_own_account_deletion('__req_admin_a', 'admin-a-pw');
  if v_row.outcome <> 'invalid_credentials' then
    raise exception 'expected locked account to return invalid_credentials, got %', v_row.outcome;
  end if;
  if (select is_active from public.admin_users where id = 'bbbbbbbb-0000-4000-8000-000000000003') is not true then
    raise exception 'locked account was deactivated';
  end if;
  select count(*) into v_count from public.account_deletion_requests
    where admin_user_id = 'bbbbbbbb-0000-4000-8000-000000000003';
  if v_count <> 0 then raise exception 'locked account created a request'; end if;

  -- 3. Simulate lock/window expiry: a correct password succeeds and clears attempts.
  update public.account_deletion_auth_attempts
    set first_failed_at = now() - interval '16 minutes',
        last_failed_at = now() - interval '16 minutes',
        locked_until = now() - interval '1 second'
    where username_key = v_key;
  select * into v_first from public.request_own_account_deletion('__req_admin_a', 'admin-a-pw');
  if v_first.outcome <> 'ok' or v_first.status <> 'pending' or v_first.already_requested is not false then
    raise exception 'unexpected first request result: %', row_to_json(v_first);
  end if;
  if v_first.deletion_due_at <> v_first.requested_at + interval '14 days' then
    raise exception 'deletion_due_at is not requested_at + 14 days';
  end if;
  select count(*) into v_count from public.account_deletion_auth_attempts where username_key = v_key;
  if v_count <> 0 then raise exception 'successful request did not clear failed attempts'; end if;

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

  -- 4. Duplicate submission is idempotent: same id/timestamps, still one row.
  select * into v_dup from public.request_own_account_deletion('__req_admin_a', 'admin-a-pw');
  if v_dup.outcome <> 'ok'
     or v_dup.request_id <> v_first.request_id
     or v_dup.requested_at <> v_first.requested_at
     or v_dup.deletion_due_at <> v_first.deletion_due_at
     or v_dup.already_requested is not true then
    raise exception 'duplicate request was not idempotent: %', row_to_json(v_dup);
  end if;
  select count(*) into v_count from public.account_deletion_requests
    where admin_user_id = 'bbbbbbbb-0000-4000-8000-000000000003';
  if v_count <> 1 then raise exception 'duplicate request rows created: %', v_count; end if;

  -- 5. Normally banned account (no request) gets the same generic failure, and
  --    ordinary ban remains a distinct, reactivatable state.
  select * into v_row from public.request_own_account_deletion('__req_admin_b', 'admin-b-pw');
  if v_row.outcome <> 'invalid_credentials' then
    raise exception 'expected invalid_credentials for normally banned account: %', v_row.outcome;
  end if;
  update public.admin_users set is_active = true where id = 'bbbbbbbb-0000-4000-8000-000000000004';
  if (select is_active from public.admin_users where id = 'bbbbbbbb-0000-4000-8000-000000000004') is not true then
    raise exception 'ordinary ban should remain reactivatable';
  end if;
  update public.admin_users set is_active = false where id = 'bbbbbbbb-0000-4000-8000-000000000004';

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
  update public.admin_users set role = 'admin'
    where role = 'super_admin' and is_active is true
      and id <> 'bbbbbbbb-0000-4000-8000-000000000001';
  select count(*) into v_super_remaining from public.admin_users where role = 'super_admin' and is_active is true;
  if v_super_remaining <> 1 then raise exception 'test prerequisite: expected 1 active super_admin, got %', v_super_remaining; end if;

  select * into v_row from public.request_own_account_deletion('__req_super_a', 'super-a-pw');
  if v_row.outcome <> 'last_super_admin' then
    raise exception 'expected last_super_admin, got %', v_row.outcome;
  end if;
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
  if v_row.outcome <> 'ok' or v_row.status <> 'pending' or v_row.already_requested is not false then
    raise exception 'super_admin request failed unexpectedly: %', row_to_json(v_row);
  end if;
  if (select is_active from public.admin_users where id = 'bbbbbbbb-0000-4000-8000-000000000001') is not false then
    raise exception 'super_admin should be inactive after request';
  end if;
  if (select is_active from public.admin_users where id = 'bbbbbbbb-0000-4000-8000-000000000002') is not true then
    raise exception 'remaining super_admin should stay active';
  end if;

  -- 10. Function/table permissions: anon can execute the request RPC (server uses anon
  --     key); authenticated cannot; attempts/requests tables are not readable by
  --     anon/authenticated; the throttling helper is not callable.
  if has_function_privilege('anon', 'public.request_own_account_deletion(text, text)', 'execute') is not true then
    raise exception 'anon must be able to execute the request RPC';
  end if;
  if has_function_privilege('authenticated', 'public.request_own_account_deletion(text, text)', 'execute') is not false then
    raise exception 'authenticated must not execute the request RPC directly';
  end if;
  if has_function_privilege('anon', 'public.record_account_deletion_auth_failure(text, timestamptz)', 'execute') is not false then
    raise exception 'anon must not execute the failure-recording helper';
  end if;
  if has_table_privilege('anon', 'public.account_deletion_requests', 'select') is not false
     or has_table_privilege('authenticated', 'public.account_deletion_requests', 'select') is not false
     or has_table_privilege('anon', 'public.account_deletion_auth_attempts', 'select') is not false
     or has_table_privilege('authenticated', 'public.account_deletion_auth_attempts', 'select') is not false then
    raise exception 'request/attempt tables must not be readable by anon/authenticated';
  end if;

  -- 11. Old service_role deletion functions were removed.
  if to_regprocedure('public.delete_own_admin_account(uuid)') is not null
     or to_regprocedure('public.get_admin_account_deletion_impact(uuid)') is not null then
    raise exception 'old account deletion functions still exist';
  end if;

  -- 12. This deletion migration must NEVER revive the legacy public hash auth RPC
  --     or expand the public by-id read; the hash-free login RPC must remain callable.
  if has_function_privilege('anon', 'public.authenticate_admin_user(text, text)', 'execute') then
    raise exception 'deletion SQL revived anon execute on legacy authenticate_admin_user';
  end if;
  if has_function_privilege('authenticated', 'public.authenticate_admin_user(text, text)', 'execute') then
    raise exception 'deletion SQL revived authenticated execute on legacy authenticate_admin_user';
  end if;
  if has_function_privilege('service_role', 'public.authenticate_admin_user(text, text)', 'execute') is not true then
    raise exception 'service_role execute on legacy authenticate_admin_user was lost';
  end if;
  if has_function_privilege('anon', 'public.authenticate_admin_public_profile(text, text)', 'execute') is not true then
    raise exception 'hash-free authenticate_admin_public_profile is not executable by anon';
  end if;
  if has_function_privilege('authenticated', 'public.authenticate_admin_public_profile(text, text)', 'execute') is not false then
    raise exception 'authenticated can execute authenticate_admin_public_profile directly';
  end if;
  v_result := pg_get_function_result(to_regprocedure('public.get_admin_user_by_id(uuid)'));
  if v_result ilike '%display_name%' or v_result ilike '%password%' then
    raise exception 'get_admin_user_by_id was expanded: %', v_result;
  end if;

  -- 13. Display-name guard remains effective once deletion is requested.
  v_raised := false;
  begin
    update public.admin_users set display_name = 'Blocked Display Name' where id = 'bbbbbbbb-0000-4000-8000-000000000003';
  exception when others then
    if sqlerrm = 'ACCOUNT_DELETION_REQUESTED' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected ACCOUNT_DELETION_REQUESTED when changing display_name after request'; end if;

  raise notice 'account deletion request SQL tests passed (rolled back)';
end;
$$;

rollback;
