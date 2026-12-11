-- Fix "column reference \"id\" is ambiguous" in register_admin_user.
-- RETURNS TABLE declares an OUT column named id; it collides with
-- admin_invite_codes.id inside the body's UPDATE. #variable_conflict makes
-- ambiguous names resolve to the column, and the UPDATE target is aliased.
create or replace function public.register_admin_user(
  input_username text,
  input_password text,
  input_invite_code text
)
returns table (id uuid, short_id text, username text, is_active boolean, role text)
language plpgsql
security definer
set search_path = public
as $fn$
#variable_conflict use_column
declare
  v_username text := btrim(input_username);
  v_code text := upper(btrim(input_invite_code));
  invite public.admin_invite_codes%rowtype;
  inserted public.admin_users%rowtype;
begin
  if v_username = '' or coalesce(input_password, '') = '' or v_code = '' then
    raise exception 'FIELDS_REQUIRED';
  end if;

  select * into invite
  from public.admin_invite_codes c
  where upper(c.code) = v_code
  for update;

  if invite.id is null
     or invite.is_active is not true
     or invite.used_by_admin_user_id is not null
     or (invite.expires_at is not null and invite.expires_at <= now()) then
    raise exception 'INVITE_CODE_INVALID';
  end if;

  if exists (select 1 from public.admin_users u where lower(u.username) = lower(v_username)) then
    raise exception 'USERNAME_TAKEN';
  end if;

  insert into public.admin_users (username, password, role, is_active)
  values (v_username, md5(input_password), invite.role, true)
  returning * into inserted;

  update public.admin_invite_codes c
  set used_by_admin_user_id = inserted.id, used_at = now(), is_active = false
  where c.id = invite.id;

  return query
  select inserted.id, inserted.short_id, inserted.username, inserted.is_active, inserted.role;
end;
$fn$;
