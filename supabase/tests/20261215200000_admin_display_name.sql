-- Local SQL regression for display_name (20261215200000). Rolled back; synthetic only.
begin;

do $$
declare
  v_row record;
  v_raised boolean;
  v_before record;
begin
  insert into public.admin_users (id, username, password, short_id, role, is_active)
  values ('cccccccc-0000-4000-8000-000000000001', '__dn_test_user', md5('dn-pw'), 'DNTST001', 'admin', true);

  -- Default is NULL; auth RPC and lookup RPC expose display_name.
  select * into v_row from public.authenticate_admin_user('__dn_test_user', 'dn-pw');
  if v_row.id is null or v_row.display_name is not null then
    raise exception 'authenticate_admin_user did not return null display_name: %', row_to_json(v_row);
  end if;

  -- Update trims and changes ONLY display_name.
  select username, password, short_id, role, is_active
    into v_before from public.admin_users where id = 'cccccccc-0000-4000-8000-000000000001';
  select * into v_row from public.update_own_admin_display_name(
    'cccccccc-0000-4000-8000-000000000001', '  Studio Photographer  ');
  if v_row.display_name <> 'Studio Photographer' then
    raise exception 'display_name not trimmed/updated: %', row_to_json(v_row);
  end if;
  select username, password, short_id, role, is_active, display_name
    into v_row from public.admin_users where id = 'cccccccc-0000-4000-8000-000000000001';
  if v_row.username <> v_before.username or v_row.password <> v_before.password
     or v_row.short_id <> v_before.short_id or v_row.role <> v_before.role
     or v_row.is_active <> v_before.is_active
     or v_row.display_name <> 'Studio Photographer' then
    raise exception 'update changed fields other than display_name: %', row_to_json(v_row);
  end if;

  select * into v_row from public.get_admin_user_by_id('cccccccc-0000-4000-8000-000000000001');
  if v_row.display_name <> 'Studio Photographer' then
    raise exception 'get_admin_user_by_id did not expose display_name: %', row_to_json(v_row);
  end if;

  -- Validation: empty/whitespace and >80 chars fail with INVALID_DISPLAY_NAME.
  v_raised := false;
  begin
    perform * from public.update_own_admin_display_name('cccccccc-0000-4000-8000-000000000001', '   ');
  exception when others then
    if sqlerrm = 'INVALID_DISPLAY_NAME' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected INVALID_DISPLAY_NAME for empty name'; end if;

  v_raised := false;
  begin
    perform * from public.update_own_admin_display_name('cccccccc-0000-4000-8000-000000000001', repeat('x', 81));
  exception when others then
    if sqlerrm = 'INVALID_DISPLAY_NAME' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected INVALID_DISPLAY_NAME for 81 chars'; end if;

  -- 80 chars is accepted.
  select * into v_row from public.update_own_admin_display_name('cccccccc-0000-4000-8000-000000000001', repeat('x', 80));
  if char_length(v_row.display_name) <> 80 then raise exception '80-char name rejected'; end if;

  -- Once a deletion request is present, display_name can no longer be changed
  -- (trigger guard + RPC WHERE clause).
  update public.admin_users
    set deletion_requested_at = now(), is_active = false
    where id = 'cccccccc-0000-4000-8000-000000000001';
  v_raised := false;
  begin
    update public.admin_users
      set display_name = 'Blocked Name'
      where id = 'cccccccc-0000-4000-8000-000000000001';
  exception when others then
    if sqlerrm = 'ACCOUNT_DELETION_REQUESTED' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected ACCOUNT_DELETION_REQUESTED for display_name after request'; end if;

  v_raised := false;
  begin
    perform * from public.update_own_admin_display_name('cccccccc-0000-4000-8000-000000000001', 'Another Name');
  exception when others then
    if sqlerrm = 'ACCOUNT_UNAVAILABLE' then v_raised := true; else raise; end if;
  end;
  if not v_raised then raise exception 'expected ACCOUNT_UNAVAILABLE for deletion-requested account'; end if;

  -- Permissions: anon can execute the RPCs used by the app (server holds anon key).
  if has_function_privilege('anon', 'public.update_own_admin_display_name(uuid, text)', 'execute') is not true then
    raise exception 'anon must be able to execute update_own_admin_display_name';
  end if;
  if has_function_privilege('authenticated', 'public.update_own_admin_display_name(uuid, text)', 'execute') is not false then
    raise exception 'authenticated must not execute update_own_admin_display_name directly';
  end if;

  raise notice 'display_name SQL tests passed (rolled back)';
end;
$$;

rollback;
