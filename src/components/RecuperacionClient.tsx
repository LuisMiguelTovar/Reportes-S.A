'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { useArea } from '@/components/AreaProvider';

// ── Tipos ────────────────────────────────────────────────────────────────
type EstadoCaso = 'nuevo' | 'contactando' | 'respondio' | 'propuesta' | 'confirmada' | 'sin_respuesta' | 'descartada';
type TipoMensaje = 'saliente' | 'entrante' | 'nota';

type OrdenRec = {
  orden_trabajo: string;
  contrato?: string | null;
  direccion?: string | null;
  barrio?: string | null;
  localidad?: string | null;
  telefono?: string | null;
  nombre_usuario?: string | null;
  estado: string;
  id_tecnico_asignado?: string | null;
  observacion_solicitud?: string | null;
};

type CasoDB = {
  orden_trabajo: string;
  estado: EstadoCaso;
  responsable: string | null;
  intentos: number;
  preferencia: string | null;
  cita_fecha: string | null;
  cita_franja: string | null;
  actualizado_en: string;
};

type Contacto = { nombre: string; autorizado: string; telefonos: string[] };

type Fila = {
  orden: OrdenRec;
  contacto: Contacto;
  motivo: 'Inmueble solo' | 'No contestó';
  cerradaEn: string;
  caso: CasoDB | null;
  estado: EstadoCaso;
};

type Mensaje = { id: string; tipo: TipoMensaje; texto: string; autor: string | null; creado_en: string };
type Tecnico = { id_usuario: string; nombre: string };

// ── Constantes ───────────────────────────────────────────────────────────
const CAPACIDAD = 12;
const PATRONES_NO_CONTESTO = ['no contest', 'no responde', 'no atiende', 'no atendi', 'nadie atend', 'no contestan'];
const FRANJAS = ['Mañana (8 a. m. – 12 m.)', 'Tarde (12 m. – 5 p. m.)', 'Todo el día'];

const ETIQUETA: Record<EstadoCaso, string> = {
  nuevo: 'Por contactar',
  contactando: 'Contactando',
  respondio: 'Respondió',
  propuesta: 'Cita propuesta',
  confirmada: 'Confirmada',
  sin_respuesta: 'Sin respuesta',
  descartada: 'Descartada',
};
const COLOR: Record<EstadoCaso, { bg: string; fg: string }> = {
  nuevo: { bg: '#F1F5F9', fg: '#475569' },
  contactando: { bg: '#E0ECFF', fg: '#1D4ED8' },
  respondio: { bg: '#FEF3C7', fg: '#92400E' },
  propuesta: { bg: '#EDE9FE', fg: '#5B21B6' },
  confirmada: { bg: '#DCFCE7', fg: '#166534' },
  sin_respuesta: { bg: '#F1F5F9', fg: '#64748B' },
  descartada: { bg: '#F1F5F9', fg: '#64748B' },
};
const FINALES: EstadoCaso[] = ['confirmada', 'sin_respuesta', 'descartada'];
const PRIORIDAD: Record<EstadoCaso, number> = { respondio: 0, propuesta: 1, nuevo: 2, contactando: 3, confirmada: 4, sin_respuesta: 5, descartada: 6 };

type Filtro = 'activos' | 'accion' | 'propuesta' | 'contactando' | 'nuevo' | 'finalizados';

// ── Utilidades ───────────────────────────────────────────────────────────
const tablaNoExiste = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || /recuperacion_/i.test(e.message ?? ''));

const fechaCorta = (iso: string) =>
  new Date(iso).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: 'short' }).replace('.', '');

const haceDias = (iso: string) => {
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  return d <= 0 ? 'hoy' : `hace ${d} d`;
};

const horaCorta = (iso: string) =>
  new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' }).replace('.', '');

const titulo = (s?: string | null) =>
  String(s ?? '').toLowerCase().replace(/(^|[\s(\-/])([a-záéíóúñü])/g, (_m, a: string, b: string) => a + b.toUpperCase()).trim();

const digitosTel = (t?: string | null) => {
  const d = String(t ?? '').replace(/\D/g, '');
  if (d.length === 10) return `57${d}`;
  if (d.length === 12 && d.startsWith('57')) return d;
  return d.length >= 10 ? d : '';
};

// El nombre y los celulares vienen dentro de la observación de la solicitud
// (p. ej. «FORMULARIO RP NOMBRE ANA PÉREZ CELULAR 3001234567 PERSONA AUTORIZADA ...»).
const contactoDe = (orden: OrdenRec): Contacto => {
  const t = String(orden.observacion_solicitud ?? '').replace(/\s+/g, ' ');
  const nombre = (t.match(/NOMBRE\s+(.+?)\s+(?:CELULAR|CEL\b|TEL[EÉ]FONO|TEL\b|CONTACTO)/i)?.[1] ?? t.match(/SOLICITANTE:?\s+(.+?)\s+(?:CELULAR|CEL\b|TEL|C\.?C\b|CONTACTO)/i)?.[1] ?? '').replace(/^SOLICITANTE:?\s*/i, '').trim();
  const autorizado = t.match(/ATENDER\s+(?:LA\s+)?VISITA\s+NOMBRE\s+(.+?)\s+(?:CELULAR|CEL\b|TEL)/i)?.[1]?.trim() ?? '';
  const lista = [String(orden.telefono ?? ''), ...(t.match(/\b3\d{9}\b/g) ?? [])]
    .map((x) => x.replace(/\D/g, ''))
    .filter((x) => x.length >= 10);
  return { nombre: nombre.length <= 60 ? nombre : '', autorizado: autorizado.length <= 60 ? autorizado : '', telefonos: Array.from(new Set(lista)).slice(0, 3) };
};

const sinCodigo = (s?: string | null) => String(s ?? '').replace(/^\s*\d+\s*-\s*/, '');

const hoyBogota = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());

const formatoFechaLarga = (yyyyMMdd: string) => {
  const [y, m, d] = yyyyMMdd.split('-').map(Number);
  if (!y || !m || !d) return yyyyMMdd;
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('es-CO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
};

// ── Componente ───────────────────────────────────────────────────────────
export default function RecuperacionClient() {
  const { user } = useAuth();
  const { area } = useArea();

  const [filas, setFilas] = useState<Fila[]>([]);
  const [cargando, setCargando] = useState(true);
  const [sinTablas, setSinTablas] = useState(false);
  const [filtro, setFiltro] = useState<Filtro>('activos');
  const [seleccion, setSeleccion] = useState<string | null>(null);
  const [verAntiguas, setVerAntiguas] = useState(false);

  const [tecnicos, setTecnicos] = useState<Tecnico[]>([]);
  const [cargaTec, setCargaTec] = useState<Record<string, number>>({});

  const [mensajes, setMensajes] = useState<Mensaje[]>([]);
  const [tipoMsg, setTipoMsg] = useState<TipoMensaje>('saliente');
  const [textoMsg, setTextoMsg] = useState('');
  const [preferencia, setPreferencia] = useState('');
  const [panelCita, setPanelCita] = useState(false);
  const [citaFecha, setCitaFecha] = useState('');
  const [citaFranja, setCitaFranja] = useState(FRANJAS[0]);
  const [citaTecnico, setCitaTecnico] = useState('');
  const [guardando, setGuardando] = useState(false);

  const nombreTec = useCallback((id?: string | null) => tecnicos.find((t) => t.id_usuario === id)?.nombre ?? '', [tecnicos]);

  // ── Carga de la lista ──────────────────────────────────────────────────
  const cargar = useCallback(async () => {
    setCargando(true);
    const desde = new Date(Date.now() - 90 * 86400000).toISOString();
    const filtroTexto = PATRONES_NO_CONTESTO.map((p) => `comentario.ilike.%${p}%`).join(',');

    const [hist, obs] = await Promise.all([
      supabase
        .from('historial_ordenes')
        .select('orden_trabajo, estado, comentario, causal_codigo, fecha')
        .in('estado', ['Cancelada', 'Incumplida'])
        .or(`causal_codigo.eq.9565,${filtroTexto}`)
        .gte('fecha', desde)
        .order('fecha', { ascending: false })
        .limit(1500),
      supabase
        .from('ordenes')
        .select('orden_trabajo, fecha_cierre')
        .eq('estado', 'Cancelada')
        .eq('area', area)
        .or(PATRONES_NO_CONTESTO.map((p) => `observacion_solicitud.ilike.%${p}%`).join(','))
        .limit(500),
    ]);

    type Hit = { motivo: 'Inmueble solo' | 'No contestó'; fecha: string };
    const hits = new Map<string, Hit>();
    for (const h of (hist.data ?? []) as { orden_trabajo: string; causal_codigo: string | null; fecha: string }[]) {
      if (hits.has(h.orden_trabajo)) continue; // el más reciente primero
      hits.set(h.orden_trabajo, { motivo: String(h.causal_codigo ?? '') === '9565' ? 'Inmueble solo' : 'No contestó', fecha: h.fecha });
    }
    for (const o of (obs.data ?? []) as { orden_trabajo: string; fecha_cierre: string | null }[]) {
      if (!hits.has(o.orden_trabajo)) hits.set(o.orden_trabajo, { motivo: 'No contestó', fecha: o.fecha_cierre ?? new Date().toISOString() });
    }

    const ids = Array.from(hits.keys());
    const ordenes: OrdenRec[] = [];
    for (let i = 0; i < ids.length; i += 150) {
      const { data } = await supabase
        .from('ordenes')
        .select('orden_trabajo, contrato, direccion, barrio, localidad, telefono, nombre_usuario, estado, id_tecnico_asignado, observacion_solicitud')
        .in('orden_trabajo', ids.slice(i, i + 150))
        .eq('area', area);
      if (data) ordenes.push(...(data as OrdenRec[]));
    }

    const casos = new Map<string, CasoDB>();
    let faltan = false;
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error } = await supabase.from('recuperacion_casos').select('*').in('orden_trabajo', ids.slice(i, i + 150));
      if (error) { if (tablaNoExiste(error)) faltan = true; break; }
      (data as CasoDB[] | null)?.forEach((c) => casos.set(c.orden_trabajo, c));
    }
    setSinTablas(faltan);

    const resultado: Fila[] = [];
    for (const o of ordenes) {
      const hit = hits.get(o.orden_trabajo);
      if (!hit) continue;
      const caso = casos.get(o.orden_trabajo) ?? null;
      // Solo órdenes aún sin ejecutar: cerradas como incumplidas, o que ya tienen un caso en curso.
      if (o.estado === 'Efectiva') continue;
      if (o.estado !== 'Cancelada' && !caso) continue;
      resultado.push({ contacto: contactoDe(o), orden: o, motivo: hit.motivo, cerradaEn: hit.fecha, caso, estado: caso?.estado ?? 'nuevo' });
    }
    resultado.sort((a, b) => PRIORIDAD[a.estado] - PRIORIDAD[b.estado] || a.cerradaEn.localeCompare(b.cerradaEn));
    setFilas(resultado);
    setCargando(false);
  }, [area]);

  useEffect(() => { cargar(); }, [cargar]);

  useEffect(() => {
    (async () => {
      let q = supabase.from('perfiles').select('id_usuario, nombre').in('rol', ['Técnico', 'Supervisor']);
      if (area !== 'RI') q = q.contains('areas', [area]);
      const { data } = await q.order('nombre', { ascending: true });
      if (data) setTecnicos(data as Tecnico[]);
    })();
  }, [area]);

  // ── Detalle ────────────────────────────────────────────────────────────
  const filaSel = useMemo(() => filas.find((f) => f.orden.orden_trabajo === seleccion) ?? null, [filas, seleccion]);

  const cargarMensajes = useCallback(async (ot: string) => {
    const { data, error } = await supabase
      .from('recuperacion_mensajes').select('id, tipo, texto, autor, creado_en').eq('orden_trabajo', ot).order('creado_en', { ascending: true });
    if (!error && data) setMensajes(data as Mensaje[]); else setMensajes([]);
  }, []);

  useEffect(() => {
    setMensajes([]); setTextoMsg(''); setPanelCita(false);
    if (!filaSel) return;
    setPreferencia(filaSel.caso?.preferencia ?? '');
    setCitaFecha(filaSel.caso?.cita_fecha ?? '');
    setCitaFranja(filaSel.caso?.cita_franja ?? FRANJAS[0]);
    setCitaTecnico('');
    cargarMensajes(filaSel.orden.orden_trabajo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seleccion]);

  const abrirPanelCita = async () => {
    setPanelCita((v) => !v);
    if (panelCita || tecnicos.length === 0) return;
    const { data } = await supabase
      .from('ordenes').select('id_tecnico_asignado')
      .in('id_tecnico_asignado', tecnicos.map((t) => t.id_usuario))
      .not('estado', 'in', '("Efectiva","Cancelada")');
    const c: Record<string, number> = {};
    (data as { id_tecnico_asignado: string }[] | null)?.forEach((r) => { c[r.id_tecnico_asignado] = (c[r.id_tecnico_asignado] ?? 0) + 1; });
    setCargaTec(c);
  };

  // ── Escritura ──────────────────────────────────────────────────────────
  const guardarCaso = async (ot: string, cambios: Partial<CasoDB>, base?: CasoDB | null) => {
    const fila = {
      orden_trabajo: ot,
      estado: base?.estado ?? 'nuevo',
      responsable: base?.responsable ?? null,
      intentos: base?.intentos ?? 0,
      preferencia: base?.preferencia ?? null,
      cita_fecha: base?.cita_fecha ?? null,
      cita_franja: base?.cita_franja ?? null,
      ...cambios,
      actualizado_en: new Date().toISOString(),
    };
    const { error } = await supabase.from('recuperacion_casos').upsert(fila, { onConflict: 'orden_trabajo' });
    if (error) {
      if (tablaNoExiste(error)) setSinTablas(true);
      toast.error(tablaNoExiste(error) ? 'Falta ejecutar recuperacion.sql en Supabase.' : 'No se pudo guardar el caso.');
      return false;
    }
    return true;
  };

  const registrarMensaje = async (ot: string, tipo: TipoMensaje, texto: string) => {
    const { error } = await supabase.from('recuperacion_mensajes').insert({ orden_trabajo: ot, tipo, texto, autor: user?.email ?? null });
    return !error;
  };

  const handleRegistrar = async () => {
    if (!filaSel) return;
    const texto = textoMsg.trim();
    if (!texto) { toast.error('Escribe el mensaje o la nota.'); return; }
    setGuardando(true);
    const ot = filaSel.orden.orden_trabajo;
    const caso = filaSel.caso;
    const cambios: Partial<CasoDB> = { responsable: caso?.responsable ?? user?.email ?? null };
    if (tipoMsg === 'saliente') {
      cambios.intentos = (caso?.intentos ?? 0) + 1;
      if (!caso || caso.estado === 'nuevo') cambios.estado = 'contactando';
    } else if (tipoMsg === 'entrante') {
      cambios.estado = 'respondio';
      cambios.responsable = user?.email ?? null;
    }
    const okCaso = await guardarCaso(ot, cambios, caso);
    const okMsg = okCaso && (await registrarMensaje(ot, tipoMsg, texto));
    setGuardando(false);
    if (okCaso && okMsg) { setTextoMsg(''); await cargarMensajes(ot); await cargar(); }
  };

  const cambiarEstado = async (estado: EstadoCaso, nota: string, confirmar?: string) => {
    if (!filaSel) return;
    if (confirmar && !window.confirm(confirmar)) return;
    setGuardando(true);
    const ot = filaSel.orden.orden_trabajo;
    const ok = await guardarCaso(ot, { estado, responsable: user?.email ?? null }, filaSel.caso);
    if (ok) { await registrarMensaje(ot, 'nota', nota); await cargarMensajes(ot); await cargar(); }
    setGuardando(false);
  };

  const guardarPreferencia = async () => {
    if (!filaSel || preferencia.trim() === (filaSel.caso?.preferencia ?? '')) return;
    if (await guardarCaso(filaSel.orden.orden_trabajo, { preferencia: preferencia.trim() || null }, filaSel.caso)) cargar();
  };

  const registrarPropuesta = async () => {
    if (!filaSel) return;
    if (!citaFecha) { toast.error('Elige la fecha de la visita.'); return; }
    setGuardando(true);
    const ot = filaSel.orden.orden_trabajo;
    const ok = await guardarCaso(ot, { estado: 'propuesta', cita_fecha: citaFecha, cita_franja: citaFranja, responsable: user?.email ?? null }, filaSel.caso);
    if (ok) {
      await registrarMensaje(ot, 'nota', `Cita propuesta al usuario: ${formatoFechaLarga(citaFecha)}, ${citaFranja}.`);
      await cargarMensajes(ot); await cargar(); setPanelCita(false);
    }
    setGuardando(false);
  };

  const aprobarYAsignar = async () => {
    if (!filaSel) return;
    if (!citaFecha) { toast.error('Elige la fecha de la visita.'); return; }
    if (!citaTecnico) { toast.error('Elige el técnico que hará la visita.'); return; }
    const carga = cargaTec[citaTecnico] ?? 0;
    const nombre = nombreTec(citaTecnico) || 'el técnico';
    if (!window.confirm(`Se reabrirá la orden ${filaSel.orden.orden_trabajo} y se asignará a ${nombre} (${carga}/${CAPACIDAD} órdenes) para el ${formatoFechaLarga(citaFecha)}, ${citaFranja}. ¿Continuar?`)) return;

    setGuardando(true);
    const ot = filaSel.orden.orden_trabajo;
    const ahora = new Date().toISOString();
    const base = { estado: 'Pendiente', fecha_cierre: null, urls_fotos: null, id_tecnico_asignado: citaTecnico, fecha_programada: citaFecha };
    let { error } = await supabase.from('ordenes').update({ ...base, asignado_por: user?.email ?? null, asignado_en: ahora }).eq('orden_trabajo', ot);
    if (error && (error.code === '42703' || error.code === 'PGRST204' || /asignado_(por|en)/i.test(error.message ?? ''))) {
      ({ error } = await supabase.from('ordenes').update(base).eq('orden_trabajo', ot));
    }
    if (error) { toast.error('No se pudo reabrir la orden.'); setGuardando(false); return; }

    await supabase.from('historial_ordenes').insert({
      orden_trabajo: ot,
      estado: 'Pendiente',
      comentario: `Recuperación: nueva visita confirmada para el ${formatoFechaLarga(citaFecha)}, ${citaFranja}. Técnico: ${nombre}.`,
      usuario: user?.email ?? '',
      rol: 'admin',
    });
    await guardarCaso(ot, { estado: 'confirmada', cita_fecha: citaFecha, cita_franja: citaFranja, responsable: user?.email ?? null }, filaSel.caso);
    await registrarMensaje(ot, 'nota', `Visita aprobada y asignada a ${nombre}: ${formatoFechaLarga(citaFecha)}, ${citaFranja}.`);
    toast.success('Orden reabierta y asignada.');
    setPanelCita(false);
    await cargarMensajes(ot);
    await cargar();
    setGuardando(false);
  };

  // ── Derivados ──────────────────────────────────────────────────────────
  const MAX_DIAS = 60;
  const antiguas = useMemo(() => filas.filter((f) => Date.now() - new Date(f.cerradaEn).getTime() > MAX_DIAS * 86400000 && !f.caso).length, [filas]);
  const base = useMemo(
    () => (verAntiguas ? filas : filas.filter((f) => f.caso || Date.now() - new Date(f.cerradaEn).getTime() <= MAX_DIAS * 86400000)),
    [filas, verAntiguas],
  );

  const conteo = useMemo(() => {
    const c = { activos: 0, accion: 0, propuesta: 0, contactando: 0, nuevo: 0, finalizados: 0, recuperadasMes: 0 };
    const mes = hoyBogota().slice(0, 7);
    for (const f of base) {
      if (FINALES.includes(f.estado)) {
        c.finalizados++;
        if (f.estado === 'confirmada' && (f.caso?.actualizado_en ?? '').slice(0, 7) === mes) c.recuperadasMes++;
        continue;
      }
      c.activos++;
      if (f.estado === 'respondio') c.accion++;
      if (f.estado === 'propuesta') c.propuesta++;
      if (f.estado === 'contactando') c.contactando++;
      if (f.estado === 'nuevo') c.nuevo++;
    }
    return c;
  }, [base]);

  const visibles = useMemo(() => base.filter((f) => {
    switch (filtro) {
      case 'activos': return !FINALES.includes(f.estado);
      case 'accion': return f.estado === 'respondio';
      case 'propuesta': return f.estado === 'propuesta';
      case 'contactando': return f.estado === 'contactando';
      case 'nuevo': return f.estado === 'nuevo';
      case 'finalizados': return FINALES.includes(f.estado);
    }
  }), [base, filtro]);

  const FILTROS: { id: Filtro; label: string; n: number }[] = [
    { id: 'activos', label: 'Activos', n: conteo.activos },
    { id: 'accion', label: 'Requieren acción', n: conteo.accion },
    { id: 'propuesta', label: 'Cita propuesta', n: conteo.propuesta },
    { id: 'contactando', label: 'Contactando', n: conteo.contactando },
    { id: 'nuevo', label: 'Por contactar', n: conteo.nuevo },
    { id: 'finalizados', label: 'Finalizados', n: conteo.finalizados },
  ];

  const kpis = [
    { label: 'Por contactar', valor: conteo.nuevo, color: '#0F2A5C' },
    { label: 'Esperando respuesta', valor: conteo.contactando + conteo.propuesta, color: '#0F2A5C' },
    { label: 'Requieren acción', valor: conteo.accion, color: conteo.accion > 0 ? '#B45309' : '#0F2A5C' },
    { label: 'Recuperadas este mes', valor: conteo.recuperadasMes, color: '#15803D' },
  ];

  const plantillaWa = (f: Fila) =>
    `Hola${f.contacto.nombre ? ` ${titulo(f.contacto.nombre).split(' ')[0]}` : ''}, le escribimos de HLGAS SAS. No pudimos atender su visita de gas porque ${f.motivo === 'Inmueble solo' ? 'no había nadie en el inmueble' : 'no logramos comunicarnos con usted'}. ¿Desea reagendarla? Cuéntenos qué día y en qué franja le queda mejor.`;

  const abrirWhatsApp = (numero: string) => {
    if (!filaSel) return;
    const tel = digitosTel(numero);
    if (!tel) { toast.error('Esta orden no tiene un teléfono válido.'); return; }
    window.open(`https://wa.me/${tel}?text=${encodeURIComponent(plantillaWa(filaSel))}`, '_blank', 'noopener,noreferrer');
  };

  const pill = (e: EstadoCaso) => (
    <span className="inline-flex items-center h-6 px-2.5 rounded-full text-[12px] font-medium whitespace-nowrap" style={{ background: COLOR[e].bg, color: COLOR[e].fg }}>
      {ETIQUETA[e]}
    </span>
  );

  const campoCls = 'w-full h-9 rounded-xl border border-slate-200 bg-white px-3 text-[13px] text-slate-800 outline-none focus:border-[#0F2A5C] focus:ring-2 focus:ring-[#0F2A5C]/10';
  const btnGhost = 'h-9 px-3.5 rounded-xl border border-slate-200 bg-white text-[13px] font-medium text-slate-700 hover:bg-slate-50 active:scale-[0.98] transition disabled:opacity-50';
  const btnPrimary = 'h-9 px-4 rounded-xl bg-[#0F2A5C] hover:bg-[#163a78] text-white text-[13px] font-semibold active:scale-[0.98] transition disabled:opacity-50';

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight text-[#0F2A5C] leading-tight">Recuperación</h1>
          <p className="text-[13px] text-slate-500 mt-0.5">Órdenes cerradas por inmueble solo o sin respuesta del usuario que aún se pueden ejecutar.</p>
        </div>
        <button type="button" onClick={cargar} className={btnGhost} disabled={cargando}>
          {cargando ? 'Actualizando…' : 'Actualizar'}
        </button>
      </div>

      {sinTablas && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-900">
          Falta crear las tablas de seguimiento. Ejecuta <span className="font-semibold">recuperacion.sql</span> en el editor SQL de Supabase; mientras tanto la lista se ve, pero no se puede guardar nada.
        </div>
      )}

      <div className="grid grid-cols-4 gap-3">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
            <p className="text-[12px] text-slate-500">{k.label}</p>
            <p className="mt-1 text-[26px] font-semibold leading-none tabular-nums" style={{ color: k.color }}>{k.valor}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filtrar casos">
        {FILTROS.map((f) => {
          const activo = filtro === f.id;
          return (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={activo}
              onClick={() => setFiltro(f.id)}
              className={`h-8 px-3 rounded-full text-[13px] border transition active:scale-[0.97] ${activo ? 'bg-[#0F2A5C] border-[#0F2A5C] text-white font-medium' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
            >
              {f.label} <span className={`tabular-nums ${activo ? 'text-white/70' : 'text-slate-400'}`}>{f.n}</span>
            </button>
          );
        })}
      </div>

      <div className="grid gap-4 items-start grid-cols-1 xl:grid-cols-[minmax(0,1fr)_460px]">
        {/* Lista */}
        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-auto scroll-fino" style={{ maxHeight: 'calc(var(--alto-pantalla) - 330px)', minHeight: 320 }}>
            <table className="w-full text-[13px] border-collapse">
              <thead className="sticky top-0 bg-white z-10">
                <tr className="text-left text-[12px] text-slate-500 border-b border-slate-200">
                  <th className="font-medium px-4 py-2.5">Usuario</th>
                  <th className="font-medium px-3 py-2.5">Motivo</th>
                  <th className="font-medium px-3 py-2.5">Cerrada</th>
                  <th className="font-medium px-3 py-2.5">Estado</th>
                  <th className="font-medium px-3 py-2.5 text-center">Intentos</th>
                  <th className="font-medium px-3 py-2.5">Responsable</th>
                </tr>
              </thead>
              <tbody>
                {visibles.map((f) => {
                  const sel = f.orden.orden_trabajo === seleccion;
                  const atencion = f.estado === 'respondio';
                  return (
                    <tr
                      key={f.orden.orden_trabajo}
                      tabIndex={0}
                      onClick={() => setSeleccion(f.orden.orden_trabajo)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSeleccion(f.orden.orden_trabajo); } }}
                      className={`cursor-pointer border-b border-slate-100 outline-none transition-colors ${sel ? 'bg-[#EEF3FF]' : atencion ? 'bg-[#FFFBEB] hover:bg-[#FEF3C7]' : 'hover:bg-slate-50'}`}
                      style={{ height: 54, boxShadow: sel ? 'inset 3px 0 0 #0F2A5C' : undefined }}
                    >
                      <td className="px-4 py-1.5 max-w-[230px]">
                        <p className="font-medium text-slate-800 truncate">{titulo(f.contacto.nombre) || titulo(f.orden.direccion) || 'Sin datos'}</p>
                        <p className="text-[12px] text-slate-500 tabular-nums truncate">{f.orden.orden_trabajo} · {titulo(sinCodigo(f.orden.barrio)) || titulo(f.orden.localidad) || '—'}{f.contacto.telefonos.length === 0 ? ' · sin celular' : ''}</p>
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-slate-700">{f.motivo}</td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-slate-500 tabular-nums">{haceDias(f.cerradaEn)}</td>
                      <td className="px-3 py-1.5">{pill(f.estado)}</td>
                      <td className="px-3 py-1.5 text-center tabular-nums text-slate-600">{f.caso?.intentos ?? 0}</td>
                      <td className="px-3 py-1.5 max-w-[130px] truncate text-slate-600">{f.caso?.responsable ? f.caso.responsable.split('@')[0] : <span className="text-slate-400">Sin tomar</span>}</td>
                    </tr>
                  );
                })}
                {!cargando && visibles.length === 0 && (
                  <tr><td colSpan={6} className="px-4 py-16 text-center text-slate-400">No hay casos en esta vista.</td></tr>
                )}
                {cargando && visibles.length === 0 && (
                  <tr><td colSpan={6} className="px-4 py-16 text-center text-slate-400">Buscando órdenes recuperables…</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="border-t border-slate-100 px-4 py-2 text-[12px] text-slate-400 flex items-center justify-between gap-3">
            <span>Las filas en amarillo ya respondieron y esperan a un administrador.</span>
            {antiguas > 0 && (
              <button type="button" onClick={() => setVerAntiguas((v) => !v)} className="text-[12px] font-medium text-[#0F2A5C] hover:underline">
                {verAntiguas ? 'Ocultar' : 'Ver'} {antiguas} de más de {MAX_DIAS} días
              </button>
            )}
          </div>
        </div>

        {/* Detalle */}
        <aside
          className="rounded-2xl border border-slate-200 bg-white flex flex-col overflow-hidden"
          style={{ height: 'calc(var(--alto-pantalla) - 330px)', minHeight: 440 }}
          aria-label="Detalle del caso"
        >
          {!filaSel ? (
            <div className="m-auto text-center px-8">
              <p className="text-[15px] font-medium text-slate-700">Elige un caso</p>
              <p className="mt-1 text-[13px] text-slate-400">Verás la conversación, la preferencia del usuario y podrás aprobar la nueva visita.</p>
            </div>
          ) : (
            <>
              <div className="px-5 pt-4 pb-3 border-b border-slate-100">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[16px] font-semibold text-[#0F2A5C] truncate">{titulo(filaSel.contacto.nombre) || 'Titular sin registrar'}</p>
                    <p className="text-[12px] text-slate-500 tabular-nums">Orden {filaSel.orden.orden_trabajo} · {filaSel.motivo}</p>
                  </div>
                  {pill(filaSel.estado)}
                </div>
                <p className="mt-2 text-[13px] text-slate-600 truncate">{titulo(filaSel.orden.direccion)}{filaSel.orden.barrio ? ` · ${titulo(sinCodigo(filaSel.orden.barrio))}` : ''}</p>
                {filaSel.contacto.autorizado && filaSel.contacto.autorizado.toLowerCase() !== filaSel.contacto.nombre.toLowerCase() && <p className="text-[12px] text-slate-500 truncate">Autorizado para la visita: {titulo(filaSel.contacto.autorizado)}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {filaSel.contacto.telefonos.length === 0 && <p className="text-[13px] text-slate-400">No se encontró un celular en la orden.</p>}
                  {filaSel.contacto.telefonos.map((t, i) => (
                    <button key={t} type="button" onClick={() => abrirWhatsApp(t)} aria-label={`Abrir WhatsApp con ${t}`}
                      className="h-8 px-3 rounded-lg border border-slate-200 text-[12px] font-medium text-slate-700 tabular-nums hover:bg-slate-50 active:scale-[0.98] transition">
                      WhatsApp {t}{i === 1 && filaSel.contacto.autorizado && filaSel.contacto.autorizado.toLowerCase() !== filaSel.contacto.nombre.toLowerCase() ? ' (autorizado)' : ''}
                    </button>
                  ))}
                </div>
                <label className="mt-3 block text-[12px] text-slate-500" htmlFor="pref">Preferencia del usuario</label>
                <input
                  id="pref" type="text" value={preferencia} onChange={(e) => setPreferencia(e.target.value)} onBlur={guardarPreferencia}
                  placeholder="Ej. jueves o viernes en la tarde" className={`${campoCls} mt-1`}
                />
              </div>

              {/* Conversación */}
              <div className="flex-1 overflow-auto scroll-fino px-5 py-3 flex flex-col gap-2 bg-slate-50/60">
                {mensajes.length === 0 && (
                  <p className="m-auto text-[13px] text-slate-400 text-center">Aún no hay mensajes. Escribe al usuario por WhatsApp y registra aquí lo que envíes y lo que responda.</p>
                )}
                {mensajes.map((m) => (
                  <div key={m.id} className={`max-w-[85%] rounded-2xl px-3 py-2 text-[13px] leading-snug ${
                    m.tipo === 'saliente' ? 'self-end bg-[#0F2A5C] text-white'
                    : m.tipo === 'entrante' ? 'self-start bg-white border border-slate-200 text-slate-800'
                    : 'self-center bg-transparent border border-dashed border-slate-300 text-slate-500 text-[12px]'}`}>
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.texto}</p>
                    <p className={`mt-0.5 text-[11px] tabular-nums ${m.tipo === 'saliente' ? 'text-white/60' : 'text-slate-400'}`}>
                      {horaCorta(m.creado_en)}{m.autor ? ` · ${m.autor.split('@')[0]}` : ''}
                    </p>
                  </div>
                ))}
              </div>

              {/* Aprobación */}
              {panelCita && (
                <div className="px-5 py-3 border-t border-slate-100 bg-white space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[12px] text-slate-500" htmlFor="cf">Fecha de la visita</label>
                      <input id="cf" type="date" min={hoyBogota()} value={citaFecha} onChange={(e) => setCitaFecha(e.target.value)} className={`${campoCls} mt-1`} />
                    </div>
                    <div>
                      <label className="text-[12px] text-slate-500" htmlFor="cfr">Franja</label>
                      <select id="cfr" value={citaFranja} onChange={(e) => setCitaFranja(e.target.value)} className={`${campoCls} mt-1`}>
                        {FRANJAS.map((f) => <option key={f}>{f}</option>)}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="text-[12px] text-slate-500" htmlFor="ct">Técnico</label>
                    <select id="ct" value={citaTecnico} onChange={(e) => setCitaTecnico(e.target.value)} className={`${campoCls} mt-1`}>
                      <option value="">Elige un técnico…</option>
                      {tecnicos.map((t) => {
                        const n = cargaTec[t.id_usuario] ?? 0;
                        return <option key={t.id_usuario} value={t.id_usuario}>{t.nombre} · {n}/{CAPACIDAD} órdenes{n >= CAPACIDAD ? ' (lleno)' : ''}</option>;
                      })}
                    </select>
                  </div>
                  <div className="flex gap-2 pt-1">
                    <button type="button" onClick={aprobarYAsignar} disabled={guardando} className={`${btnPrimary} flex-1`}>Aprobar y asignar</button>
                    <button type="button" onClick={registrarPropuesta} disabled={guardando} className={btnGhost}>Solo proponer</button>
                  </div>
                </div>
              )}

              {/* Registro + acciones */}
              <div className="px-5 py-3 border-t border-slate-100 space-y-2 bg-white">
                <div className="flex items-center gap-1" role="radiogroup" aria-label="Tipo de registro">
                  {([['saliente', 'Mensaje enviado'], ['entrante', 'Respuesta del usuario'], ['nota', 'Nota']] as [TipoMensaje, string][]).map(([t, l]) => (
                    <button key={t} type="button" role="radio" aria-checked={tipoMsg === t} onClick={() => setTipoMsg(t)}
                      className={`h-7 px-2.5 rounded-full text-[12px] border transition ${tipoMsg === t ? 'bg-[#EEF3FF] border-[#0F2A5C]/30 text-[#0F2A5C] font-medium' : 'border-transparent text-slate-500 hover:bg-slate-50'}`}>
                      {l}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text" value={textoMsg} onChange={(e) => setTextoMsg(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleRegistrar(); }}
                    placeholder={tipoMsg === 'saliente' ? 'Lo que le escribiste al usuario' : tipoMsg === 'entrante' ? 'Lo que respondió el usuario' : 'Nota interna'}
                    className={campoCls} aria-label="Texto a registrar"
                  />
                  <button type="button" onClick={handleRegistrar} disabled={guardando} className={btnPrimary}>Registrar</button>
                </div>
                <div className="flex items-center justify-between pt-1">
                  <button type="button" onClick={abrirPanelCita} disabled={guardando || FINALES.includes(filaSel.estado)} className={btnGhost}>
                    {panelCita ? 'Ocultar cita' : 'Programar nueva visita'}
                  </button>
                  <div className="flex gap-1">
                    <button type="button" disabled={guardando || FINALES.includes(filaSel.estado)} onClick={() => cambiarEstado('sin_respuesta', 'Caso cerrado: el usuario no respondió.', '¿Cerrar el caso como «Sin respuesta»?')}
                      className="h-9 px-3 rounded-xl text-[13px] text-slate-500 hover:bg-slate-50 disabled:opacity-40">Sin respuesta</button>
                    <button type="button" disabled={guardando || FINALES.includes(filaSel.estado)} onClick={() => cambiarEstado('descartada', 'Caso descartado.', '¿Descartar este caso? La orden seguirá cerrada como incumplida.')}
                      className="h-9 px-3 rounded-xl text-[13px] text-slate-500 hover:bg-slate-50 disabled:opacity-40">Descartar</button>
                  </div>
                </div>
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
