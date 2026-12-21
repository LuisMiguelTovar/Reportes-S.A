-- HLGAS · Chat interno entre administradores
-- Ejecutar una sola vez en Supabase > SQL Editor.
-- Solo los perfiles con rol 'Admin' pueden ver y escribir. Técnicos y supervisores no tienen acceso.

create or replace function public.chat_es_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.perfiles
    where id_usuario = auth.uid() and rol = 'Admin'
  );
$$;

create table if not exists public.chat_canales (
  id        uuid primary key default gen_random_uuid(),
  tipo      text not null check (tipo in ('general','directo')),
  clave     text not null unique,   -- 'general'  o  'idMenor:idMayor'
  creado_en timestamptz not null default now()
);

create table if not exists public.chat_mensajes (
  id              uuid primary key default gen_random_uuid(),
  canal_id        uuid not null references public.chat_canales(id) on delete cascade,
  autor_id        uuid not null,
  autor_nombre    text,
  texto           text,
  adjunto_ruta    text,
  adjunto_nombre  text,
  adjunto_tipo    text,
  creado_en       timestamptz not null default now()
);
create index if not exists chat_mensajes_canal_idx on public.chat_mensajes (canal_id, creado_en);

create table if not exists public.chat_lecturas (
  canal_id     uuid not null references public.chat_canales(id) on delete cascade,
  usuario_id   uuid not null,
  leido_hasta  timestamptz not null default now(),
  primary key (canal_id, usuario_id)
);

create or replace function public.chat_puede_ver(p_canal uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.chat_es_admin() and exists (
    select 1 from public.chat_canales c
    where c.id = p_canal
      and (c.tipo = 'general' or position(auth.uid()::text in c.clave) > 0)
  );
$$;

alter table public.chat_canales  enable row level security;
alter table public.chat_mensajes enable row level security;
alter table public.chat_lecturas enable row level security;

drop policy if exists chat_canales_sel on public.chat_canales;
create policy chat_canales_sel on public.chat_canales for select to authenticated
  using (public.chat_es_admin() and (tipo = 'general' or position(auth.uid()::text in clave) > 0));
drop policy if exists chat_canales_ins on public.chat_canales;
create policy chat_canales_ins on public.chat_canales for insert to authenticated
  with check (public.chat_es_admin() and (tipo = 'general' or position(auth.uid()::text in clave) > 0));

drop policy if exists chat_mensajes_sel on public.chat_mensajes;
create policy chat_mensajes_sel on public.chat_mensajes for select to authenticated
  using (public.chat_puede_ver(canal_id));
drop policy if exists chat_mensajes_ins on public.chat_mensajes;
create policy chat_mensajes_ins on public.chat_mensajes for insert to authenticated
  with check (autor_id = auth.uid() and public.chat_puede_ver(canal_id));

drop policy if exists chat_lecturas_all on public.chat_lecturas;
create policy chat_lecturas_all on public.chat_lecturas for all to authenticated
  using (usuario_id = auth.uid() and public.chat_es_admin())
  with check (usuario_id = auth.uid() and public.chat_puede_ver(canal_id));

grant select, insert on public.chat_canales  to authenticated;
grant select, insert on public.chat_mensajes to authenticated;
grant select, insert, update on public.chat_lecturas to authenticated;
grant execute on function public.chat_es_admin()      to authenticated;
grant execute on function public.chat_puede_ver(uuid) to authenticated;

-- Canal general
insert into public.chat_canales (tipo, clave) values ('general', 'general')
on conflict (clave) do nothing;

-- Tiempo real
do $$
begin
  alter publication supabase_realtime add table public.chat_mensajes;
exception when duplicate_object then null;
end $$;

-- Archivos adjuntos (bucket privado)
insert into storage.buckets (id, name, public)
values ('chat-adjuntos', 'chat-adjuntos', false)
on conflict (id) do nothing;

drop policy if exists chat_adjuntos_ins on storage.objects;
create policy chat_adjuntos_ins on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-adjuntos' and public.chat_es_admin());
drop policy if exists chat_adjuntos_sel on storage.objects;
create policy chat_adjuntos_sel on storage.objects for select to authenticated
  using (bucket_id = 'chat-adjuntos' and public.chat_es_admin());
