'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { toast } from 'react-hot-toast';
import { useArea } from '@/components/AreaProvider';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { coordenadasDe } from '@/components/MapaLocalidades';

const MapaLocalidades = dynamic(() => import('@/components/MapaLocalidades'), {
  ssr: false,
  loading: () => <div className="absolute inset-0 bg-slate-50 animate-pulse" />,
});

// ───────────────────────── Reglas ajustables ─────────────────────────
// Cambia estos valores para afinar cómo se clasifican las cosas, sin tocar el resto.

/** Días desde la asignación a partir de los cuales una orden se considera vencida (igual que el SLA rojo de la tabla). */
const DIAS_VENCIDA = 3;
/** Carga / capacidad a partir de la cual un técnico se considera "equilibrado" (por debajo = "bajo"). Más de 1 = sobrecarga. */
const UMBRAL_EQUILIBRADO = 0.8;
/** Flujo del día: cerradas/creadas por debajo de este valor = "operación atrasada". */
const UMBRAL_FLUJO_ATRASADA = 0.7;
/** Flujo del día: antes de esta hora no se evalúa atraso (por la mañana siempre habrá más creadas que cerradas). */
const HORA_MIN_EVALUACION_FLUJO = 12;
/** Mapa de calor: valor mínimo absoluto para que una celda cuente como "atención" / "crítico". */
const HEAT_ATENCION_MIN = 3;
const HEAT_CRITICO_MIN = 5;

// ───────────────────────── Tipos ─────────────────────────

type OrdenActiva = {
  orden_trabajo: string;
  estado: string;
  localidad?: string | null;
  barrio?: string | null;
  descripcion_del_trabajo?: string | null;
  id_tecnico_asignado?: string | null;
  contrato?: string | null;
  direccion?: string | null;
  fecha_asignacion_ot?: string | null;
  plan_comercial?: string | null;
};

type OrdenCerrada = { orden_trabajo: string; estado: string; fecha_cierre: string | null };
type OrdenCreada = { orden_trabajo: string; creado_en: string | null };
type Perfil = { id_usuario: string; nombre: string };

type FilaRealtime = OrdenActiva & { fecha_cierre?: string | null; creado_en?: string | null; area?: string | null };

type Tono = 'red' | 'green' | 'amber' | 'blue' | 'slate';

type BarrioItem = { nombre: string; localidad: string; total: number };

type CategoriaKey =
  | 'emergencia'
  | 'reparacion_inmediata'
  | 'reparacion'
  | 'defecto_critico'
  | 'defecto_no_critico'
  | 'cotizacion'
  | 'otros';

// ───────────────────────── Clasificación de trabajos ─────────────────────────

const CATEGORIAS: { key: CategoriaKey; label: string; color: string }[] = [
  { key: 'emergencia', label: 'Emergencia', color: '#DC2626' },
  { key: 'reparacion_inmediata', label: 'Reparación inmediata', color: '#7C3AED' },
  { key: 'reparacion', label: 'Reparación', color: '#2563EB' },
  { key: 'defecto_critico', label: 'Defecto crítico', color: '#D97706' },
  { key: 'defecto_no_critico', label: 'Defecto no crítico', color: '#15803D' },
  { key: 'cotizacion', label: 'Cotización', color: '#8892A6' },
  { key: 'otros', label: 'Otros', color: '#CBD5E1' },
];

const sinTildes = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();

/** Agrupa el texto de `descripcion_del_trabajo` en las categorías del dashboard. Lo que no coincida cae en "Otros". */
const clasificarTrabajo = (desc?: string | null): CategoriaKey => {
  const t = sinTildes(desc ?? '');
  if (t.includes('EMERGENCIA')) return 'emergencia';
  if (t.includes('COTIZ')) return 'cotizacion';
  if (t.includes('INMEDIAT')) return 'reparacion_inmediata';
  if (t.includes('DEFECTO')) {
    if (/NO[\s_-]*CRITIC/.test(t)) return 'defecto_no_critico';
    if (t.includes('CRITIC')) return 'defecto_critico';
  }
  if (t.includes('REPARAC')) return 'reparacion';
  return 'otros';
};

// ───────────────────────── Redes internas: categorización por plan comercial ─────────────────────────

const PLANES_RI: Record<string, string> = {
  '151': 'Cargo por conexión comercial',
  '157': 'Solo CXC de CSV sin cert.',
  '208': 'Cargo por conexión GDO con cert.',
  '209': 'Venta con diseño especial con cert.',
  '210': 'Red completa + obsequio 1 pto con cert.',
  '256': 'Red completa venta remota con cert.',
};

const COLORES_CICLO = ['#2563EB', '#7C3AED', '#D97706', '#15803D', '#DC2626', '#8892A6', '#0891B2', '#C026D3', '#65A30D', '#EA580C'];

const categoriaPlanRI = (plan?: string | null): { clave: string; nombre: string } => {
  const raw = (plan || '').trim();
  if (!raw) return { clave: 'SIN', nombre: 'Sin plan comercial' };
  const m = raw.match(/^\s*(\d+)/);
  const codigo = m ? m[1] : null;
  if (codigo && PLANES_RI[codigo]) return { clave: codigo, nombre: `${codigo} · ${PLANES_RI[codigo]}` };
  // Plan nuevo: mostrar con su propio texto sin repetir el código
  const sinCodigo = raw.replace(/^\s*\d+\s*-\s*(\d+\s*-\s*)?/, '').trim() || raw;
  return codigo
    ? { clave: codigo, nombre: `${codigo} · ${sinCodigo}` }
    : { clave: raw.toUpperCase(), nombre: raw };
};

// ───────────────────────── Helpers ─────────────────────────

const pad = (n: number) => String(n).padStart(2, '0');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const nombreBonito = (n: string) => n.toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase());
const pct = (n: number) => `${Math.round(n)}%`;

const normalizarLocalidad = (raw?: string | null) =>
  (raw ?? '').replace(/^\s*\d+\s*-\s*/, '').trim().toUpperCase() || 'SIN LOCALIDAD';

/** Fila para las órdenes cuya localidad no coincide con ninguna de la lista fija. */
const OTRAS_LOCALIDADES = 'OTRAS / SIN CLASIFICAR';

const normalizarBarrio = (raw?: string | null) =>
  (raw ?? '').replace(/^\s*\d+\s*-\s*/, '').trim().toUpperCase() || 'SIN BARRIO';

const calcularDias = (fecha: string | null | undefined, ahora: Date) => {
  if (!fecha) return 0;
  const dias = Math.floor((ahora.getTime() - new Date(fecha).getTime()) / 86400000);
  return dias > 0 ? dias : 0;
};

const textoFechaHoy = (d: Date) => {
  const partes = new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).formatToParts(d);
  const get = (t: string) => partes.find((p) => p.type === t)?.value ?? '';
  return `${cap(get('weekday'))} ${get('day')} de ${get('month')} de ${get('year')}`;
};

const horaMinuto = (d: Date) =>
  new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);

const horaColombia = (iso: string): number =>
  parseInt(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', hour: '2-digit', hourCycle: 'h23' }).format(
      new Date(iso)
    ),
    10
  );

/** Franjas de 2 horas desde las 06:00 (0 = 06–08 … 6 = 18–20). Lo anterior a las 6 cae en la primera y lo posterior a las 20 en la última. */
const bucketHora = (h: number) => Math.min(Math.max(Math.floor((h - 6) / 2), 0), 6);

// ───────────────────────── Iconos ─────────────────────────

const ICONS = {
  clipboard:
    'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4',
  clock: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
  check: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
  userX:
    'M13 7a4 4 0 11-8 0 4 4 0 018 0zM9 14a6 6 0 00-6 6v1h12v-1a6 6 0 00-6-6zM21 10l-4 4m0-4l4 4',
  pencil: 'M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z',
  trend: 'M13 7h8m0 0v8m0-8l-8 8-4-4-6 6',
  info: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
};

function Svg({ d, className = 'w-4 h-4' }: { d: string; className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" d={d} />
    </svg>
  );
}

// ───────────────────────── Subcomponentes ─────────────────────────

const TONOS_PILL: Record<Tono, string> = {
  red: 'bg-rose-50 text-rose-600',
  green: 'bg-emerald-50 text-emerald-700',
  amber: 'bg-amber-50 text-amber-700',
  blue: 'bg-blue-50 text-blue-700',
  slate: 'bg-slate-100 text-slate-600',
};

function Pill({ tono, children }: { tono: Tono; children: React.ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${TONOS_PILL[tono]}`}
    >
      {children}
    </span>
  );
}

function LocalidadTag({ nombre }: { nombre: string }) {
  return (
    <span
      title={nombre}
      className="shrink-0 max-w-[130px] truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-slate-500"
    >
      {nombre}
    </span>
  );
}

function Insight({ tono, children }: { tono: 'blue' | 'red' | 'green'; children: React.ReactNode }) {
  const estilos = {
    blue: 'bg-blue-50 text-blue-700',
    red: 'bg-rose-50 text-rose-600',
    green: 'bg-emerald-50 text-emerald-700',
  };
  return <div className={`rounded-xl px-4 py-3 text-sm ${estilos[tono]}`}>{children}</div>;
}

function Panel({
  titulo,
  subtitulo,
  badge,
  children,
}: {
  titulo: string;
  subtitulo?: React.ReactNode;
  badge?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-slate-900">{titulo}</h2>
          {subtitulo && <div className="text-sm text-slate-500 mt-0.5">{subtitulo}</div>}
        </div>
        {badge}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}

function KpiCard({
  label,
  valor,
  nota,
  notaTono,
  icon,
  iconBg,
  iconColor,
}: {
  label: string;
  valor: React.ReactNode;
  nota: React.ReactNode;
  notaTono: 'blue' | 'red' | 'green' | 'amber' | 'slate';
  icon: string;
  iconBg: string;
  iconColor: string;
}) {
  const colores = {
    blue: 'text-blue-600',
    red: 'text-rose-600',
    green: 'text-emerald-700',
    amber: 'text-amber-600',
    slate: 'text-slate-500',
  };
  return (
    <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5">
      <div className="flex items-start justify-between">
        <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{label}</p>
        <span className={`w-9 h-9 rounded-xl flex items-center justify-center ${iconBg} ${iconColor}`}>
          <Svg d={icon} className="w-[18px] h-[18px]" />
        </span>
      </div>
      <div className="mt-4 flex items-end justify-between gap-3">
        <span className="text-4xl font-bold text-slate-900 tracking-tight leading-none">{valor}</span>
        <span className={`text-xs font-medium text-right ${colores[notaTono]}`}>{nota}</span>
      </div>
    </div>
  );
}

// ───────────────────────── Componente principal ─────────────────────────

export default function DashboardClient({
  ordenesActivas,
  cerradasHoy: cerradasIniciales,
  creadasHoy: creadasIniciales,
  perfiles,
  capacidadInicial,
  localidadesConocidas,
  hayError,
  areaDatos,
}: {
  ordenesActivas: OrdenActiva[];
  cerradasHoy: OrdenCerrada[];
  creadasHoy: OrdenCreada[] | null; // null = la columna creado_en aún no existe
  perfiles: Perfil[];
  capacidadInicial: number;
  localidadesConocidas: string[]; // todas las localidades que han aparecido en el sistema (aunque hoy no tengan órdenes)
  hayError: boolean;
  areaDatos: 'SA' | 'RI'; // área con la que el servidor armó estos datos
}) {
  const { area: areaContexto } = useArea();
  // La agrupación (tipo de trabajo, antigüedad, tiempo real) se decide por el área de los DATOS
  // que llegaron, para que SA y RI nunca se mezclen (p. ej. justo al cambiar de área).
  const area = areaDatos;
  const router = useRouter();
  const sincronizando = useRef(false);

  // Si el área elegida en pantalla no coincide con la de los datos (cookie vieja),
  // se alinea la cookie y se recarga UNA sola vez (sin bucles).
  useEffect(() => {
    if (areaContexto === areaDatos) {
      sincronizando.current = false;
      return;
    }
    if (sincronizando.current) return;
    sincronizando.current = true;
    document.cookie = `hlgas_area=${areaContexto}; path=/; max-age=31536000; samesite=lax`;
    router.refresh();
  }, [areaContexto, areaDatos, router]);
  const [activas, setActivas] = useState<OrdenActiva[]>(ordenesActivas);
  const [cerradasHoy, setCerradasHoy] = useState<OrdenCerrada[]>(cerradasIniciales);
  const [creadasHoy, setCreadasHoy] = useState<OrdenCreada[] | null>(creadasIniciales);

  const [capacidad, setCapacidad] = useState(capacidadInicial);
  const [editandoCapacidad, setEditandoCapacidad] = useState(false);
  const [capacidadInput, setCapacidadInput] = useState(String(capacidadInicial));
  const [guardandoCapacidad, setGuardandoCapacidad] = useState(false);
  const [verTodosTecnicos, setVerTodosTecnicos] = useState(false);
  const [verTodosBarrios, setVerTodosBarrios] = useState(false);

  const [lastUploadDate, setLastUploadDate] = useState<string | null>(null);
  const [ahora, setAhora] = useState(() => new Date());
  const [horaActualizacion, setHoraActualizacion] = useState(() => new Date());
  const [realtimeActivo, setRealtimeActivo] = useState(false);

  const activasRef = useRef(activas);
  const perfilesRef = useRef(perfiles);
  useEffect(() => {
    activasRef.current = activas;
  }, [activas]);
  useEffect(() => {
    perfilesRef.current = perfiles;
  }, [perfiles]);

  // Reloj: refresca antigüedad y franjas horarias cada minuto
  useEffect(() => {
    const id = setInterval(() => setAhora(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Fecha de la última carga de archivo (Excel/HTML)
  useEffect(() => {
    const fetchLastUploadDate = async () => {
      const { data, error } = await supabase
        .from('app_metadata')
        .select('valor')
        .eq('clave', 'ultima_carga_excel')
        .single();
      if (!error && data?.valor) {
        setLastUploadDate(
          new Date(data.valor).toLocaleString('es-CO', {
            timeZone: 'America/Bogota',
            dateStyle: 'short',
            timeStyle: 'short',
          })
        );
      }
    };
    fetchLastUploadDate();
  }, []);

  // ── Tiempo real ──
  useEffect(() => {
    const channel = supabase
      .channel('realtime_ordenes')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'ordenes' }, (payload) => {
        const nueva = payload.new as FilaRealtime;
        if (nueva.area && nueva.area !== area) return;
        const esCerrada = nueva.estado === 'Efectiva' || nueva.estado === 'Cancelada';
        const estabaActiva = activasRef.current.some((o) => o.orden_trabajo === nueva.orden_trabajo);

        if (esCerrada && estabaActiva) {
          // Pasó de activa a cerrada
          setActivas((prev) => prev.filter((o) => o.orden_trabajo !== nueva.orden_trabajo));
          setCerradasHoy((prev) =>
            prev.some((o) => o.orden_trabajo === nueva.orden_trabajo)
              ? prev
              : [
                  ...prev,
                  {
                    orden_trabajo: nueva.orden_trabajo,
                    estado: nueva.estado,
                    fecha_cierre: nueva.fecha_cierre ?? new Date().toISOString(),
                  },
                ]
          );
          const perfil = perfilesRef.current.find((p) => p.id_usuario === nueva.id_tecnico_asignado);
          const nombreTecnico = perfil ? nombreBonito(perfil.nombre) : 'Un técnico';
          const estadoTexto = nueva.estado === 'Cancelada' ? 'Incumplida' : nueva.estado;
          toast.success(`${nombreTecnico} cerró la orden ${nueva.contrato || nueva.orden_trabajo} como ${estadoTexto}.`);
        } else if (!esCerrada && !estabaActiva) {
          // Orden reabierta: vuelve a activas y sale de las cerradas de hoy
          setActivas((prev) => [nueva, ...prev]);
          setCerradasHoy((prev) => prev.filter((o) => o.orden_trabajo !== nueva.orden_trabajo));
        } else if (!esCerrada) {
          // Cambio dentro de activas (técnico, estado, localidad…)
          setActivas((prev) => prev.map((o) => (o.orden_trabajo === nueva.orden_trabajo ? { ...o, ...nueva } : o)));
        }
        setHoraActualizacion(new Date());
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'ordenes' }, (payload) => {
        const nueva = payload.new as FilaRealtime;
        if (nueva.area && nueva.area !== area) return;
        const esCerrada = nueva.estado === 'Efectiva' || nueva.estado === 'Cancelada';
        if (!esCerrada) {
          setActivas((prev) => (prev.some((o) => o.orden_trabajo === nueva.orden_trabajo) ? prev : [nueva, ...prev]));
        }
        setCreadasHoy((prev) =>
          prev === null
            ? prev
            : [...prev, { orden_trabajo: nueva.orden_trabajo, creado_en: nueva.creado_en ?? new Date().toISOString() }]
        );
        setHoraActualizacion(new Date());
      })
      .subscribe((status) => setRealtimeActivo(status === 'SUBSCRIBED'));

    return () => {
      supabase.removeChannel(channel);
    };
  }, [area]);

  // ───────────────── Datos derivados ─────────────────

  const localidadesFijas = useMemo(
    () => new Set(localidadesConocidas.map((l) => normalizarLocalidad(l)).filter((l) => l !== 'SIN LOCALIDAD')),
    [localidadesConocidas]
  );

  const activasN = useMemo(
    () =>
      activas.map((o) => ({
        ...o,
        dias: calcularDias(o.fecha_asignacion_ot, ahora),
        categoria: clasificarTrabajo(o.descripcion_del_trabajo),
        localidadN: (() => {
          const l = normalizarLocalidad(o.localidad);
          return localidadesFijas.size > 0 && !localidadesFijas.has(l) ? OTRAS_LOCALIDADES : l;
        })(),
        barrioN: normalizarBarrio(o.barrio),
      })),
    [activas, ahora, localidadesFijas]
  );

  const total = activasN.length;
  const asignadas = activasN.filter((o) => o.id_tecnico_asignado).length;
  const sinTecnico = total - asignadas;
  const sinTecnicoEmergencias = activasN.filter((o) => !o.id_tecnico_asignado && o.categoria === 'emergencia').length;
  const vencidas = activasN.filter((o) => o.dias >= DIAS_VENCIDA).length;
  const pctVencidas = total > 0 ? (vencidas / total) * 100 : 0;

  const cerradas = cerradasHoy.length;
  const efectivas = cerradasHoy.filter((o) => o.estado === 'Efectiva').length;
  const incumplidas = cerradas - efectivas;

  const ciudades = new Set(
    activasN.map((o) => o.localidadN).filter((l) => l !== 'SIN LOCALIDAD' && l !== OTRAS_LOCALIDADES)
  ).size;
  const tecnicosActivos = new Set(activasN.map((o) => o.id_tecnico_asignado).filter(Boolean)).size;

  // Carga por técnico (Pendiente + Programada asignadas)
  const cargaTecnicos = useMemo(
    () =>
      perfiles
        .map((p) => {
          const propias = activas.filter((o) => o.id_tecnico_asignado === p.id_usuario);
          const programadas = propias.filter((o) => o.estado === 'Programada').length;
          const totalPropias = propias.length;
          const ratio = capacidad > 0 ? totalPropias / capacidad : 0;
          const estado: 'sobrecarga' | 'equilibrado' | 'bajo' =
            ratio > 1 ? 'sobrecarga' : ratio >= UMBRAL_EQUILIBRADO ? 'equilibrado' : 'bajo';
          return {
            id: p.id_usuario,
            nombre: nombreBonito(p.nombre),
            total: totalPropias,
            pendientes: totalPropias - programadas,
            programadas,
            ratio,
            estado,
          };
        })
        .sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre)),
    [perfiles, activas, capacidad]
  );
  const sobreCapacidad = cargaTecnicos.filter((t) => t.estado === 'sobrecarga').length;
  // Por defecto solo se muestran los técnicos con órdenes; el resto va tras "Ver más técnicos".
  // (El perfil placeholder "Programado" no es una persona, así que no se lista sin órdenes.)
  const tecnicosConCarga = cargaTecnicos.filter((t) => t.total > 0);
  const tecnicosSinCarga = cargaTecnicos.filter(
    (t) => t.total === 0 && t.nombre.trim().toLowerCase() !== 'programado'
  );

  const ESTILO_ESTADO = {
    sobrecarga: { barra: '#DC2626', tono: 'red' as Tono, texto: 'Sobrecarga' },
    equilibrado: { barra: '#15803D', tono: 'green' as Tono, texto: 'Equilibrado' },
    bajo: { barra: '#D97706', tono: 'amber' as Tono, texto: 'Bajo' },
  };

  // Por localidad
  const porLocalidad = useMemo(() => {
    const m = new Map<string, number>();
    // Primero todas las localidades conocidas (con 0), para que se vean aunque no tengan órdenes
    localidadesConocidas.forEach((l) => {
      const nombre = normalizarLocalidad(l);
      if (nombre !== 'SIN LOCALIDAD') m.set(nombre, 0);
    });
    activasN.forEach((o) => m.set(o.localidadN, (m.get(o.localidadN) ?? 0) + 1));
    return Array.from(m, ([nombre, totalLoc]) => ({ nombre, total: totalLoc })).sort(
      (a, b) =>
        Number(a.nombre === OTRAS_LOCALIDADES) - Number(b.nombre === OTRAS_LOCALIDADES) ||
        b.total - a.total ||
        a.nombre.localeCompare(b.nombre)
    );
  }, [activasN, localidadesConocidas]);
  const localidadesConOrdenes = porLocalidad.filter((l) => l.total > 0);
  const zonasConOrdenes = localidadesConOrdenes.filter((l) => l.nombre !== OTRAS_LOCALIDADES);
  const maxLocalidad = Math.max(porLocalidad[0]?.total ?? 0, 1);

  // Por tipo de trabajo
  // — SA: agrupa por descripcion_del_trabajo (lógica original)
  // — RI: agrupa por plan_comercial
  const porCategoria = useMemo(() => {
    const m: Record<CategoriaKey, number> = {
      emergencia: 0,
      reparacion_inmediata: 0,
      reparacion: 0,
      defecto_critico: 0,
      defecto_no_critico: 0,
      cotizacion: 0,
      otros: 0,
    };
    if (area !== 'RI') {
      activasN.forEach((o) => { m[o.categoria] += 1; });
    }
    return m;
  }, [activasN, area]);

  // RI: distribución por plan comercial (mapa clave → cantidad)
  const porPlanRI = useMemo(() => {
    if (area !== 'RI') return [] as { clave: string; nombre: string; total: number; color: string }[];
    const m = new Map<string, { nombre: string; total: number }>();
    activas.forEach((o) => {
      const { clave, nombre } = categoriaPlanRI((o as OrdenActiva).plan_comercial);
      const actual = m.get(clave);
      if (actual) actual.total += 1;
      else m.set(clave, { nombre, total: 1 });
    });
    return Array.from(m.entries())
      .map(([clave, { nombre, total }], idx) => ({ clave, nombre, total, color: COLORES_CICLO[idx % COLORES_CICLO.length] }))
      .sort((a, b) => b.total - a.total);
  }, [activas, area]);

  const prioritarias = porCategoria.emergencia + porCategoria.defecto_critico;
  const pctPrioritarias = total > 0 ? (prioritarias / total) * 100 : 0;
  const categoriasVisibles = useMemo(() => CATEGORIAS.filter((c) => porCategoria[c.key] > 0), [porCategoria]);
  const maxCategoria = Math.max(...(area === 'RI' ? porPlanRI.map((p) => p.total) : categoriasVisibles.map((c) => porCategoria[c.key])), 1);

  // Por barrio (top 5 + otros)
  const BARRIO_COLORES = ['#2563EB', '#3B82F6', '#60A5FA', '#93C5FD', '#BFDBFE', '#E2E8F0'];
  const barrios = useMemo(() => {
    // Se agrupa por barrio + localidad: si un mismo nombre existe en dos localidades, son filas distintas.
    const m = new Map<string, BarrioItem>();
    activasN.forEach((o) => {
      const key = `${o.barrioN}||${o.localidadN}`;
      const actual = m.get(key);
      if (actual) actual.total += 1;
      else m.set(key, { nombre: o.barrioN, localidad: o.localidadN, total: 1 });
    });
    const ordenar = (a: BarrioItem, b: BarrioItem) => b.total - a.total || a.nombre.localeCompare(b.nombre);
    const todos = Array.from(m.values());
    const identificados = todos.filter((b) => b.nombre !== 'SIN BARRIO').sort(ordenar);
    const sinBarrio = todos.filter((b) => b.nombre === 'SIN BARRIO');
    const top = identificados.slice(0, 5);
    const resto = [...identificados.slice(5), ...sinBarrio].sort(ordenar);
    const otros = resto.reduce((acc, b) => acc + b.total, 0);
    return { top, resto, otros };
  }, [activasN]);

  // ───────────────── Acciones ─────────────────

  const guardarCapacidad = async () => {
    const n = Math.round(Number(capacidadInput));
    if (!Number.isFinite(n) || n < 1 || n > 200) {
      toast.error('Ingresa un número entre 1 y 200.');
      return;
    }
    setGuardandoCapacidad(true);
    const { error } = await supabase
      .from('app_metadata')
      .upsert({ clave: 'capacidad_tecnico', valor: String(n), updated_at: new Date().toISOString() }, { onConflict: 'clave' });
    setGuardandoCapacidad(false);
    if (error) {
      console.error('Error al guardar capacidad:', error);
      toast.error('No se pudo guardar la capacidad.');
      return;
    }
    setCapacidad(n);
    setEditandoCapacidad(false);
    toast.success(`Capacidad por técnico: ${n} órdenes.`);
  };

  const filaTecnico = (t: (typeof cargaTecnicos)[number]) => {
    const estilo = ESTILO_ESTADO[t.estado];
    return (
      <div key={t.id} className="grid grid-cols-[170px_1fr_64px] gap-x-5 items-center">
        <div className="min-w-0 leading-tight">
          <p className="text-sm font-medium text-slate-800 truncate" title={t.nombre}>
            {t.nombre}
          </p>
          <p className="text-xs text-slate-400 truncate mt-0.5">
            {t.pendientes} pend. · {t.programadas} prog.
          </p>
        </div>
        <div className="h-[3px] rounded-full bg-slate-100 overflow-hidden" title={estilo.texto}>
          <div
            className="h-full rounded-full transition-all duration-500"
            style={{ width: `${Math.min(t.ratio, 1) * 100}%`, background: estilo.barra }}
          />
        </div>
        <span className="text-sm text-right tabular-nums text-slate-900 font-semibold">
          {t.total}
          <span className="font-normal text-slate-400"> / {capacidad}</span>
        </span>
      </div>
    );
  };

  // ───────────────── Mapa de localidades ─────────────────
  const puntosMapa = porLocalidad
    .filter((l) => l.nombre !== OTRAS_LOCALIDADES && l.total > 0)
    .map((l) => ({ nombre: l.nombre, total: l.total, porcentaje: total > 0 ? (l.total / total) * 100 : 0 }));
  const datosBarrios = (() => {
    const m = new Map<string, { nombre: string; localidad: string; total: number; direcciones: string[] }>();
    activasN.forEach((o) => {
      if (o.barrioN === 'SIN BARRIO' || o.localidadN === OTRAS_LOCALIDADES) return;
      const k = `${o.barrioN}|${o.localidadN}`;
      const x = m.get(k) ?? { nombre: o.barrioN, localidad: o.localidadN, total: 0, direcciones: [] };
      x.total += 1;
      if (o.direccion) x.direcciones.push(o.direccion);
      m.set(k, x);
    });
    return Array.from(m.values());
  })();
  const localidadesSinMapa = puntosMapa.filter((p) => !coordenadasDe(p.nombre));
  const rankingLocalidades = porLocalidad.filter((l) => l.total > 0);

  const kpis: { label: string; valor: number; nota: string; acento?: string }[] = [
    { label: 'Activas', valor: total, nota: `${asignadas} asignadas` },
    {
      label: `Pendientes ${DIAS_VENCIDA}+ días`,
      valor: vencidas,
      nota: `${pct(pctVencidas)} del total`,
      acento: vencidas > 0 ? '#DC2626' : undefined,
    },
    { label: 'Cerradas hoy', valor: cerradas, nota: `${efectivas} efectivas · ${incumplidas} incumplidas` },
    {
      label: 'Sin técnico',
      valor: sinTecnico,
      nota:
        sinTecnico === 0
          ? 'Todas asignadas'
          : sinTecnicoEmergencias > 0
            ? `${sinTecnicoEmergencias} ${sinTecnicoEmergencias === 1 ? 'emergencia' : 'emergencias'}`
            : 'Sin emergencias',
      acento: sinTecnicoEmergencias > 0 ? '#D97706' : undefined,
    },
  ];

  const tituloSeccion = 'text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400';

  // ───────────────── Render ─────────────────

  return (
    <div className="space-y-8 max-w-[1500px] mx-auto">
      {/* Encabezado */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold text-slate-900 tracking-tight leading-none">Resumen operativo</h1>
          <p className="text-sm text-slate-400 mt-2">
            {textoFechaHoy(ahora)} · {ciudades} {ciudades === 1 ? 'localidad' : 'localidades'} · {tecnicosActivos}{' '}
            {tecnicosActivos === 1 ? 'técnico activo' : 'técnicos activos'}
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs text-slate-400">
          <span>
            Actualizado {horaMinuto(horaActualizacion)}
            {lastUploadDate ? ` · Carga: ${lastUploadDate}` : ''}
          </span>
          <span className="inline-flex items-center gap-2 text-slate-500">
            <span className="relative flex w-2 h-2">
              {realtimeActivo && <span className="absolute inset-0 rounded-full bg-emerald-400 opacity-60 animate-ping" />}
              <span className={`relative w-2 h-2 rounded-full ${realtimeActivo ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            </span>
            {realtimeActivo ? 'En vivo' : 'Reconectando…'}
          </span>
        </div>
      </header>

      {hayError ? (
        <div className="bg-red-50 text-red-700 p-3.5 rounded-xl border border-red-200 text-sm">
          No se pudieron cargar algunos datos del Dashboard.
        </div>
      ) : null}

      {/* Cifras clave */}
      <section className="grid grid-cols-2 xl:grid-cols-4 bg-white rounded-3xl border border-slate-200/70 divide-x divide-slate-100">
        {kpis.map((k) => (
          <div key={k.label} className="px-7 py-6">
            <p className={tituloSeccion}>{k.label}</p>
            <p
              className="mt-3 text-[44px] font-semibold tracking-tight leading-none tabular-nums"
              style={{ color: k.acento ?? '#0F172A' }}
            >
              {k.valor}
            </p>
            <p className="mt-2.5 text-xs text-slate-400">{k.nota}</p>
          </div>
        ))}
      </section>

      {/* Mapa de concentración por localidad */}
      <section className="bg-white rounded-3xl border border-slate-200/70 overflow-hidden">
        <div className="grid grid-cols-1 xl:grid-cols-[1fr_340px]">
          <div className="relative min-h-[520px]">
            {puntosMapa.length === 0 ? (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-400 bg-slate-50">
                No hay órdenes activas para mostrar en el mapa.
              </div>
            ) : (
              <MapaLocalidades puntos={puntosMapa} barrios={datosBarrios} alto={520} />
            )}
            <div className="absolute left-5 top-4 z-[500] pointer-events-none">
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500 bg-white/85 backdrop-blur px-3 py-1.5 rounded-full border border-slate-200/70">
                Concentración de trabajo · acerca el mapa para ver barrios
              </p>
            </div>
          </div>

          <aside className="p-7 border-t xl:border-t-0 xl:border-l border-slate-100 flex flex-col">
            <p className={tituloSeccion}>Ranking</p>
            <p className="text-sm text-slate-500 mt-1">{total} órdenes activas</p>
            <ol className="mt-6 space-y-5 flex-1 overflow-y-auto pr-1" style={{ maxHeight: 400 }}>
              {rankingLocalidades.length === 0 ? (
                <li className="text-sm text-slate-400">Sin órdenes activas.</li>
              ) : (
                rankingLocalidades.map((l, i) => (
                  <li key={l.nombre}>
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="flex items-baseline gap-2.5 min-w-0">
                        <span className="text-xs text-slate-300 tabular-nums w-4">{i + 1}</span>
                        <span className="text-sm font-medium text-slate-800 truncate" title={nombreBonito(l.nombre)}>
                          {nombreBonito(l.nombre)}
                        </span>
                      </span>
                      <span className="text-sm tabular-nums text-slate-900 font-semibold">
                        {l.total}
                        <span className="ml-2 text-xs font-normal text-slate-400">
                          {pct(total > 0 ? (l.total / total) * 100 : 0)}
                        </span>
                      </span>
                    </div>
                    <div className="mt-2 ml-[26px] h-[3px] rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-blue-600 transition-all duration-500"
                        style={{ width: `${(l.total / maxLocalidad) * 100}%`, opacity: i === 0 ? 1 : 0.55 }}
                      />
                    </div>
                  </li>
                ))
              )}
            </ol>
            {localidadesSinMapa.length > 0 && (
              <p className="mt-5 text-xs text-slate-400">
                Sin ubicación en el mapa: {localidadesSinMapa.map((l) => nombreBonito(l.nombre)).join(', ')}.
              </p>
            )}
          </aside>
        </div>
      </section>

      {/* Carga por técnico + Tipo de trabajo + Barrios */}
      <div className="grid grid-cols-1 xl:grid-cols-[1.4fr_1fr] gap-8 items-start">
        <section className="bg-white rounded-3xl border border-slate-200/70 p-7">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className={tituloSeccion}>Carga por técnico</p>
              <div className="text-sm text-slate-500 mt-1">
                {editandoCapacidad ? (
                  <span className="inline-flex items-center gap-2">
                    Capacidad:
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={capacidadInput}
                      onChange={(e) => setCapacidadInput(e.target.value)}
                      className="w-16 h-7 px-2 border border-slate-300 rounded-md text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <button
                      onClick={guardarCapacidad}
                      disabled={guardandoCapacidad}
                      className="px-2.5 h-7 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50"
                    >
                      {guardandoCapacidad ? 'Guardando…' : 'Guardar'}
                    </button>
                    <button
                      onClick={() => {
                        setEditandoCapacidad(false);
                        setCapacidadInput(String(capacidad));
                      }}
                      className="px-2 h-7 text-xs text-slate-500 hover:text-slate-700"
                    >
                      Cancelar
                    </button>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    Capacidad de <strong className="text-slate-700">{capacidad}</strong> órdenes por técnico
                    <button
                      onClick={() => setEditandoCapacidad(true)}
                      title="Cambiar capacidad"
                      className="text-slate-300 hover:text-blue-600"
                    >
                      <Svg d={ICONS.pencil} className="w-3.5 h-3.5" />
                    </button>
                  </span>
                )}
              </div>
            </div>
            <span className={`text-xs ${sobreCapacidad > 0 ? 'text-rose-600 font-medium' : 'text-slate-400'}`}>
              {sobreCapacidad > 0
                ? `${sobreCapacidad} ${sobreCapacidad === 1 ? 'técnico sobre capacidad' : 'técnicos sobre capacidad'}`
                : 'Sin sobrecarga'}
            </span>
          </div>

          <div className="mt-7">
            {cargaTecnicos.length === 0 ? (
              <p className="text-sm text-slate-400">No hay técnicos registrados.</p>
            ) : (
              <>
                {tecnicosConCarga.length === 0 ? (
                  <p className="text-sm text-slate-400">Ningún técnico tiene órdenes asignadas en este momento.</p>
                ) : (
                  <div className="space-y-4">{tecnicosConCarga.map((t) => filaTecnico(t))}</div>
                )}
                {verTodosTecnicos && tecnicosSinCarga.length > 0 && (
                  <div className="mt-4 pt-4 border-t border-slate-100 max-h-[280px] overflow-y-auto pr-1 space-y-4">
                    {tecnicosSinCarga.map((t) => filaTecnico(t))}
                  </div>
                )}
                {tecnicosSinCarga.length > 0 && (
                  <button
                    onClick={() => setVerTodosTecnicos((v) => !v)}
                    className="mt-5 text-sm font-medium text-slate-500 hover:text-blue-600 transition-colors"
                  >
                    {verTodosTecnicos ? 'Ver menos' : `Ver ${tecnicosSinCarga.length} técnicos sin órdenes`}
                  </button>
                )}
              </>
            )}
          </div>
        </section>

        <div className="space-y-8">
          <section className="bg-white rounded-3xl border border-slate-200/70 p-7">
            <p className={tituloSeccion}>{area === 'RI' ? 'Plan comercial' : 'Tipo de trabajo'}</p>
            <div className="mt-6 space-y-4">
              {area === 'RI' ? (
                porPlanRI.length === 0 ? (
                  <p className="text-sm text-slate-400">No hay órdenes activas.</p>
                ) : (
                  porPlanRI.map((p) => (
                    <div key={p.clave}>
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="inline-flex items-center gap-2 min-w-0 text-slate-700">
                          <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: p.color }} />
                          <span className="truncate" title={p.nombre}>{p.nombre}</span>
                        </span>
                        <span className="tabular-nums font-semibold text-slate-900">{p.total}</span>
                      </div>
                      <div className="mt-1.5 h-[3px] rounded-full bg-slate-100 overflow-hidden">
                        <div className="h-full rounded-full" style={{ width: `${(p.total / maxCategoria) * 100}%`, background: p.color }} />
                      </div>
                    </div>
                  ))
                )
              ) : categoriasVisibles.length === 0 ? (
                <p className="text-sm text-slate-400">No hay órdenes activas.</p>
              ) : (
                categoriasVisibles.map((c) => {
                  const n = porCategoria[c.key];
                  return (
                    <div key={c.key}>
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="inline-flex items-center gap-2 text-slate-700">
                          <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: c.color }} />
                          {c.label}
                        </span>
                        <span className="tabular-nums font-semibold text-slate-900">
                          {n}
                          <span className="ml-2 text-xs font-normal text-slate-400">{pct(total > 0 ? (n / total) * 100 : 0)}</span>
                        </span>
                      </div>
                      <div className="mt-1.5 h-[3px] rounded-full bg-slate-100 overflow-hidden">
                        <div className="h-full rounded-full transition-all duration-500" style={{ width: `${(n / maxCategoria) * 100}%`, background: c.color }} />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            {area !== 'RI' && pctPrioritarias > 0 && (
              <p className="mt-5 text-xs text-rose-600">{pct(pctPrioritarias)} requiere atención prioritaria</p>
            )}
          </section>

          <section className="bg-white rounded-3xl border border-slate-200/70 p-7">
            <p className={tituloSeccion}>Barrios con más trabajo</p>
            {barrios.top.length === 0 ? (
              <p className="mt-6 text-sm text-slate-400">No hay barrios identificados.</p>
            ) : (
              <>
                <ul className="mt-6 space-y-3.5 text-sm">
                  {barrios.top.map((b) => (
                    <li key={`${b.nombre}||${b.localidad}`} className="flex items-center justify-between gap-3 min-w-0">
                      <span className="flex items-center gap-2 min-w-0">
                        <span className="truncate text-slate-700" title={b.nombre}>{nombreBonito(b.nombre)}</span>
                        <LocalidadTag nombre={b.localidad} />
                      </span>
                      <span className="tabular-nums font-semibold text-slate-900">{b.total}</span>
                    </li>
                  ))}
                  {barrios.otros > 0 && (
                    <li className="flex items-center justify-between gap-3 text-slate-400">
                      <span>Otros ({barrios.resto.length})</span>
                      <span className="tabular-nums">{barrios.otros}</span>
                    </li>
                  )}
                </ul>
                {verTodosBarrios && barrios.resto.length > 0 && (
                  <ul className="mt-4 pt-4 border-t border-slate-100 max-h-[300px] overflow-y-auto pr-1 space-y-3 text-sm">
                    {barrios.resto.map((b) => (
                      <li key={`${b.nombre}||${b.localidad}`} className="flex items-center justify-between gap-3 min-w-0">
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="truncate text-slate-700" title={b.nombre}>
                            {b.nombre === 'SIN BARRIO' ? 'Sin barrio registrado' : nombreBonito(b.nombre)}
                          </span>
                          <LocalidadTag nombre={b.localidad} />
                        </span>
                        <span className="tabular-nums font-semibold text-slate-900">{b.total}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {barrios.resto.length > 0 && (
                  <button
                    onClick={() => setVerTodosBarrios((v) => !v)}
                    className="mt-5 text-sm font-medium text-slate-500 hover:text-blue-600 transition-colors"
                  >
                    {verTodosBarrios ? 'Ver menos' : `Ver ${barrios.resto.length} barrios más`}
                  </button>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
