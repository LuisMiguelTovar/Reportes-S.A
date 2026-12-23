-- Recuperación: guarda a qué número se escribió, se llamó o respondió cada mensaje.
alter table public.recuperacion_mensajes
  add column if not exists telefono text;
