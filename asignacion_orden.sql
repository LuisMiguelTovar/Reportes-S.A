-- Quién asignó la orden al técnico y cuándo (ejecutar ANTES de usar la nueva versión del panel)
alter table public.ordenes add column if not exists asignado_por text;
alter table public.ordenes add column if not exists asignado_en timestamptz;
