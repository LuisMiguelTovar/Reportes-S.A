-- Hace que CUALQUIER comentario nuevo de un técnico (también los de una orden que sigue
-- "Pendiente") quede como "Nuevo" en la campana. Antes solo avisaban Programada / Incumplida / Cancelada.
create or replace function public.trg_smartflex_marcar()
returns trigger
language plpgsql
as $$
begin
  if lower(coalesce(new.rol, '')) not in ('admin', 'administrador')
     and (
       new.smartflex = 'pendiente'
       or (new.smartflex is null
           and (new.estado in ('Programada', 'Incumplida', 'Cancelada')
                or coalesce(btrim(new.comentario), '') <> ''))
     )
  then
    new.smartflex := 'pendiente';
    new.smartflex_visto := false;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_smartflex_marcar on public.historial_ordenes;
create trigger trg_smartflex_marcar
  before insert on public.historial_ordenes
  for each row execute function public.trg_smartflex_marcar();
