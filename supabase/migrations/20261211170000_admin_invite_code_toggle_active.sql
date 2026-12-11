-- Enable / disable (revoke) an invite code.
-- Disabled codes fail registration with INVITE_CODE_INVALID because
-- register_admin_user() already requires is_active = true.
-- Exhausted codes (use_count >= max_uses) cannot be re-enabled.

create or replace function public.set_admin_invite_code_active_for_super_admin(
  input_requesting_admin_user_id uuid,
  input_invite_code_id uuid,
  input_is_active boolean
)
returns table (
  id uuid,
  code text,
  role text,
  is_active boolean,
  expires_at timestamptz,
  created_at timestamptz,
  created_by_admin_user_id uuid,
  used_by_admin_user_id uuid,
  used_at timestamptz,
  used_by_username text,
  max_uses integer,
  use_count integer
)
language plpgsql
security definer
set search_path = public
as $fn$
#variable_conflict use_column
begin
  if public.is_super_admin_user(input_requesting_admin_user_id) is not true then
    raise exception 'FORBIDDEN';
  end if;

  if input_is_active is true and exists (
    select 1
    from public.admin_invite_codes c
    where c.id = input_invite_code_id
      and c.use_count >= c.max_uses
  ) then
    raise exception 'CODE_EXHAUSTED';
  end if;

  update public.admin_invite_codes c
  set is_active = input_is_active
  where c.id = input_invite_code_id;

  return query
  select
    aic.id,
    aic.code,
    aic.role,
    aic.is_active,
    aic.expires_at,
    aic.created_at,
    aic.created_by_admin_user_id,
    aic.used_by_admin_user_id,
    aic.used_at,
    (select au.username
       from public.admin_invite_code_uses u
       join public.admin_users au on au.id = u.admin_user_id
      where u.invite_code_id = aic.id
      order by u.used_at desc
      limit 1) as used_by_username,
    aic.max_uses,
    aic.use_count
  from public.admin_invite_codes aic
  where aic.id = input_invite_code_id;
end;
$fn$;

revoke all on function public.set_admin_invite_code_active_for_super_admin(uuid, uuid, boolean) from public;
grant execute on function public.set_admin_invite_code_active_for_super_admin(uuid, uuid, boolean) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
