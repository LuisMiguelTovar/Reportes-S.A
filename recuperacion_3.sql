-- Recuperación: teléfonos adicionales que el administrador encuentra durante la gestión.
-- Formato: [{"numero":"3001234567","etiqueta":"hija"}]
alter table public.recuperacion_casos
  add column if not exists telefonos_extra jsonb not null default '[]'::jsonb;
