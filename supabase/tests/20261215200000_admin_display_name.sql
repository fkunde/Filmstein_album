-- Local SQL regression for standalone display_name (20261215200000). Rolled back; synthetic only.
begin;

do $$
declare
  v_row record;
  v_before record;
  v_key text;
  v_attempts integer;
  v_locked timestamptz;
begin
  insert into public.admin_users (id, username, password, short_id, role, is_active)
  values
    ('cccccccc-0000-4000-8000-000000000001', '__dn_test_user', md5('dn-pw'), 'DNTST001', 'admin', true),
    ('cccccccc-0000-4000-8000-000000000002', '__dn_other_user', md5('other-pw'), 'DNTST002', 'admin', true);

  v_key := md5('snapflare:profile-update:' || lower('__dn_test_user'));

  -- 1. Wrong password -> generic invalid_credentials outcome; failure counter commits;
  --    display_name is untouched. No actor-id-only path exists.
  select * into v_row from public.update_own_admin_display_name('__dn_test_user', 'wrong-pw', 'New Name');
  if v_row.outcome <> 'invalid_credentials' then
    raise exception 'expected invalid_credentials for wrong password, got %', v_row.outcome;
  end if;
  select failed_count into v_attempts from public.admin_display_name_auth_attempts where username_key = v_key;
  if v_attempts is distinct from 1 then
    raise exception 'expected 1 recorded profile failure, got %', v_attempts;
  end if;
  if (select display_name from public.admin_users where id = 'cccccccc-0000-4000-8000-000000000001') is not null then
    raise exception 'wrong password changed display_name';
  end if;

  -- 2. Unknown username and credentials for another account have the same generic outcome.
  select * into v_row from public.update_own_admin_display_name('__no_such_user__', 'x', 'New Name');
  if v_row.outcome <> 'invalid_credentials' then raise exception 'unknown username outcome not generic'; end if;
  select * into v_row from public.update_own_admin_display_name('__dn_test_user', 'other-pw', 'New Name');
  if v_row.outcome <> 'invalid_credentials' then raise exception 'other account password accepted'; end if;
  if (select display_name from public.admin_users where id = 'cccccccc-0000-4000-8000-000000000002') is not null then
    raise exception 'other account display_name changed';
  end if;

  -- 3. Eight failures in the window lock the profile-update key; correct password rejected while locked.
  for v_attempts in 1..6 loop
    select * into v_row from public.update_own_admin_display_name('__dn_test_user', 'wrong-pw', 'New Name');
  end loop;
  select failed_count, locked_until
    into v_attempts, v_locked
    from public.admin_display_name_auth_attempts
    where username_key = v_key;
  if v_attempts <> 8 or v_locked is null or v_locked <= now() then
    raise exception 'expected failed_count=8 with active lock, got % / %', v_attempts, v_locked;
  end if;
  select * into v_row from public.update_own_admin_display_name('__dn_test_user', 'dn-pw', 'New Name');
  if v_row.outcome <> 'invalid_credentials' then
    raise exception 'locked profile update was allowed: %', v_row.outcome;
  end if;
  if (select display_name from public.admin_users where id = 'cccccccc-0000-4000-8000-000000000001') is not null then
    raise exception 'locked profile update changed display_name';
  end if;

  -- 4. Simulate lock expiry; correct username + password trims and updates ONLY display_name.
  update public.admin_display_name_auth_attempts
    set first_failed_at = now() - interval '16 minutes',
        last_failed_at = now() - interval '16 minutes',
        locked_until = now() - interval '1 second'
    where username_key = v_key;
  select username, password, short_id, role, is_active
    into v_before from public.admin_users where id = 'cccccccc-0000-4000-8000-000000000001';
  select * into v_row from public.update_own_admin_display_name('__dn_test_user', 'dn-pw', '  Studio Photographer  ');
  if v_row.outcome <> 'ok' or v_row.display_name <> 'Studio Photographer' then
    raise exception 'display_name update failed: %', row_to_json(v_row);
  end if;
  select username, password, short_id, role, is_active, display_name
    into v_row from public.admin_users where id = 'cccccccc-0000-4000-8000-000000000001';
  if v_row.username <> v_before.username or v_row.password <> v_before.password
     or v_row.short_id <> v_before.short_id or v_row.role <> v_before.role
     or v_row.is_active <> v_before.is_active
     or v_row.display_name <> 'Studio Photographer' then
    raise exception 'update changed fields other than display_name: %', row_to_json(v_row);
  end if;
  select count(*) into v_attempts from public.admin_display_name_auth_attempts where username_key = v_key;
  if v_attempts <> 0 then raise exception 'successful update did not clear failed attempts'; end if;

  -- 5. Auth/lookup RPCs expose the saved display_name.
  select * into v_row from public.authenticate_admin_user('__dn_test_user', 'dn-pw');
  if v_row.display_name <> 'Studio Photographer' then
    raise exception 'authenticate_admin_user missing display_name: %', row_to_json(v_row);
  end if;
  select * into v_row from public.get_admin_user_by_id('cccccccc-0000-4000-8000-000000000001');
  if v_row.display_name <> 'Studio Photographer' then
    raise exception 'get_admin_user_by_id missing display_name: %', row_to_json(v_row);
  end if;

  -- 6. Validation: empty/whitespace and >80 chars return invalid_display_name; 80 accepted.
  select * into v_row from public.update_own_admin_display_name('__dn_test_user', 'dn-pw', '   ');
  if v_row.outcome <> 'invalid_display_name' then raise exception 'empty name accepted'; end if;
  select * into v_row from public.update_own_admin_display_name('__dn_test_user', 'dn-pw', repeat('x', 81));
  if v_row.outcome <> 'invalid_display_name' then raise exception '81-char name accepted'; end if;
  select * into v_row from public.update_own_admin_display_name('__dn_test_user', 'dn-pw', repeat('x', 80));
  if v_row.outcome <> 'ok' or char_length(v_row.display_name) <> 80 then
    raise exception '80-char name rejected: %', v_row.outcome;
  end if;

  -- 7. Inactive/deactivated account cannot update (covers ordinary ban/disabled accounts).
  update public.admin_users set is_active = false where id = 'cccccccc-0000-4000-8000-000000000001';
  select * into v_row from public.update_own_admin_display_name('__dn_test_user', 'dn-pw', 'Blocked Name');
  if v_row.outcome <> 'invalid_credentials' then raise exception 'inactive account updated display_name'; end if;

  -- 8. Permissions: anon can execute (server holds anon key); authenticated cannot;
  --    old caller-id-only signature does not exist.
  if has_function_privilege('anon', 'public.update_own_admin_display_name(text, text, text)', 'execute') is not true then
    raise exception 'anon must be able to execute update_own_admin_display_name(text,text,text)';
  end if;
  if has_function_privilege('authenticated', 'public.update_own_admin_display_name(text, text, text)', 'execute') is not false then
    raise exception 'authenticated must not execute update_own_admin_display_name directly';
  end if;
  if has_function_privilege('anon', 'public.record_admin_display_name_auth_failure(text, timestamptz)', 'execute') is not false then
    raise exception 'anon must not execute the failure-recording helper';
  end if;
  if to_regprocedure('public.update_own_admin_display_name(uuid, text)') is not null then
    raise exception 'old caller-id-only display_name RPC still exists';
  end if;
  if has_table_privilege('anon', 'public.admin_display_name_auth_attempts', 'select') is not false
     or has_table_privilege('authenticated', 'public.admin_display_name_auth_attempts', 'select') is not false then
    raise exception 'display_name attempts table must not be readable by anon/authenticated';
  end if;

  raise notice 'standalone display_name SQL tests passed (rolled back)';
end;
$$;

rollback;
