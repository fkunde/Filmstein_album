-- Fix: creating invite codes failed for super admins in production with
--   "function gen_random_bytes(integer) does not exist" (SQLSTATE 42883).
--
-- create_admin_invite_code_for_super_admin() is declared with
-- "set search_path = public" but called bare gen_random_bytes(), while Supabase
-- installs pgcrypto in the "extensions" schema, so the call resolved to nothing.
-- (register_admin_user() -> generate_admin_user_short_id() already used
--  extensions.gen_random_bytes(), which is why registration worked.)
--
-- This version does not depend on pgcrypto at all: gen_random_uuid() is a
-- built-in pg_catalog function on PostgreSQL 13+, so it resolves regardless of
-- search_path.
create or replace function public.create_admin_invite_code_for_super_admin(
  input_requesting_admin_user_id uuid,
  input_role text default 'admin'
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
  used_by_username text
)
language plpgsql
security definer
set search_path = public
as $fn$
#variable_conflict use_column
declare
  v_role text := case when input_role = 'super_admin' then 'super_admin' else 'admin' end;
  v_code text;
  inserted_invite public.admin_invite_codes%rowtype;
begin
  if public.is_super_admin_user(input_requesting_admin_user_id) is not true then
    raise exception 'FORBIDDEN';
  end if;

  loop
    -- 10 hex chars from a v4 UUID: no extension dependency.
    v_code := 'SF-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));

    insert into public.admin_invite_codes (code, role, created_by_admin_user_id, is_active)
    values (v_code, v_role, input_requesting_admin_user_id, true)
    on conflict do nothing
    returning * into inserted_invite;

    exit when inserted_invite.id is not null;
    inserted_invite := null;
  end loop;

  return query
  select
    inserted_invite.id,
    inserted_invite.code,
    inserted_invite.role,
    inserted_invite.is_active,
    inserted_invite.expires_at,
    inserted_invite.created_at,
    inserted_invite.created_by_admin_user_id,
    inserted_invite.used_by_admin_user_id,
    inserted_invite.used_at,
    null::text;
end;
$fn$;
