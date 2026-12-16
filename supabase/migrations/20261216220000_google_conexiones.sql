-- Permiso permanente de Google Calendar de cada vendedor. Solo lo lee la función
-- google-calendar (service_role): sin políticas, nadie más puede verlo.
create table if not exists public.google_conexiones (
  user_id       uuid primary key references public.profiles(id) on delete cascade,
  refresh_token text not null,
  connected_at  timestamptz not null default now()
);
alter table public.google_conexiones enable row level security;
revoke all on public.google_conexiones from anon, authenticated;
