-- Multi-use invite codes.
-- max_uses = how many registrations a code allows (1 = single use, the old behavior).
-- use_count = how many registrations already consumed it.
-- admin_invite_code_uses keeps one row per registration so the UI can show who joined with a code.

alter table public.admin_invite_codes
  add column if not exists max_uses integer not null default 1,
  add column if not exists use_count integer not null default 0;

alter table public.admin_invite_codes
  drop constraint if exists admin_invite_codes_max_uses_check;
alter table public.admin_invite_codes
  add constraint admin_invite_codes_max_uses_check check (max_uses >= 1);

alter table public.admin_invite_codes
  drop constraint if exists admin_invite_codes_use_count_check;
alter table public.admin_invite_codes
  add constraint admin_invite_codes_use_count_check check (use_count >= 0);

-- Backfill: every already-used code was single use.
update public.admin_invite_codes aic
set use_count = 1
where aic.used_by_admin_user_id is not null
  and aic.use_count = 0;

create table if not exists public.admin_invite_code_uses (
  id uuid primary key default gen_random_uuid(),
  invite_code_id uuid not null references public.admin_invite_codes(id) on delete cascade,
  admin_user_id uuid not null references public.admin_users(id) on delete cascade,
  used_at timestamptz not null default now()
);

create index if not exists admin_invite_code_uses_code_idx
  on public.admin_invite_code_uses (invite_code_id, used_at desc);

insert into public.admin_invite_code_uses (invite_code_id, admin_user_id, used_at)
select aic.id, aic.used_by_admin_user_id, coalesce(aic.used_at, aic.created_at)
from public.admin_invite_codes aic
where aic.used_by_admin_user_id is not null
  and not exists (
    select 1
    from public.admin_invite_code_uses u
    where u.invite_code_id = aic.id
      and u.admin_user_id = aic.used_by_admin_user_id
  );

-- Only the security definer functions below touch this table.
alter table public.admin_invite_code_uses enable row level security;

-- ---------------------------------------------------------------------------
-- Registration: consume one use, deactivate the code when max_uses is reached.
-- ---------------------------------------------------------------------------
create or replace function public.register_admin_user(
  input_username text,
  input_password text,
  input_invite_code text
)
returns table (
  id uuid,
  short_id text,
  username text,
  is_active boolean,
  role text
)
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

  select *
  into invite
  from public.admin_invite_codes c
  where upper(c.code) = v_code
  for update;

  if invite.id is null
     or invite.is_active is not true
     or invite.use_count >= invite.max_uses
     or (invite.expires_at is not null and invite.expires_at <= now()) then
    raise exception 'INVITE_CODE_INVALID';
  end if;

  if exists (
    select 1
    from public.admin_users u
    where lower(u.username) = lower(v_username)
  ) then
    raise exception 'USERNAME_TAKEN';
  end if;

  insert into public.admin_users (username, password, role, is_active)
  values (v_username, md5(input_password), invite.role, true)
  returning * into inserted;

  update public.admin_invite_codes c
  set
    use_count = c.use_count + 1,
    used_by_admin_user_id = inserted.id,
    used_at = now(),
    is_active = case when c.use_count + 1 >= c.max_uses then false else c.is_active end
  where c.id = invite.id;

  insert into public.admin_invite_code_uses (invite_code_id, admin_user_id)
  values (invite.id, inserted.id);

  return query
  select
    inserted.id,
    inserted.short_id,
    inserted.username,
    inserted.is_active,
    inserted.role;
end;
$fn$;

revoke all on function public.register_admin_user(text, text, text) from public;
grant execute on function public.register_admin_user(text, text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Listing: expose max_uses / use_count.
-- ---------------------------------------------------------------------------
drop function if exists public.list_admin_invite_codes_for_super_admin(uuid);

create function public.list_admin_invite_codes_for_super_admin(input_requesting_admin_user_id uuid)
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
  order by aic.created_at desc;
end;
$fn$;

revoke all on function public.list_admin_invite_codes_for_super_admin(uuid) from public;
grant execute on function public.list_admin_invite_codes_for_super_admin(uuid) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Creation: accept a use limit (1 = single use).
-- ---------------------------------------------------------------------------
drop function if exists public.create_admin_invite_code_for_super_admin(uuid, text);

create function public.create_admin_invite_code_for_super_admin(
  input_requesting_admin_user_id uuid,
  input_role text default 'admin',
  input_max_uses integer default 1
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
declare
  v_role text := case when input_role = 'super_admin' then 'super_admin' else 'admin' end;
  v_max_uses integer := greatest(coalesce(input_max_uses, 1), 1);
  v_code text;
  inserted_invite public.admin_invite_codes%rowtype;
begin
  if public.is_super_admin_user(input_requesting_admin_user_id) is not true then
    raise exception 'FORBIDDEN';
  end if;

  loop
    -- 10 hex chars from a v4 UUID: no extension dependency.
    v_code := 'SF-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));

    insert into public.admin_invite_codes (code, role, max_uses, use_count, created_by_admin_user_id, is_active)
    values (v_code, v_role, v_max_uses, 0, input_requesting_admin_user_id, true)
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
    null::text,
    inserted_invite.max_uses,
    inserted_invite.use_count;
end;
$fn$;

revoke all on function public.create_admin_invite_code_for_super_admin(uuid, text, integer) from public;
grant execute on function public.create_admin_invite_code_for_super_admin(uuid, text, integer) to anon, authenticated, service_role;

-- Refresh the PostgREST function cache after the drop/create above.
notify pgrst, 'reload schema';
