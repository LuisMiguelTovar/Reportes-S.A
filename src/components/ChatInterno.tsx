'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { pedirAbrirOrden } from '@/lib/smartflex';

// Roles que pueden usar el chat. Para incluir a los supervisores: ['Admin', 'Supervisor']
// (y cambiar también chat_es_admin() en chat_interno.sql).
const ROLES_CHAT = ['Admin'];
const MAX_ARCHIVO = 10 * 1024 * 1024;
const PAGINA = 60;
const EXT_PERMITIDAS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt', 'ppt', 'pptx', 'zip', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic'];
const ACCEPT = 'image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.ppt,.pptx,.zip';
const RAPIDAS = ['👍', '✅', '👀', '❤️', '😂', '🙏'];
const EMOJIS: { nombre: string; lista: string[] }[] = [
  { nombre: 'Caras', lista: ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '🙂', '😉', '😊', '😍', '😘', '😎', '🤔', '😐', '😴', '😬', '🙄', '😮', '😢', '😭', '😡', '🤯', '🥳', '🤝', '😇', '🥲'] },
  { nombre: 'Gestos', lista: ['👍', '👎', '👏', '🙌', '🙏', '💪', '👌', '✌️', '🤞', '👋', '🤙', '👀', '🫡', '🤷', '🙋', '🤦', '💬', '❤️', '🔥', '⭐', '✨', '🎉', '💯', '✅', '❌', '⚠️', '❓', '❗'] },
  { nombre: 'Trabajo', lista: ['📋', '📝', '📌', '📎', '📞', '📱', '💻', '🖥️', '📧', '📅', '⏰', '⏳', '🔧', '🛠️', '🔥', '🚚', '🚗', '🏠', '🏢', '📍', '🗺️', '📷', '📄', '📊', '📈', '🔔', '🔒', '🔑'] },
  { nombre: 'Otros', lista: ['☕', '🍕', '🍔', '🎂', '🍀', '🌞', '🌧️', '⚡', '💡', '🎯', '🏆', '🚀', '🐶', '🐱', '🌹', '🎁', '💰', '🧾', '🆗', '🆕', '🔄', '➡️', '⬆️', '⬇️', '🟢', '🟡', '🔴', '🔵'] },
];
export const EVENTO_CHAT_NO_LEIDOS = 'hlgas:chat-no-leidos';
export const EVENTO_CHAT_ABRIR = 'hlgas:chat-abrir';

type Persona = { id_usuario: string; nombre: string };
type Canal = { id: string; tipo: 'general' | 'directo'; clave: string };
type Mensaje = {
  id: string;
  canal_id: string;
  autor_id: string;
  autor_nombre: string | null;
  texto: string | null;
  adjunto_ruta: string | null;
  adjunto_nombre: string | null;
  adjunto_tipo: string | null;
  creado_en: string;
  responde_a?: string | null;
  editado_en?: string | null;
  eliminado_en?: string | null;
};
type MensajeUI = Mensaje & { _estado?: 'enviando' | 'fallido'; _archivo?: File; _urlLocal?: string };
type Reacciones = Record<string, Record<string, string[]>>;
type Resumen = { ultimo: Mensaje | null; noLeidos: number };
type Activo = { canal: Canal; titulo: string };
type Visor = { url: string; nombre: string; tipo: string; local: boolean; revocar?: boolean };
type Sugerencia = { orden_trabajo: string; contrato: string | null; direccion: string | null; barrio: string | null; estado: string };
type ModoScroll = 'fondo' | 'suave' | 'ancla' | 'divisor' | null;

const titulo = (s?: string | null) =>
  String(s ?? '').trim().toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase());
const iniciales = (s: string) =>
  s.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
const hora = (f: string) =>
  new Date(f).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: 'numeric', minute: '2-digit', hour12: true });
const claveDia = (f: string) => new Date(f).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
const etiquetaDia = (f: string) => {
  const k = claveDia(f);
  if (k === claveDia(new Date().toISOString())) return 'Hoy';
  if (k === claveDia(new Date(Date.now() - 86400000).toISOString())) return 'Ayer';
  return new Date(f).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'long' });
};
const corto = (m: Mensaje | null) =>
  !m ? '' : m.eliminado_en ? 'Mensaje eliminado' : m.texto?.trim() ? m.texto.trim() : m.adjunto_nombre ? `Archivo: ${m.adjunto_nombre}` : '';
const idUnico = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
const nombreSeguro = (n: string) => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80);
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const PALETA: [string, string][] = [['#E0ECFF', '#1D4ED8'], ['#DCFCE7', '#166534'], ['#FEF3C7', '#92400E'], ['#EDE9FE', '#5B21B6'], ['#FCE7F3', '#9D174D'], ['#CFFAFE', '#155E75']];
const colorDe = (nombre: string): [string, string] => {
  let h = 0;
  for (let i = 0; i < nombre.length; i++) h = (h * 31 + nombre.charCodeAt(i)) >>> 0;
  return PALETA[h % PALETA.length];
};
const MIN_GRUPO_MS = 5 * 60 * 1000;
const mismoGrupo = (a: { autor_id: string; creado_en: string } | undefined, b: { autor_id: string; creado_en: string }) =>
  !!a && a.autor_id === b.autor_id && claveDia(a.creado_en) === claveDia(b.creado_en) && Math.abs(new Date(b.creado_en).getTime() - new Date(a.creado_en).getTime()) < MIN_GRUPO_MS;
const tablaNoExiste = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || /chat_/i.test(e.message ?? ''));
const faltaParte2 = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === '42703' || e.code === 'PGRST204' || e.code === '42501' || e.code === '42P01' || e.code === 'PGRST205' || /eliminado_en|editado_en|responde_a|chat_reacciones/i.test(e.message ?? ''));
const esPdf = (tipo?: string | null, nombre?: string | null) => tipo === 'application/pdf' || /\.pdf$/i.test(nombre ?? '');
const RE_TOKENS = /(https?:\/\/[^\s<]+|#?\b\d{9}\b|#\d{5,8}\b|\b[Cc]ontrato\s+\d{5,8}\b)/;

const ajustarAlto = (el: HTMLTextAreaElement) => {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 104)}px`;
};

export default function ChatInterno() {
  const { user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  const [me, setMe] = useState<Persona | null>(null);
  const [otros, setOtros] = useState<Persona[]>([]);
  const [canales, setCanales] = useState<Canal[]>([]);
  const [resumen, setResumen] = useState<Record<string, Resumen>>({});
  const [faltaSql, setFaltaSql] = useState(false);
  const [filtroLista, setFiltroLista] = useState('');
  const [permisoNotif, setPermisoNotif] = useState<NotificationPermission | 'no'>('no');

  const [abierto, setAbierto] = useState(false);
  const [activo, setActivo] = useState<Activo | null>(null);
  const [mensajes, setMensajes] = useState<MensajeUI[]>([]);
  const [reacc, setReacc] = useState<Reacciones>({});
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [hayMas, setHayMas] = useState(false);
  const [cargandoMas, setCargandoMas] = useState(false);
  const [divisorDesde, setDivisorDesde] = useState<string | null>(null);
  const [lejos, setLejos] = useState(false);
  const [nuevosAbajo, setNuevosAbajo] = useState(0);
  const [anuncio, setAnuncio] = useState('');

  const [texto, setTexto] = useState('');
  const [archivo, setArchivo] = useState<File | null>(null);
  const [respondiendo, setRespondiendo] = useState<MensajeUI | null>(null);
  const [editando, setEditando] = useState<MensajeUI | null>(null);
  const [reaccionando, setReaccionando] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState<{ abierta: boolean; q: string; idx: number }>({ abierta: false, q: '', idx: 0 });
  const [consultaHash, setConsultaHash] = useState<string | null>(null);
  const [sugerencias, setSugerencias] = useState<Sugerencia[]>([]);
  const [idxSug, setIdxSug] = useState(0);

  const [ampliado, setAmpliado] = useState(false);
  const [emojis, setEmojis] = useState(false);
  const [catEmoji, setCatEmoji] = useState(0);
  const [arrastrando, setArrastrando] = useState(false);
  const [vistaPrevia, setVistaPrevia] = useState<string | null>(null);
  const [urlLocal, setUrlLocal] = useState<string | null>(null);
  const [visor, setVisor] = useState<Visor | null>(null);
  const [descargando, setDescargando] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const emojiRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputArchivoRef = useRef<HTMLInputElement>(null);
  const inputBusquedaRef = useRef<HTMLInputElement>(null);
  const modoScroll = useRef<ModoScroll>(null);
  const alturaPrevia = useRef(0);
  const pegado = useRef(true);
  const refs = useRef({ abierto: false, activo: null as Activo | null, me: null as Persona | null, canales: [] as Canal[] });
  useEffect(() => { refs.current = { abierto, activo, me, canales }; }, [abierto, activo, me, canales]);

  const totalNoLeidos = useMemo(() => Object.values(resumen).reduce((a, r) => a + r.noLeidos, 0), [resumen]);

  // ── Quién soy y con quién puedo hablar ────────────────────────────────
  useEffect(() => {
    if (!user?.id) { setMe(null); return; }
    let vivo = true;
    (async () => {
      const { data } = await supabase.from('perfiles').select('id_usuario, nombre, rol').in('rol', ROLES_CHAT);
      if (!vivo || !data) return;
      const lista = data as (Persona & { rol: string })[];
      const yo = lista.find((p) => p.id_usuario === user.id);
      if (!yo) { setMe(null); return; }
      setMe({ id_usuario: yo.id_usuario, nombre: titulo(yo.nombre) });
      setOtros(lista.filter((p) => p.id_usuario !== user.id).map((p) => ({ id_usuario: p.id_usuario, nombre: titulo(p.nombre) })));
    })();
    return () => { vivo = false; };
  }, [user?.id]);

  useEffect(() => {
    setPermisoNotif(typeof Notification === 'undefined' ? 'no' : Notification.permission);
  }, []);

  // ── Canales y resumen (último mensaje y no leídos) ────────────────────
  const cargarResumen = useCallback(async () => {
    if (!me) return;
    const [c, l, m] = await Promise.all([
      supabase.from('chat_canales').select('id, tipo, clave'),
      supabase.from('chat_lecturas').select('canal_id, leido_hasta').eq('usuario_id', me.id_usuario),
      supabase.from('chat_mensajes').select('*').order('creado_en', { ascending: false }).limit(400),
    ]);
    if (c.error) { if (tablaNoExiste(c.error)) setFaltaSql(true); return; }
    setFaltaSql(false);
    setCanales((c.data ?? []) as Canal[]);
    const leidos = new Map<string, string>(((l.data ?? []) as { canal_id: string; leido_hasta: string }[]).map((x) => [x.canal_id, x.leido_hasta]));
    const res: Record<string, Resumen> = {};
    for (const msg of (m.data ?? []) as Mensaje[]) {
      const r = (res[msg.canal_id] ??= { ultimo: msg, noLeidos: 0 });
      const hasta = leidos.get(msg.canal_id);
      if (msg.autor_id !== me.id_usuario && !msg.eliminado_en && (!hasta || msg.creado_en > hasta)) r.noLeidos += 1;
    }
    setResumen(res);
  }, [me]);

  useEffect(() => { cargarResumen(); }, [cargarResumen]);

  // Aviso a la campanita y al título de la pestaña
  useEffect(() => {
    if (typeof window !== 'undefined') {
      (window as unknown as { __hlgasChatNoLeidos?: number }).__hlgasChatNoLeidos = totalNoLeidos;
      window.dispatchEvent(new CustomEvent(EVENTO_CHAT_NO_LEIDOS, { detail: totalNoLeidos }));
    }
    if (typeof document !== 'undefined') {
      const limpio = document.title.replace(/^\(\d+\)\s*/, '');
      document.title = totalNoLeidos > 0 ? `(${totalNoLeidos > 99 ? '99+' : totalNoLeidos}) ${limpio}` : limpio;
    }
  }, [totalNoLeidos]);
  useEffect(() => {
    const abrir = () => setAbierto(true);
    window.addEventListener(EVENTO_CHAT_ABRIR, abrir);
    return () => window.removeEventListener(EVENTO_CHAT_ABRIR, abrir);
  }, []);

  // ── Adjuntos: enlaces firmados (el bucket es privado) ─────────────────
  const firmar = useCallback(async (lista: { adjunto_ruta: string | null }[]) => {
    const rutas = lista.map((x) => x.adjunto_ruta).filter((r): r is string => !!r);
    if (rutas.length === 0) return;
    const { data } = await supabase.storage.from('chat-adjuntos').createSignedUrls(rutas, 3600);
    if (!data) return;
    setUrls((prev) => {
      const sig = { ...prev };
      data.forEach((d) => { if (d.path && d.signedUrl) sig[d.path] = d.signedUrl; });
      return sig;
    });
  }, []);

  // ── Reacciones ────────────────────────────────────────────────────────
  const cargarReacciones = useCallback(async (ids: string[]) => {
    const reales = ids.filter((i) => !i.startsWith('tmp-'));
    if (reales.length === 0) return;
    const nuevo: Reacciones = {};
    for (let i = 0; i < reales.length; i += 150) {
      const { data, error } = await supabase.from('chat_reacciones').select('mensaje_id, usuario_id, emoji').in('mensaje_id', reales.slice(i, i + 150));
      if (error) return;
      (data as { mensaje_id: string; usuario_id: string; emoji: string }[]).forEach((r) => {
        const porEmoji = (nuevo[r.mensaje_id] ??= {});
        (porEmoji[r.emoji] ??= []).push(r.usuario_id);
      });
    }
    setReacc((prev) => {
      const sig = { ...prev };
      reales.forEach((id) => { if (nuevo[id]) sig[id] = nuevo[id]; else delete sig[id]; });
      return sig;
    });
  }, []);

  // ── Marcar como leído ─────────────────────────────────────────────────
  const marcarLeido = useCallback(async (canalId: string, hasta?: string) => {
    if (!refs.current.me) return;
    setResumen((prev) => (prev[canalId] ? { ...prev, [canalId]: { ...prev[canalId], noLeidos: 0 } } : prev));
    await supabase.from('chat_lecturas').upsert(
      { canal_id: canalId, usuario_id: refs.current.me.id_usuario, leido_hasta: hasta ?? new Date().toISOString() },
      { onConflict: 'canal_id,usuario_id' },
    );
  }, []);

  // ── Tiempo real ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!me) return;
    const canal = supabase
      .channel('chat-interno')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_mensajes' }, (payload) => {
        const msg = payload.new as Mensaje;
        const r = refs.current;
        if (!r.me || msg.autor_id === r.me.id_usuario) return;
        const enConversacion = r.abierto && r.activo?.canal.id === msg.canal_id;
        const mirando = enConversacion && !document.hidden;
        const quien = titulo(msg.autor_nombre) || 'Un administrador';
        if (enConversacion) {
          modoScroll.current = pegado.current ? 'suave' : null;
          if (!pegado.current) setNuevosAbajo((n) => n + 1);
          setMensajes((prev) => (prev.some((x) => x.id === msg.id) ? prev : [...prev, msg]));
          firmar([msg]);
          setAnuncio(`Nuevo mensaje de ${quien}: ${corto(msg).slice(0, 120)}`);
        } else {
          toast(`${quien}: ${corto(msg).slice(0, 80)}`, { icon: '💬', duration: 4000 });
        }
        if (mirando) marcarLeido(msg.canal_id, msg.creado_en);
        if ((document.hidden || !r.abierto) && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try {
            const n = new Notification(quien, { body: corto(msg).slice(0, 140), tag: msg.canal_id, icon: '/logo.png' });
            n.onclick = () => { window.focus(); setAbierto(true); n.close(); };
          } catch { /* algunos navegadores no permiten crear avisos aquí */ }
        }
        setResumen((prev) => {
          const previo = prev[msg.canal_id];
          return { ...prev, [msg.canal_id]: { ultimo: msg, noLeidos: mirando ? 0 : (previo?.noLeidos ?? 0) + 1 } };
        });
        if (!r.canales.some((c) => c.id === msg.canal_id)) cargarResumen();
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_mensajes' }, (payload) => {
        const msg = payload.new as Mensaje;
        modoScroll.current = null;
        setMensajes((prev) => prev.map((x) => (x.id === msg.id ? { ...x, ...msg } : x)));
        setResumen((prev) => {
          const r = prev[msg.canal_id];
          return r?.ultimo?.id === msg.id ? { ...prev, [msg.canal_id]: { ...r, ultimo: { ...r.ultimo, ...msg } } } : prev;
        });
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_reacciones' }, (payload) => {
        const x = payload.new as { mensaje_id: string; usuario_id: string; emoji: string };
        setReacc((prev) => {
          const lista = prev[x.mensaje_id]?.[x.emoji] ?? [];
          if (lista.includes(x.usuario_id)) return prev;
          return { ...prev, [x.mensaje_id]: { ...(prev[x.mensaje_id] ?? {}), [x.emoji]: [...lista, x.usuario_id] } };
        });
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'chat_reacciones' }, (payload) => {
        const x = payload.old as { mensaje_id?: string; usuario_id?: string; emoji?: string };
        if (!x.mensaje_id || !x.emoji || !x.usuario_id) return;
        setReacc((prev) => {
          const lista = prev[x.mensaje_id!]?.[x.emoji!] ?? [];
          if (!lista.includes(x.usuario_id!)) return prev;
          const resto = lista.filter((u) => u !== x.usuario_id);
          const porEmoji = { ...(prev[x.mensaje_id!] ?? {}) };
          if (resto.length) porEmoji[x.emoji!] = resto; else delete porEmoji[x.emoji!];
          return { ...prev, [x.mensaje_id!]: porEmoji };
        });
      })
      .subscribe();
    return () => { supabase.removeChannel(canal); };
  }, [me, firmar, marcarLeido, cargarResumen]);

  // Al volver a la pestaña con una conversación abierta, se marca como leída
  useEffect(() => {
    const alVolver = () => {
      const r = refs.current;
      if (!document.hidden && r.abierto && r.activo) marcarLeido(r.activo.canal.id);
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => document.removeEventListener('visibilitychange', alVolver);
  }, [marcarLeido]);

  // ── Abrir una conversación ────────────────────────────────────────────
  const abrirCanal = useCallback(async (canal: Canal, titulo_: string) => {
    setActivo({ canal, titulo: titulo_ });
    setMensajes([]); setTexto(''); setArchivo(null); setHayMas(false); setDivisorDesde(null);
    setRespondiendo(null); setEditando(null); setReaccionando(null); setNuevosAbajo(0); setLejos(false);
    setBusqueda({ abierta: false, q: '', idx: 0 });
    pegado.current = true;
    const [msgs, lec] = await Promise.all([
      supabase.from('chat_mensajes').select('*').eq('canal_id', canal.id).order('creado_en', { ascending: false }).limit(PAGINA),
      supabase.from('chat_lecturas').select('leido_hasta').eq('canal_id', canal.id).eq('usuario_id', refs.current.me?.id_usuario ?? '').maybeSingle(),
    ]);
    if (msgs.error) { toast.error('No se pudo cargar la conversación.'); return; }
    const lista = ((msgs.data ?? []) as Mensaje[]).reverse();
    modoScroll.current = 'divisor';
    setDivisorDesde((lec.data as { leido_hasta: string } | null)?.leido_hasta ?? null);
    setHayMas(lista.length === PAGINA);
    setMensajes(lista);
    firmar(lista);
    cargarReacciones(lista.map((x) => x.id));
    marcarLeido(canal.id, lista.length ? lista[lista.length - 1].creado_en : undefined);
  }, [firmar, marcarLeido, cargarReacciones]);

  const abrirGeneral = () => {
    const c = canales.find((x) => x.tipo === 'general');
    if (!c) { toast.error('Falta ejecutar chat_interno.sql en Supabase.'); return; }
    abrirCanal(c, 'General');
  };

  const abrirDirecto = async (otro: Persona) => {
    if (!me) return;
    const clave = [me.id_usuario, otro.id_usuario].sort().join(':');
    let canal = canales.find((c) => c.clave === clave);
    if (!canal) {
      const ins = await supabase.from('chat_canales').insert({ tipo: 'directo', clave }).select('id, tipo, clave').single();
      if (ins.data) canal = ins.data as Canal;
      else {
        const sel = await supabase.from('chat_canales').select('id, tipo, clave').eq('clave', clave).maybeSingle();
        if (sel.data) canal = sel.data as Canal;
      }
      if (!canal) { toast.error('No se pudo abrir la conversación.'); return; }
      setCanales((prev) => [...prev, canal as Canal]);
    }
    abrirCanal(canal, otro.nombre);
  };

  // ── Historial: cargar mensajes anteriores sin perder el sitio ─────────
  const cargarAnteriores = useCallback(async () => {
    if (!activo || cargandoMas || !hayMas) return;
    const primero = mensajes.find((m) => !m._estado);
    if (!primero) return;
    setCargandoMas(true);
    const { data, error } = await supabase.from('chat_mensajes').select('*').eq('canal_id', activo.canal.id)
      .lt('creado_en', primero.creado_en).order('creado_en', { ascending: false }).limit(PAGINA);
    if (error) { toast.error('No se pudieron cargar los mensajes anteriores.'); setCargandoMas(false); return; }
    const lista = ((data ?? []) as Mensaje[]).reverse();
    alturaPrevia.current = scrollRef.current?.scrollHeight ?? 0;
    modoScroll.current = 'ancla';
    setHayMas(lista.length === PAGINA);
    setMensajes((prev) => [...lista.filter((n) => !prev.some((x) => x.id === n.id)), ...prev]);
    firmar(lista);
    cargarReacciones(lista.map((x) => x.id));
    setCargandoMas(false);
  }, [activo, cargandoMas, hayMas, mensajes, firmar, cargarReacciones]);

  // Posición del scroll después de cada cambio en la lista
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const modo = modoScroll.current;
    if (!el || !modo) return;
    if (modo === 'ancla') el.scrollTop += el.scrollHeight - alturaPrevia.current;
    else if (modo === 'fondo') el.scrollTop = el.scrollHeight;
    else if (modo === 'suave') el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    else if (modo === 'divisor') {
      const d = el.querySelector('#chat-nuevos');
      if (d) (d as HTMLElement).scrollIntoView({ block: 'center' }); else el.scrollTop = el.scrollHeight;
    }
    modoScroll.current = null;
  }, [mensajes, divisorDesde, activo]);

  const alDesplazar = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distancia = el.scrollHeight - el.scrollTop - el.clientHeight;
    const estaPegado = distancia < 80;
    pegado.current = estaPegado;
    setLejos((prev) => (prev === !estaPegado ? prev : !estaPegado));
    if (estaPegado) setNuevosAbajo((n) => (n === 0 ? n : 0));
    if (el.scrollTop < 40 && hayMas && !cargandoMas) cargarAnteriores();
  };
  const irAlFinal = () => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
    setNuevosAbajo(0);
  };

  // ── Teclas y cierres por clic fuera ───────────────────────────────────
  useEffect(() => {
    if (!abierto) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (visor) setVisor(null);
      else if (emojis) setEmojis(false);
      else if (consultaHash !== null) setConsultaHash(null);
      else if (reaccionando) setReaccionando(null);
      else if (busqueda.abierta) setBusqueda({ abierta: false, q: '', idx: 0 });
      else if (editando) { setEditando(null); setTexto(''); }
      else if (respondiendo) setRespondiendo(null);
      else setAbierto(false);
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [abierto, emojis, visor, consultaHash, reaccionando, busqueda.abierta, editando, respondiendo]);

  useEffect(() => {
    if (!emojis) return;
    const fuera = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (emojiRef.current && !emojiRef.current.contains(t) && !t.closest('[data-emoji-boton]')) setEmojis(false);
    };
    document.addEventListener('mousedown', fuera);
    return () => document.removeEventListener('mousedown', fuera);
  }, [emojis]);

  useEffect(() => {
    if (!reaccionando) return;
    const fuera = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('[data-reaccion-zona]')) setReaccionando(null); };
    document.addEventListener('mousedown', fuera);
    return () => document.removeEventListener('mousedown', fuera);
  }, [reaccionando]);

  useEffect(() => {
    if (!visor?.revocar) return;
    const u = visor.url;
    return () => URL.revokeObjectURL(u);
  }, [visor]);

  useEffect(() => {
    if (!archivo) { setUrlLocal(null); setVistaPrevia(null); return; }
    const u = URL.createObjectURL(archivo);
    setUrlLocal(u);
    setVistaPrevia(archivo.type.startsWith('image/') ? u : null);
    return () => URL.revokeObjectURL(u);
  }, [archivo]);

  // ── Búsqueda dentro de la conversación ────────────────────────────────
  const coincidencias = useMemo(() => {
    const q = norm(busqueda.q.trim());
    if (!busqueda.abierta || q.length < 2) return [] as string[];
    return mensajes.filter((m) => !m._estado && !m.eliminado_en && norm(`${m.texto ?? ''} ${m.adjunto_nombre ?? ''}`).includes(q)).map((m) => m.id);
  }, [busqueda.abierta, busqueda.q, mensajes]);
  const idActual = coincidencias.length ? coincidencias[Math.min(busqueda.idx, coincidencias.length - 1)] : null;
  useEffect(() => {
    if (!idActual) return;
    scrollRef.current?.querySelector(`[data-msg="${idActual}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [idActual]);
  useEffect(() => { if (busqueda.abierta) inputBusquedaRef.current?.focus(); }, [busqueda.abierta]);

  // ── Citar órdenes y contratos con # ───────────────────────────────────
  useEffect(() => {
    if (consultaHash === null || consultaHash.length < 2) { setSugerencias([]); return; }
    const q = consultaHash.replace(/[,()%*\\]/g, '');
    if (q.length < 2) { setSugerencias([]); return; }
    let vivo = true;
    const t = setTimeout(async () => {
      const filtros = [`orden_trabajo.ilike.${q}%`, `contrato.ilike.${q}%`];
      if (q.length >= 3 && /\D/.test(q)) filtros.push(`direccion.ilike.%${q}%`);
      const { data } = await supabase.from('ordenes').select('orden_trabajo, contrato, direccion, barrio, estado').or(filtros.join(',')).limit(6);
      if (!vivo) return;
      setSugerencias((data ?? []) as Sugerencia[]);
      setIdxSug(0);
    }, 180);
    return () => { vivo = false; clearTimeout(t); };
  }, [consultaHash]);

  const elegirSugerencia = (s: Sugerencia) => {
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? texto.length;
    const antes = texto.slice(0, pos);
    const i = antes.lastIndexOf('#');
    if (i < 0) return;
    const nuevo = `${antes.slice(0, i)}${s.orden_trabajo} ${texto.slice(pos)}`;
    setTexto(nuevo);
    setConsultaHash(null);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const p = i + s.orden_trabajo.length + 1;
      el.setSelectionRange(p, p);
      ajustarAlto(el);
    });
  };

  // ── Enviar (el mensaje aparece al instante) ───────────────────────────
  const despachar = useCallback(async (tmp: MensajeUI) => {
    let ruta = tmp.adjunto_ruta;
    if (tmp._archivo && !ruta) {
      ruta = `${tmp.canal_id}/${idUnico()}_${nombreSeguro(tmp._archivo.name)}`;
      const up = await supabase.storage.from('chat-adjuntos').upload(ruta, tmp._archivo, { contentType: tmp._archivo.type || undefined });
      if (up.error) { setMensajes((prev) => prev.map((x) => (x.id === tmp.id ? { ...x, _estado: 'fallido' } : x))); return; }
    }
    const fila: Record<string, unknown> = {
      canal_id: tmp.canal_id, autor_id: tmp.autor_id, autor_nombre: tmp.autor_nombre, texto: tmp.texto,
      adjunto_ruta: ruta, adjunto_nombre: tmp.adjunto_nombre, adjunto_tipo: tmp.adjunto_tipo,
    };
    if (tmp.responde_a) fila.responde_a = tmp.responde_a;
    const { data, error } = await supabase.from('chat_mensajes').insert(fila).select('*').single();
    if (error || !data) {
      if (faltaParte2(error)) toast.error('Para responder a mensajes falta ejecutar chat_interno_2.sql en Supabase.');
      setMensajes((prev) => prev.map((x) => (x.id === tmp.id ? { ...x, adjunto_ruta: ruta, _estado: 'fallido' } : x)));
      return;
    }
    const real = data as Mensaje;
    modoScroll.current = null;
    setMensajes((prev) => (prev.some((x) => x.id === real.id) ? prev.filter((x) => x.id !== tmp.id) : prev.map((x) => (x.id === tmp.id ? real : x))));
    if (tmp._urlLocal) URL.revokeObjectURL(tmp._urlLocal);
    setResumen((prev) => ({ ...prev, [real.canal_id]: { ultimo: real, noLeidos: 0 } }));
    firmar([real]);
    marcarLeido(real.canal_id, real.creado_en);
  }, [firmar, marcarLeido]);

  const guardarEdicion = async (t: string) => {
    if (!editando) return;
    if (!t) { toast.error('El mensaje no puede quedar vacío. Si ya no lo quieres, elimínalo.'); return; }
    const previo = editando;
    const ahora = new Date().toISOString();
    setMensajes((prev) => prev.map((x) => (x.id === previo.id ? { ...x, texto: t, editado_en: ahora } : x)));
    setEditando(null); setTexto('');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    const { error } = await supabase.from('chat_mensajes').update({ texto: t, editado_en: ahora }).eq('id', previo.id);
    if (error) {
      setMensajes((prev) => prev.map((x) => (x.id === previo.id ? { ...x, texto: previo.texto, editado_en: previo.editado_en ?? null } : x)));
      toast.error(faltaParte2(error) ? 'Para editar mensajes falta ejecutar chat_interno_2.sql en Supabase.' : 'No se pudo guardar el cambio.');
    }
  };

  const enviar = () => {
    if (!activo || !me) return;
    const t = texto.trim();
    if (editando) { guardarEdicion(t); return; }
    if (!t && !archivo) return;
    const tmp: MensajeUI = {
      id: `tmp-${idUnico()}`, canal_id: activo.canal.id, autor_id: me.id_usuario, autor_nombre: me.nombre,
      texto: t || null, adjunto_ruta: null, adjunto_nombre: archivo?.name ?? null, adjunto_tipo: archivo?.type ?? null,
      creado_en: new Date().toISOString(), responde_a: respondiendo?.id ?? null,
      _estado: 'enviando', _archivo: archivo ?? undefined, _urlLocal: archivo ? URL.createObjectURL(archivo) : undefined,
    };
    modoScroll.current = 'suave';
    pegado.current = true;
    setMensajes((prev) => [...prev, tmp]);
    setTexto(''); setArchivo(null); setRespondiendo(null); setConsultaHash(null);
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    if (inputArchivoRef.current) inputArchivoRef.current.value = '';
    despachar(tmp);
  };

  const reintentar = (id: string) => {
    const tmp = mensajes.find((x) => x.id === id);
    if (!tmp) return;
    setMensajes((prev) => prev.map((x) => (x.id === id ? { ...x, _estado: 'enviando' } : x)));
    despachar({ ...tmp, _estado: 'enviando' });
  };
  const descartarFallido = (id: string) => setMensajes((prev) => prev.filter((x) => x.id !== id));

  const eliminar = async (m: MensajeUI) => {
    if (!window.confirm('¿Eliminar este mensaje para todos?')) return;
    const ahora = new Date().toISOString();
    setMensajes((prev) => prev.map((x) => (x.id === m.id ? { ...x, texto: null, eliminado_en: ahora } : x)));
    const { error } = await supabase.from('chat_mensajes').update({ texto: null, eliminado_en: ahora }).eq('id', m.id);
    if (error) {
      setMensajes((prev) => prev.map((x) => (x.id === m.id ? { ...x, texto: m.texto, eliminado_en: null } : x)));
      toast.error(faltaParte2(error) ? 'Para eliminar mensajes falta ejecutar chat_interno_2.sql en Supabase.' : 'No se pudo eliminar el mensaje.');
    }
  };

  const empezarEdicion = (m: MensajeUI) => {
    setEditando(m); setRespondiendo(null); setTexto(m.texto ?? ''); setArchivo(null);
    requestAnimationFrame(() => { const el = textareaRef.current; if (el) { el.focus(); ajustarAlto(el); } });
  };
  const empezarRespuesta = (m: MensajeUI) => {
    setRespondiendo(m); setEditando(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const alternarReaccion = async (m: MensajeUI, emoji: string) => {
    if (!me || m._estado) return;
    setReaccionando(null);
    const ya = reacc[m.id]?.[emoji]?.includes(me.id_usuario) ?? false;
    const aplicar = (agregar: boolean) => setReacc((prev) => {
      const lista = prev[m.id]?.[emoji] ?? [];
      const nueva = agregar ? (lista.includes(me.id_usuario) ? lista : [...lista, me.id_usuario]) : lista.filter((u) => u !== me.id_usuario);
      const porEmoji = { ...(prev[m.id] ?? {}) };
      if (nueva.length) porEmoji[emoji] = nueva; else delete porEmoji[emoji];
      return { ...prev, [m.id]: porEmoji };
    });
    aplicar(!ya);
    const { error } = ya
      ? await supabase.from('chat_reacciones').delete().eq('mensaje_id', m.id).eq('usuario_id', me.id_usuario).eq('emoji', emoji)
      : await supabase.from('chat_reacciones').insert({ mensaje_id: m.id, usuario_id: me.id_usuario, emoji });
    if (error) {
      aplicar(ya);
      toast.error(faltaParte2(error) ? 'Para reaccionar falta ejecutar chat_interno_2.sql en Supabase.' : 'No se pudo guardar la reacción.');
    }
  };

  const elegirArchivo = (f: File | null) => {
    const limpiar = () => { if (inputArchivoRef.current) inputArchivoRef.current.value = ''; };
    if (f) {
      const ext = (f.name.split('.').pop() ?? '').toLowerCase();
      if (!f.type.startsWith('image/') && !EXT_PERMITIDAS.includes(ext)) { toast.error('Ese tipo de archivo no se puede enviar. Usa PDF, Word, Excel, PowerPoint, imágenes o ZIP.'); limpiar(); return; }
      if (f.size > MAX_ARCHIVO) { toast.error('El archivo supera 10 MB.'); limpiar(); return; }
    }
    setArchivo(f);
  };

  const abrirVisor = async (url: string | undefined, nombre: string, tipo: string, local = false) => {
    if (!url) { toast.error('El archivo todavía se está preparando. Inténtalo en un momento.'); return; }
    // Los PDF del almacenamiento no se pueden incrustar directamente (el servidor lo bloquea): se descargan a memoria y se muestran desde ahí.
    if (!local && esPdf(tipo, nombre)) {
      try {
        const blob = await (await fetch(url)).blob();
        setVisor({ url: URL.createObjectURL(new Blob([blob], { type: 'application/pdf' })), nombre, tipo: 'application/pdf', local, revocar: true });
        return;
      } catch {
        toast.error('No se pudo abrir el PDF.');
        return;
      }
    }
    setVisor({ url, nombre, tipo, local });
  };
  const descargar = async (v: Visor) => {
    setDescargando(true);
    try {
      const blob = await (await fetch(v.url)).blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = v.nombre;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch {
      toast.error('No se pudo descargar. Prueba «Abrir en otra pestaña».');
    }
    setDescargando(false);
  };

  // Pegar una captura de pantalla (Ctrl+V / Cmd+V) o una imagen copiada
  const alPegar = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const img = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'));
    if (!img) return;
    e.preventDefault();
    const d = new Date();
    const dos = (n: number) => String(n).padStart(2, '0');
    const sello = `${d.getFullYear()}${dos(d.getMonth() + 1)}${dos(d.getDate())}_${dos(d.getHours())}${dos(d.getMinutes())}${dos(d.getSeconds())}`;
    const ext = (img.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    elegirArchivo(new File([img], `Captura_${sello}.${ext}`, { type: img.type }));
  };

  const alSoltar = (e: React.DragEvent) => {
    e.preventDefault();
    setArrastrando(false);
    if (!activo || editando) return;
    const f = e.dataTransfer.files?.[0];
    if (f) elegirArchivo(f);
  };

  const insertarEmoji = (emoji: string) => {
    const el = textareaRef.current;
    const ini = el?.selectionStart ?? texto.length;
    const fin = el?.selectionEnd ?? texto.length;
    setTexto(texto.slice(0, ini) + emoji + texto.slice(fin));
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = ini + emoji.length;
      el.setSelectionRange(pos, pos);
      ajustarAlto(el);
    });
  };

  const alCambiarTexto = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const v = e.target.value;
    setTexto(v);
    ajustarAlto(e.target);
    const pos = e.target.selectionStart ?? v.length;
    const m = v.slice(0, pos).match(/(?:^|\s)#([^\s#]{0,30})$/);
    setConsultaHash(m ? m[1] : null);
  };

  const alTeclear = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const hayLista = consultaHash !== null && sugerencias.length > 0;
    if (hayLista && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setIdxSug((i) => (e.key === 'ArrowDown' ? (i + 1) % sugerencias.length : (i - 1 + sugerencias.length) % sugerencias.length));
      return;
    }
    if (hayLista && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
      e.preventDefault();
      elegirSugerencia(sugerencias[Math.min(idxSug, sugerencias.length - 1)]);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); enviar(); }
  };

  // ── Abrir órdenes y contratos citados ─────────────────────────────────
  const irA = (orden: string, estado: string) => {
    const destino = estado === 'Efectiva' || estado === 'Cancelada' ? 'auditoria' : 'despacho';
    pedirAbrirOrden(orden, destino);
    if (!pathname.startsWith(`/${destino}`)) router.push(`/${destino}`);
    setAbierto(false);
  };
  const abrirOrden = async (orden: string) => {
    const { data } = await supabase.from('ordenes').select('estado').eq('orden_trabajo', orden).maybeSingle();
    if (!data) { toast.error(`No encontré la orden ${orden}.`); return; }
    irA(orden, (data as { estado: string }).estado);
  };
  const abrirContrato = async (contrato: string) => {
    const { data } = await supabase.from('ordenes').select('orden_trabajo, estado').eq('contrato', contrato).order('fecha_asignacion_ot', { ascending: false }).limit(10);
    const lista = (data ?? []) as { orden_trabajo: string; estado: string }[];
    if (lista.length === 0) { toast.error(`No encontré órdenes del contrato ${contrato}.`); return; }
    if (lista.length > 1) toast(`El contrato ${contrato} tiene ${lista.length} órdenes. Se abrió la más reciente.`, { duration: 3500 });
    irA(lista[0].orden_trabajo, lista[0].estado);
  };

  const renderTexto = (t: string, propio: boolean) =>
    t.split(RE_TOKENS).map((trozo, i) => {
      if (i % 2 === 0) return trozo ? <span key={i}>{trozo}</span> : null;
      if (/^https?:\/\//i.test(trozo)) {
        const fin = trozo.match(/[.,;:!?)\]]+$/)?.[0] ?? '';
        const url = fin ? trozo.slice(0, -fin.length) : trozo;
        return (
          <span key={i}>
            <a href={url} target="_blank" rel="noopener noreferrer" className={`underline underline-offset-2 [overflow-wrap:anywhere] ${propio ? 'text-white' : 'text-[#1D4ED8]'}`}>{url}</a>{fin}
          </span>
        );
      }
      const digitos = trozo.replace(/\D/g, '');
      const esOrden = digitos.length === 9;
      return (
        <button key={i} type="button" onClick={() => (esOrden ? abrirOrden(digitos) : abrirContrato(digitos))} title={esOrden ? 'Abrir la orden' : 'Abrir el contrato'}
          className={`inline-flex items-center gap-1 align-baseline px-1.5 py-px mx-0.5 rounded-md text-[12.5px] font-medium tabular-nums transition active:scale-95 ${propio ? 'bg-white/15 text-white hover:bg-white/25' : 'bg-[#E0ECFF] text-[#1D4ED8] hover:bg-[#CFE0FF]'}`}>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" /></svg>
          {esOrden ? digitos : trozo.replace('#', 'Contrato ').replace(/^contrato\s+/i, 'Contrato ')}
        </button>
      );
    });

  const irAMensaje = (id: string) => {
    const el = scrollRef.current?.querySelector(`[data-msg="${id}"]`);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    else toast('Ese mensaje es más antiguo. Carga el historial para verlo.', { duration: 2500 });
  };

  // ── Datos derivados para el render ────────────────────────────────────
  const entradas = useMemo(() => {
    if (!me) return [] as { clave: string; nombre: string; esGeneral: boolean; persona?: Persona; ultimo: string }[];
    const lista: { clave: string; nombre: string; esGeneral: boolean; persona?: Persona; ultimo: string }[] = [];
    const g = canales.find((c) => c.tipo === 'general');
    if (g) lista.push({ clave: 'general', nombre: 'General', esGeneral: true, ultimo: resumen[g.id]?.ultimo?.creado_en ?? '' });
    otros.forEach((o) => {
      const clave = [me.id_usuario, o.id_usuario].sort().join(':');
      const c = canales.find((x) => x.clave === clave);
      lista.push({ clave, nombre: o.nombre, esGeneral: false, persona: o, ultimo: c ? resumen[c.id]?.ultimo?.creado_en ?? '' : '' });
    });
    const q = norm(filtroLista.trim());
    return lista
      .filter((e) => !q || norm(e.nombre).includes(q))
      .sort((a, b) => (a.ultimo === b.ultimo ? (a.esGeneral ? -1 : b.esGeneral ? 1 : 0) : a.ultimo < b.ultimo ? 1 : -1));
  }, [me, canales, otros, resumen, filtroLista]);

  const primerNuevoId = useMemo(() => {
    if (!me || !divisorDesde) return null;
    return mensajes.find((m) => !m._estado && m.autor_id !== me.id_usuario && m.creado_en > divisorDesde)?.id ?? null;
  }, [mensajes, divisorDesde, me]);

  if (!me) return null;

  const urlDe = (m: MensajeUI) => (m.adjunto_ruta ? urls[m.adjunto_ruta] : undefined) ?? m._urlLocal;

  const Avatar = ({ nombre, size = 40, general: esGeneral = false }: { nombre: string; size?: number; general?: boolean }) => {
    const [bg, fg] = esGeneral ? ['#0F2A5C', '#FFFFFF'] : colorDe(nombre);
    return (
      <span aria-hidden="true" className="shrink-0 rounded-full flex items-center justify-center font-semibold select-none"
        style={{ width: size, height: size, background: bg, color: fg, fontSize: Math.round(size * 0.36) }}>
        {esGeneral ? (
          <svg width={size * 0.5} height={size * 0.5} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2" /><circle cx="9.5" cy="7" r="4" /><path d="M22 21v-2a4 4 0 00-3-3.9M16 3.1a4 4 0 010 7.8" /></svg>
        ) : iniciales(nombre)}
      </span>
    );
  };

  const filaLista = (e: (typeof entradas)[number]) => {
    const c = canales.find((x) => x.clave === e.clave);
    const r = c ? resumen[c.id] : undefined;
    const sinLeer = !!r?.noLeidos;
    return (
      <button key={e.clave} type="button" onClick={() => (e.esGeneral ? abrirGeneral() : abrirDirecto(e.persona!))}
        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl text-left hover:bg-slate-100/80 active:bg-slate-100 active:scale-[0.99] transition focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1D4ED8]">
        <Avatar nombre={e.nombre} size={44} general={e.esGeneral} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={`text-[15px] truncate ${sinLeer ? 'font-semibold text-[#0F2A5C]' : 'font-medium text-slate-800'}`}>{e.nombre}</span>
            {r?.ultimo && <time className={`ml-auto text-[11.5px] whitespace-nowrap tabular-nums ${sinLeer ? 'text-[#1D4ED8] font-medium' : 'text-slate-400'}`}>{hora(r.ultimo.creado_en)}</time>}
          </span>
          <span className="flex items-center gap-2">
            <span className={`flex-1 text-[13px] truncate ${sinLeer ? 'text-slate-700' : 'text-slate-500'}`}>
              {r?.ultimo ? `${r.ultimo.autor_id === me.id_usuario ? 'Tú: ' : e.esGeneral ? `${titulo(r.ultimo.autor_nombre).split(' ')[0]}: ` : ''}${corto(r.ultimo)}` : 'Aún no hay mensajes'}
            </span>
            {sinLeer && (
              <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#1D4ED8] text-white text-[11px] font-semibold flex items-center justify-center tabular-nums">
                {r!.noLeidos > 9 ? '+9' : r!.noLeidos}
              </span>
            )}
          </span>
        </span>
      </button>
    );
  };

  const btnIcono = 'w-7 h-7 rounded-full text-slate-500 hover:bg-slate-100 hover:text-[#0F2A5C] active:scale-90 transition flex items-center justify-center';
  const esGeneralActivo = activo?.canal.tipo === 'general';

  return (
    <div className="fixed right-5 bottom-5 z-40 flex flex-col items-end gap-3">
      <style>{`
        @keyframes chatEntrar { from { opacity: 0; transform: translateY(10px) scale(.97); } to { opacity: 1; transform: none; } }
        .chat-panel { transform-origin: bottom right; animation: chatEntrar 200ms cubic-bezier(.23,1,.32,1); }
        .chat-msj { animation: chatEntrar 160ms cubic-bezier(.23,1,.32,1); }
        @media (prefers-reduced-motion: reduce) { .chat-panel, .chat-msj { animation: none; } }
      `}</style>
      <div className="sr-only" aria-live="polite" aria-atomic="true">{anuncio}</div>

      {abierto && (
        <section aria-label="Chat interno"
          onDragOver={(e) => { if (activo && !editando) { e.preventDefault(); setArrastrando(true); } }}
          onDragLeave={(e) => { if (e.currentTarget === e.target) setArrastrando(false); }}
          onDrop={alSoltar}
          className="chat-panel relative bg-white rounded-[22px] flex flex-col overflow-hidden ring-1 ring-slate-900/[0.06]"
          style={{
            width: ampliado ? 'min(880px, calc(var(--ancho-pantalla) - 40px))' : 'min(420px, calc(var(--ancho-pantalla) - 40px))',
            height: ampliado ? 'calc(var(--alto-pantalla) - 185px)' : 'min(640px, calc(var(--alto-pantalla) - 110px))',
            transition: 'width 240ms cubic-bezier(.23,1,.32,1), height 240ms cubic-bezier(.23,1,.32,1)',
            boxShadow: '0 24px 64px -12px rgba(15,23,42,.28), 0 4px 16px -4px rgba(15,23,42,.12)',
          }}>
          {arrastrando && activo && (
            <div className="absolute inset-0 z-20 m-2 rounded-[18px] border-2 border-dashed border-[#1D4ED8] bg-[#EEF3FF]/90 flex items-center justify-center pointer-events-none">
              <p className="text-[14px] font-medium text-[#1D4ED8]">Suelta el archivo para adjuntarlo</p>
            </div>
          )}

          {/* Encabezado */}
          <header className="flex items-center gap-2 px-3 h-[60px] shrink-0 border-b border-slate-100">
            {activo ? (
              <>
                <button type="button" onClick={() => { setActivo(null); setBusqueda({ abierta: false, q: '', idx: 0 }); cargarResumen(); }} aria-label="Volver a las conversaciones"
                  className="w-9 h-9 rounded-full text-[#1D4ED8] hover:bg-slate-100 active:scale-95 transition flex items-center justify-center">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
                </button>
                <Avatar nombre={activo.titulo} size={36} general={esGeneralActivo} />
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="text-[15px] font-semibold text-[#0F2A5C] truncate">{activo.titulo}</p>
                  <p className="text-[12px] text-slate-500 truncate">{esGeneralActivo ? 'Todos los administradores' : 'Mensaje directo'}</p>
                </div>
                <button type="button" onClick={() => setBusqueda((b) => (b.abierta ? { abierta: false, q: '', idx: 0 } : { abierta: true, q: '', idx: 0 }))}
                  aria-label="Buscar en la conversación" aria-pressed={busqueda.abierta}
                  className={`w-9 h-9 rounded-full active:scale-95 transition flex items-center justify-center ${busqueda.abierta ? 'bg-[#EEF3FF] text-[#1D4ED8]' : 'text-slate-500 hover:bg-slate-100'}`}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
                </button>
              </>
            ) : (
              <div className="min-w-0 flex-1 pl-2 leading-tight">
                <p className="text-[20px] font-semibold tracking-tight text-[#0F2A5C]">Mensajes</p>
              </div>
            )}
            <button type="button" onClick={() => setAmpliado((v) => !v)} aria-label={ampliado ? 'Reducir el chat' : 'Ampliar el chat'} aria-pressed={ampliado}
              className="w-9 h-9 rounded-full text-slate-500 hover:bg-slate-100 active:scale-95 transition flex items-center justify-center">
              {ampliado ? (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" /></svg>
              ) : (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></svg>
              )}
            </button>
            <button type="button" onClick={() => setAbierto(false)} aria-label="Cerrar el chat"
              className="w-9 h-9 rounded-full text-slate-500 hover:bg-slate-100 active:scale-95 transition flex items-center justify-center">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </header>

          {/* Buscar en la conversación */}
          {activo && busqueda.abierta && (
            <div className="flex items-center gap-2 px-3 py-2 border-b border-slate-100 bg-white">
              <input ref={inputBusquedaRef} value={busqueda.q} onChange={(e) => setBusqueda({ abierta: true, q: e.target.value, idx: 0 })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && coincidencias.length) { e.preventDefault(); setBusqueda((b) => ({ ...b, idx: (b.idx + (e.shiftKey ? -1 : 1) + coincidencias.length) % coincidencias.length })); }
                }}
                placeholder="Buscar en esta conversación" aria-label="Buscar en esta conversación"
                className="flex-1 h-9 rounded-xl bg-slate-100 px-3 text-[13px] outline-none focus:ring-2 focus:ring-[#1D4ED8]/25" />
              <span className="text-[12px] text-slate-500 tabular-nums min-w-[52px] text-center" aria-live="polite">
                {busqueda.q.trim().length < 2 ? '' : coincidencias.length ? `${Math.min(busqueda.idx, coincidencias.length - 1) + 1} de ${coincidencias.length}` : 'Sin resultados'}
              </span>
              <button type="button" aria-label="Resultado anterior" disabled={!coincidencias.length} className={`${btnIcono} disabled:opacity-30`}
                onClick={() => setBusqueda((b) => ({ ...b, idx: (b.idx - 1 + coincidencias.length) % coincidencias.length }))}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
              </button>
              <button type="button" aria-label="Resultado siguiente" disabled={!coincidencias.length} className={`${btnIcono} disabled:opacity-30`}
                onClick={() => setBusqueda((b) => ({ ...b, idx: (b.idx + 1) % coincidencias.length }))}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
              </button>
            </div>
          )}

          {faltaSql && (
            <p className="m-4 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 text-[13px] text-amber-900">
              Falta crear las tablas del chat. Ejecuta <span className="font-semibold">chat_interno.sql</span> en el editor SQL de Supabase.
            </p>
          )}

          {/* Lista de conversaciones */}
          {!activo && !faltaSql && (
            <div className="flex-1 overflow-auto scroll-fino px-2 pb-2">
              <div className="px-1 pt-2 pb-1">
                <input value={filtroLista} onChange={(e) => setFiltroLista(e.target.value)} placeholder="Buscar conversación" aria-label="Buscar conversación"
                  className="w-full h-9 rounded-xl bg-slate-100 px-3 text-[13px] outline-none focus:ring-2 focus:ring-[#1D4ED8]/25" />
              </div>
              {permisoNotif === 'default' && (
                <div className="mx-1 my-2 rounded-2xl bg-[#EEF3FF] px-3.5 py-3 flex items-center gap-3">
                  <p className="flex-1 text-[12.5px] leading-snug text-[#0F2A5C]">Recibe un aviso en tu escritorio cuando llegue un mensaje y tengas otra pestaña abierta.</p>
                  <button type="button" onClick={async () => setPermisoNotif(await Notification.requestPermission())}
                    className="h-8 px-3 shrink-0 rounded-full bg-[#0F2A5C] text-white text-[12px] font-semibold hover:bg-[#163a78] active:scale-95 transition">Activar</button>
                </div>
              )}
              {entradas.map(filaLista)}
              {entradas.length === 0 && <p className="px-3 py-6 text-[13px] text-slate-400">{filtroLista ? 'Ninguna conversación coincide.' : 'No hay otros administradores con quienes hablar.'}</p>}
            </div>
          )}

          {/* Conversación */}
          {activo && (
            <>
              <div className="relative flex-1 min-h-0 bg-[#F8FAFC]">
                <div ref={scrollRef} onScroll={alDesplazar} role="log" aria-label={`Mensajes con ${activo.titulo}`} className="absolute inset-0 overflow-auto scroll-fino px-4 pt-3 pb-2">
                  <div className={`mx-auto w-full min-h-full flex flex-col ${ampliado ? 'max-w-[720px]' : ''}`}>
                    {hayMas && (
                      <button type="button" onClick={cargarAnteriores} disabled={cargandoMas}
                        className="self-center mb-2 h-8 px-3.5 rounded-full bg-white ring-1 ring-slate-200 text-[12px] font-medium text-slate-600 hover:bg-slate-50 active:scale-95 transition disabled:opacity-60">
                        {cargandoMas ? 'Cargando…' : 'Cargar mensajes anteriores'}
                      </button>
                    )}
                    {mensajes.length === 0 && (
                      <div className="m-auto text-center px-6">
                        <div className="mx-auto mb-3 w-12 h-12 rounded-full bg-white ring-1 ring-slate-200 flex items-center justify-center text-slate-400">
                          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z" /></svg>
                        </div>
                        <p className="text-[14px] font-medium text-slate-700">Empieza la conversación</p>
                        <p className="mt-1 text-[12.5px] text-slate-400">Escribe un mensaje, adjunta un archivo o cita una orden con #.</p>
                      </div>
                    )}
                    {mensajes.map((m, i) => {
                      const propio = m.autor_id === me.id_usuario;
                      const prev = mensajes[i - 1];
                      const sig = mensajes[i + 1];
                      const unidoArriba = mismoGrupo(prev, m) && prev?.id !== primerNuevoId && m.id !== primerNuevoId;
                      const unidoAbajo = !!sig && mismoGrupo(m, sig) && sig.id !== primerNuevoId;
                      const nuevoDia = !prev || claveDia(prev.creado_en) !== claveDia(m.creado_en);
                      const nombreAutor = titulo(m.autor_nombre) || 'Administrador';
                      const url = urlDe(m);
                      const esImagen = !!m.adjunto_tipo?.startsWith('image/');
                      const hayAdjunto = !!(m.adjunto_ruta || m._archivo) && !m.eliminado_en;
                      const ext = (m.adjunto_nombre?.split('.').pop() ?? 'archivo').slice(0, 4).toUpperCase();
                      const original = m.responde_a ? mensajes.find((x) => x.id === m.responde_a) : undefined;
                      const guardado = !m._estado;
                      const eliminado = !!m.eliminado_en;
                      const rs = reacc[m.id] ?? {};
                      const radioFinal = propio
                        ? `rounded-[18px] ${unidoArriba ? 'rounded-tr-[6px]' : ''} rounded-br-[6px]`
                        : `rounded-[18px] ${unidoArriba ? 'rounded-tl-[6px]' : ''} rounded-bl-[6px]`;
                      const resaltado = idActual === m.id;
                      return (
                        <div key={m.id} data-msg={m.id}>
                          {m.id === primerNuevoId && (
                            <div id="chat-nuevos" className="flex items-center gap-3 my-3 text-[11.5px] font-semibold text-[#1D4ED8]">
                              <span className="flex-1 h-px bg-[#1D4ED8]/30" />Mensajes nuevos<span className="flex-1 h-px bg-[#1D4ED8]/30" />
                            </div>
                          )}
                          <div className={`chat-msj flex ${unidoArriba ? 'mt-[2px]' : 'mt-3'} ${propio ? 'justify-end' : 'justify-start'}`}>
                            {!propio && esGeneralActivo && (
                              <div className="w-8 shrink-0 mr-2 self-end">
                                {!unidoAbajo && <Avatar nombre={nombreAutor} size={30} />}
                              </div>
                            )}
                            <div className={`max-w-[80%] min-w-0 flex flex-col ${propio ? 'items-end' : 'items-start'}`}>
                              {nuevoDia && (
                                <span className="self-center mb-2 -mt-1 px-2.5 py-0.5 rounded-full bg-slate-200/70 text-[11px] font-medium text-slate-500">{etiquetaDia(m.creado_en)}</span>
                              )}
                              {!propio && esGeneralActivo && !unidoArriba && <p className="ml-1 mb-0.5 text-[11.5px] font-medium text-slate-500">{nombreAutor}</p>}

                              <div className="group/b relative max-w-full">
                                {/* Acciones al pasar el cursor */}
                                {guardado && !eliminado && (
                                  <div data-reaccion-zona className={`absolute -top-4 ${propio ? 'right-1' : 'left-1'} z-10 flex items-center gap-0.5 rounded-full bg-white px-1 py-0.5 shadow-md ring-1 ring-slate-200 opacity-0 group-hover/b:opacity-100 focus-within:opacity-100 transition-opacity`}>
                                    <button type="button" className={btnIcono} aria-label="Reaccionar" onClick={() => setReaccionando((v) => (v === m.id ? null : m.id))}>
                                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5a4.5 4.5 0 007 0M9 9.5h.01M15 9.5h.01" /></svg>
                                    </button>
                                    <button type="button" className={btnIcono} aria-label="Responder" onClick={() => empezarRespuesta(m)}>
                                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 016 6v3" /></svg>
                                    </button>
                                    {propio && m.texto && (
                                      <button type="button" className={btnIcono} aria-label="Editar" onClick={() => empezarEdicion(m)}>
                                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" /></svg>
                                      </button>
                                    )}
                                    {propio && (
                                      <button type="button" className={btnIcono} aria-label="Eliminar" onClick={() => eliminar(m)}>
                                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v5M14 11v5" /></svg>
                                      </button>
                                    )}
                                    {reaccionando === m.id && (
                                      <div className={`absolute top-full mt-1 ${propio ? 'right-0' : 'left-0'} flex gap-0.5 rounded-full bg-white px-1.5 py-1 shadow-lg ring-1 ring-slate-200`}>
                                        {RAPIDAS.map((e) => (
                                          <button key={e} type="button" onClick={() => alternarReaccion(m, e)} aria-label={`Reaccionar con ${e}`}
                                            className="w-8 h-8 rounded-full text-[18px] leading-none hover:bg-slate-100 hover:scale-110 active:scale-95 transition">{e}</button>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                )}

                                <div title={`${etiquetaDia(m.creado_en)}, ${hora(m.creado_en)}`}
                                  className={`px-3.5 py-2 text-[14px] leading-[1.4] ${radioFinal} ${propio ? 'bg-[#0F2A5C] text-white' : 'bg-white text-slate-800 ring-1 ring-slate-200/80'} ${m._estado === 'enviando' ? 'opacity-70' : ''} ${resaltado ? 'outline outline-[3px] outline-amber-300' : ''}`}>
                                  {eliminado ? (
                                    <p className={`italic text-[13px] ${propio ? 'text-white/70' : 'text-slate-400'}`}>Mensaje eliminado</p>
                                  ) : (
                                    <>
                                      {m.responde_a && (
                                        <button type="button" onClick={() => irAMensaje(m.responde_a!)}
                                          className={`block w-full text-left mb-1.5 rounded-lg border-l-[3px] px-2 py-1 text-[12px] leading-snug ${propio ? 'bg-white/10 border-white/50' : 'bg-slate-100 border-[#1D4ED8]/60'}`}>
                                          <span className={`block font-semibold ${propio ? 'text-white' : 'text-[#1D4ED8]'}`}>{original ? (original.autor_id === me.id_usuario ? 'Tú' : titulo(original.autor_nombre)) : 'Mensaje anterior'}</span>
                                          <span className={`block line-clamp-2 ${propio ? 'text-white/75' : 'text-slate-500'}`}>{original ? corto(original) : 'Toca para buscarlo en el historial'}</span>
                                        </button>
                                      )}
                                      {hayAdjunto && (esImagen && url ? (
                                        <button type="button" onClick={() => abrirVisor(url, m.adjunto_nombre ?? 'Imagen', m.adjunto_tipo ?? 'image/*', !!m._urlLocal && !m.adjunto_ruta)}
                                          aria-label={`Ver ${m.adjunto_nombre ?? 'la imagen'}`} className="block -mx-2 -mt-1 mb-1.5 overflow-hidden rounded-xl cursor-zoom-in">
                                          <img src={url} alt={m.adjunto_nombre ?? 'Imagen adjunta'} className="max-h-44 max-w-[260px] w-auto object-cover" />
                                        </button>
                                      ) : (
                                        <button type="button" onClick={() => abrirVisor(url, m.adjunto_nombre ?? 'Archivo', m.adjunto_tipo ?? '', !!m._urlLocal && !m.adjunto_ruta)} disabled={!url}
                                          className={`flex w-full items-center gap-2.5 mb-1.5 rounded-xl pl-1.5 pr-3 py-1.5 text-left transition active:scale-[0.99] ${propio ? 'bg-white/10 hover:bg-white/15' : 'bg-slate-100 hover:bg-slate-200/70'} ${url ? '' : 'opacity-60'}`}>
                                          <span className={`w-9 h-9 shrink-0 rounded-lg flex items-center justify-center text-[10px] font-bold ${propio ? 'bg-white/15 text-white' : 'bg-[#E0ECFF] text-[#1D4ED8]'}`}>{ext}</span>
                                          <span className="min-w-0">
                                            <span className="block text-[13px] font-medium truncate">{m.adjunto_nombre ?? 'Archivo'}</span>
                                            <span className={`block text-[11px] ${propio ? 'text-white/60' : 'text-slate-400'}`}>{url ? 'Toca para ver' : 'Preparando…'}</span>
                                          </span>
                                        </button>
                                      ))}
                                      {m.texto && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{renderTexto(m.texto, propio)}</p>}
                                    </>
                                  )}
                                  <p className={`mt-0.5 text-right text-[10.5px] leading-none tabular-nums ${propio ? 'text-white/60' : 'text-slate-400'}`}>
                                    {m._estado === 'enviando' ? 'Enviando…' : m._estado === 'fallido' ? 'No enviado' : `${m.editado_en && !eliminado ? 'editado · ' : ''}${hora(m.creado_en)}`}
                                  </p>
                                </div>
                              </div>

                              {m._estado === 'fallido' && (
                                <p className="mt-1 mx-1 text-[11.5px] text-red-600 flex items-center gap-2">
                                  No se pudo enviar.
                                  <button type="button" onClick={() => reintentar(m.id)} className="font-semibold underline underline-offset-2">Reintentar</button>
                                  <button type="button" onClick={() => descartarFallido(m.id)} className="text-slate-500 underline underline-offset-2">Descartar</button>
                                </p>
                              )}
                              {Object.keys(rs).length > 0 && !eliminado && (
                                <div className="mt-1 flex flex-wrap gap-1">
                                  {Object.entries(rs).map(([emoji, quienes]) => {
                                    const mia = quienes.includes(me.id_usuario);
                                    return (
                                      <button key={emoji} type="button" onClick={() => alternarReaccion(m, emoji)} aria-pressed={mia}
                                        aria-label={`${emoji} ${quienes.length}${mia ? ', tu reacción' : ''}`}
                                        className={`inline-flex items-center gap-1 h-6 px-2 rounded-full text-[12px] border transition active:scale-95 ${mia ? 'bg-[#EEF3FF] border-[#1D4ED8]/40 text-[#1D4ED8]' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                                        <span className="text-[13px] leading-none">{emoji}</span><span className="tabular-nums">{quienes.length}</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                {lejos && (
                  <button type="button" onClick={irAlFinal} aria-label={nuevosAbajo ? `Ir al final, ${nuevosAbajo} mensajes nuevos` : 'Ir al final'}
                    className="absolute bottom-3 right-4 h-9 pl-2.5 pr-3.5 rounded-full bg-white text-[#0F2A5C] text-[12.5px] font-semibold shadow-lg ring-1 ring-slate-200 hover:bg-slate-50 active:scale-95 transition flex items-center gap-1.5">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5 12l7 7 7-7" /></svg>
                    {nuevosAbajo > 0 ? `${nuevosAbajo} ${nuevosAbajo === 1 ? 'nuevo' : 'nuevos'}` : 'Ir al final'}
                  </button>
                )}
              </div>

              {/* Escribir */}
              <div className="px-3 pt-2 pb-3 bg-white shrink-0 border-t border-slate-100">
                {(editando || respondiendo) && (
                  <div className="mb-2 flex items-center gap-2 rounded-xl bg-slate-100 border-l-[3px] border-[#1D4ED8] pl-3 pr-1.5 py-1.5">
                    <span className="min-w-0 flex-1 text-[12px] leading-snug">
                      <span className="block font-semibold text-[#1D4ED8]">
                        {editando ? 'Editando mensaje' : `Respondiendo a ${respondiendo!.autor_id === me.id_usuario ? 'ti' : titulo(respondiendo!.autor_nombre)}`}
                      </span>
                      <span className="block truncate text-slate-500">{corto(editando ?? respondiendo)}</span>
                    </span>
                    <button type="button" aria-label="Cancelar" onClick={() => { if (editando) { setEditando(null); setTexto(''); } else setRespondiendo(null); }}
                      className="w-7 h-7 rounded-full text-slate-500 hover:bg-slate-200 flex items-center justify-center">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                    </button>
                  </div>
                )}
                {archivo && (
                  <div className="mb-2 flex items-center gap-3 rounded-2xl bg-slate-100 p-2 pr-2.5">
                    <button type="button" onClick={() => abrirVisor(urlLocal ?? undefined, archivo.name, archivo.type, true)} aria-label="Ver antes de enviar"
                      className="shrink-0 rounded-xl overflow-hidden cursor-zoom-in active:scale-95 transition">
                      {vistaPrevia ? (
                        <img src={vistaPrevia} alt="Vista previa de la imagen" className="w-14 h-14 object-cover" />
                      ) : (
                        <span className="w-14 h-14 bg-[#E0ECFF] text-[#1D4ED8] flex items-center justify-center text-[12px] font-bold">
                          {(archivo.name.split('.').pop() ?? 'ARCH').slice(0, 4).toUpperCase()}
                        </span>
                      )}
                    </button>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-slate-800 truncate">{archivo.name}</span>
                      <span className="block text-[11.5px] text-slate-500 tabular-nums"><button type="button" onClick={() => abrirVisor(urlLocal ?? undefined, archivo.name, archivo.type, true)} className="text-[#1D4ED8] font-medium hover:underline mr-1.5">Ver</button>{archivo.size >= 1048576 ? `${(archivo.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(archivo.size / 1024))} KB`}</span>
                    </span>
                    <button type="button" aria-label="Quitar el archivo" onClick={() => { setArchivo(null); if (inputArchivoRef.current) inputArchivoRef.current.value = ''; }}
                      className="w-8 h-8 rounded-full text-slate-500 hover:bg-slate-200 flex items-center justify-center">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                    </button>
                  </div>
                )}
                {consultaHash !== null && consultaHash.length >= 2 && (
                  <div className="mb-2 rounded-2xl border border-slate-200 bg-white overflow-hidden" role="listbox" aria-label="Órdenes y contratos">
                    {sugerencias.length === 0 ? (
                      <p className="px-3.5 py-3 text-[12.5px] text-slate-400">Buscando órdenes, contratos o direcciones que empiecen con «{consultaHash}»…</p>
                    ) : sugerencias.map((s, i) => (
                      <button key={s.orden_trabajo} type="button" role="option" aria-selected={i === idxSug}
                        onMouseDown={(e) => { e.preventDefault(); elegirSugerencia(s); }} onMouseEnter={() => setIdxSug(i)}
                        className={`w-full flex items-center gap-3 px-3.5 py-2 text-left ${i === idxSug ? 'bg-[#EEF3FF]' : 'hover:bg-slate-50'}`}>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px] font-semibold text-[#0F2A5C] tabular-nums">Orden {s.orden_trabajo}{s.contrato ? ` · Contrato ${s.contrato}` : ''}</span>
                          <span className="block text-[12px] text-slate-500 truncate">{titulo(s.direccion)}{s.barrio ? ` · ${titulo(s.barrio.replace(/^\s*\d+\s*-\s*/, ''))}` : ''}</span>
                        </span>
                        <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">{s.estado === 'Cancelada' ? 'Incumplida' : s.estado}</span>
                      </button>
                    ))}
                  </div>
                )}
                {emojis && (
                  <div ref={emojiRef} className="mb-2 rounded-2xl border border-slate-200 bg-white overflow-hidden" role="dialog" aria-label="Elegir un emoji">
                    <div className="flex gap-1 px-2 pt-2" role="tablist">
                      {EMOJIS.map((c, i) => (
                        <button key={c.nombre} type="button" role="tab" aria-selected={catEmoji === i} onClick={() => setCatEmoji(i)}
                          className={`h-7 px-2.5 rounded-full text-[12px] transition ${catEmoji === i ? 'bg-[#EEF3FF] text-[#0F2A5C] font-medium' : 'text-slate-500 hover:bg-slate-100'}`}>{c.nombre}</button>
                      ))}
                    </div>
                    <div className="grid gap-0.5 p-2 max-h-[168px] overflow-auto scroll-fino" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(38px, 1fr))' }}>
                      {EMOJIS[catEmoji].lista.map((e) => (
                        <button key={e} type="button" onClick={() => insertarEmoji(e)} aria-label={`Insertar ${e}`}
                          className="h-9 rounded-lg text-[22px] leading-none hover:bg-slate-100 active:scale-90 transition">{e}</button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex items-end gap-1 rounded-[22px] bg-slate-100 p-1.5 focus-within:ring-2 focus-within:ring-[#1D4ED8]/25 transition">
                  <input ref={inputArchivoRef} type="file" className="hidden" onChange={(e) => elegirArchivo(e.target.files?.[0] ?? null)}
                    accept={ACCEPT} aria-label="Adjuntar archivo" />
                  {!editando && (
                    <button type="button" onClick={() => inputArchivoRef.current?.click()} aria-label="Adjuntar un archivo"
                      className="w-9 h-9 shrink-0 rounded-full text-slate-500 hover:bg-slate-200/70 active:scale-95 transition flex items-center justify-center">
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 11.5l-8.6 8.6a5 5 0 01-7-7l8.6-8.6a3.3 3.3 0 014.7 4.7l-8.6 8.6a1.7 1.7 0 01-2.4-2.4l7.9-7.9" /></svg>
                    </button>
                  )}
                  <textarea ref={textareaRef} value={texto} rows={1} aria-label="Escribe un mensaje" onPaste={alPegar}
                    onChange={alCambiarTexto} onKeyDown={alTeclear}
                    placeholder={editando ? 'Edita el mensaje' : 'Mensaje'}
                    className="flex-1 resize-none bg-transparent px-2 py-[9px] max-h-[104px] text-[14px] leading-[1.35] text-slate-800 placeholder:text-slate-400 outline-none" />
                  <button type="button" data-emoji-boton onClick={() => setEmojis((v) => !v)} aria-label="Insertar un emoji" aria-expanded={emojis}
                    className={`w-9 h-9 shrink-0 rounded-full active:scale-95 transition flex items-center justify-center ${emojis ? 'bg-slate-200 text-[#0F2A5C]' : 'text-slate-500 hover:bg-slate-200/70'}`}>
                    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5a4.5 4.5 0 007 0" /><path d="M9 9.5h.01M15 9.5h.01" /></svg>
                  </button>
                  <button type="button" onClick={enviar} disabled={!texto.trim() && !archivo} aria-label={editando ? 'Guardar cambios' : 'Enviar mensaje'}
                    className="w-9 h-9 shrink-0 rounded-full bg-[#0F2A5C] text-white hover:bg-[#163a78] active:scale-90 transition disabled:bg-slate-300 flex items-center justify-center">
                    {editando ? (
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                    ) : (
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
                    )}
                  </button>
                </div>
                <p className="mt-1.5 px-2 text-[11px] text-slate-400">Enter envía · Escribe # para citar una orden o contrato · Ctrl + V pega capturas</p>
              </div>
            </>
          )}
        </section>
      )}

      {visor && (
        <div className="fixed inset-0 z-50 flex flex-col bg-slate-900/80" role="dialog" aria-modal="true" aria-label={`Vista previa de ${visor.nombre}`}
          onMouseDown={(e) => { if (e.target === e.currentTarget) setVisor(null); }}>
          <div className="flex items-center gap-3 px-5 h-14 shrink-0 text-white">
            <p className="min-w-0 flex-1 truncate text-[15px] font-medium">{visor.nombre}{visor.local ? ' · todavía no enviado' : ''}</p>
            <button type="button" onClick={() => descargar(visor)} disabled={descargando}
              className="h-9 px-4 rounded-full bg-white text-[#0F2A5C] text-[13px] font-semibold hover:bg-slate-100 active:scale-95 transition disabled:opacity-60">
              {descargando ? 'Descargando…' : 'Descargar'}
            </button>
            <a href={visor.url} target="_blank" rel="noopener noreferrer"
              className="h-9 px-4 rounded-full bg-white/15 text-white text-[13px] font-medium hover:bg-white/25 active:scale-95 transition inline-flex items-center">
              Abrir en otra pestaña
            </a>
            <button type="button" onClick={() => setVisor(null)} aria-label="Cerrar la vista previa"
              className="w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 active:scale-95 transition flex items-center justify-center">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
          <div className="flex-1 min-h-0 px-5 pb-5 flex items-center justify-center" onMouseDown={(e) => { if (e.target === e.currentTarget) setVisor(null); }}>
            {visor.tipo.startsWith('image/') ? (
              <img src={visor.url} alt={visor.nombre} className="max-w-full max-h-full object-contain rounded-xl bg-white/5" />
            ) : esPdf(visor.tipo, visor.nombre) ? (
              <iframe src={visor.url} title={visor.nombre} className="w-full h-full rounded-xl bg-white" />
            ) : (
              <div className="rounded-2xl bg-white px-8 py-10 text-center max-w-sm">
                <p className="text-[15px] font-semibold text-[#0F2A5C]">Este tipo de archivo no tiene vista previa</p>
                <p className="mt-1 text-[13px] text-slate-500">Puedes descargarlo para abrirlo en tu computador.</p>
              </div>
            )}
          </div>
        </div>
      )}

      <button type="button" onClick={() => setAbierto((v) => !v)}
        aria-label={totalNoLeidos > 0 ? `Chat interno, ${totalNoLeidos} mensajes sin leer` : 'Chat interno'} aria-expanded={abierto}
        className="relative w-14 h-14 rounded-full bg-[#0F2A5C] hover:bg-[#163a78] text-white flex items-center justify-center active:scale-[0.94] transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
        style={{ boxShadow: '0 10px 28px -6px rgba(15,42,92,.55), 0 2px 6px rgba(15,23,42,.2)' }}>
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {abierto ? <path d="M6 9l6 6 6-6" /> : <path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z" />}
        </svg>
        {totalNoLeidos > 0 && !abierto && (
          <span className="absolute -top-1 -right-1 min-w-[22px] h-[22px] px-1 rounded-full bg-red-500 text-white text-[11px] font-bold flex items-center justify-center border-2 border-white tabular-nums">
            {totalNoLeidos > 9 ? '+9' : totalNoLeidos}
          </span>
        )}
      </button>
    </div>
  );
}
