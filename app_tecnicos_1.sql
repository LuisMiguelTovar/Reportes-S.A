-- App técnicos · visitas anteriores del contrato + registro de llamadas
-- Ejecutar en Supabase → SQL Editor

-- 1) Comentarios de otras órdenes del mismo contrato (solo usuarios con perfil)
create or replace function public.historial_contrato(p_contrato text, p_excluir text default null)
returns table (orden_trabajo text, orden_estado text, fecha timestamptz, estado text,
               comentario text, tecnico text, rol text)
language sql stable security definer set search_path = public as $$
  select h.orden_trabajo::text, o.estado::text, h.fecha::timestamptz, h.estado::text,
         h.comentario::text,
         coalesce(p.nombre::text, split_part(h.usuario::text, '@', 1)),
         h.rol::text
  from historial_ordenes h
  join ordenes o on o.orden_trabajo::text = h.orden_trabajo::text
  left join perfiles p on lower(p.email::text) = lower(h.usuario::text)
  where o.contrato::text = p_contrato
    and h.orden_trabajo::text is distinct from p_excluir
    and nullif(trim(h.comentario::text), '') is not null
    and exists (select 1 from perfiles x where x.id_usuario = auth.uid())
  order by h.fecha desc
  limit 30;
$$;
revoke all on function public.historial_contrato(text, text) from public;
grant execute on function public.historial_contrato(text, text) to authenticated;

-- 2) Constancia de llamadas / WhatsApp tocados por el técnico (sin GPS)
create table if not exists public.llamadas_orden (
  id bigserial primary key,
  orden_trabajo text not null,
  telefono text not null,
  canal text not null check (canal in ('llamada','whatsapp')),
  usuario text,
  creado_en timestamptz not null default now()
);
create index if not exists llamadas_orden_ot_idx on public.llamadas_orden (orden_trabajo);
alter table public.llamadas_orden enable row level security;

drop policy if exists llamadas_insert on public.llamadas_orden;
create policy llamadas_insert on public.llamadas_orden for insert to authenticated
  with check (usuario = (auth.jwt() ->> 'email'));

drop policy if exists llamadas_select on public.llamadas_orden;
create policy llamadas_select on public.llamadas_orden for select to authenticated
  using (
    usuario = (auth.jwt() ->> 'email')
    or exists (select 1 from perfiles p where p.id_usuario = auth.uid() and p.rol in ('Admin','Supervisor'))
  );
