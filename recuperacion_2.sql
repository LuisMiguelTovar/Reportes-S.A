-- HLGAS · Recuperación, parte 2: motivo del cierre clasificado y corregible.
-- Ejecutar una sola vez en Supabase > SQL Editor (después de recuperacion.sql).

alter table public.recuperacion_casos
  add column if not exists motivo text
    check (motivo in ('inmueble_solo','no_contesto','reprogramar','dato_errado','terceros','pospone','desiste','revisar'));
alter table public.recuperacion_casos
  add column if not exists motivo_origen text
    check (motivo_origen in ('regla','claude','admin'));
alter table public.recuperacion_casos
  add column if not exists motivo_evidencia text;
