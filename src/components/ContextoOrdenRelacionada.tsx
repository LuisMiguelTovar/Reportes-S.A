'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';

type Info = { estado: string; cierre: string | null; tecnico: string; comentario: string; tipo: string };

const cache = new Map<string, Info | null>();

const haceDias = (iso: string | null) => {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (isNaN(t)) return '';
  const dia = (x: number) => new Date(x).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
  const n = Math.round((new Date(dia(Date.now())).getTime() - new Date(dia(t)).getTime()) / 86400000);
  return n <= 0 ? 'hoy' : n === 1 ? 'hace 1 día' : `hace ${n} días`;
};

/** Cuándo y quién cerró la orden anterior del contrato, y qué dijo el técnico. Ayuda a decidir si de verdad es lo mismo. */
export default function ContextoOrdenRelacionada({ relacionada }: { relacionada: string }) {
  const [info, setInfo] = useState<Info | null | undefined>(cache.has(relacionada) ? cache.get(relacionada) : undefined);

  useEffect(() => {
    if (!relacionada || cache.has(relacionada)) return;
    let vivo = true;
    (async () => {
      try {
        const [{ data: o }, { data: h }] = await Promise.all([
          supabase.from('ordenes').select('estado, fecha_cierre, id_tecnico_asignado, descripcion_del_trabajo').eq('orden_trabajo', relacionada).maybeSingle(),
          supabase.from('historial_ordenes').select('comentario, usuario, fecha').eq('orden_trabajo', relacionada).in('estado', ['Efectiva', 'Cancelada', 'Incumplida']).order('fecha', { ascending: false }).limit(1),
        ]);
        if (!o) { cache.set(relacionada, null); if (vivo) setInfo(null); return; }
        const cierre = (h?.[0] as { usuario?: string } | undefined)?.usuario ?? '';
        let tecnico = '';
        if (cierre) {
          const { data: p } = await supabase.from('perfiles').select('nombre').eq('email', cierre).maybeSingle();
          tecnico = (p as { nombre?: string } | null)?.nombre ?? '';
        }
        if (!tecnico && o.id_tecnico_asignado) {
          const { data: p } = await supabase.from('perfiles').select('nombre').eq('id_usuario', o.id_tecnico_asignado).maybeSingle();
          tecnico = (p as { nombre?: string } | null)?.nombre ?? '';
        }
        const res: Info = {
          estado: String(o.estado || ''),
          cierre: o.fecha_cierre ? String(o.fecha_cierre) : null,
          tecnico,
          comentario: String((h?.[0] as { comentario?: string | null } | undefined)?.comentario ?? '').trim(),
          tipo: String(o.descripcion_del_trabajo || ''),
        };
        cache.set(relacionada, res);
        if (vivo) setInfo(res);
      } catch {
        if (vivo) setInfo(null);
      }
    })();
    return () => { vivo = false; };
  }, [relacionada]);

  if (!info) return null;
  const cerrada = info.estado === 'Efectiva' || info.estado === 'Cancelada';
  const com = info.comentario.length > 200 ? `${info.comentario.slice(0, 200).trim()}…` : info.comentario;
  return (
    <span style={{ display: 'block', marginTop: 4, fontSize: 12.5, lineHeight: 1.5, opacity: 0.9 }}>
      Orden anterior #{relacionada}: {cerrada ? `${info.estado === 'Efectiva' ? 'cerrada efectiva' : 'cancelada'} ${haceDias(info.cierre) || ''}` : `sigue ${info.estado.toLowerCase() || 'abierta'}`}
      {info.tecnico ? ` · técnico ${info.tecnico}` : ''}
      {cerrada ? (com ? ` · dijo: «${com}»` : ' · no dejó comentario al cerrar') : ''}.
    </span>
  );
}
