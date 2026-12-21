-- HLGAS · Recuperación de órdenes (Fase 1)
-- Ejecutar una sola vez en Supabase > SQL Editor.

create table if not exists public.recuperacion_casos (
  orden_trabajo   text primary key,
  estado          text not null default 'nuevo'
                  check (estado in ('nuevo','contactando','respondio','propuesta','confirmada','sin_respuesta','descartada')),
  responsable     text,
  intentos        int  not null default 0,
  preferencia     text,
  cita_fecha      date,
  cita_franja     text,
  creado_en       timestamptz not null default now(),
  actualizado_en  timestamptz not null default now()
);

create table if not exists public.recuperacion_mensajes (
  id            uuid primary key default gen_random_uuid(),
  orden_trabajo text not null,
  tipo          text not null check (tipo in ('saliente','entrante','nota')),
  texto         text not null,
  autor         text,
  creado_en     timestamptz not null default now()
);

create index if not exists recuperacion_mensajes_orden_idx
  on public.recuperacion_mensajes (orden_trabajo, creado_en);

alter table public.recuperacion_casos    enable row level security;
alter table public.recuperacion_mensajes enable row level security;

drop policy if exists recuperacion_casos_auth on public.recuperacion_casos;
create policy recuperacion_casos_auth on public.recuperacion_casos
  for all to authenticated using (true) with check (true);

drop policy if exists recuperacion_mensajes_auth on public.recuperacion_mensajes;
create policy recuperacion_mensajes_auth on public.recuperacion_mensajes
  for all to authenticated using (true) with check (true);

grant select, insert, update, delete on public.recuperacion_casos    to authenticated;
grant select, insert, update, delete on public.recuperacion_mensajes to authenticated;
