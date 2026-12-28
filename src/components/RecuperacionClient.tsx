'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { useArea } from '@/components/AreaProvider';

// ── Tipos ────────────────────────────────────────────────────────────────
type EstadoCaso = 'nuevo' | 'contactando' | 'respondio' | 'propuesta' | 'confirmada' | 'sin_respuesta' | 'descartada';
type TipoMensaje = 'saliente' | 'entrante' | 'nota';
type ModoMsg = TipoMensaje | 'llamada';
type Motivo = 'inmueble_solo' | 'no_contesto' | 'reprogramar' | 'dato_errado' | 'terceros' | 'pospone' | 'desiste' | 'revisar';
type Origen = 'regla' | 'claude' | 'admin';

type OrdenRec = {
  orden_trabajo: string;
  fecha_recepcion?: string | null;
  contrato?: string | null;
  direccion?: string | null;
  barrio?: string | null;
  localidad?: string | null;
  telefono?: string | null;
  nombre_usuario?: string | null;
  estado: string;
  id_tecnico_asignado?: string | null;
  observacion_solicitud?: string | null;
  descripcion_del_trabajo?: string | null;
  fecha_cierre?: string | null;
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
  creado_en?: string;
  telefonos_extra?: { numero: string; etiqueta?: string }[] | null;
  motivo?: Motivo | null;
  motivo_origen?: Origen | null;
  motivo_evidencia?: string | null;
  ia_estado?: string | null;
  ia_pausada?: boolean | null;
  ia_urgente?: boolean | null;
  ia_motivo_traspaso?: string | null;
};

type AgenteCfg = { activo: boolean; whatsapp_conectado: boolean; motivos: string[] };
const IA_TRABAJANDO = ['pendiente_envio', 'esperando_respuesta', 'conversando', 'cita_lista'];

type Contacto = { nombre: string; autorizado: string; atendio: string; telefonos: string[]; etiquetas: Record<string, string> };
type Cierre = { estado: string; comentario: string; causal: string; fecha: string; usuario: string };

type Fila = {
  orden: OrdenRec;
  contacto: Contacto;
  cierre: Cierre | null;
  tecnico: string;
  motivo: Motivo;
  origen: Origen;
  evidencia: string;
  cerradaEn: string;
  caso: CasoDB | null;
  estado: EstadoCaso;
};

type Mensaje = { id: string; tipo: TipoMensaje; texto: string; autor: string | null; creado_en: string; telefono?: string | null };
type Tecnico = { id_usuario: string; nombre: string };
type HistItem = { estado: string; comentario: string | null; fecha: string; quien: string };

// ── Constantes ───────────────────────────────────────────────────────────
const CAPACIDAD = 12;
const PATRONES_NO_CONTESTO = ['no contest', 'no responde', 'no atiende', 'no atendi', 'nadie atend', 'no contestan'];
const FRANJAS = ['Mañana (8 a. m. – 12 m.)', 'Tarde (12 m. – 5 p. m.)', 'Todo el día'];

const MOTIVO: Record<Motivo, { label: string; bg: string; fg: string; ayuda: string }> = {
  inmueble_solo: { label: 'Inmueble solo', bg: '#E0ECFF', fg: '#1D4ED8', ayuda: 'El técnico fue y no había nadie' },
  no_contesto: { label: 'No contestó', bg: '#FEF3C7', fg: '#92400E', ayuda: 'No respondieron las llamadas o la puerta' },
  reprogramar: { label: 'Pidió reprogramar', bg: '#EDE9FE', fg: '#5B21B6', ayuda: 'Pidió otra fecha o estaba de viaje u ocupado' },
  dato_errado: { label: 'Dato errado', bg: '#FCE7F3', fg: '#9D174D', ayuda: 'Dirección o teléfono incorrectos' },
  revisar: { label: 'Por revisar', bg: '#FFF7ED', fg: '#C2410C', ayuda: 'El comentario no permite saber el motivo' },
  terceros: { label: 'Reparó con terceros', bg: '#F1F5F9', fg: '#64748B', ayuda: 'Ya hizo o hará el trabajo por su cuenta' },
  pospone: { label: 'Pospone o no autoriza', bg: '#F1F5F9', fg: '#64748B', ayuda: 'Espera al propietario, cotización o más tiempo' },
  desiste: { label: 'Desiste o canceló', bg: '#F1F5F9', fg: '#64748B', ayuda: 'Canceló el servicio o ya no lo necesita' },
};
const ORDEN_MOTIVOS: Motivo[] = ['inmueble_solo', 'no_contesto', 'reprogramar', 'dato_errado', 'revisar', 'terceros', 'pospone', 'desiste'];
// Motivos que no vale la pena volver a visitar: se ocultan en la vista «Recuperables».
const NO_RECUPERABLES: Motivo[] = ['terceros', 'pospone', 'desiste'];
// Resultados posibles de una llamada y cómo cambian el caso.
const RESULTADOS_LLAMADA: { texto: string; contesto: boolean }[] = [
  { texto: 'No contestó', contesto: false },
  { texto: 'Número apagado, fuera de servicio o buzón de voz', contesto: false },
  { texto: 'Número errado o pertenece a otra persona', contesto: false },
  { texto: 'Contestó: acepta reagendar la visita', contesto: true },
  { texto: 'Contestó: pide otra fecha o lo pensará', contesto: true },
  { texto: 'Contestó: ya no requiere el servicio', contesto: true },
  { texto: 'Dejó el recado con otra persona (familiar o vecino)', contesto: false },
];
const esLlamada = (texto: string) => texto.startsWith('Llamada al ');

const MOTIVOS_CIERRE: Record<'sin_respuesta' | 'descartada', string[]> = {
  sin_respuesta: [
    'El usuario no respondió los mensajes enviados',
    'El número de contacto no está disponible o no tiene WhatsApp',
    'El número registrado es errado o pertenece a otra persona',
    'El usuario visualizó el mensaje pero no contestó',
  ],
  descartada: [
    'El usuario ya no requiere el servicio',
    'El servicio ya fue atendido o resuelto por terceros',
    'La orden fue solicitada nuevamente por el usuario',
    'El predio o la dirección no se pudo ubicar',
    'El usuario no autoriza la visita',
    'Otro motivo (ver detalle)',
  ],
};

const ETIQUETA_ORIGEN: Record<Origen, string> = { regla: 'Detectado por reglas', claude: 'Clasificado por Claude', admin: 'Corregido por un administrador' };

// Reglas de lectura del comentario del técnico (se aplican sobre el texto sin tildes ni mayúsculas).
// El orden importa: gana la primera que coincide. Se ajustaron con los comentarios reales de Servicios Asociados.
const REGLAS: { motivo: Motivo; re: RegExp }[] = [
  { motivo: 'inmueble_solo', re: /inmueble solo|predio solo|casa sola|apartamento solo|apartamento esta solo|local (cerrado|solo)|desocupado|(no|ni) (habia|hay|estaba|se encontro|se encontraba|encontraron|encontre|atendio|abrio)\w* (a )?(nadie|persona|moradores|ninguna persona|quien)|no se encuentra (el )?usuario|no se encontro (al )?usuario|nadie (en|estaba|se encontr|abri|salio|atendio)|sin moradores|usuario ausente|no se localiza|no hay quien (atienda|abra|reciba)|no habia quien|no esta la persona/ },
  { motivo: 'dato_errado', re: /direccion (errada|incorrecta|no existe|no coincide|inexistente|no se (ubica|encuentra))|no coincide con el predio|no (se )?(ubic|encontr)\w* (la )?direccion|no existe (la )?direccion|numero (errado|equivocado|incorrecto|no existe|no corresponde|no pertenece|fuera de servicio)|telefono (errado|equivocado|incorrecto)|datos (errados|incorrectos)|nomenclatura/ },
  { motivo: 'desiste', re: /cancel(o|a|ado|ar|aron) (el )?servicio|ya no (requiere|necesita|desea)|\bno (desea|quiere|requiere|necesita|acepta|permite)\b|desist|se nego|rechaz|otra empresa|no esta interesad|orden de cobro|anulad/ },
  { motivo: 'terceros', re: /terceros?\b|independiente|(ya|dias pasados) (se )?(hizo|hicieron|realizo|realizaron|reparo|repararon|arreglo|arreglaron|cambio|cambiaron|ejecuto|ejecutaron|soluciono|resolvio|normalizo)|ya (esta|estan|fue|fueron) (reparad|arreglad|realizad|ejecutad|solucionad)|trabajos? ya (realizado|hecho|ejecutado)|ya lo (hicieron|arreglaron|repararon|ejecutaron)|mismo (lo |los )?(coloca|arregla|repara|hace|hacen)|ya le (funciona|esta funcionando)|orden mal generada|repar\w* por (su|mi) cuenta|ya ejecutad|ya fue ejecutad|^repar(o|aron)\b|se realizaron los trabajos|trabajos realizados/ },
  { motivo: 'reprogramar', re: /reprogram|reagend|otro dia|otra fecha|cambio de fecha|programo (el servicio )?para|dio cita|no cumplio (la )?cita|(pide|pidio|solicit\w*|desea|quiere|prefiere) (que )?(la )?(visita|cambio|cambiar)|no puede (atender|recibir)|no (esta|estara) disponible|de viaje|fuera de la ciudad|no se encuentra en la ciudad|cuando regrese|no tiene tiempo|muy ocupad|no (esta|va a estar|estara) en (la )?(ciudad|cuidad|casa)|no va a estar/ },
  { motivo: 'pospone', re: /no autoriz|autorizacion|autorice|propietari|dueno|primero (debe|tiene que|va a) hablar|por (ahora|el momento)|(todavia|aun) no|cuando (tenga|haya|hable|ella tenga|el tenga)|cotiz|obra civil|ranura|desmonte|retirar (parte|la)|llama(ra|n|r)? (a )?(gases|gdo|geo|gaseos|casi)/ },
  { motivo: 'no_contesto', re: /no (contest|respond|atiend|atendi|contactan|contacto)|nadie (atend|contest)|no (fue|es) posible (la )?comunic|(no|sin) (se )?(logr|pud)\w* (la )?(comunic|contact)|sin (comunicacion|contacto)|telefono (apagado|fuera|sin servicio)|buzon|correo de voz|no hubo (comunicacion|contacto)|no hay contacto/ },
];

// Si el comentario no dice nada claro, el código de causal da una pista (deducido de los comentarios de cada uno).
const MOTIVO_POR_CAUSAL: Record<string, Motivo> = { '9565': 'inmueble_solo', '9584': 'terceros', '9589': 'pospone' };

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Lee el comentario (y el código de causal, si existe) y decide el motivo del cierre.
const clasificar = (comentario: string, causal: string, observacion: string): { motivo: Motivo; evidencia: string } => {
  // Las líneas estructuradas de la app (Vivienda/Verificación/Llamadas/Fotos) no cuentan para clasificar:
  // "Llamadas: … (No contestó)" no debe pisar un cierre de inmueble solo.
  const texto = comentario
    .split('\n')
    .filter(l => !/^\s*(Vivienda|Verificaci[oó]n|Llamadas|Fotos)\s*:/i.test(l))
    .join('\n')
    .trim();
  const n = norm(texto);
  for (const r of REGLAS) {
    const m = n.match(r.re);
    if (m && m.index !== undefined) return { motivo: r.motivo, evidencia: texto.slice(m.index, m.index + m[0].length) };
  }
  const porCausal = MOTIVO_POR_CAUSAL[String(causal)];
  if (porCausal) return { motivo: porCausal, evidencia: `Causal ${causal}` };
  const o = norm(observacion);
  const hit = PATRONES_NO_CONTESTO.find((p) => o.includes(p));
  if (hit) return { motivo: 'no_contesto', evidencia: hit };
  return { motivo: 'revisar', evidencia: '' };
};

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
type FiltroMotivo = 'recuperables' | 'todos' | Motivo;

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
const esMovil = (t: string) => /^(57)?3\d{9}$/.test(t.replace(/\D/g, ''));
const formatoTel = (t: string) => {
  const d = t.replace(/\D/g, '');
  return d.length === 10 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : d.length === 7 ? `${d.slice(0, 3)} ${d.slice(3)}` : d;
};

const contactoDe = (orden: OrdenRec): Contacto => {
  const t = String(orden.observacion_solicitud ?? '').replace(/\s+/g, ' ');
  const deObservacion = (t.match(/NOMBRE\s+(.+?)\s+(?:CELULAR|CEL\b|TEL[EÉ]FONO|TEL\b|CONTACTO)/i)?.[1] ?? t.match(/SOLICITANTE:?\s+(.+?)\s+(?:CELULAR|CEL\b|TEL|C\.?C\b|CONTACTO)/i)?.[1] ?? '').replace(/^SOLICITANTE:?\s*/i, '').trim();
  const titular = String(orden.nombre_usuario ?? '').trim();
  const nombre = titular || (deObservacion.length <= 60 ? deObservacion : '');
  const autorizado = t.match(/ATENDER\s+(?:LA\s+)?VISITA\s+NOMBRE\s+(.+?)\s+(?:CELULAR|CEL\b|TEL)/i)?.[1]?.trim() ?? '';
  const atendio = t.match(/ATENDI[OÓ]\s+(.+?)\s+(?:CC\b|C\.C|CEDULA|CÉDULA|TEL|CEL)/i)?.[1]?.trim() ?? '';
  const crudos = [String(orden.telefono ?? ''), ...(t.match(/\b3\d{9}\b/g) ?? [])]
    .map((x) => x.replace(/\D/g, ''))
    .filter((x) => x.length === 7 || x.length >= 10);
  const unicos = Array.from(new Set(crudos));
  const telefonos = [...unicos.filter(esMovil), ...unicos.filter((x) => !esMovil(x))].slice(0, 5);
  return {
    nombre,
    autorizado: autorizado.length <= 60 ? autorizado : '',
    atendio: atendio.length <= 60 ? atendio : '',
    telefonos,
    etiquetas: {},
  };
};

// Suma los números que el administrador fue encontrando durante la gestión.
const conExtras = (c: Contacto, caso: CasoDB | null): Contacto => {
  const extras = caso?.telefonos_extra ?? [];
  if (extras.length === 0) return c;
  const etiquetas = { ...c.etiquetas };
  const todos = [...c.telefonos];
  for (const e of extras) {
    const d = String(e.numero ?? '').replace(/\D/g, '');
    if (!d) continue;
    if (!todos.includes(d)) todos.push(d);
    if (e.etiqueta) etiquetas[d] = e.etiqueta;
  }
  return { ...c, telefonos: [...todos.filter(esMovil), ...todos.filter((x) => !esMovil(x))], etiquetas };
};

const fechaLarga = (iso: string) =>
  new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).replace('.', '');

const fechaCompleta = (iso: string) =>
  new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(',', ' a las').replace('a. m.', 'a. m.');

const lotes = <T,>(lista: T[], n: number): T[][] => {
  const r: T[][] = [];
  for (let i = 0; i < lista.length; i += n) r.push(lista.slice(i, i + n));
  return r;
};

const nombreDeCorreo = (email?: string | null) => titulo(String(email ?? '').split('@')[0].replace(/[._]+/g, ' '));

const faltaParte2 = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === '42703' || e.code === 'PGRST204' || /motivo/i.test(e.message ?? ''));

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
  const [verSinRecepcion, setVerSinRecepcion] = useState(false);
  const [agente, setAgente] = useState<AgenteCfg | null>(null);
  const [filtroMotivo, setFiltroMotivo] = useState<FiltroMotivo>('recuperables');
  const [telSel, setTelSel] = useState('');
  const [telLlamada, setTelLlamada] = useState('');
  const [telEntrante, setTelEntrante] = useState('');
  const [filtroNum, setFiltroNum] = useState('');
  const [nuevoTel, setNuevoTel] = useState<null | { numero: string; etiqueta: string }>(null);
  const [cierreModal, setCierreModal] = useState<null | 'sin_respuesta' | 'descartada'>(null);
  const [cierreMotivo, setCierreMotivo] = useState('');
  const [cierreDetalle, setCierreDetalle] = useState('');
  const [reSolicitadas, setReSolicitadas] = useState(0);
  const [menuAcc, setMenuAcc] = useState(false);
  const finMensajes = useRef<HTMLDivElement>(null);
  const [historial, setHistorial] = useState<HistItem[]>([]);
  const [cargandoHist, setCargandoHist] = useState(false);

  const [tecnicos, setTecnicos] = useState<Tecnico[]>([]);
  const [cargaTec, setCargaTec] = useState<Record<string, number>>({});

  const [mensajes, setMensajes] = useState<Mensaje[]>([]);
  const [modalInterno, setModalInterno] = useState<null | 'entrante' | 'llamada' | 'nota'>(null);
  const [textoInterno, setTextoInterno] = useState('');
  const [llamadaResultado, setLlamadaResultado] = useState('No contestó');
  const [textoMsg, setTextoMsg] = useState('');
  const [preferencia, setPreferencia] = useState('');
  const [panelCita, setPanelCita] = useState(false);
  const [citaFecha, setCitaFecha] = useState('');
  const [citaFranja, setCitaFranja] = useState(FRANJAS[0]);
  const [citaTecnico, setCitaTecnico] = useState('');
  const [guardando, setGuardando] = useState(false);

  const nombreTec = useCallback((id?: string | null) => tecnicos.find((t) => t.id_usuario === id)?.nombre ?? '', [tecnicos]);

  // ── Carga de la lista ──────────────────────────────────────────────────
  // Se leen TODAS las órdenes cerradas como incumplidas en los últimos 90 días y el motivo
  // se deduce del comentario del técnico (en Servicios Asociados no hay un causal específico).
  const cargar = useCallback(async () => {
    setCargando(true);
    const desde = new Date(Date.now() - 90 * 86400000).toISOString();
    const COLS = 'orden_trabajo, fecha_recepcion, contrato, direccion, barrio, localidad, telefono, nombre_usuario, estado, id_tecnico_asignado, observacion_solicitud, descripcion_del_trabajo, fecha_cierre';

    const [canc, casosRes, cfgRes] = await Promise.all([
      supabase.from('ordenes').select(COLS).eq('area', area).eq('estado', 'Cancelada').gte('fecha_cierre', desde).order('fecha_cierre', { ascending: false }).limit(1500),
      supabase.from('recuperacion_casos').select('*').limit(3000),
      supabase.from('recuperacion_agente_config').select('activo, whatsapp_conectado, motivos').eq('id', 1).maybeSingle(),
    ]);
    setAgente(cfgRes.error || !cfgRes.data ? null : (cfgRes.data as AgenteCfg));

    const casos = new Map<string, CasoDB>();
    let faltan = false;
    if (casosRes.error) { if (tablaNoExiste(casosRes.error)) faltan = true; }
    else (casosRes.data as CasoDB[] | null)?.forEach((c) => casos.set(c.orden_trabajo, c));
    setSinTablas(faltan);

    const ordenes = new Map<string, OrdenRec>();
    (canc.data as OrdenRec[] | null)?.forEach((o) => ordenes.set(o.orden_trabajo, o));

    // Casos en curso cuya orden ya no está cancelada (p. ej. reabierta): se traen aparte.
    const extra = Array.from(casos.keys()).filter((id) => !ordenes.has(id));
    const extraRes = await Promise.all(lotes(extra, 150).map((l) => supabase.from('ordenes').select(COLS).in('orden_trabajo', l).eq('area', area)));
    extraRes.forEach((r) => (r.data as OrdenRec[] | null)?.forEach((o) => ordenes.set(o.orden_trabajo, o)));

    // Órdenes que ya volvieron a pedir: mismo contrato con una orden posterior (cualquier estado).
    const contratos = Array.from(new Set(Array.from(ordenes.values()).map((o) => o.contrato).filter((c): c is string => !!c)));
    const posteriores = await Promise.all(lotes(contratos, 60).map((l) => supabase.from('ordenes').select('orden_trabajo, contrato').in('contrato', l).limit(3000)));
    const ultimaPorContrato = new Map<string, number>();
    posteriores.forEach((r) => (r.data as { orden_trabajo: string; contrato: string }[] | null)?.forEach((x) => {
      const n = Number(x.orden_trabajo);
      if (!Number.isNaN(n) && n > (ultimaPorContrato.get(x.contrato) ?? 0)) ultimaPorContrato.set(x.contrato, n);
    }));
    const reabierta = (o: OrdenRec) => !!o.contrato && (ultimaPorContrato.get(o.contrato) ?? 0) > Number(o.orden_trabajo);

    // Último cierre (comentario del técnico) de cada orden
    const ids = Array.from(ordenes.keys());
    const histRes = await Promise.all(lotes(ids, 100).map((l) =>
      supabase.from('historial_ordenes').select('orden_trabajo, estado, comentario, causal_codigo, fecha, usuario')
        .in('orden_trabajo', l).in('estado', ['Cancelada', 'Incumplida']).or('comentario.is.null,comentario.not.ilike.Recuperación*').order('fecha', { ascending: false }).limit(1000)));
    const cierres = new Map<string, Cierre>();
    for (const r of histRes) {
      for (const h of (r.data ?? []) as { orden_trabajo: string; estado: string; comentario: string | null; causal_codigo: string | null; fecha: string; usuario: string | null }[]) {
        if (cierres.has(h.orden_trabajo)) continue; // el más reciente primero
        cierres.set(h.orden_trabajo, { estado: h.estado, comentario: h.comentario ?? '', causal: String(h.causal_codigo ?? ''), fecha: h.fecha, usuario: h.usuario ?? '' });
      }
    }

    // Nombre de quien cerró cada orden
    const correos = Array.from(new Set(Array.from(cierres.values()).map((c) => c.usuario).filter(Boolean)));
    const nombres = new Map<string, string>();
    const perf = await Promise.all(lotes(correos, 100).map((l) => supabase.from('perfiles').select('email, nombre').in('email', l)));
    perf.forEach((r) => (r.data as { email: string; nombre: string }[] | null)?.forEach((p) => nombres.set(p.email, titulo(p.nombre))));

    const resultado: Fila[] = [];
    let reSol = 0;
    for (const o of ordenes.values()) {
      const caso = casos.get(o.orden_trabajo) ?? null;
      if (!caso && o.estado === 'Cancelada' && reabierta(o)) { reSol++; continue; }
      // Solo órdenes aún sin ejecutar: cerradas como incumplidas, o que ya tienen un caso en curso.
      if (o.estado === 'Efectiva') continue;
      if (o.estado !== 'Cancelada' && !caso) continue;
      const cierre = cierres.get(o.orden_trabajo) ?? null;
      const auto = clasificar(cierre?.comentario ?? '', cierre?.causal ?? '', o.observacion_solicitud ?? '');
      const manual = caso?.motivo && caso.motivo in MOTIVO ? caso.motivo : null;
      resultado.push({
        orden: o,
        contacto: conExtras(contactoDe(o), caso),
        cierre,
        tecnico: cierre?.usuario ? (nombres.get(cierre.usuario) ?? nombreDeCorreo(cierre.usuario)) : '',
        motivo: manual ?? auto.motivo,
        origen: manual ? (caso?.motivo_origen ?? 'admin') : 'regla',
        evidencia: manual ? (caso?.motivo_evidencia ?? '') : auto.evidencia,
        cerradaEn: cierre?.fecha ?? o.fecha_cierre ?? caso?.creado_en ?? new Date().toISOString(),
        caso,
        estado: caso?.estado ?? 'nuevo',
      });
    }
    resultado.sort((a, b) => PRIORIDAD[a.estado] - PRIORIDAD[b.estado] || b.cerradaEn.localeCompare(a.cerradaEn));
    setFilas(resultado);
    setReSolicitadas(reSol);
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let res: { data: any[] | null; error: unknown } = await supabase
      .from('recuperacion_mensajes').select('id, tipo, texto, autor, creado_en, telefono').eq('orden_trabajo', ot).order('creado_en', { ascending: true });
    if (res.error) {
      // Aún no existe la columna "telefono": se lee igual, sin el número.
      res = await supabase
        .from('recuperacion_mensajes').select('id, tipo, texto, autor, creado_en').eq('orden_trabajo', ot).order('creado_en', { ascending: true });
    }
    if (!res.error && res.data) setMensajes(res.data as Mensaje[]); else setMensajes([]);
  }, []);

  const cargarHistorial = useCallback(async (ot: string) => {
    setCargandoHist(true);
    const { data } = await supabase.from('historial_ordenes').select('estado, comentario, fecha, usuario, rol').eq('orden_trabajo', ot).order('fecha', { ascending: true });
    const filasH = (data ?? []) as { estado: string; comentario: string | null; fecha: string; usuario: string | null; rol: string | null }[];
    const correos = Array.from(new Set(filasH.map((h) => h.usuario).filter((x): x is string => !!x)));
    const nombres = new Map<string, string>();
    if (correos.length) {
      const { data: p } = await supabase.from('perfiles').select('email, nombre').in('email', correos);
      (p as { email: string; nombre: string }[] | null)?.forEach((x) => nombres.set(x.email, titulo(x.nombre)));
    }
    setHistorial(filasH.map((h) => ({ estado: h.estado, comentario: h.comentario, fecha: h.fecha, quien: h.usuario ? (nombres.get(h.usuario) ?? nombreDeCorreo(h.usuario)) : (h.rol ?? '') })));
    setCargandoHist(false);
  }, []);

  useEffect(() => {
    setMensajes([]); setTextoMsg(''); setPanelCita(false); setHistorial([]); setMenuAcc(false); setModalInterno(null); setTextoInterno('');
    if (!filaSel) return;
    setTelSel(filaSel.contacto.telefonos.find(esMovil) ?? '');
    setTelLlamada(filaSel.contacto.telefonos[0] ?? '');
    setTelEntrante(filaSel.contacto.telefonos.find(esMovil) ?? '');
    setFiltroNum('');
    setNuevoTel(null);
    // El primer mensaje ya queda redactado: solo hay que revisarlo y enviarlo.
    if (filaSel.estado === 'nuevo') setTextoMsg(plantillaWa(filaSel));
    cargarHistorial(filaSel.orden.orden_trabajo);
    setPreferencia(filaSel.caso?.preferencia ?? '');
    setCitaFecha(filaSel.caso?.cita_fecha ?? '');
    setCitaFranja(filaSel.caso?.cita_franja ?? FRANJAS[0]);
    setCitaTecnico('');
    cargarMensajes(filaSel.orden.orden_trabajo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seleccion]);

  useEffect(() => { finMensajes.current?.scrollIntoView({ block: 'end' }); }, [mensajes, seleccion]);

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

  const registrarMensaje = async (ot: string, tipo: TipoMensaje, texto: string, telefono?: string | null) => {
    const base = { orden_trabajo: ot, tipo, texto, autor: user?.email ?? null };
    if (!telefono) {
      const { error } = await supabase.from('recuperacion_mensajes').insert(base);
      return !error;
    }
    let { error } = await supabase.from('recuperacion_mensajes').insert({ ...base, telefono });
    if (error && (error.code === '42703' || error.code === 'PGRST204' || /telefono/i.test(error.message ?? ''))) {
      // Falta la columna: se guarda igual, sin el número, y se avisa una vez.
      toast.error('Falta ejecutar recuperacion_4.sql para guardar a qué número va cada mensaje.', { id: 'falta-sql-4' });
      ({ error } = await supabase.from('recuperacion_mensajes').insert(base));
    }
    return !error;
  };

  const handleRegistrar = async (modo: ModoMsg = 'saliente', textoIn: string = textoMsg) => {
    if (!filaSel) return;
    const esCall = modo === 'llamada';
    let texto = textoIn.trim();
    if (esCall) {
      if (!telLlamada) { toast.error('Esta orden no tiene un número para registrar la llamada.'); return; }
      texto = `Llamada al ${formatoTel(telLlamada)} — ${llamadaResultado}.${texto ? ` ${texto}` : ''}`;
    }
    if (!texto) { toast.error('Escribe el mensaje o la nota.'); return; }
    setGuardando(true);
    const ot = filaSel.orden.orden_trabajo;
    const caso = filaSel.caso;
    const cambios: Partial<CasoDB> = { responsable: caso?.responsable ?? user?.email ?? null };
    if (esCall) {
      cambios.intentos = (caso?.intentos ?? 0) + 1;
      if (RESULTADOS_LLAMADA.find((r) => r.texto === llamadaResultado)?.contesto) { cambios.estado = 'respondio'; cambios.responsable = user?.email ?? null; }
      else if (!caso || caso.estado === 'nuevo') cambios.estado = 'contactando';
    } else if (modo === 'saliente') {
      cambios.intentos = (caso?.intentos ?? 0) + 1;
      if (!caso || caso.estado === 'nuevo') cambios.estado = 'contactando';
    } else if (modo === 'entrante') {
      cambios.estado = 'respondio';
      cambios.responsable = user?.email ?? null;
    }
    const okCaso = await guardarCaso(ot, cambios, caso);
    const numeroMsg = esCall ? telLlamada : modo === 'saliente' ? telSel : modo === 'entrante' ? telEntrante : '';
    const okMsg = okCaso && (await registrarMensaje(ot, esCall ? 'nota' : (modo as TipoMensaje), texto, numeroMsg || null));
    setGuardando(false);
    if (okCaso && okMsg) {
      if (modo === 'saliente') setTextoMsg(''); else { setTextoInterno(''); setModalInterno(null); }
      await cargarMensajes(ot); await cargar();
    }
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

  const agregarTelefono = async () => {
    if (!filaSel || !nuevoTel) return;
    const d = nuevoTel.numero.replace(/\D/g, '').replace(/^57(?=\d{10}$)/, '');
    if (!(d.length === 10 || d.length === 7)) { toast.error('El número debe tener 10 dígitos (celular) o 7 (fijo).'); return; }
    if (filaSel.contacto.telefonos.includes(d)) { toast.error('Ese número ya está en el caso.'); return; }
    setGuardando(true);
    const ot = filaSel.orden.orden_trabajo;
    const etiqueta = nuevoTel.etiqueta.trim();
    const lista = [...(filaSel.caso?.telefonos_extra ?? []), { numero: d, ...(etiqueta ? { etiqueta } : {}) }];
    const { error } = await supabase.from('recuperacion_casos').upsert({
      orden_trabajo: ot,
      estado: filaSel.caso?.estado ?? 'nuevo',
      responsable: filaSel.caso?.responsable ?? user?.email ?? null,
      telefonos_extra: lista,
      actualizado_en: new Date().toISOString(),
    }, { onConflict: 'orden_trabajo' });
    if (error) {
      toast.error(/telefonos_extra/i.test(error.message ?? '') || error.code === '42703' || error.code === 'PGRST204' ? 'Falta ejecutar recuperacion_3.sql en Supabase.' : 'No se pudo guardar el número.');
      setGuardando(false);
      return;
    }
    await registrarMensaje(ot, 'nota', `Número de contacto agregado: ${formatoTel(d)}${etiqueta ? ` (${etiqueta})` : ''}.`);
    toast.success('Número agregado.');
    setNuevoTel(null);
    await cargarMensajes(ot);
    await cargar();
    if (esMovil(d)) setTelSel(d);
    setGuardando(false);
  };

  const abrirCierre = (tipo: 'sin_respuesta' | 'descartada') => {
    setCierreMotivo(MOTIVOS_CIERRE[tipo][0]);
    setCierreDetalle('');
    setCierreModal(tipo);
  };

  // Deja en el historial de la orden un informe completo de la gestión de recuperación.
  const confirmarCierre = async () => {
    if (!filaSel || !cierreModal) return;
    const tipo = cierreModal;
    setGuardando(true);
    const ot = filaSel.orden.orden_trabajo;
    const correo = user?.email ?? '';
    const { data: perf } = await supabase.from('perfiles').select('nombre').eq('email', correo).maybeSingle();
    const quien = titulo((perf as { nombre?: string } | null)?.nombre) || nombreDeCorreo(correo) || 'Administrador';
    const ahora = new Date().toISOString();

    const sal = mensajes.filter((m) => m.tipo === 'saliente');
    const ent = mensajes.filter((m) => m.tipo === 'entrante');
    const llamadas = mensajes.filter((m) => m.tipo === 'nota' && esLlamada(m.texto));
    const notas = mensajes.filter((m) => m.tipo === 'nota' && !esLlamada(m.texto) && !/^(Visita aprobada|Cita propuesta|Caso )/.test(m.texto));
    const tels = filaSel.contacto.telefonos;
    const cierreOrig = filaSel.cierre;
    const lineas: string[] = [];
    lineas.push(`RECUPERACIÓN — CASO ${tipo === 'sin_respuesta' ? 'CERRADO SIN RESPUESTA DEL USUARIO' : 'DESCARTADO'}`);
    lineas.push(`Gestionado por: ${quien}${correo ? ` (${correo})` : ''}. Cierre registrado el ${fechaCompleta(ahora)}.`);
    lineas.push('');
    lineas.push('1. Cierre original de la orden');
    lineas.push(`El ${fechaCompleta(filaSel.cerradaEn)}, ${filaSel.tecnico ? `el técnico ${filaSel.tecnico}` : 'el técnico'} atendió la orden y la cerró como incumplida. Motivo identificado: ${MOTIVO[filaSel.motivo].label}. Observación del técnico: «${(cierreOrig?.comentario || 'sin comentario').trim()}».`);
    lineas.push('');
    lineas.push('2. Gestión de recuperación');
    lineas.push(`Titular: ${titulo(filaSel.contacto.nombre) || 'no registrado'}. Números de contacto: ${tels.length ? tels.map((t) => `${formatoTel(t)}${filaSel.contacto.etiquetas[t] ? ` (${filaSel.contacto.etiquetas[t]})` : ''}`).join(', ') : 'ninguno registrado'}.`);
    if (sal.length === 0) {
      lineas.push('No se alcanzó a enviar ningún mensaje al usuario.');
    } else {
      lineas.push(`Se enviaron ${sal.length} ${sal.length === 1 ? 'mensaje' : 'mensajes'} por WhatsApp${tels.length ? ` (${tels.join(' / ')})` : ''}:`);
      sal.forEach((m, i) => lineas.push(`   ${i + 1}) ${fechaCompleta(m.creado_en)}${m.telefono ? ` — al ${formatoTel(m.telefono)}` : ''}${m.autor ? ` — ${nombreDeCorreo(m.autor)}` : ''}: «${m.texto.trim().slice(0, 160)}»`));
    }
    lineas.push(ent.length === 0
      ? 'Respuestas del usuario: ninguna.'
      : `Respuestas del usuario: ${ent.length}. ${ent.map((m) => `${fechaCompleta(m.creado_en)}${m.telefono ? ` (desde el ${formatoTel(m.telefono)})` : ''}: «${m.texto.trim().slice(0, 160)}»`).join(' · ')}`);
    if (llamadas.length) {
      lineas.push(`Gestión telefónica adicional: ${llamadas.length} ${llamadas.length === 1 ? 'llamada' : 'llamadas'}:`);
      llamadas.forEach((m, i) => lineas.push(`   ${i + 1}) ${fechaCompleta(m.creado_en)}${m.autor ? ` — ${nombreDeCorreo(m.autor)}` : ''}: ${m.texto.replace(/^Llamada al /, 'llamada al ')}`));
    } else {
      lineas.push('Gestión telefónica: no se registraron llamadas.');
    }
    if ((filaSel.caso?.intentos ?? 0) > 0) lineas.push(`Intentos de contacto registrados: ${filaSel.caso?.intentos}.`);
    if (notas.length) lineas.push(`Notas internas: ${notas.map((m) => `${fechaCompleta(m.creado_en)}: «${m.texto.trim().slice(0, 160)}»`).join(' · ')}`);
    lineas.push('');
    lineas.push('3. Resultado');
    lineas.push(`${tipo === 'sin_respuesta' ? 'No fue posible gestionar la reprogramación' : 'Se descarta la recuperación de la orden'}. Motivo: ${cierreMotivo}.${cierreDetalle.trim() ? ` Detalle: ${cierreDetalle.trim()}` : ''}`);
    lineas.push('La orden permanece cancelada y no se programa una nueva visita.');
    const informe = lineas.join('\n');

    const ok = await guardarCaso(ot, { estado: tipo, responsable: correo || null }, filaSel.caso);
    if (!ok) { setGuardando(false); return; }
    const { error } = await supabase.from('historial_ordenes').insert({ orden_trabajo: ot, estado: 'Cancelada', comentario: informe, usuario: correo, rol: 'admin' });
    if (error) toast.error('El caso se cerró, pero no se pudo escribir el informe en el historial de la orden.');
    else toast.success('Caso cerrado y registrado en el historial de la orden.');
    await registrarMensaje(ot, 'nota', `Caso ${tipo === 'sin_respuesta' ? 'cerrado: sin respuesta' : 'descartado'}. ${cierreMotivo}.`);
    setCierreModal(null);
    await cargarMensajes(ot);
    await cargarHistorial(ot);
    await cargar();
    setGuardando(false);
  };

  const guardarPreferencia = async () => {
    if (!filaSel || preferencia.trim() === (filaSel.caso?.preferencia ?? '')) return;
    if (await guardarCaso(filaSel.orden.orden_trabajo, { preferencia: preferencia.trim() || null }, filaSel.caso)) cargar();
  };

  const cambiarMotivo = async (nuevo: Motivo) => {
    if (!filaSel || nuevo === filaSel.motivo) return;
    const ot = filaSel.orden.orden_trabajo;
    setGuardando(true);
    const { error } = await supabase.from('recuperacion_casos').upsert({
      orden_trabajo: ot,
      estado: filaSel.caso?.estado ?? 'nuevo',
      responsable: filaSel.caso?.responsable ?? null,
      intentos: filaSel.caso?.intentos ?? 0,
      motivo: nuevo,
      motivo_origen: 'admin',
      motivo_evidencia: null,
      actualizado_en: new Date().toISOString(),
    }, { onConflict: 'orden_trabajo' });
    if (error) {
      toast.error(faltaParte2(error) ? 'Falta ejecutar recuperacion_2.sql en Supabase para guardar el motivo.' : 'No se pudo guardar el motivo.');
    } else {
      await registrarMensaje(ot, 'nota', `Motivo corregido: de «${MOTIVO[filaSel.motivo].label}» a «${MOTIVO[nuevo].label}».`);
      await cargarMensajes(ot);
      await cargar();
    }
    setGuardando(false);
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
    const base = { estado: 'Pendiente', fecha_cierre: null, id_tecnico_asignado: citaTecnico, fecha_programada: citaFecha };
    let { error } = await supabase.from('ordenes').update({ ...base, asignado_por: user?.email ?? null, asignado_en: ahora }).eq('orden_trabajo', ot);
    if (error && (error.code === '42703' || error.code === 'PGRST204' || /asignado_(por|en)/i.test(error.message ?? ''))) {
      ({ error } = await supabase.from('ordenes').update(base).eq('orden_trabajo', ot));
    }
    if (error) { toast.error('No se pudo reabrir la orden.'); setGuardando(false); return; }

    await supabase.from('historial_ordenes').insert({
      orden_trabajo: ot,
      estado: 'Pendiente',
      comentario: `Recuperación: nueva visita confirmada para el ${formatoFechaLarga(citaFecha)}, ${citaFranja}. Técnico: ${nombre}.`
        + (filaSel.cierre ? ` Cierre anterior (${fechaLarga(filaSel.cerradaEn)}${filaSel.tecnico ? `, ${filaSel.tecnico}` : ''}): «${(filaSel.cierre.comentario || 'sin comentario').trim().slice(0, 400)}».` : ''),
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
  const MAX_DIAS = 30;
  const antiguas = useMemo(() => filas.filter((f) => Date.now() - new Date(f.cerradaEn).getTime() > MAX_DIAS * 86400000 && !f.caso).length, [filas]);
  // Solo se gestionan las órdenes ya recepcionadas (el técnico entregó el físico y cerró su ciclo).
  // Los casos que ya están en gestión se muestran siempre.
  const sinRecepcion = useMemo(
    () => filas.filter((f) => !f.caso && !f.orden.fecha_recepcion && (verAntiguas || Date.now() - new Date(f.cerradaEn).getTime() <= MAX_DIAS * 86400000)).length,
    [filas, verAntiguas],
  );
  const base = useMemo(
    () => filas.filter((f) => (verAntiguas || f.caso || Date.now() - new Date(f.cerradaEn).getTime() <= MAX_DIAS * 86400000) && (verSinRecepcion || f.caso || !!f.orden.fecha_recepcion)),
    [filas, verAntiguas, verSinRecepcion],
  );

  // Casos que el agente de WhatsApp puede tomar: recepcionados, motivo «inmueble solo» o «no contestó», con celular y sin gestión previa.
  const motivosIA = agente?.motivos?.length ? agente.motivos : ['inmueble_solo', 'no_contesto'];
  const elegibleIA = (f: Fila) =>
    motivosIA.includes(f.motivo) && !!f.orden.fecha_recepcion && (!f.caso || f.caso.estado === 'nuevo') && !f.caso?.ia_pausada && f.contacto.telefonos.some(esMovil);
  const elegiblesIA = base.filter(elegibleIA).length;

  const alternarAgente = async () => {
    if (!agente?.whatsapp_conectado) return;
    const nuevo = !agente.activo;
    const { error } = await supabase.from('recuperacion_agente_config').update({ activo: nuevo, actualizado_en: new Date().toISOString(), actualizado_por: user?.email ?? null }).eq('id', 1);
    if (error) { toast.error('No se pudo cambiar el agente. Solo un administrador puede hacerlo.'); return; }
    setAgente({ ...agente, activo: nuevo });
    toast.success(nuevo ? 'Agente encendido.' : 'Agente apagado: no enviará nada.');
  };

  const cambiarAgenteEnCaso = async (f: Fila, pausar: boolean) => {
    const ok = await guardarCaso(f.orden.orden_trabajo, { ia_pausada: pausar, ia_estado: pausar ? 'pausada' : 'esperando_respuesta' }, f.caso);
    if (!ok) return;
    await registrarMensaje(f.orden.orden_trabajo, 'nota', pausar ? 'Tomaste el caso: el agente de WhatsApp quedó en pausa.' : 'Devolviste el caso al agente de WhatsApp.');
    await cargarMensajes(f.orden.orden_trabajo);
    await cargar();
  };

  const conteo = useMemo(() => {
    const c = { activos: 0, accion: 0, propuesta: 0, contactando: 0, nuevo: 0, finalizados: 0, recuperadasMes: 0 };
    const mes = hoyBogota().slice(0, 7);
    for (const f of base) {
      if (FINALES.includes(f.estado)) {
        c.finalizados++;
        if (f.estado === 'confirmada' && (f.caso?.actualizado_en ?? '').slice(0, 7) === mes) c.recuperadasMes++;
        continue;
      }
      if (NO_RECUPERABLES.includes(f.motivo)) continue; // no recuperables: no cuentan como trabajo pendiente
      c.activos++;
      if (f.estado === 'respondio') c.accion++;
      if (f.estado === 'propuesta') c.propuesta++;
      if (f.estado === 'contactando') c.contactando++;
      if (f.estado === 'nuevo') c.nuevo++;
    }
    return c;
  }, [base]);

  const conteoMotivo = useMemo(() => {
    const c: Record<string, number> = { recuperables: 0, todos: 0, inmueble_solo: 0, no_contesto: 0, reprogramar: 0, dato_errado: 0, terceros: 0, pospone: 0, desiste: 0, revisar: 0 };
    for (const f of base) {
      if (FINALES.includes(f.estado)) continue;
      c.todos++; c[f.motivo]++;
      if (!NO_RECUPERABLES.includes(f.motivo)) c.recuperables++;
    }
    return c;
  }, [base]);

  const visibles = useMemo(() => base.filter((f) => {
    if (filtroMotivo === 'recuperables' ? NO_RECUPERABLES.includes(f.motivo) : filtroMotivo !== 'todos' && f.motivo !== filtroMotivo) return false;
    switch (filtro) {
      case 'activos': return !FINALES.includes(f.estado);
      case 'accion': return f.estado === 'respondio';
      case 'propuesta': return f.estado === 'propuesta';
      case 'contactando': return f.estado === 'contactando';
      case 'nuevo': return f.estado === 'nuevo';
      case 'finalizados': return FINALES.includes(f.estado);
    }
  }), [base, filtro, filtroMotivo]);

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

  const plantillaWa = (f: Fila) => {
    const hecho: Partial<Record<Motivo, string>> = {
      inmueble_solo: 'estuvimos en su domicilio para realizar una visita técnica, pero no fue posible encontrarle',
      no_contesto: 'intentamos comunicarnos con usted para realizar una visita técnica, pero no fue posible',
      reprogramar: 'quedó pendiente su visita técnica, según usted nos indicó',
      dato_errado: 'no logramos ubicar su domicilio para realizar una visita técnica',
    };
    const fechaCierre = new Date(f.cerradaEn);
    const fmt = (d: Date) => d.toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'long' });
    const cuando = fmt(fechaCierre) === fmt(new Date()) ? 'Hoy' : `El pasado ${fmt(fechaCierre)}`;
    return `¡Buen día! Le contactamos de Gases de Occidente, contratista HLGAS. ${cuando} ${hecho[f.motivo] ?? 'no pudimos realizar su visita técnica'}. ¿Aún desea recibir nuestra visita? Con gusto podemos coordinarla según su disponibilidad.`;
  };

  // Mientras no esté conectada la API de WhatsApp, el mensaje se abre en WhatsApp Web ya escrito y se deja registrado aquí.
  const enviarWhatsApp = async () => {
    if (!filaSel) return;
    const texto = textoMsg.trim();
    if (!texto) { toast.error('Escribe el mensaje antes de enviarlo.'); return; }
    const tel = digitosTel(telSel);
    if (!tel) { toast.error('Esta orden no tiene un celular válido. Agrégalo en la orden.'); return; }
    window.open(`https://wa.me/${tel}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener,noreferrer');
    await handleRegistrar();
  };

  const mensajesRapidos = (f: Fila): { label: string; texto: string }[] => {
    const dir = `${titulo(f.orden.direccion)}${f.orden.barrio ? `, ${titulo(sinCodigo(f.orden.barrio))}` : ''}`;
    return [
      { label: 'Reagendar visita', texto: plantillaWa(f) },
      { label: 'Confirmar dirección', texto: `¡Buen día! Le contactamos de Gases de Occidente, contratista HLGAS. Para dejar lista su visita técnica, ¿nos confirma si la dirección es ${dir}? Si no, con gusto nos indica la correcta. ¡Gracias!` },
      { label: 'Pedir franja', texto: `¡Buen día! Con gusto programamos su visita. ¿Qué día le queda mejor y en qué franja: en la mañana (8:00 a. m. a 12:00 m.) o en la tarde (12:00 m. a 4:00 p. m.)? Es una hora aproximada de llegada y el técnico le avisará antes de llegar. ¡Gracias!` },
      { label: 'Recordatorio', texto: `¡Buen día! Le contactamos de Gases de Occidente, contratista HLGAS, para recordarle con gusto que sigue pendiente coordinar su visita técnica. Cuando le quede bien, cuéntenos qué día y horario le sirve. ¡Gracias por su paciencia!` },
    ];
  };

  const siguientePaso = (e: EstadoCaso): string => ({
    nuevo: 'Aún no se ha contactado. El primer mensaje ya está redactado: revísalo y envíalo.',
    contactando: 'Esperando la respuesta del usuario. Cuando responda, regístrala aquí.',
    respondio: 'El usuario respondió. Programa la nueva visita.',
    propuesta: 'Cita propuesta. Aprueba y asigna cuando el usuario la confirme.',
    confirmada: 'Visita confirmada y asignada.',
    sin_respuesta: 'Caso cerrado: el usuario no respondió.',
    descartada: 'Caso descartado.',
  }[e]);

  const pill = (e: EstadoCaso) => (
    <span className="inline-flex items-center h-6 px-2.5 rounded-full text-[12px] font-normal whitespace-nowrap" style={{ background: COLOR[e].bg, color: COLOR[e].fg }}>
      {ETIQUETA[e]}
    </span>
  );

  const campoCls = 'w-full h-9 rounded-xl border border-slate-200 bg-white px-3 text-[13px] text-slate-800 outline-none focus:border-[#0F2A5C] focus:ring-2 focus:ring-[#0F2A5C]/10';
  const btnGhost = 'h-9 px-3.5 rounded-xl border border-slate-200 bg-white text-[13px] font-medium text-slate-700 hover:bg-slate-50 active:scale-[0.98] transition disabled:opacity-50';
  const btnPrimary = 'h-9 px-4 rounded-xl bg-[#0F2A5C] hover:bg-[#163a78] text-white text-[13px] font-semibold active:scale-[0.98] transition disabled:opacity-50';

  const resaltar = (texto: string, evid: string) => {
    const e = evid.trim();
    if (!e) return texto;
    const i = norm(texto).indexOf(norm(e));
    if (i < 0) return texto;
    return (
      <>
        {texto.slice(0, i)}
        <mark className="rounded bg-amber-200/80 px-0.5 text-inherit">{texto.slice(i, i + e.length)}</mark>
        {texto.slice(i + e.length)}
      </>
    );
  };

  const pillMotivo = (m: Motivo) => (
    <span className="inline-flex items-center h-6 px-2.5 rounded-full text-[12px] font-normal whitespace-nowrap" style={{ background: MOTIVO[m].bg, color: MOTIVO[m].fg }}>
      {MOTIVO[m].label}
    </span>
  );

  const FILTROS_MOTIVO: { id: FiltroMotivo; label: string }[] = [
    { id: 'recuperables', label: 'Recuperables' },
    { id: 'inmueble_solo', label: MOTIVO.inmueble_solo.label },
    { id: 'no_contesto', label: MOTIVO.no_contesto.label },
    { id: 'reprogramar', label: MOTIVO.reprogramar.label },
    { id: 'dato_errado', label: MOTIVO.dato_errado.label },
    { id: 'revisar', label: MOTIVO.revisar.label },
    { id: 'terceros', label: MOTIVO.terceros.label },
    { id: 'pospone', label: MOTIVO.pospone.label },
    { id: 'desiste', label: MOTIVO.desiste.label },
    { id: 'todos', label: 'Todos' },
  ];

  const colorHist = (estado: string) =>
    estado === 'Efectiva' ? '#16A34A' : estado === 'Cancelada' || estado === 'Incumplida' ? '#DC2626' : estado === 'Pendiente' || estado === 'Programada' ? '#1D4ED8' : '#94A3B8';

  const titular = filaSel ? (titulo(filaSel.contacto.nombre) || titulo(filaSel.orden.direccion) || 'Titular sin registrar') : '';
  const cerrado = filaSel ? FINALES.includes(filaSel.estado) : false;
  const destacaCita = !!filaSel && (filaSel.estado === 'respondio' || filaSel.estado === 'propuesta');

  const campoG = 'w-full h-10 rounded-xl border border-slate-200/80 bg-slate-50 px-3 text-[14px] text-slate-700 placeholder:text-slate-400 outline-none transition focus:border-[#0F2A5C]/50 focus:bg-white focus:ring-4 focus:ring-[#0F2A5C]/10';
  const btnGhostG = 'h-10 px-4 rounded-xl border border-slate-200/80 bg-white text-[14px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-800 active:scale-[0.98] transition disabled:opacity-50';
  const btnPrimaryG = 'h-10 px-5 rounded-xl bg-[#1B3A73] hover:bg-[#244A8E] text-white text-[14px] font-medium shadow-[0_1px_2px_rgba(15,42,92,0.25)] active:scale-[0.98] transition disabled:opacity-50';

  const iniciales = (n: string) => (n.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('') || '?');
  const diaClave = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
  const diaEtiqueta = (iso: string) => {
    const k = diaClave(iso);
    if (k === diaClave(new Date().toISOString())) return 'Hoy';
    if (k === diaClave(new Date(Date.now() - 86400000).toISOString())) return 'Ayer';
    return new Date(iso).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'long' });
  };

  const numerosConv = Array.from(new Set(mensajes.map((m) => m.telefono).filter((t): t is string => !!t)));
  const mensajesVis = filtroNum ? mensajes.filter((m) => m.telefono === filtroNum) : mensajes;

  const itemLista = (f: Fila) => {
    const sel = f.orden.orden_trabajo === seleccion;
    const atencion = f.estado === 'respondio';
    const dias = Math.floor((Date.now() - new Date(f.cerradaEn).getTime()) / 86400000);
    const quedan = MAX_DIAS - dias;
    const gestion = f.caso && (f.caso.intentos > 0 || f.caso.responsable)
      ? `${f.caso.intentos > 0 ? `${f.caso.intentos} ${f.caso.intentos === 1 ? 'intento' : 'intentos'} · ` : ''}último ${haceDias(f.caso.actualizado_en)}`
      : '';
    return (
      <li key={f.orden.orden_trabajo} className="px-2.5 py-1">
        <button type="button" onClick={() => setSeleccion(f.orden.orden_trabajo)} aria-current={sel ? 'true' : undefined}
          className={`w-full text-left px-4 py-3.5 rounded-2xl border transition outline-none focus-visible:ring-4 focus-visible:ring-[#0F2A5C]/15 active:scale-[0.99] ${sel ? 'bg-white border-[#0F2A5C]/25 shadow-[0_2px_10px_rgba(15,42,92,0.10)] ring-1 ring-[#0F2A5C]/10' : atencion ? 'bg-[#FFF9E6] border-amber-200/70 hover:border-amber-300' : 'bg-white/80 border-transparent hover:bg-white hover:shadow-[0_1px_4px_rgba(15,42,92,0.08)]'}`}>
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-[14.5px] font-medium text-slate-700 truncate">{titulo(f.orden.direccion) || titulo(f.contacto.nombre) || 'Sin dirección'}</span>
            <span className="text-[12.5px] text-slate-400 tabular-nums whitespace-nowrap" title={fechaLarga(f.cerradaEn)}>{haceDias(f.cerradaEn)}</span>
          </span>
          <span className="mt-1 block text-[13px] text-slate-500 tabular-nums truncate">
            {f.orden.orden_trabajo}{f.orden.contrato ? ` · Contrato ${f.orden.contrato}` : ''} · {titulo(sinCodigo(f.orden.barrio)) || titulo(f.orden.localidad) || '—'}
          </span>
          <span className="mt-2 flex items-center gap-2 flex-wrap">
            {pillMotivo(f.motivo)}
            {f.estado !== 'nuevo' && pill(f.estado)}
            {f.caso?.ia_urgente && <span className="px-2 py-0.5 rounded-full bg-red-50 text-[12px] font-medium text-red-700">Urgente</span>}
            {f.caso?.ia_estado === 'pasar_admin' ? (
              <span className="px-2 py-0.5 rounded-full bg-amber-50 text-[12px] font-medium text-amber-800">Te toca a ti</span>
            ) : f.caso?.ia_pausada ? (
              <span className="px-2 py-0.5 rounded-full bg-slate-100 text-[12px] text-slate-500">Agente en pausa</span>
            ) : IA_TRABAJANDO.includes(f.caso?.ia_estado ?? '') ? (
              <span className="px-2 py-0.5 rounded-full bg-[#E6F4EA] text-[12px] font-medium text-[#1E7B3A]">Agente gestionando</span>
            ) : elegibleIA(f) ? (
              <span className="px-2 py-0.5 rounded-full bg-[#EEF3FB] text-[12px] text-[#31507F]">Para el agente</span>
            ) : null}
            {!f.contacto.telefonos.some(esMovil) && <span className="text-[12px] text-slate-400">sin celular</span>}
            {gestion && <span className="text-[12px] text-slate-400 truncate">{gestion}</span>}
            {!f.caso && quedan <= 10 && quedan >= 0 && <span className="text-[12px] text-amber-700">Quedan {quedan} d</span>}
          </span>
        </button>
      </li>
    );
  };

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div className="rec-root space-y-3">
      <style>{`
        .rec-ws { height: auto; }
        .rec-root { font-feature-settings: 'cv11','ss01','tnum' 0; -webkit-font-smoothing: antialiased; letter-spacing: -0.003em; }
        .rec-select { appearance: none; -webkit-appearance: none; cursor: pointer;
          background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%2364748B' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
          background-repeat: no-repeat; background-position: right 12px center; background-size: 16px; padding-right: 36px !important;
          text-overflow: ellipsis; transition: background-color .15s, border-color .15s, box-shadow .15s; }
        .rec-select:hover:not(:disabled) { background-color: #fff; border-color: #CBD5E1; }
        .rec-select:disabled { opacity: .55; cursor: not-allowed; }
        @media (min-width: 1280px) { .rec-ws { height: calc(var(--alto-pantalla) - 250px); min-height: 520px; } }
      `}</style>

      <div className="flex items-end justify-between gap-6 flex-wrap">
        <div>
          <h1 className="text-[25px] font-semibold tracking-[-0.02em] text-[#16294F] leading-tight">Recuperación</h1>
          <p className="text-[14px] text-slate-500 mt-1">Órdenes cerradas como incumplidas que aún se pueden ejecutar. El motivo se lee del comentario del técnico.</p>
        </div>
        <div className="flex items-center gap-6">
          {kpis.map((k) => (
            <div key={k.label} className="flex items-baseline gap-1.5">
              <span className="text-[20px] font-medium leading-none tabular-nums" style={{ color: k.color }}>{k.valor}</span>
              <span className="text-[12.5px] text-slate-500">{k.label.toLowerCase()}</span>
            </div>
          ))}
          <button type="button" onClick={cargar} className={btnGhostG} disabled={cargando}>
            {cargando ? 'Actualizando…' : 'Actualizar'}
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white px-5 py-3 flex items-center gap-4 flex-wrap">
        <span className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${agente?.activo ? 'bg-[#E6F4EA] text-[#1E7B3A]' : 'bg-slate-100 text-slate-400'}`} aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="8" width="16" height="11" rx="3" /><path d="M12 4v4M9 13h.01M15 13h.01M9.5 16.2c1.4.9 3.6.9 5 0" /></svg>
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[14.5px] font-medium text-slate-800">Agente de WhatsApp <span className="font-normal text-slate-400">· Gases de Occidente, contratista HLGAS</span></p>
          <p className="text-[13px] text-slate-500">
            {agente === null
              ? 'Falta ejecutar recuperacion_5.sql en Supabase para configurarlo.'
              : !agente.whatsapp_conectado
                ? 'Aún sin conectar con WhatsApp. Atenderá solo «inmueble solo» y «no contestó» de órdenes recepcionadas.'
                : agente.activo
                  ? 'Encendido. Escribe de lunes a sábado en horario permitido y te pasa los casos que necesitan tu decisión.'
                  : 'Apagado. No enviará ningún mensaje.'}
          </p>
        </div>
        <span className="text-[13px] text-slate-500 tabular-nums"><span className="text-[18px] font-medium text-[#16294F]">{elegiblesIA}</span> {elegiblesIA === 1 ? 'caso listo' : 'casos listos'} para el agente</span>
        <button type="button" onClick={alternarAgente} disabled={!agente?.whatsapp_conectado}
          title={agente?.whatsapp_conectado ? '' : 'Disponible cuando WhatsApp esté conectado'}
          className={`h-9 px-4 rounded-xl text-[13.5px] font-medium transition active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed ${agente?.activo ? 'bg-white ring-1 ring-slate-300 text-slate-700 hover:bg-slate-50' : 'bg-[#1B3A73] text-white hover:bg-[#16305F]'}`}>
          {agente?.activo ? 'Apagar agente' : 'Encender agente'}
        </button>
      </div>

      {sinTablas && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13.5px] text-amber-900">
          Falta crear las tablas de seguimiento. Ejecuta <span className="font-semibold">recuperacion.sql</span> en el editor SQL de Supabase; mientras tanto la lista se ve, pero no se puede guardar nada.
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filtrar por estado de la gestión">
          {FILTROS.map((f) => {
            const activo = filtro === f.id;
            return (
              <button key={f.id} type="button" role="tab" aria-selected={activo} onClick={() => setFiltro(f.id)}
                className={`h-9 px-4 rounded-full text-[13.5px] border transition active:scale-[0.97] ${activo ? 'bg-[#E3EAF7] border-[#C9D6EE] text-[#16294F] font-medium' : 'bg-white/70 border-slate-200/80 text-slate-500 hover:bg-white hover:text-slate-700'}`}>
                {f.label} <span className={`tabular-nums ${activo ? 'text-[#16294F]/60' : 'text-slate-400'}`}>{f.n}</span>
              </button>
            );
          })}
        </div>
        <label className="flex items-center gap-2 text-[13px] text-slate-500">
          Motivo
          <select value={filtroMotivo} onChange={(e) => setFiltroMotivo(e.target.value as FiltroMotivo)} aria-label="Filtrar por motivo de cierre"
            className="rec-select h-9 rounded-xl border border-slate-200/80 bg-slate-50 px-3 text-[13.5px] text-slate-700 outline-none focus:border-[#0F2A5C]/50 focus:bg-white focus:ring-4 focus:ring-[#0F2A5C]/10 min-w-[240px]">
            {FILTROS_MOTIVO.map((f) => <option key={f.id} value={f.id}>{f.label} ({conteoMotivo[f.id] ?? 0})</option>)}
          </select>
        </label>
      </div>

      <div className="rec-ws grid gap-3 grid-cols-1 xl:grid-cols-[minmax(300px,360px)_minmax(320px,400px)_minmax(0,1fr)]">
        {/* ── Lista ── */}
        <section className="rounded-2xl border border-slate-200 bg-[#E9EEF5] overflow-hidden flex flex-col min-h-[320px] max-h-[420px] xl:max-h-none" aria-label="Casos">
          <div className="flex-1 min-h-0 overflow-auto scroll-fino py-1.5">
            <ul>
              {visibles.map(itemLista)}
            </ul>
            {!cargando && visibles.length === 0 && <p className="px-4 py-16 text-center text-[14px] text-slate-400">No hay casos en esta vista.</p>}
            {cargando && visibles.length === 0 && <p className="px-4 py-16 text-center text-[14px] text-slate-400">Leyendo los cierres de los técnicos…</p>}
          </div>
          <div className="border-t border-slate-200 bg-[#E1E8F1] px-4 py-2 text-[12.5px] text-slate-600 flex items-center justify-between gap-3">
            <span className="tabular-nums">{visibles.length} {visibles.length === 1 ? 'caso' : 'casos'} · más recientes primero{reSolicitadas > 0 ? ` · ${reSolicitadas} ya re-solicitadas (ocultas)` : ''}</span>
            <span className="flex flex-col items-end gap-0.5">
              {(sinRecepcion > 0 || verSinRecepcion) && (
                <button type="button" onClick={() => setVerSinRecepcion((v) => !v)} className="font-medium text-[#0F2A5C] hover:underline" title="Solo se gestionan las órdenes recepcionadas: el técnico ya entregó el físico y cerró su ciclo.">
                  {verSinRecepcion ? 'Ocultar' : 'Ver'} {sinRecepcion} sin recepcionar
                </button>
              )}
              {antiguas > 0 && (
                <button type="button" onClick={() => setVerAntiguas((v) => !v)} className="font-medium text-[#0F2A5C] hover:underline">
                  {verAntiguas ? 'Ocultar' : 'Ver'} {antiguas} de más de {MAX_DIAS} d
                </button>
              )}
            </span>
          </div>
        </section>

        {!filaSel ? (
          <section className="xl:col-span-2 rounded-2xl border border-slate-200 bg-white flex items-center justify-center min-h-[320px]" aria-label="Detalle del caso">
            <div className="text-center px-10 max-w-md">
              <p className="text-[17px] font-medium text-slate-700">Elige un caso de la lista</p>
              <p className="mt-1.5 text-[14px] leading-relaxed text-slate-400">Verás qué pasó con la orden y el comentario del técnico, y podrás escribirle al usuario y programar la nueva visita sin cambiar de pantalla.</p>
            </div>
          </section>
        ) : (
          <>
            {/* ── Qué pasó ── */}
            <section className="rounded-2xl border border-slate-200 bg-[#E9EEF5] flex flex-col overflow-hidden min-h-[420px]" aria-label="Qué pasó">
              <div className="px-5 pt-4 pb-3.5 bg-[#1B3A73] text-white">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[17px] font-medium tracking-[-0.01em] truncate">{titular}</p>
                    <p className="text-[13px] text-white/70 tabular-nums truncate">Orden {filaSel.orden.orden_trabajo}{filaSel.orden.contrato ? ` · Contrato ${filaSel.orden.contrato}` : ''}</p>
                  </div>
                  {pill(filaSel.estado)}
                </div>
                <p className="mt-1.5 text-[13.5px] text-white/85">{titulo(filaSel.orden.direccion)}{filaSel.orden.barrio ? ` · ${titulo(sinCodigo(filaSel.orden.barrio))}` : ''}</p>
              </div>

              <div className="flex-1 overflow-auto scroll-fino p-3 space-y-3">
                <section aria-label="Qué pasó" className="rounded-2xl bg-white p-5 shadow-[0_1px_2px_rgba(15,42,92,0.05)]">
                  <h3 className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-slate-500">Qué pasó</h3>
                  <div className="mt-2 flex items-center gap-2 flex-wrap">
                    {pillMotivo(filaSel.motivo)}
                    <span className="text-[12.5px] text-slate-400">{ETIQUETA_ORIGEN[filaSel.origen]}</span>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-[14px]">
                    <div><dt className="text-[12.5px] text-slate-400">Técnico que cerró</dt><dd className="text-slate-700">{filaSel.tecnico || 'No registrado'}</dd></div>
                    <div><dt className="text-[12.5px] text-slate-400">Cierre</dt><dd className="text-slate-700 tabular-nums">{fechaLarga(filaSel.cerradaEn)} · {haceDias(filaSel.cerradaEn)}</dd></div>
                    <div className="col-span-2"><dt className="text-[12.5px] text-slate-400">Trabajo</dt><dd className="text-slate-700">{titulo(filaSel.orden.descripcion_del_trabajo) || '—'}</dd></div>
                    <div className="col-span-2">
                      <dt className="text-[12.5px] text-slate-400">Observación inicial de la orden</dt>
                      <dd className="mt-1 rounded-xl bg-[#F8FAFC] ring-1 ring-slate-200/70 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-slate-600 whitespace-pre-wrap [overflow-wrap:anywhere] max-h-40 overflow-auto scroll-fino">
                        {filaSel.orden.observacion_solicitud?.trim() || 'La orden no trae observación.'}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-[12.5px] text-slate-400">Comentario del técnico al cerrar</p>
                  {filaSel.cierre?.comentario?.trim() ? (
                    <blockquote className="mt-1 rounded-xl bg-[#F1F5F9] border-l-[3px] border-[#0F2A5C]/40 px-4 py-3 text-[14px] leading-relaxed text-slate-700 whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {resaltar(filaSel.cierre.comentario.trim(), filaSel.evidencia)}
                    </blockquote>
                  ) : (
                    <p className="mt-1 rounded-xl bg-slate-50 px-4 py-3 text-[14px] text-slate-400">El técnico no dejó comentario. Revisa el historial de la orden.</p>
                  )}
                  {filaSel.origen === 'regla' && filaSel.evidencia && <p className="mt-1.5 text-[12.5px] text-slate-400">Se leyó «{filaSel.evidencia}».</p>}
                  <label className="mt-3 block text-[12.5px] text-slate-400" htmlFor="motivo">¿No es el motivo correcto? Cámbialo</label>
                  <select id="motivo" value={filaSel.motivo} disabled={guardando} onChange={(e) => cambiarMotivo(e.target.value as Motivo)} className={`${campoG} rec-select mt-1`}>
                    {ORDEN_MOTIVOS.map((m) => <option key={m} value={m}>{MOTIVO[m].label} · {MOTIVO[m].ayuda}</option>)}
                  </select>
                </section>

                <section aria-label="Contacto" className="rounded-2xl bg-white p-5 shadow-[0_1px_2px_rgba(15,42,92,0.05)]">
                  <h3 className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-slate-500">Contacto</h3>
                  <p className="mt-2 text-[12.5px] text-slate-400">Titular del servicio</p>
                  <p className="text-[14px] text-slate-700">{titulo(filaSel.contacto.nombre) || 'Sin nombre en la orden'}</p>
                  {filaSel.contacto.atendio && (
                    <p className="mt-1.5 text-[13px] text-slate-500">Atendió la solicitud: <span className="text-slate-700">{titulo(filaSel.contacto.atendio)}</span></p>
                  )}
                  {filaSel.contacto.autorizado && filaSel.contacto.autorizado.toLowerCase() !== filaSel.contacto.nombre.toLowerCase() && (
                    <p className="mt-1 text-[13px] text-slate-500">Autorizado para la visita: <span className="text-slate-700">{titulo(filaSel.contacto.autorizado)}</span></p>
                  )}
                  <p className="mt-3 text-[12.5px] text-slate-400">Teléfonos</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Celular para WhatsApp">
                    {filaSel.contacto.telefonos.length === 0 && <p className="text-[14px] text-slate-400">No hay teléfonos en la orden. Agrega uno abajo.</p>}
                    {filaSel.contacto.telefonos.map((t) => {
                      const movil = esMovil(t);
                      const activo = movil && telSel === t;
                      return (
                        <button key={t} type="button" role="radio" aria-checked={activo} onClick={() => movil && setTelSel(t)}
                          title={movil ? 'Usar para WhatsApp' : 'Teléfono fijo: solo para llamadas'}
                          className={`h-9 px-3 rounded-lg border text-[13px] tabular-nums active:scale-[0.98] transition ${activo ? 'border-[#0F2A5C]/40 bg-[#EEF3FF] text-[#16294F] font-medium' : movil ? 'border-slate-200 text-slate-700 hover:bg-slate-50' : 'border-dashed border-slate-300 text-slate-500 cursor-default'}`}>
                          {formatoTel(t)}
                          <span className="ml-1.5 text-[12px] font-normal text-slate-400">{filaSel.contacto.etiquetas[t] ? filaSel.contacto.etiquetas[t] : movil ? '' : 'fijo'}</span>
                        </button>
                      );
                    })}
                    {!nuevoTel && (
                      <button type="button" onClick={() => setNuevoTel({ numero: '', etiqueta: '' })} disabled={cerrado}
                        className="h-9 px-3 rounded-lg border border-dashed border-[#0F2A5C]/30 text-[13px] text-[#16294F] hover:bg-[#EEF3FF] active:scale-[0.98] transition disabled:opacity-40">
                        + Agregar número
                      </button>
                    )}
                  </div>
                  {nuevoTel && (
                    <div className="mt-2 rounded-xl bg-slate-50 p-3 space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[12.5px] text-slate-500" htmlFor="ntn">Número</label>
                          <input id="ntn" inputMode="tel" autoFocus value={nuevoTel.numero} onChange={(e) => setNuevoTel({ ...nuevoTel, numero: e.target.value })} placeholder="Ej. 3001234567" className={`${campoG} mt-1`} />
                        </div>
                        <div>
                          <label className="text-[12.5px] text-slate-500" htmlFor="nte">De quién es <span className="text-slate-400">(opcional)</span></label>
                          <input id="nte" value={nuevoTel.etiqueta} onChange={(e) => setNuevoTel({ ...nuevoTel, etiqueta: e.target.value })} placeholder="Ej. hija, vecina" className={`${campoG} mt-1`} />
                        </div>
                      </div>
                      <div className="flex justify-end gap-2">
                        <button type="button" className={btnGhostG} onClick={() => setNuevoTel(null)} disabled={guardando}>Cancelar</button>
                        <button type="button" className={btnPrimaryG} onClick={agregarTelefono} disabled={guardando}>Guardar número</button>
                      </div>
                    </div>
                  )}
                </section>

                <section aria-label="Historial de la orden" className="rounded-2xl bg-white p-5 shadow-[0_1px_2px_rgba(15,42,92,0.05)]">
                  <h3 className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-slate-500">Historial de la orden</h3>
                  {cargandoHist && historial.length === 0 && <p className="mt-2 text-[14px] text-slate-400">Cargando…</p>}
                  {!cargandoHist && historial.length === 0 && <p className="mt-2 text-[14px] text-slate-400">Esta orden no tiene movimientos registrados.</p>}
                  <ol className="mt-2">
                    {historial.map((h, i) => (
                      <li key={i} className="relative pl-5 pb-3 last:pb-0">
                        {i < historial.length - 1 && <span className="absolute left-[4px] top-3 bottom-0 w-px bg-slate-200" aria-hidden="true" />}
                        <span className="absolute left-0 top-[6px] w-[9px] h-[9px] rounded-full" style={{ background: colorHist(h.estado) }} aria-hidden="true" />
                        <p className="text-[14px] text-slate-800"><span className="font-medium">{h.estado === 'Cancelada' ? 'Incumplida' : h.estado}</span>{h.quien ? <span className="text-slate-500"> · {h.quien}</span> : null}</p>
                        <p className="text-[12.5px] text-slate-400 tabular-nums">{fechaLarga(h.fecha)}</p>
                        {h.comentario?.trim() && h.comentario.trim() !== filaSel.cierre?.comentario?.trim() && <p className={`mt-0.5 text-[13px] leading-snug text-slate-600 whitespace-pre-wrap [overflow-wrap:anywhere] ${h.comentario.trim().startsWith('RECUPERACIÓN') ? '' : 'line-clamp-4'}`}>{h.comentario.trim()}</p>}
                      </li>
                    ))}
                  </ol>
                </section>
              </div>
            </section>

            {/* ── Conversación ── */}
            <section className="rounded-2xl border border-slate-200 bg-[#F0F2F5] flex flex-col overflow-hidden min-h-[520px]" aria-label="Conversación con el usuario">
              <div className="px-5 py-3 bg-[#1B3A73] text-white flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-11 h-11 rounded-full bg-white/15 ring-1 ring-white/25 flex items-center justify-center text-[15px] font-semibold shrink-0" aria-hidden="true">{iniciales(titular)}</span>
                  <div className="min-w-0">
                    <h2 className="text-[16px] font-medium leading-tight tracking-[-0.01em] truncate">{titular}</h2>
                    <p className="text-[13px] text-white/70 leading-snug truncate">{telSel ? `WhatsApp ${telSel}` : 'Sin celular registrado'} · {siguientePaso(filaSel.estado)}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0 relative">
                  <button type="button" onClick={abrirPanelCita} disabled={guardando || cerrado}
                    className={`h-10 px-4 rounded-xl text-[14px] font-semibold active:scale-[0.98] transition disabled:opacity-50 ${destacaCita ? 'bg-[#25D366] text-[#073B1D] hover:bg-[#3EE37B]' : 'bg-white/10 text-white ring-1 ring-white/25 hover:bg-white/20'}`}>
                    {panelCita ? 'Ocultar cita' : filaSel.estado === 'propuesta' ? 'Aprobar y asignar' : 'Programar nueva visita'}
                  </button>
                  <button type="button" onClick={() => setMenuAcc((v) => !v)} disabled={guardando || cerrado} aria-label="Más acciones" aria-expanded={menuAcc}
                    className="w-10 h-10 rounded-xl text-white hover:bg-white/15 active:scale-95 transition disabled:opacity-40 flex items-center justify-center">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" /></svg>
                  </button>
                  {menuAcc && (
                    <>
                      <div className="fixed inset-0 z-20" onMouseDown={() => setMenuAcc(false)} aria-hidden="true" />
                      <div role="menu" className="absolute right-0 top-full mt-1.5 z-30 w-60 rounded-xl bg-white text-slate-700 ring-1 ring-slate-200 shadow-lg py-1">
                        <button type="button" role="menuitem" className="w-full text-left px-4 py-2.5 text-[14px] hover:bg-slate-50"
                          onClick={() => { setMenuAcc(false); abrirCierre('sin_respuesta'); }}>
                          Cerrar: sin respuesta
                        </button>
                        <button type="button" role="menuitem" className="w-full text-left px-4 py-2.5 text-[14px] hover:bg-slate-50"
                          onClick={() => { setMenuAcc(false); abrirCierre('descartada'); }}>
                          Descartar el caso
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>

              <div className="px-5 py-2 bg-white border-b border-slate-200 flex items-center gap-2 flex-wrap">
                <span className="text-[12px] font-medium uppercase tracking-[0.06em] text-slate-400 mr-1">Gestión interna</span>
                {([['llamada', 'Registrar llamada'], ['entrante', 'Registrar respuesta del usuario'], ['nota', 'Nota interna']] as ['llamada' | 'entrante' | 'nota', string][]).map(([m, l]) => (
                  <button key={m} type="button" onClick={() => { setTextoInterno(''); setModalInterno(m); }} disabled={cerrado}
                    className="h-8 px-3 rounded-lg bg-slate-100 text-[13px] text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 active:scale-[0.98] transition disabled:opacity-40">
                    {l}
                  </button>
                ))}
                {filaSel.caso && !filaSel.caso.ia_pausada && (IA_TRABAJANDO.includes(filaSel.caso.ia_estado ?? '') || filaSel.caso.ia_estado === 'pasar_admin') && (
                  <button type="button" onClick={() => cambiarAgenteEnCaso(filaSel, true)}
                    className="h-8 px-3 rounded-lg bg-[#FFF5C4] text-[13px] text-[#54470C] hover:bg-[#FBEDA0] active:scale-[0.98] transition">
                    Tomar el caso (pausar agente)
                  </button>
                )}
                {filaSel.caso?.ia_pausada && (
                  <button type="button" onClick={() => cambiarAgenteEnCaso(filaSel, false)}
                    className="h-8 px-3 rounded-lg bg-[#E6F4EA] text-[13px] text-[#1E7B3A] hover:bg-[#D3EBDA] active:scale-[0.98] transition">
                    Devolver al agente
                  </button>
                )}
                <span className="ml-auto text-[12px] text-slate-400">El usuario no ve nada de esto</span>
              </div>

              {numerosConv.length >= 2 && (
                <div className="px-5 py-2 bg-[#F8FAFC] border-b border-slate-200 flex items-center gap-2 flex-wrap" role="radiogroup" aria-label="Ver la conversación de un número">
                  <span className="text-[12px] font-medium uppercase tracking-[0.06em] text-slate-400 mr-1">Ver</span>
                  {[['', 'Todos los números'], ...numerosConv.map((t) => [t, `${formatoTel(t)}${filaSel.contacto.etiquetas[t] ? ` · ${filaSel.contacto.etiquetas[t]}` : ''}`])].map(([v, l]) => (
                    <button key={v || 'todos'} type="button" role="radio" aria-checked={filtroNum === v} onClick={() => setFiltroNum(v)}
                      className={`h-8 px-3 rounded-full text-[13px] tabular-nums transition active:scale-[0.97] ${filtroNum === v ? 'bg-[#E3EAF7] text-[#16294F] font-medium ring-1 ring-[#C9D6EE]' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:text-slate-900'}`}>
                      {l}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex-1 min-h-0 overflow-auto scroll-fino px-6 py-4" style={{ backgroundColor: '#EFEAE2', backgroundImage: 'radial-gradient(rgba(11,20,26,0.045) 1.2px, transparent 1.2px)', backgroundSize: '20px 20px' }}>
                <div className="mx-auto max-w-[760px] min-h-full flex flex-col gap-1.5">
                  {mensajes.length === 0 && (
                    <div className="m-auto text-center px-6 py-4 rounded-2xl bg-[#FFF5C4] text-[#54470C] max-w-sm shadow-sm">
                      <p className="text-[14.5px] font-medium">Todavía no hay mensajes</p>
                      <p className="mt-1 text-[13.5px] leading-snug">Revisa el mensaje de abajo y envíalo. Lo que escribas y lo que responda el usuario quedará aquí.</p>
                    </div>
                  )}
                  {mensajesVis.map((m, i) => {
                    const nuevoDia = i === 0 || diaClave(mensajesVis[i - 1].creado_en) !== diaClave(m.creado_en);
                    const sal = m.tipo === 'saliente';
                    return (
                      <div key={m.id} className="flex flex-col">
                        {nuevoDia && <span className="self-center my-2 px-3 py-1 rounded-lg bg-white/90 text-[12.5px] text-slate-500 shadow-sm">{diaEtiqueta(m.creado_en)}</span>}
                        {m.tipo === 'nota' && esLlamada(m.texto) ? (
                          <div className="self-center max-w-[88%] rounded-xl bg-white px-4 py-2.5 text-[14px] text-slate-700 shadow-sm ring-1 ring-slate-200/70 flex gap-3 items-start">
                            <span className="mt-0.5 w-7 h-7 rounded-full bg-[#E6F4EA] text-[#1E7B3A] flex items-center justify-center shrink-0" aria-hidden="true">
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25c1.1.37 2.3.57 3.6.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.5.57 3.6a1 1 0 0 1-.25 1z" /></svg>
                            </span>
                            <div className="min-w-0">
                              <p className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-slate-400">Llamada</p>
                              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.texto.replace(/^Llamada al /, 'Al ')}</p>
                              <p className="mt-0.5 text-[12px] tabular-nums text-slate-400 text-right">{horaCorta(m.creado_en)}{m.autor ? ` · ${nombreDeCorreo(m.autor)}` : ''}</p>
                            </div>
                          </div>
                        ) : m.tipo === 'nota' ? (
                          <div className="self-center max-w-[88%] rounded-xl bg-[#FFF5C4] px-4 py-2 text-[14px] text-[#54470C] shadow-sm">
                            <p className="text-[11.5px] font-semibold uppercase tracking-wide text-[#8A7410]">Nota interna</p>
                            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.texto}</p>
                            <p className="mt-0.5 text-[12px] tabular-nums text-[#8A7410] text-right">{horaCorta(m.creado_en)}{m.autor ? ` · ${nombreDeCorreo(m.autor)}` : ''}</p>
                          </div>
                        ) : (
                          <div className={`max-w-[78%] px-3.5 pt-2 pb-1.5 text-[15px] leading-[1.4] shadow-[0_1px_1px_rgba(11,20,26,0.13)] ${sal ? 'self-end bg-[#D9FDD3] text-[#111B21] rounded-xl rounded-tr-sm' : 'self-start bg-white text-[#111B21] rounded-xl rounded-tl-sm'}`}>
                            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.texto}</p>
                            <p className="mt-0.5 text-[11.5px] tabular-nums text-[#667781] text-right leading-none">
                              {m.telefono ? `${sal ? 'a' : 'desde'} ${formatoTel(m.telefono)} · ` : ''}{horaCorta(m.creado_en)}{m.autor && sal ? ` · ${nombreDeCorreo(m.autor)}` : ''}{sal ? <span className="ml-1 text-[#53BDEB]" aria-label="Enviado">✓✓</span> : null}
                            </p>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <div ref={finMensajes} />
                </div>
              </div>

              {panelCita && (
                <div className="px-6 py-4 border-t border-slate-200 bg-white">
                  <div className="mx-auto max-w-[760px] space-y-3">
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="text-[13px] text-slate-500" htmlFor="cf">Fecha de la visita</label>
                        <input id="cf" type="date" min={hoyBogota()} value={citaFecha} onChange={(e) => setCitaFecha(e.target.value)} className={`${campoG} mt-1`} />
                      </div>
                      <div>
                        <label className="text-[13px] text-slate-500" htmlFor="cfr">Franja</label>
                        <select id="cfr" value={citaFranja} onChange={(e) => setCitaFranja(e.target.value)} className={`${campoG} rec-select mt-1`}>
                          {FRANJAS.map((f) => <option key={f}>{f}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="text-[13px] text-slate-500" htmlFor="ct">Técnico</label>
                        <select id="ct" value={citaTecnico} onChange={(e) => setCitaTecnico(e.target.value)} className={`${campoG} rec-select mt-1`}>
                          <option value="">Elige un técnico…</option>
                          {tecnicos.map((t) => {
                            const n = cargaTec[t.id_usuario] ?? 0;
                            return <option key={t.id_usuario} value={t.id_usuario}>{t.nombre} · {n}/{CAPACIDAD}{n >= CAPACIDAD ? ' (lleno)' : ''}</option>;
                          })}
                        </select>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={aprobarYAsignar} disabled={guardando} className={`${btnPrimaryG} flex-1`}>Aprobar y asignar</button>
                      <button type="button" onClick={registrarPropuesta} disabled={guardando} className={btnGhostG}>Solo proponer</button>
                    </div>
                  </div>
                </div>
              )}

              <div className="px-5 pt-3 pb-3 bg-[#F0F2F5] border-t border-slate-200">
                <div className="mx-auto max-w-[760px] space-y-2">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2 text-[13px] font-medium text-[#1E7B3A]">
                      <span className="w-2 h-2 rounded-full bg-[#25D366]" aria-hidden="true" />
                      Mensaje para el usuario · WhatsApp
                      {filaSel.contacto.telefonos.filter(esMovil).length > 1 ? (
                        <select value={telSel} onChange={(e) => setTelSel(e.target.value)} aria-label="Número de WhatsApp" className="rec-select h-8 rounded-full border-0 bg-white px-3 text-[13px] font-normal text-slate-700 outline-none focus:ring-4 focus:ring-[#0F2A5C]/10">
                          {filaSel.contacto.telefonos.filter(esMovil).map((t) => <option key={t} value={t}>{formatoTel(t)}{filaSel.contacto.etiquetas[t] ? ` · ${filaSel.contacto.etiquetas[t]}` : ''}</option>)}
                        </select>
                      ) : <span className="font-normal text-slate-500 tabular-nums">{telSel ? formatoTel(telSel) : 'sin celular'}</span>}
                    </div>
                    <div className="flex flex-wrap gap-1.5" aria-label="Mensajes rápidos">
                      {mensajesRapidos(filaSel).map((q) => (
                        <button key={q.label} type="button" onClick={() => setTextoMsg(q.texto)}
                          className="h-8 px-3 rounded-full bg-white ring-1 ring-slate-200 text-[13px] text-slate-600 hover:ring-slate-300 hover:text-slate-900 active:scale-[0.97] transition">
                          {q.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-end gap-2">
                    <textarea value={textoMsg} onChange={(e) => setTextoMsg(e.target.value)} rows={3} aria-label="Mensaje para el usuario"
                      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); enviarWhatsApp(); } }}
                      placeholder="Escribe un mensaje"
                      className="flex-1 resize-none rounded-2xl border-0 bg-white px-4 py-3 text-[15px] leading-[1.45] text-slate-800 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-[#25D366]/40" />
                    <button type="button" disabled={guardando || !telSel} aria-label="Enviar por WhatsApp" onClick={() => enviarWhatsApp()}
                      className="w-12 h-12 rounded-full bg-[#25D366] hover:bg-[#1FBA59] text-white flex items-center justify-center shrink-0 active:scale-95 transition disabled:opacity-40 shadow-sm">
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3.4 20.4 21 12 3.4 3.6l-.01 6.5L15 12 3.39 13.9z" /></svg>
                    </button>
                  </div>
                  <p className="text-[12.5px] text-slate-500 px-1">
                    {telSel ? `Este mensaje lo recibirá el usuario. Abre WhatsApp con el ${telSel} y queda registrado` : 'Esta orden no tiene celular'} · Ctrl + Enter
                  </p>
                </div>
              </div>
            </section>
          </>
        )}
      </div>

      {modalInterno && filaSel && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Gestión interna">
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]" onMouseDown={() => !guardando && setModalInterno(null)} />
          <div className="relative w-full max-w-[520px] rounded-3xl bg-white shadow-[0_20px_60px_rgba(15,42,92,0.25)] overflow-hidden">
            <div className="px-6 py-2.5 bg-[#FFF5C4] text-[#54470C] text-[12.5px] font-medium">Interno · el usuario no recibe nada</div>
            <div className="p-6">
              <h3 className="text-[18px] font-medium tracking-[-0.01em] text-[#16294F]">
                {modalInterno === 'llamada' ? 'Registrar una llamada' : modalInterno === 'entrante' ? 'Registrar la respuesta del usuario' : 'Nota interna'}
              </h3>
              <p className="mt-1 text-[13.5px] leading-relaxed text-slate-500">
                {modalInterno === 'llamada' ? 'Queda en el historial con tu nombre y la hora, y cuenta como un intento de contacto.'
                  : modalInterno === 'entrante' ? 'Pega lo que el usuario respondió (por WhatsApp o por otro medio). El caso pasará a "Requieren acción".'
                  : 'Una anotación para el equipo. Solo la ven los administradores.'}
              </p>
              {modalInterno === 'llamada' && (
                <>
                  <label className="mt-4 block text-[12.5px] text-slate-500" htmlFor="lnum">Número al que llamaste</label>
                  <select id="lnum" value={telLlamada} onChange={(e) => setTelLlamada(e.target.value)} className={`${campoG} rec-select mt-1`}>
                    {filaSel.contacto.telefonos.length === 0 && <option value="">Sin número</option>}
                    {filaSel.contacto.telefonos.map((t) => <option key={t} value={t}>{formatoTel(t)}{filaSel.contacto.etiquetas[t] ? ` · ${filaSel.contacto.etiquetas[t]}` : ''}{esMovil(t) ? '' : ' · fijo'}</option>)}
                  </select>
                  <label className="mt-3 block text-[12.5px] text-slate-500" htmlFor="lres">Resultado</label>
                  <select id="lres" value={llamadaResultado} onChange={(e) => setLlamadaResultado(e.target.value)} className={`${campoG} rec-select mt-1`}>
                    {RESULTADOS_LLAMADA.map((r) => <option key={r.texto} value={r.texto}>{r.texto}</option>)}
                  </select>
                </>
              )}
              {modalInterno === 'entrante' && (
                <>
                  <label className="mt-4 block text-[12.5px] text-slate-500" htmlFor="lent">¿Desde qué número respondió?</label>
                  <select id="lent" value={telEntrante} onChange={(e) => setTelEntrante(e.target.value)} className={`${campoG} rec-select mt-1`}>
                    {filaSel.contacto.telefonos.map((t) => <option key={t} value={t}>{formatoTel(t)}{filaSel.contacto.etiquetas[t] ? ` · ${filaSel.contacto.etiquetas[t]}` : ''}</option>)}
                    <option value="">No sé</option>
                  </select>
                </>
              )}
              <label className="mt-3 block text-[12.5px] text-slate-500" htmlFor="ltxt">
                {modalInterno === 'llamada' ? 'Qué se habló (opcional)' : modalInterno === 'entrante' ? 'Respuesta del usuario' : 'Nota'}
              </label>
              <textarea id="ltxt" rows={3} value={textoInterno} onChange={(e) => setTextoInterno(e.target.value)} autoFocus={modalInterno !== 'llamada'}
                className="mt-1 w-full resize-none rounded-xl border border-slate-200/80 bg-slate-50 px-3 py-2.5 text-[14px] text-slate-700 placeholder:text-slate-400 outline-none transition focus:border-[#0F2A5C]/50 focus:bg-white focus:ring-4 focus:ring-[#0F2A5C]/10" />
              <div className="mt-5 flex justify-end gap-2">
                <button type="button" className={btnGhostG} onClick={() => setModalInterno(null)} disabled={guardando}>Cancelar</button>
                <button type="button" className={btnPrimaryG} onClick={() => handleRegistrar(modalInterno, textoInterno)} disabled={guardando}>
                  {guardando ? 'Guardando…' : modalInterno === 'llamada' ? 'Registrar llamada' : modalInterno === 'entrante' ? 'Guardar respuesta' : 'Guardar nota'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {cierreModal && filaSel && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={cierreModal === 'sin_respuesta' ? 'Cerrar caso sin respuesta' : 'Descartar caso'}>
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]" onMouseDown={() => !guardando && setCierreModal(null)} />
          <div className="relative w-full max-w-[520px] rounded-3xl bg-white p-6 shadow-[0_20px_60px_rgba(15,42,92,0.25)]">
            <h3 className="text-[18px] font-medium tracking-[-0.01em] text-[#16294F]">{cierreModal === 'sin_respuesta' ? 'Cerrar el caso sin respuesta' : 'Descartar el caso'}</h3>
            <p className="mt-1 text-[13.5px] leading-relaxed text-slate-500">
              Se escribirá un informe completo en el historial de la orden {filaSel.orden.orden_trabajo}: el cierre del técnico, los mensajes enviados con su hora y número, las respuestas y el resultado. La orden seguirá cancelada.
            </p>
            <label className="mt-4 block text-[12.5px] text-slate-500" htmlFor="cmot">Motivo</label>
            <select id="cmot" value={cierreMotivo} onChange={(e) => setCierreMotivo(e.target.value)} className={`${campoG} rec-select mt-1`}>
              {MOTIVOS_CIERRE[cierreModal].map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <label className="mt-3 block text-[12.5px] text-slate-500" htmlFor="cdet">Detalle adicional <span className="text-slate-400">(opcional)</span></label>
            <textarea id="cdet" rows={3} value={cierreDetalle} onChange={(e) => setCierreDetalle(e.target.value)} placeholder="Ej. Se escribió dos veces por WhatsApp y no hubo respuesta en 48 horas."
              className="mt-1 w-full resize-none rounded-xl border border-slate-200/80 bg-slate-50 px-3 py-2.5 text-[14px] text-slate-700 placeholder:text-slate-400 outline-none transition focus:border-[#0F2A5C]/50 focus:bg-white focus:ring-4 focus:ring-[#0F2A5C]/10" />
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className={btnGhostG} onClick={() => setCierreModal(null)} disabled={guardando}>Cancelar</button>
              <button type="button" className={btnPrimaryG} onClick={confirmarCierre} disabled={guardando}>{guardando ? 'Guardando…' : cierreModal === 'sin_respuesta' ? 'Cerrar y registrar' : 'Descartar y registrar'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
