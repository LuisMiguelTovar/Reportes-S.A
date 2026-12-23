-- HLGAS · Recuperación, parte 5: agente de WhatsApp (Gases de Occidente, aliado HLGAS).
-- Ejecutar una sola vez en Supabase > SQL Editor (después de recuperacion_4.sql).
-- Es seguro repetirlo: todo usa "if not exists".

-- 1) Configuración global del agente (una sola fila).
create table if not exists public.recuperacion_agente_config (
  id                      int primary key default 1 check (id = 1),
  activo                  boolean not null default false,        -- interruptor general (pausa todo)
  whatsapp_conectado      boolean not null default false,        -- lo marca la conexión con Meta cuando esté lista
  motivos                 text[]  not null default array['inmueble_solo','no_contesto'],
  hora_inicio             time    not null default '08:00',      -- primer envío del día (lunes a sábado)
  hora_fin_semana         time    not null default '18:00',      -- último envío lunes a viernes
  hora_fin_sabado         time    not null default '15:00',      -- último envío sábado; domingos y festivos no se escribe
  max_numeros             int     not null default 3,            -- números distintos por caso
  horas_recordatorio      int     not null default 48,
  max_recordatorios       int     not null default 2,            -- por número
  max_respuestas_ia       int     not null default 6,            -- respuestas de la IA por caso
  tope_diario_plantillas  int     not null default 20,           -- mensajes iniciales por día
  dias_adelante           int     not null default 10,           -- hasta cuántos días hábiles ofrece
  franja_manana           text    not null default 'entre 8:00 a. m. y 12:00 m.',
  franja_tarde            text    not null default 'entre 12:00 m. y 4:00 p. m.',
  actualizado_en          timestamptz not null default now(),
  actualizado_por         text
);
insert into public.recuperacion_agente_config (id) values (1) on conflict (id) do nothing;

-- 2) Estado del agente en cada caso.
alter table public.recuperacion_casos
  add column if not exists ia_estado text not null default 'inactiva'
    check (ia_estado in ('inactiva','pendiente_envio','esperando_respuesta','conversando','cita_lista','pasar_admin','pausada','finalizada'));
alter table public.recuperacion_casos add column if not exists ia_pausada          boolean not null default false;
alter table public.recuperacion_casos add column if not exists ia_intentos         int     not null default 0;   -- mensajes iniciales enviados
alter table public.recuperacion_casos add column if not exists ia_recordatorios    int     not null default 0;
alter table public.recuperacion_casos add column if not exists ia_respuestas       int     not null default 0;   -- respuestas de la IA
alter table public.recuperacion_casos add column if not exists ia_proximo_envio    timestamptz;
alter table public.recuperacion_casos add column if not exists ia_ultimo_envio     timestamptz;
alter table public.recuperacion_casos add column if not exists ia_telefono_activo  text;                         -- número con el que se está coordinando
alter table public.recuperacion_casos add column if not exists ia_motivo_traspaso  text;                         -- por qué te pasó el caso
alter table public.recuperacion_casos add column if not exists ia_urgente          boolean not null default false; -- olor a gas o emergencia

-- 3) Trazabilidad de cada mensaje.
alter table public.recuperacion_mensajes
  add column if not exists origen text
    check (origen in ('admin','agente','usuario','sistema'));
alter table public.recuperacion_mensajes add column if not exists wa_message_id text;   -- id del mensaje en WhatsApp
alter table public.recuperacion_mensajes add column if not exists estado_envio  text;   -- enviado, entregado, leído, fallido

create index if not exists recuperacion_mensajes_wa_idx
  on public.recuperacion_mensajes (wa_message_id) where wa_message_id is not null;

-- 4) Permisos: todos los usuarios del panel leen la configuración, pero solo un Admin la cambia.
alter table public.recuperacion_agente_config enable row level security;
drop policy if exists recuperacion_agente_config_auth   on public.recuperacion_agente_config;
drop policy if exists recuperacion_agente_config_leer   on public.recuperacion_agente_config;
drop policy if exists recuperacion_agente_config_editar on public.recuperacion_agente_config;
create policy recuperacion_agente_config_leer on public.recuperacion_agente_config
  for select to authenticated using (true);
create policy recuperacion_agente_config_editar on public.recuperacion_agente_config
  for update to authenticated
  using      (exists (select 1 from public.perfiles p where p.id_usuario = auth.uid() and p.rol = 'Admin'))
  with check (exists (select 1 from public.perfiles p where p.id_usuario = auth.uid() and p.rol = 'Admin'));
grant select, update on public.recuperacion_agente_config to authenticated;
