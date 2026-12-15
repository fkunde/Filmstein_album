alter table public.projects add column client_selection_enabled boolean not null default false;

create table public.client_selections (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  viewer_hash text not null,
  client_name text not null check (char_length(client_name) between 1 and 80),
  items jsonb not null check (jsonb_typeof(items)='array' and jsonb_array_length(items) between 1 and 1000),
  submitted_at timestamptz not null default now(),
  revision uuid not null default gen_random_uuid(),
  unique(project_id, viewer_hash)
);
alter table public.client_selections enable row level security;
revoke all on table public.client_selections from public, anon, authenticated;
grant select,insert,update,delete on table public.client_selections to service_role;
