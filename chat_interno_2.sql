-- HLGAS · Chat interno, parte 2: responder, editar, borrar y reacciones.
-- Ejecutar una sola vez en Supabase > SQL Editor (después de chat_interno.sql).

alter table public.chat_mensajes add column if not exists responde_a   uuid references public.chat_mensajes(id) on delete set null;
alter table public.chat_mensajes add column if not exists editado_en   timestamptz;
alter table public.chat_mensajes add column if not exists eliminado_en timestamptz;

drop policy if exists chat_mensajes_upd on public.chat_mensajes;
create policy chat_mensajes_upd on public.chat_mensajes for update to authenticated
  using (autor_id = auth.uid() and public.chat_es_admin())
  with check (autor_id = auth.uid());
grant update on public.chat_mensajes to authenticated;

create table if not exists public.chat_reacciones (
  mensaje_id uuid not null references public.chat_mensajes(id) on delete cascade,
  usuario_id uuid not null,
  emoji      text not null,
  creado_en  timestamptz not null default now(),
  primary key (mensaje_id, usuario_id, emoji)
);
alter table public.chat_reacciones enable row level security;

drop policy if exists chat_reacciones_sel on public.chat_reacciones;
create policy chat_reacciones_sel on public.chat_reacciones for select to authenticated
  using (exists (select 1 from public.chat_mensajes m where m.id = mensaje_id and public.chat_puede_ver(m.canal_id)));
drop policy if exists chat_reacciones_ins on public.chat_reacciones;
create policy chat_reacciones_ins on public.chat_reacciones for insert to authenticated
  with check (usuario_id = auth.uid()
              and exists (select 1 from public.chat_mensajes m where m.id = mensaje_id and public.chat_puede_ver(m.canal_id)));
drop policy if exists chat_reacciones_del on public.chat_reacciones;
create policy chat_reacciones_del on public.chat_reacciones for delete to authenticated
  using (usuario_id = auth.uid());

grant select, insert, delete on public.chat_reacciones to authenticated;

do $$
begin
  alter publication supabase_realtime add table public.chat_reacciones;
exception when duplicate_object then null;
end $$;
