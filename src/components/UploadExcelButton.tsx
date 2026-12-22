"use client";
import React, { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { supabase } from '@/lib/supabase';
import { useArea } from '@/components/AreaProvider';

// Helper to handle Excel dates
const parseExcelDate = (excelDate: string | number | undefined | null) => {
  if (!excelDate) return null;
  // If it's a number, it's an Excel serial date
  if (typeof excelDate === 'number') {
    // Excel epoch is 1899-12-30
    const date = new Date(Math.round((excelDate - 25569) * 86400 * 1000));
    return date.toISOString();
  }
  // Try to parse string
  const date = new Date(excelDate);
  if (!isNaN(date.getTime())) {
    return date.toISOString();
  }
  return null;
};

const normalizeLocalidad = (rawLocalidad: string) => {
  if (!rawLocalidad) return '';
  // Extraer el texto dentro del último par de paréntesis
  const match = rawLocalidad.match(/\(([^)]+)\)[^(]*$/);
  let normalized = match ? match[1].trim().toUpperCase() : rawLocalidad.trim().toUpperCase();
  // Quitar prefijos numéricos tipo "35-JAMUNDI" → "JAMUNDI"
  normalized = normalized.replace(/^\d+\s*-\s*/, '');
  // Unificar variantes conocidas
  if (normalized === 'SANTIAGO DE CALI') normalized = 'CALI';
  return normalized;
};

// Helper to normalize Tecnico nombre
const normalizeTecnicoNombre = (rawTecnico: string) => {
  if (!rawTecnico) return null;
  const trimmed = rawTecnico.trim().toLowerCase();

  // Se eliminó 'programado' de las excepciones para que pueda ser asignado
  if (trimmed === '') return null;

  const cleaned = trimmed
    .replace(/^spr\.?\s*/g, '') // Elimina prefijos de supervisor
    .trim();

  return cleaned;
};

// ─── Helpers para parsear HTML ───────────────────────────────────────

/**
 * Dado el texto HTML completo del archivo, devuelve un array de strings,
 * uno por cada "página" (orden). Las páginas están separadas por
 * <H1 class=SaltoDePagina>.
 */
const splitHtmlPages = (html: string): string[] => {
  // Dividir por el tag H1 con class SaltoDePagina (case-insensitive).
  // El marcador aparece AL FINAL de cada orden, no al inicio — así que
  // el primer segmento (parts[0]) ya contiene la primera orden completa
  // y debe conservarse. Se descartan solo los segmentos vacíos o que no
  // contienen datos de una orden real (ej. el sobrante después del
  // último marcador, que queda casi vacío).
  const parts = html.split(/<H1[^>]*class\s*=\s*["']?SaltoDePagina["']?[^>]*>/i);
  return parts.filter(p => p.trim().length > 0 && normalizarTexto(decodeHtmlEntities(p)).includes('numero de la orden'));
};

/**
 * Decodifica las entidades HTML más comunes que aparecen en estos
 * reportes (tildes, ñ, etc.) — el archivo no siempre usa UTF-8 puro.
 */
const decodeHtmlEntities = (s: string): string =>
  s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&Oacute;/gi, 'Ó')
    .replace(/&aacute;/gi, 'á')
    .replace(/&Aacute;/gi, 'Á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&Eacute;/gi, 'É')
    .replace(/&iacute;/gi, 'í')
    .replace(/&Iacute;/gi, 'Í')
    .replace(/&uacute;/gi, 'ú')
    .replace(/&Uacute;/gi, 'Ú')
    .replace(/&ntilde;/gi, 'ñ')
    .replace(/&Ntilde;/gi, 'Ñ')
    .replace(/&amp;/gi, '&');

const extractFieldsFromPage = (pageHtml: string): Record<string, string> => {
  const fields: Record<string, string> = {};

  // Buscar todas las filas <TR>...</TR>
  const trRegex = /<TR[^>]*>([\s\S]*?)<\/TR>/gi;
  let trMatch: RegExpExecArray | null;

  while ((trMatch = trRegex.exec(pageHtml)) !== null) {
    const rowContent = trMatch[1];
    // Extraer todas las celdas <TD> de la fila
    const tdRegex = /<TD[^>]*>([\s\S]*?)<\/TD>/gi;
    const cells: string[] = [];
    let tdMatch: RegExpExecArray | null;
    while ((tdMatch = tdRegex.exec(rowContent)) !== null) {
      const cellText = decodeHtmlEntities(tdMatch[1].replace(/<[^>]*>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      cells.push(cellText);
    }

    // Cada fila de este reporte puede traer UNO o DOS pares label→valor
    // (ej: "Departamento | 5-VALLE DEL CAUCA | Localidad | 18-CALI" son
    // 4 celdas = 2 pares en la misma fila). Se procesan de a pares.
    for (let i = 0; i + 1 < cells.length; i += 2) {
      const label = cells[i].replace(/:$/, '').trim();
      const value = cells[i + 1].trim();
      if (label) {
        fields[label] = value;
      }
    }
  }

  return fields;
};

/** Quita tildes para que la búsqueda de etiquetas no falle por acentos
 * (ej. "Número" vs "numero"). */
const normalizarTexto = (s: string): string =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Convierte "26-09-2026 10:19:33" (DD-MM-YYYY HH:MM:SS) a ISO.
 * new Date() de JS no interpreta este formato de forma confiable. */
const parseFechaHtml = (raw: string): string | null => {
  const match = raw.match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (match) {
    const [, dd, mm, yyyy, hh, min, ss] = match;
    const date = new Date(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(min), Number(ss));
    if (!isNaN(date.getTime())) return date.toISOString();
  }
  const fallback = new Date(raw);
  return isNaN(fallback.getTime()) ? null : fallback.toISOString();
};

/** Compara nombres de columna ignorando tildes, mayúsculas, espacios y guiones bajos
 * ("PLAN_COMERCIAL" = "Plan Comercial", "DESCRIPCIÓN CATEGORIA" = "descripcion categoria"). */
const normalizarClave = (s: string): string =>
  normalizarTexto(s).replace(/[^a-z0-9]/g, '');

const leerColumna = (row: Record<string, string | number>, ...nombres: string[]): string | number => {
  const objetivos = nombres.map(normalizarClave);
  const key = Object.keys(row).find(k => objetivos.includes(normalizarClave(k)));
  return key !== undefined ? row[key] : '';
};

const mapHtmlFieldsToOrden = (fields: Record<string, string>) => {
  const keys = Object.keys(fields);
  const buscar = (...condiciones: ((k: string) => boolean)[]) => {
    for (const cond of condiciones) {
      const found = keys.find(cond);
      if (found) return found;
    }
    return undefined;
  };

  // Buscar el campo de suscripción/contrato
  const suscripcionKey = buscar(k => normalizarTexto(k).includes('suscripci') || normalizarTexto(k).includes('contrato'));
  const suscripcionRaw = suscripcionKey ? fields[suscripcionKey] : '';

  let contrato = '';
  let nombreUsuario = '';
  if (suscripcionRaw) {
    const dashIndex = suscripcionRaw.indexOf('-');
    if (dashIndex !== -1) {
      contrato = suscripcionRaw.substring(0, dashIndex).trim();
      nombreUsuario = suscripcionRaw.substring(dashIndex + 1).trim();
    } else {
      contrato = suscripcionRaw.trim();
    }
  }

  const ordenKey = buscar(
    k => normalizarTexto(k).includes('numero') && normalizarTexto(k).includes('orden'),
    k => normalizarTexto(k) === 'orden'
  );
  const ordenTrabajo = ordenKey ? fields[ordenKey].trim() : '';

  const direccionKey = buscar(k => normalizarTexto(k).includes('direcci'));
  const direccion = direccionKey ? fields[direccionKey].trim() : '';

  const barrioKey = buscar(k => normalizarTexto(k).includes('barrio') || normalizarTexto(k).includes('sector'));
  const barrio = barrioKey ? fields[barrioKey].trim() : '';

  const localidadKey = buscar(k => normalizarTexto(k).includes('localidad') || normalizarTexto(k).includes('municipio'));
  const localidadRaw = localidadKey ? fields[localidadKey].trim() : '';
  const localidad = normalizeLocalidad(localidadRaw);

  const descripcionKey = buscar(
    k => normalizarTexto(k).includes('tipo') && normalizarTexto(k).includes('trabajo'),
    k => normalizarTexto(k).includes('descripci')
  );
  const descripcion = descripcionKey ? fields[descripcionKey].trim() : '';

  const fechaKey = buscar(k => normalizarTexto(k).includes('fecha') && (normalizarTexto(k).includes('asignaci') || normalizarTexto(k).includes('creaci')));
  const fechaRaw = fechaKey ? fields[fechaKey].trim() : '';
  const fechaAsignacion = fechaRaw ? parseFechaHtml(fechaRaw) : null;

  // "Comentario de la orden" trae el texto real de la solicitud del
  // cliente; se prioriza sobre "Solicitud" (que es solo un número+tipo).
  const observacionKey = buscar(
    k => normalizarTexto(k).includes('comentario'),
    k => normalizarTexto(k).includes('observaci')
  );
  const observacion = observacionKey ? fields[observacionKey].trim() : '';

  const medidorKey = buscar(k => normalizarTexto(k).includes('medidor') && !normalizarTexto(k).includes('marca') && !normalizarTexto(k).includes('retirado') && !normalizarTexto(k).includes('instalado'));
  const numeroMedidor = medidorKey ? fields[medidorKey].trim() : '';

  // Unidad Operativa (ej. "5218-HLGAS SERV ASOC", "5213 - HLGAS CONEX COM").
  // Se guarda el texto tal cual; un trigger en la base de datos calcula el área.
  const unidadKey = buscar(k => normalizarTexto(k).includes('unidad') && normalizarTexto(k).includes('operativa'));
  const unidadOperativa = unidadKey ? fields[unidadKey].trim() : '';

  // Datos adicionales de la solicitud (etiquetas exactas del reporte, sin tildes/mayúsculas)
  const leerCampo = (...etiquetas: string[]): string | null => {
    const k = keys.find(key => etiquetas.includes(normalizarTexto(key).trim()));
    const v = k ? fields[k].trim() : '';
    return v || null;
  };
  const solicitud = leerCampo('solicitud');
  const actividad = leerCampo('actividad');
  const telefono = leerCampo('telefono');
  const categoria = leerCampo('categoria');
  const tipoInmueble = leerCampo('tipo de inmueble');
  const estadoProducto = leerCampo('estado del producto');
  const marcaMedidor = leerCampo('marca del medidor');
  const horaAcordada = leerCampo('hora acordada');

  // Plan comercial: viene como "//PLAN COMERCIAL CONSTRUCTORA"; se guarda sin las barras.
  const planKey = buscar(k => normalizarTexto(k).includes('plan com'));
  const planComercial = planKey ? (fields[planKey].split('//').pop() || '').trim() : '';

  return {
    orden_trabajo: ordenTrabajo,
    contrato,
    direccion,
    barrio,
    localidad,
    descripcion_del_trabajo: descripcion,
    fecha_asignacion_ot: fechaAsignacion,
    observacion_solicitud: observacion,
    estado: 'Pendiente',
    id_tecnico_asignado: null,    // HTML nunca trae técnico
    nombre_usuario: nombreUsuario,
    numero_medidor: numeroMedidor,
    unidad_operativa: unidadOperativa || null,
    plan_comercial: planComercial || null,
    solicitud,
    actividad,
    telefono,
    categoria,
    tipo_inmueble: tipoInmueble,
    estado_producto: estadoProducto,
    marca_medidor: marcaMedidor,
    hora_acordada: horaAcordada,
    alerta_orden: null as string | null,       // 'DOBLE' | 'POSIBLE_DUPLICADA' | null
    orden_relacionada: null as string | null,  // orden con el mismo contrato que originó la alerta
    cobro_hl: normalizarTexto(observacion).includes('ot para cobro hl'), // observación "OT PARA COBRO HL"
  };
};

// ─── Componente principal ────────────────────────────────────────────

// ─── Filtro de órdenes dobles (solo flujo HTML) ──────────────────────
const COL_FECHA_CIERRE = 'fecha_cierre'; // columna donde se guarda la fecha de cierre (verificar con grep)
const COLUMNAS_FILTRO_DOBLE: string = `orden_trabajo, contrato, estado, area, descripcion_del_trabajo, observacion_solicitud, id_tecnico_asignado, ${COL_FECHA_CIERRE}`;
const TIPO_TRABAJO_ESPECIAL = '12137';
const PALABRA_CLAVE_ESPECIAL = 'enmallamiento';
const VENTANA_MIN_DIAS = 0; // sin mínimo: una orden efectiva reciente del mismo contrato también cuenta
const VENTANA_MAX_DIAS = 21; // 3 semanas

/** Área que el trigger de la base asignará según la Unidad Operativa
 * (5218→SA; 5212/5213→RI; sin unidad→SA; otra→SIN). Solo para comparar contratos dentro del mismo área. */
const areaDeUnidad = (unidad: unknown): string => {
  const codigo = (String(unidad || '').match(/^\s*(\d+)/) || [])[1] || '';
  if (!codigo) return 'SA';
  if (codigo === '5218') return 'SA';
  if (codigo === '5212' || codigo === '5213') return 'RI';
  return 'SIN';
};

// ─── Resultado de la carga del HTML ──────────────────────────────────
interface AlertaCarga {
  tipo: 'POSIBLE_DUPLICADA' | 'DOBLE';
  orden: string;
  contrato: string;
  relacionada: string;
  relEstado: string;
  relCierre: string | null;
  relTipoTrabajo: string;
  relObservacion: string;
  relTecnico: string;
  relComentario: string;
}

interface ResultadoCarga {
  nombreArchivo: string;
  nuevas: number;
  existian: number;
  otraArea: number;
  alertas: AlertaCarga[];
}

/** "hoy", "hace 1 día", "hace 7 días" (hora de Bogotá). */
const haceDias = (iso: string | null) => {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (isNaN(t)) return '';
  const dia = (x: number) => new Date(x).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
  const n = Math.round((new Date(dia(Date.now())).getTime() - new Date(dia(t)).getTime()) / 86400000);
  return n <= 0 ? 'hoy' : n === 1 ? 'hace 1 día' : `hace ${n} días`;
};
const corto = (t: string, n = 170) => (t.length > n ? `${t.slice(0, n).trim()}…` : t);

// ─── Depuración del HTML para imprimir ───────────────────────────────

interface FilaDepuracion {
  pagina: string;            // HTML de la orden (con su salto de página)
  orden: string | null;      // null = trozo sin orden (se conserva siempre)
  contrato: string;
  yaImpresa: boolean;        // ya estaba en la app y entregada / cerrada
  cargada: boolean;          // ya existía en la app
  detalle: string;           // texto del reporte
  etiqueta?: 'asig' | 'sin' | 'efe' | 'inc' | 'prog';
}

interface Depuracion {
  nombreArchivo: string;
  prefix: string;
  suffix: string;
  filas: FilaDepuracion[];
  incluir: Set<string>;      // órdenes ya impresas que se imprimirán de todos modos
}

const MARCADOR_PAGINA = /<H1[^>]*class\s*=\s*["']?SaltoDePagina["']?[^>]*>[\s\S]*?<\/H1>/gi;

/** Parte el HTML en: encabezado, una pieza por orden (incluye su salto de página) y cierre. */
const partirHtml = (html: string) => {
  const body = /<body[^>]*>/i.exec(html);
  const inicio = body ? body.index + body[0].length : 0;
  const prefix = html.slice(0, inicio);
  const cuerpo = html.slice(inicio);
  const paginas: string[] = [];
  const re = new RegExp(MARCADOR_PAGINA.source, 'gi');
  let ultimo = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cuerpo)) !== null) {
    paginas.push(cuerpo.slice(ultimo, m.index + m[0].length));
    ultimo = m.index + m[0].length;
  }
  let suffix = cuerpo.slice(ultimo);
  // Última orden sin salto de página al final
  const cierre = suffix.search(/<\/body>/i);
  const restoAntes = cierre >= 0 ? suffix.slice(0, cierre) : suffix;
  if (normalizarTexto(decodeHtmlEntities(restoAntes)).includes('numero de la orden')) {
    paginas.push(restoAntes);
    suffix = cierre >= 0 ? suffix.slice(cierre) : '';
  }
  return { prefix, paginas, suffix };
};

// ── Constantes de página Carta (fáciles de ajustar) ─────────────────────────
const PAGE_W_MM   = 215.9;  // Letter width  (8.5 in)
const PAGE_H_MM   = 279.4;  // Letter height (11 in)
const MARGIN_MM   = 6;      // @page margin
const SAFETY_PX   = 12;     // colchón para evitar hoja en blanco

/** N.º de filas vacías (height 27 o 30) a eliminar al final de "ITEMS UTILIZADOS". */
const FILAS_ITEMS_A_QUITAR = 3;

/**
 * Elimina las últimas N filas vacías de la tabla "ITEMS UTILIZADOS":
 * <tr> con height="27" o "30" cuyas celdas contienen solo &nbsp; o espacios.
 * Llama a esta función ANTES de completarObservacion en el pipeline de impresión.
 */
const quitarFilasItems = (pagina: string, cantidad = FILAS_ITEMS_A_QUITAR): string => {
  const RE_FILA_VACIA = /<tr[^>]*height=["']?(?:27|30)["']?[^>]*>(?:\s*<td[^>]*>(?:&nbsp;|\s)*<\/td>)+\s*<\/tr>/gi;

  // Limitar búsqueda a la sección "ITEMS UTILIZADOS" (hasta "Firma" si existe)
  // para no eliminar por error filas vacías de la zona de firmas.
  const mItems = /items(?:\s|&nbsp;|<[^>]*>)+utilizados/i.exec(pagina);
  let inicio = 0;
  let fin = pagina.length;
  if (mItems) {
    inicio = mItems.index;
    const resto = pagina.slice(inicio);
    const mFirma = /firma\b/i.exec(resto);
    if (mFirma) {
      fin = inicio + mFirma.index;
    }
  }

  const buscarMatches = (desde: number, hasta: number) => {
    const segmento = pagina.slice(desde, hasta);
    const reCopy = new RegExp(RE_FILA_VACIA.source, 'gi');
    const found: { index: number; len: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = reCopy.exec(segmento)) !== null) {
      found.push({ index: desde + m.index, len: m[0].length });
    }
    return found;
  };

  let matches = buscarMatches(inicio, fin);
  if (matches.length === 0 && (inicio > 0 || fin < pagina.length)) {
    matches = buscarMatches(0, pagina.length);
  }

  // Quitar solo las últimas N filas vacías
  const aEliminar = matches.slice(-cantidad);
  if (aEliminar.length === 0) return pagina;

  let result = pagina;
  for (let i = aEliminar.length - 1; i >= 0; i--) {
    const { index, len } = aEliminar[i];
    result = result.slice(0, index) + result.slice(index + len);
  }
  return result;
};

/**
 * Reemplaza el &lt;textarea&gt; "Comentario de la orden" por un &lt;div class="obs-comentario"&gt;
 * que se estira para ocupar todo el espacio libre de la hoja Carta sin empujar la orden
 * a una segunda hoja. La lógica es:
 *   1. Limpia el texto: colapsa espacios/saltos, trim, minúsculas, escapa &, < y >.
 *   2. Emite un div sin alto fijo ni line-clamp; solo con width y tipografía base.
 *   3. El script inyectado en generarHtmlDepurado mide el alto disponible en JS
 *      y asigna max-height + -webkit-line-clamp al div en cada orden.
 * Si el comentario es corto no fuerza altura: solo limita el máximo.
 * Si el texto sobra tras estirarse al máximo, se corta con "…".
 */
const completarObservacion = (pagina: string) =>
  pagina.replace(/(<textarea[^>]*>)([\s\S]*?)<\/textarea>/gi, (_m, _apertura: string, contenido: string) => {
    // 1. Limpiar texto: colapsar espacios/saltos → un espacio, trim, minúsculas, escapar & < >
    const texto = contenido
      .replace(/[\r\n\t ]+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    // 2. Div sin alto fijo; el script JS asignará max-height después de medir la orden
    return `<div class="obs-comentario" style="width:800px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.2;overflow:hidden;word-wrap:break-word;overflow-wrap:anywhere;white-space:normal;">${texto}</div>`;
  });

const textoCreado = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const zona = { timeZone: 'America/Bogota' } as const;
  const hora = d.toLocaleTimeString('es-CO', { ...zona, hour: 'numeric', minute: '2-digit', hour12: true });
  const esHoy = d.toLocaleDateString('es-CO', zona) === new Date().toLocaleDateString('es-CO', zona);
  return esHoy ? `hoy a las ${hora}` : `el ${d.toLocaleDateString('es-CO', { ...zona, day: 'numeric', month: 'short' })} a las ${hora}`;
};

interface UploadExcelButtonProps {
  onUploadSuccess?: () => void;
}

export default function UploadExcelButton({ onUploadSuccess }: UploadExcelButtonProps = {}) {
  const [loading, setLoading] = useState(false);
  const { area: areaArchivo } = useArea();
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [depuracion, setDepuracion] = useState<Depuracion | null>(null);
  const [resultado, setResultado] = useState<ResultadoCarga | null>(null);
  const cerrarVentana = () => { setDepuracion(null); setResultado(null); };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const extension = file.name.split('.').pop()?.toLowerCase() || '';
    const isHtml = extension === 'html' || extension === 'htm';
    const isExcel = extension === 'xlsx' || extension === 'xls' || extension === 'csv';

    if (!isHtml && !isExcel) {
      toast.error('Formato no soportado. Use archivos Excel (.xlsx, .xls, .csv) o HTML (.html, .htm).');
      return;
    }

    setLoading(true);
    toast.loading('Procesando datos...', { id: 'excel-upload' });

    try {
      let formattedData: Record<string, unknown>[];

      if (isHtml) {
        // ─── Flujo HTML ────────────────────────────────────────
        const text = await file.text();
        const pages = splitHtmlPages(text);

        if (pages.length === 0) {
          throw new Error('No se encontraron órdenes en el archivo HTML.');
        }

        formattedData = pages
          .map(page => {
            const fields = extractFieldsFromPage(page);
            return mapHtmlFieldsToOrden(fields);
          })
          .filter(orden => !!orden.orden_trabajo); // Solo órdenes con número válido

        if (formattedData.length === 0) {
          throw new Error('No se encontraron órdenes válidas en el archivo HTML.');
        }

        // ─── Sincronización HTML: solo insertar nuevas ─────────
        const htmlOrdenIds = formattedData.map(o => String(o.orden_trabajo));

        const { data: ordenesExistentes, error: fetchError } = await supabase
          .from('ordenes')
          .select('orden_trabajo, contrato, estado, id_tecnico_asignado, creado_en, fecha_cierre')
          .in('orden_trabajo', htmlOrdenIds);

        if (fetchError) throw fetchError;

        const existentesSet = new Set(ordenesExistentes?.map(o => o.orden_trabajo));

        // Filtrar: solo órdenes que NO existen en la BD
        const nuevasOrdenes = formattedData.filter(
          o => !existentesSet.has(String(o.orden_trabajo))
        );

        // ─── Filtro de órdenes dobles: mismo contrato (y misma área), otro número de orden ───
        const resumenDobles: string[] = [];
        const resumenPosibles: string[] = [];
        const alertasCarga: AlertaCarga[] = [];
        {
          type PrevOrden = { orden_trabajo: string; area: string; estado: string; cierre: string | null; tipo?: string; obs?: string; tecnicoId?: string };
          const porContrato = new Map<string, PrevOrden[]>();

          // 1) Órdenes que la app ya tiene con esos contratos (abiertas y cerradas)
          const contratos = Array.from(
            new Set(nuevasOrdenes.map(o => String(o.contrato || '').trim()).filter(Boolean))
          );
          for (let i = 0; i < contratos.length; i += 100) {
            const { data: previas, error: prevError } = await supabase
              .from('ordenes')
              .select(COLUMNAS_FILTRO_DOBLE)
              .in('contrato', contratos.slice(i, i + 100));
            if (prevError) throw prevError;
            for (const r of ((previas || []) as unknown as Record<string, unknown>[])) {
              const c = String(r.contrato || '').trim();
              if (!c) continue;
              const lista = porContrato.get(c) || [];
              lista.push({
                orden_trabajo: String(r.orden_trabajo),
                area: String(r.area || ''),
                estado: String(r.estado || ''),
                cierre: r[COL_FECHA_CIERRE] ? String(r[COL_FECHA_CIERRE]) : null,
                tipo: String(r.descripcion_del_trabajo || ''),
                obs: String(r.observacion_solicitud || ''),
                tecnicoId: r.id_tecnico_asignado ? String(r.id_tecnico_asignado) : undefined,
              });
              porContrato.set(c, lista);
            }
          }

          // 2) Revisar cada orden nueva (también contra las anteriores de este mismo archivo)
          const ahora = Date.now();
          const DIA_MS = 86400000;
          for (const o of nuevasOrdenes) {
            const contrato = String(o.contrato || '').trim();
            if (!contrato) continue; // sin contrato no hay con qué comparar: se sube normal
            const numero = String(o.orden_trabajo);
            const areaNueva = areaDeUnidad(o.unidad_operativa);
            const previas = (porContrato.get(contrato) || []).filter(
              p => p.area === areaNueva && p.orden_trabajo !== numero
            );

            if (previas.length > 0) {
              // "Orden doble" solo si el contrato tiene otra orden VIVA (Pendiente o Programada).
              // Si las otras ya están cerradas (Efectiva o Cancelada) no es doble.
              const viva = previas.find(p => p.estado === 'Pendiente' || p.estado === 'Programada');
              if (viva) {
                o.alerta_orden = 'DOBLE';
                o.orden_relacionada = viva.orden_trabajo;
              }

              // Caso especial: tipo de trabajo 12137 + "enmallamiento" + orden efectiva cerrada en las últimas 3 semanas
              const codigoTipo = (String(o.descripcion_del_trabajo || '').match(/^\s*(\d+)/) || [])[1] || '';
              const dice = normalizarTexto(String(o.observacion_solicitud || '')).includes(PALABRA_CLAVE_ESPECIAL);
              if (codigoTipo === TIPO_TRABAJO_ESPECIAL && dice) {
                const cerrada = previas.find(p => {
                  if (p.estado !== 'Efectiva' || !p.cierre) return false;
                  const t = new Date(p.cierre).getTime();
                  if (isNaN(t)) return false;
                  const dias = (ahora - t) / DIA_MS;
                  return dias >= VENTANA_MIN_DIAS && dias <= VENTANA_MAX_DIAS;
                });
                if (cerrada) {
                  o.alerta_orden = 'POSIBLE_DUPLICADA';
                  o.orden_relacionada = cerrada.orden_trabajo;
                }
              }

              if (o.alerta_orden === 'POSIBLE_DUPLICADA' || o.alerta_orden === 'DOBLE') {
                const rel = previas.find(p => p.orden_trabajo === String(o.orden_relacionada));
                alertasCarga.push({
                  tipo: o.alerta_orden as 'POSIBLE_DUPLICADA' | 'DOBLE',
                  orden: numero,
                  contrato,
                  relacionada: String(o.orden_relacionada || ''),
                  relEstado: rel?.estado || '',
                  relCierre: rel?.cierre || null,
                  relTipoTrabajo: rel?.tipo || '',
                  relObservacion: (rel?.obs || '').replace(/\s+/g, ' ').trim(),
                  relTecnico: rel?.tecnicoId || '',
                  relComentario: '',
                });
              }
              if (o.alerta_orden === 'POSIBLE_DUPLICADA') {
                resumenPosibles.push(`${numero} (contrato ${contrato}, cerrada la ${o.orden_relacionada})`);
              } else if (o.alerta_orden === 'DOBLE') {
                resumenDobles.push(`${numero} (contrato ${contrato}, ya está viva la ${o.orden_relacionada})`);
              }
            }

            // Registrar esta orden para las siguientes del mismo archivo
            const lista = porContrato.get(contrato) || [];
            lista.push({ orden_trabajo: numero, area: areaNueva, estado: 'Pendiente', cierre: null });
            porContrato.set(contrato, lista);
          }
        }

        let insertadasCount = 0;
        let otraAreaCount = 0;
        if (nuevasOrdenes.length > 0) {
          const { error: insertError } = await supabase
            .from('ordenes')
            .insert(nuevasOrdenes);

          if (insertError) throw insertError;
          insertadasCount = nuevasOrdenes.length;

          const nuevasIds = nuevasOrdenes.map(o => String(o.orden_trabajo));
          for (let i = 0; i < nuevasIds.length; i += 200) {
            const chunk = nuevasIds.slice(i, i + 200);
            const { data: verifData } = await supabase
              .from('ordenes')
              .select('orden_trabajo, area')
              .in('orden_trabajo', chunk);

            if (verifData) {
              otraAreaCount += verifData.filter(o => o.area !== areaArchivo).length;
            }
          }
        }

        // Contexto de las alertas: quién cerró la orden anterior y qué dijo (no bloquea la carga si falla)
        try {
          const rels = Array.from(new Set(alertasCarga.map(a => a.relacionada).filter(Boolean)));
          if (rels.length > 0) {
            const { data: hist } = await supabase
              .from('historial_ordenes')
              .select('orden_trabajo, estado, comentario, fecha, usuario')
              .in('orden_trabajo', rels)
              .in('estado', ['Efectiva', 'Cancelada', 'Incumplida'])
              .order('fecha', { ascending: false });
            const ultimo = new Map<string, { comentario: string; usuario: string }>();
            for (const h of (hist || []) as { orden_trabajo: string; comentario: string | null; usuario: string | null }[]) {
              if (!ultimo.has(h.orden_trabajo)) ultimo.set(h.orden_trabajo, { comentario: String(h.comentario || '').trim(), usuario: String(h.usuario || '') });
            }
            const ids = Array.from(new Set(alertasCarga.map(a => a.relTecnico).filter(Boolean)));
            const correos = Array.from(new Set(Array.from(ultimo.values()).map(u => u.usuario).filter(Boolean)));
            const porId = new Map<string, string>();
            const porCorreo = new Map<string, string>();
            if (ids.length > 0) {
              const { data: p1 } = await supabase.from('perfiles').select('id_usuario, nombre').in('id_usuario', ids);
              (p1 || []).forEach((p: any) => porId.set(p.id_usuario, p.nombre));
            }
            if (correos.length > 0) {
              const { data: p2 } = await supabase.from('perfiles').select('email, nombre').in('email', correos);
              (p2 || []).forEach((p: any) => porCorreo.set(p.email, p.nombre));
            }
            for (const a of alertasCarga) {
              const u = ultimo.get(a.relacionada);
              a.relComentario = u?.comentario || '';
              a.relTecnico = (u?.usuario && porCorreo.get(u.usuario)) || porId.get(a.relTecnico) || '';
            }
          }
        } catch (err) {
          console.error('No se pudo completar el contexto de las alertas:', err);
        }

        const protegidas = formattedData.length - insertadasCount;
        const resultadoCarga: ResultadoCarga = { nombreArchivo: file.name, nuevas: insertadasCount, existian: protegidas, otraArea: otraAreaCount, alertas: alertasCarga };
        toast.dismiss('excel-upload');

        // ─── Depuración para imprimir (no bloquea la carga si algo falla) ───
        try {
          const previas = new Map<string, { estado?: string; id_tecnico_asignado?: string | null; creado_en?: string | null; fecha_cierre?: string | null }>();
          (ordenesExistentes || []).forEach((o: any) => previas.set(String(o.orden_trabajo), o));
          const idsTec = Array.from(new Set((ordenesExistentes || []).map((o: any) => o.id_tecnico_asignado).filter(Boolean)));
          const nombresTec = new Map<string, string>();
          if (idsTec.length > 0) {
            const { data: perf } = await supabase.from('perfiles').select('id_usuario, nombre').in('id_usuario', idsTec);
            (perf || []).forEach((p: any) => nombresTec.set(p.id_usuario, p.nombre));
          }
          const partes = partirHtml(text);
          const filas: FilaDepuracion[] = partes.paginas.map(pagina => {
            const esOrden = normalizarTexto(decodeHtmlEntities(pagina)).includes('numero de la orden');
            if (!esOrden) return { pagina, orden: null, contrato: '', yaImpresa: false, cargada: false, detalle: '' };
            const o = mapHtmlFieldsToOrden(extractFieldsFromPage(pagina));
            const orden = String(o.orden_trabajo || '');
            const previa = orden ? previas.get(orden) : undefined;
            if (!previa) return { pagina, orden, contrato: String(o.contrato || ''), yaImpresa: false, cargada: false, detalle: 'Nueva' };
            const tecnico = previa.id_tecnico_asignado ? (nombresTec.get(previa.id_tecnico_asignado) || 'un técnico') : '';
            const cerrada = previa.estado === 'Efectiva' || previa.estado === 'Cancelada';
            const yaImpresa = true; // cualquier orden que ya estaba en la app (asignada o no, abierta o cerrada) ya se imprimió
            const partesTxt = [`Subida ${textoCreado(previa.creado_en)}`.trim()];
            partesTxt.push(tecnico ? `Técnico: ${tecnico}` : 'Todavía no tiene técnico');
            if (cerrada) partesTxt.push(`Cerrada ${textoCreado(previa.fecha_cierre)}`);
            const etiqueta: FilaDepuracion['etiqueta'] = cerrada ? (previa.estado === 'Efectiva' ? 'efe' : 'inc') : previa.estado === 'Programada' ? 'prog' : tecnico ? 'asig' : 'sin';
            return { pagina, orden, contrato: String(o.contrato || ''), yaImpresa, cargada: true, detalle: partesTxt.join(' · '), etiqueta };
          });
          setDepuracion({ nombreArchivo: file.name, prefix: partes.prefix, suffix: partes.suffix, filas, incluir: new Set() });
        } catch (err) {
          console.error('No se pudo preparar la depuración del HTML:', err);
        }
        setResultado(resultadoCarga);

      } else {
        // ─── Flujo Excel (lógica original) ─────────────────────
        const arrayBuffer = await file.arrayBuffer();
        const workbook = XLSX.read(arrayBuffer, { type: 'array' });
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];

        const jsonData = XLSX.utils.sheet_to_json<Record<string, string | number>>(worksheet, { defval: '' });

        // Validar que hay datos
        if (jsonData.length === 0) {
          throw new Error('El archivo Excel está vacío.');
        }

        // ─── Excel de REDES INTERNAS: solo inserta órdenes nuevas (no reasigna ni modifica existentes) ───
        if (areaArchivo === 'RI') {
          const porOrden = new Map<string, Record<string, unknown>>();
          for (const row of jsonData) {
            const ordenTrabajo = String(leerColumna(row, 'ORDEN TRABAJO') || '').trim();
            if (!ordenTrabajo) continue;
            porOrden.set(ordenTrabajo, {
              orden_trabajo: ordenTrabajo,
              contrato: String(leerColumna(row, 'CONTRATO') || '').trim(),
              direccion: String(leerColumna(row, 'DIRECCION') || '').trim(),
              barrio: String(leerColumna(row, 'BARRIO') || '').trim(),
              localidad: normalizeLocalidad(String(leerColumna(row, 'LOCALIDAD') || '')),
              descripcion_del_trabajo: String(leerColumna(row, 'DESCRIPCION CATEGORIA') || '').trim(),
              plan_comercial: String(leerColumna(row, 'PLAN_COMERCIAL') || '').trim() || null,
              fecha_asignacion_ot: parseExcelDate(leerColumna(row, 'FECHA_ASIGNACION_OT', 'FECHA ASIGNACION')),
              observacion_solicitud: String(leerColumna(row, 'OBSERVACION_SOLICITUD', 'OBSERVACION SOLICITUD') || '').trim(),
              estado: 'Pendiente',
              id_tecnico_asignado: null,
              nombre_usuario: String(leerColumna(row, 'NOMBRE_USUARIO') || '').trim(),
              numero_medidor: '',
              area: 'RI',
            });
          }

          const filasRI = Array.from(porOrden.values());
          if (filasRI.length === 0) {
            throw new Error('No se encontraron órdenes válidas en el Excel de Redes internas (columna ORDEN TRABAJO).');
          }

          // Qué órdenes ya existen (en bloques para no exceder el largo de la URL)
          const idsRI = filasRI.map(o => String(o.orden_trabajo));
          const existentesRI = new Set<string>();
          for (let i = 0; i < idsRI.length; i += 200) {
            const { data: existentes, error: errExist } = await supabase
              .from('ordenes')
              .select('orden_trabajo')
              .in('orden_trabajo', idsRI.slice(i, i + 200));
            if (errExist) throw errExist;
            (existentes || []).forEach(o => existentesRI.add(String(o.orden_trabajo)));
          }

          const nuevasRI = filasRI.filter(o => !existentesRI.has(String(o.orden_trabajo)));
          for (let i = 0; i < nuevasRI.length; i += 200) {
            const { error: errIns } = await supabase.from('ordenes').insert(nuevasRI.slice(i, i + 200));
            if (errIns) throw errIns;
          }

          toast.success(
            `Redes internas: ${nuevasRI.length} nuevas insertadas, ${filasRI.length - nuevasRI.length} ya existían (protegidas).`,
            { id: 'excel-upload' }
          );
          if (onUploadSuccess) {
            onUploadSuccess();
          } else {
            router.refresh();
          }
          return;
        }

        // FETCH DE PERFILES
        const { data: perfilesData, error: perfilesError } = await supabase
          .from('perfiles')
          .select('id_usuario, nombre');

        if (perfilesError) throw perfilesError;

        // Mapeo inicial
        formattedData = jsonData
          .filter(row => !!row['ORDEN TRABAJO']) // Ignorar filas sin orden de trabajo
          .map(row => {
            const rawTecnico = String(row['TECNICO'] || '');
            const normalizedName = normalizeTecnicoNombre(rawTecnico);
            let assignedId = null;

            if (normalizedName) {
              const matchedProfile = perfilesData?.find(p => p.nombre?.trim().toLowerCase() === normalizedName);
              if (matchedProfile) {
                assignedId = matchedProfile.id_usuario;
              }
            }

            return {
              orden_trabajo: String(row['ORDEN TRABAJO']).trim(),
              contrato: String(row['CONTRATO'] || '').trim(),
              direccion: String(row['DIRECCION'] || '').trim(),
              barrio: String(row['BARRIO'] || row['SECTOR OPERATIVO'] || '').trim(),
              localidad: normalizeLocalidad(String(row['LOCALIDAD'] || '')),
              descripcion_del_trabajo: String(row['DESCRIPCIÓN DEL TRABAJO'] || row['DESCRIPCION DEL TRABAJO'] || row['DESCRIPCION_DEL_TRABAJO'] || row['TIPO TRABAJO'] || '').trim(),
              fecha_asignacion_ot: parseExcelDate(row['FECHA_ASIGNACION_OT'] || row['FECHA ASIGNACION']),
              observacion_solicitud: String(row['OBSERVACIÓN SOLICITUD'] || row['OBSERVACION SOLICITUD'] || row['OBSERVACION'] || row['OBSERVACION_SOLICITUD'] || '').trim(),
              estado: 'Pendiente',
              id_tecnico_asignado: assignedId,
              nombre_usuario: '',
              numero_medidor: '',
              unidad_operativa: String(row['UNIDAD OPERATIVA'] || row['UNIDAD_OPERATIVA'] || '').trim() || null,
            };
          });

        if (formattedData.length === 0) {
          throw new Error('No se encontraron órdenes válidas en el archivo.');
        }

        // --- SINCRONIZACIÓN INTELIGENTE ---

        // 1. Extraer todos los números de orden del Excel
        const excelOrdenIds = formattedData.map(o => String(o.orden_trabajo));

        // 2. Consultar qué órdenes YA existen en la base de datos
        const { data: ordenesExistentes, error: fetchError } = await supabase
          .from('ordenes')
          .select('orden_trabajo, id_tecnico_asignado, estado')
          .in('orden_trabajo', excelOrdenIds);

        if (fetchError) throw fetchError;

        const mapaExistentes = new Map(ordenesExistentes?.map(o => [o.orden_trabajo, o]));

        type TipoOrden = (typeof formattedData)[0];
        const nuevasOrdenes: TipoOrden[] = [];
        const promesasActualizacion: ReturnType<ReturnType<typeof supabase.from>['update']>[] = [];
        let actualizadasCount = 0;

        // 3. Clasificar entre órdenes nuevas y cambios de asignación
        for (const fila of formattedData) {
          const dbOrder = mapaExistentes.get(String(fila.orden_trabajo));

          if (!dbOrder) {
            // La orden no existe en la BD, la preparamos para insertar completa
            nuevasOrdenes.push(fila);
          } else {
            // La orden ya existe. Protegemos los datos de campo.
            // Actualizamos si está "Pendiente" o "Programada" y el técnico en Excel es diferente al de la BD.
            // Efectiva y Cancelada quedan siempre protegidas, sin cambios.
            const esReasignable = dbOrder.estado === 'Pendiente' || dbOrder.estado === 'Programada';
            if (esReasignable && dbOrder.id_tecnico_asignado !== fila.id_tecnico_asignado) {
              const updatePayload: Record<string, unknown> = { id_tecnico_asignado: fila.id_tecnico_asignado };
              // Si estaba Programada, reasignar técnico desde el Excel la reactiva a Pendiente
              // para que vuelva a aparecer en la app del técnico.
              if (dbOrder.estado === 'Programada') {
                updatePayload.estado = 'Pendiente';
              }
              promesasActualizacion.push(
                supabase
                  .from('ordenes')
                  .update(updatePayload)
                  .eq('orden_trabajo', String(fila.orden_trabajo))
              );
              actualizadasCount++;
            }
          }
        }

        // 4. Insertar las nuevas órdenes en bloque
        let insertadasCount = 0;
        if (nuevasOrdenes.length > 0) {
          const { error: insertError } = await supabase
            .from('ordenes')
            .insert(nuevasOrdenes);

          if (insertError) throw insertError;
          insertadasCount = nuevasOrdenes.length;
        }

        // 5. Ejecutar las actualizaciones de técnicos (si hubo cambios)
        if (promesasActualizacion.length > 0) {
          await Promise.all(promesasActualizacion);
        }

        const sinCambiosCount = formattedData.length - insertadasCount - actualizadasCount;
        const message = `${insertadasCount} nuevas, ${actualizadasCount} reasignadas, ${sinCambiosCount} sin cambios.`;
        toast.success(message, { id: 'excel-upload' });
      }

      if (onUploadSuccess) {
        onUploadSuccess();
      } else {
        router.refresh();
      }

    } catch (error: unknown) {
      console.error('Error procesando archivo:', error);
      const errorMessage = error instanceof Error ? error.message : 'No se pudo procesar el archivo';
      toast.error(`Error: ${errorMessage}`, { id: 'excel-upload' });
    } finally {
      setLoading(false);
      if (inputRef.current) {
        inputRef.current.value = ''; // Reset input file
      }
    }
  };

  const generarHtmlDepurado = (d: Depuracion) => {
    // ── CSS de página Carta y escala de impresión ──────────────────────────────
    // Las tablas del original miden 1010 px. El ancho útil de Carta (215.9 mm)
    // con margen @page de 6 mm a 96 dpi es: (215.9 - 2×6) × 96/25.4 ≈ 770.65 px.
    // Factor de escala = anchoUtilPx / 1010 ≈ 0.7630.
    // Se aplica en pantalla y en impresión para que la vista previa del blob
    // coincida con lo que sale impreso. Se anula la altura/márgenes de SaltoDePagina
    // para que nunca empuje un salto a una hoja en blanco.
    const anchoUtilPx = (PAGE_W_MM - 2 * MARGIN_MM) * 96 / 25.4;
    const SCALE = anchoUtilPx / 1010;
    const cartaCSS = `<style>
@page { size: letter portrait; margin: ${MARGIN_MM}mm; }
html, body { margin: 0; padding: 0; }
@media print { html, body { margin: 0; padding: 0; } }
body > * { zoom: ${SCALE.toFixed(4)}; }
h1.SaltoDePagina, .SaltoDePagina { margin: 0; padding: 0; height: 0; line-height: 0; font-size: 0; overflow: hidden; page-break-after: always; break-after: page; }
</style>`;

    // ── Script de ajuste dinámico del campo obs-comentario ──────────────────
    // Agrupa los elementos de cada orden (bloques delimitados por SaltoDePagina),
    // mide el alto del resto de la orden sin .obs-comentario (en px sin escalar)
    // y asigna max-height = altoUtil - altoResto. Si el texto sobra, aplica
    // -webkit-line-clamp con las líneas enteras que quepan para cortar con "…".
    // Corre en "load" y en window.onbeforeprint (pestaña nueva y HTML descargado).
    const adjustScript = `<script>
(function () {
  var PAGE_W_MM = ${PAGE_W_MM};
  var PAGE_H_MM = ${PAGE_H_MM};
  var MARGIN_MM = ${MARGIN_MM};
  var SAFETY_PX = ${SAFETY_PX};
  var SCALE     = ${SCALE.toFixed(4)};

  function mm2px(mm) { return mm * 96 / 25.4; }

  // Alto útil en px sin escalar = ((PAGE_H_MM - 2*MARGIN_MM) * 96 / 25.4) / factorEscala - SAFETY_PX
  var PAGE_H_DOC = mm2px(PAGE_H_MM - 2 * MARGIN_MM) / SCALE - SAFETY_PX;

  function ajustar() {
    var saltos = document.querySelectorAll('h1.SaltoDePagina, .SaltoDePagina');
    // Evitar hoja en blanco al final si el último SaltoDePagina cierra el documento
    if (saltos.length > 0) {
      var ultimo = saltos[saltos.length - 1];
      var hayContenidoDespues = false;
      var sig = ultimo.nextElementSibling;
      while (sig) {
        if (sig.tagName !== 'SCRIPT' && sig.tagName !== 'STYLE' && (sig.textContent || '').trim().length > 0) {
          hayContenidoDespues = true;
          break;
        }
        sig = sig.nextElementSibling;
      }
      if (!hayContenidoDespues) {
        ultimo.style.pageBreakAfter = 'auto';
        ultimo.style.breakAfter = 'auto';
      }
    }

    var root = (saltos.length > 0 && saltos[0].parentElement) ? saltos[0].parentElement : document.body;
    var bloques = [[]];
    for (var i = 0; i < root.children.length; i++) {
      var el = root.children[i];
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
      if (el.classList && el.classList.contains('SaltoDePagina')) {
        bloques.push([]);
      } else {
        bloques[bloques.length - 1].push(el);
      }
    }

    bloques.forEach(function (bloque) {
      if (!bloque.length) return;
      var div = null;
      for (var j = 0; j < bloque.length; j++) {
        if (bloque[j].matches && bloque[j].matches('div.obs-comentario')) { div = bloque[j]; break; }
        var found = bloque[j].querySelector ? bloque[j].querySelector('div.obs-comentario') : null;
        if (found) { div = found; break; }
      }
      if (!div) return;

      // Resetear estilos previos y medir el zoom efectivo que aplica getBoundingClientRect()
      div.style.maxHeight = '';
      div.style.display = 'block';
      div.style.webkitLineClamp = '';
      div.style.webkitBoxOrient = '';
      div.style.overflow = 'hidden';

      var rectW = div.getBoundingClientRect().width;
      var offW = div.offsetWidth;
      var zoomFactor = (offW > 0 && rectW > 0) ? (rectW / offW) : 1;
      var lineH = parseFloat(window.getComputedStyle(div).lineHeight) || (14 * 1.2);
      var altoNatural = div.getBoundingClientRect().height / zoomFactor;

      // Medir el alto de todo lo demás de la orden SIN .obs-comentario
      div.style.display = 'none';
      var range = document.createRange();
      range.setStartBefore(bloque[0]);
      range.setEndAfter(bloque[bloque.length - 1]);
      var altoResto = range.getBoundingClientRect().height / zoomFactor;

      var espacio = Math.floor(PAGE_H_DOC - altoResto);
      if (espacio < Math.ceil(lineH)) espacio = Math.ceil(lineH);

      div.style.display = 'block';
      div.style.maxHeight = espacio + 'px';
      if (altoNatural > espacio) {
        var lineas = Math.max(1, Math.floor(espacio / lineH));
        div.style.display = '-webkit-box';
        div.style.webkitBoxOrient = 'vertical';
        div.style.webkitLineClamp = String(lineas);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ajustar);
  } else {
    ajustar();
  }
  window.addEventListener('load', ajustar);
  window.onbeforeprint = ajustar;
  if (window.matchMedia) {
    var mq = window.matchMedia('print');
    if (mq.addEventListener) {
      mq.addEventListener('change', function (e) { if (e.matches) ajustar(); });
    } else if (mq.addListener) {
      mq.addListener(function (e) { if (e.matches) ajustar(); });
    }
  }
})();
</script>`;

    // Inyectar CSS antes de </head> (o al inicio si no hay head).
    // Inyectar script antes de </body> (dentro de suffix, o al final).
    const prefix = /<\/head>/i.test(d.prefix)
      ? d.prefix.replace(/<\/head>/i, cartaCSS + '\n</head>')
      : cartaCSS + '\n' + d.prefix;
    const cuerpo = d.filas
      .filter(f => f.orden === null || !f.yaImpresa || d.incluir.has(f.orden))
      .map(f => quitarFilasItems(completarObservacion(f.pagina)))
      .join('');
    const suffix = /<\/body>/i.test(d.suffix)
      ? d.suffix.replace(/<\/body>/i, adjustScript + '\n</body>')
      : d.suffix + adjustScript;
    return prefix + cuerpo + suffix;
  };

  const blobDepurado = (d: Depuracion) => new Blob([generarHtmlDepurado(d)], { type: 'text/html;charset=utf-8' });

  const descargarDepurado = () => {
    if (!depuracion) return;
    const url = URL.createObjectURL(blobDepurado(depuracion));
    const a = document.createElement('a');
    a.href = url;
    a.download = depuracion.nombreArchivo.replace(/\.(html?|HTML?)$/, '') + '_depurado.html';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const abrirParaImprimir = () => {
    if (!depuracion) return;
    const url = URL.createObjectURL(blobDepurado(depuracion));
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const alternarImpresion = (orden: string) =>
    setDepuracion(d => {
      if (!d) return d;
      const incluir = new Set(d.incluir);
      if (incluir.has(orden)) incluir.delete(orden); else incluir.add(orden);
      return { ...d, incluir };
    });

  const filasOrden = depuracion ? depuracion.filas.filter(f => f.orden !== null) : [];
  const yaImpresas = filasOrden.filter(f => f.yaImpresa);
  const aImprimir = depuracion ? filasOrden.filter(f => !f.yaImpresa || depuracion.incluir.has(f.orden as string)).length : 0;

  return (
    <div className="flex items-center gap-3">
      {(resultado || depuracion) && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-4" role="dialog" aria-modal="true" aria-labelledby="carga-titulo" onMouseDown={(e) => { if (e.target === e.currentTarget) cerrarVentana(); }}>
          <div className="bg-white rounded-3xl shadow-[0_24px_70px_rgba(15,42,92,0.28)] ring-1 ring-slate-900/5 w-full max-w-[680px] max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-7 pt-6 pb-4 flex items-start gap-4">
              <div aria-hidden="true" className="w-11 h-11 rounded-2xl bg-emerald-50 grid place-items-center shrink-0">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#059669" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
              </div>
              <div className="flex-1 min-w-0">
                <h2 id="carga-titulo" className="text-[19px] font-semibold text-[#16294F] tracking-[-0.01em] leading-tight">Archivo cargado</h2>
                <p className="mt-1 text-[13.5px] text-slate-500 truncate">{resultado?.nombreArchivo ?? depuracion?.nombreArchivo}{filasOrden.length > 0 ? ` · ${filasOrden.length} ${filasOrden.length === 1 ? 'orden' : 'órdenes'}` : ''}</p>
              </div>
              <button type="button" aria-label="Cerrar" onClick={cerrarVentana} className="w-10 h-10 -mt-1 -mr-2 grid place-items-center rounded-xl hover:bg-slate-100 shrink-0">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#64748B" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-7 pb-5 space-y-6">
              {resultado && (
                <section aria-label="Resultado de la carga">
                  <h3 className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-slate-500">Resultado de la carga</h3>
                  <div className="mt-2.5 grid grid-cols-3 gap-3">
                    <div className="rounded-2xl bg-emerald-50 px-4 py-3.5">
                      <div className="text-[26px] leading-none font-semibold text-emerald-800 tabular-nums">{resultado.nuevas}</div>
                      <div className="mt-1.5 text-[13px] text-emerald-800">Órdenes nuevas</div>
                    </div>
                    <div className="rounded-2xl bg-slate-100 px-4 py-3.5">
                      <div className="text-[26px] leading-none font-semibold text-slate-700 tabular-nums">{resultado.existian}</div>
                      <div className="mt-1.5 text-[13px] text-slate-600">Ya existían</div>
                    </div>
                    <div className={`rounded-2xl px-4 py-3.5 ${resultado.otraArea > 0 ? 'bg-sky-50' : 'bg-slate-100'}`}>
                      <div className={`text-[26px] leading-none font-semibold tabular-nums ${resultado.otraArea > 0 ? 'text-sky-800' : 'text-slate-700'}`}>{resultado.otraArea}</div>
                      <div className={`mt-1.5 text-[13px] ${resultado.otraArea > 0 ? 'text-sky-800' : 'text-slate-600'}`}>De otra área</div>
                    </div>
                  </div>
                  <p className="mt-2 text-[12.5px] text-slate-400">Las órdenes que ya existían no se modificaron.{resultado.otraArea > 0 ? ' Cambia de área en el menú para ver las de otra área.' : ''}</p>
                </section>
              )}

              {resultado && resultado.alertas.length > 0 && (
                <section aria-label="Órdenes por revisar">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-slate-500">Revisa antes de asignar</h3>
                    <span className="inline-flex items-center h-5 px-2 rounded-full bg-amber-100 text-amber-800 text-[12px] font-medium tabular-nums">{resultado.alertas.length}</span>
                  </div>
                  <p className="mt-1 text-[13px] text-slate-500">Estas órdenes se cargaron, pero el contrato ya tiene otra orden. No se cerró ninguna: tú decides.</p>
                  <ul className="mt-3 flex flex-col gap-2.5">
                    {resultado.alertas.map(a => {
                      const doble = a.tipo === 'DOBLE';
                      return (
                        <li key={a.orden} className={`rounded-2xl border px-4 py-3.5 ${doble ? 'border-red-200 bg-red-50/60' : 'border-amber-200 bg-amber-50/70'}`}>
                          <div className="flex items-center justify-between gap-3 flex-wrap">
                            <span className="text-[14.5px] font-medium text-slate-800 tabular-nums">Orden {a.orden}<span className="font-normal text-slate-500"> · Contrato {a.contrato}</span></span>
                            <span className={`inline-flex items-center h-6 px-2.5 rounded-full text-[12px] font-medium whitespace-nowrap ${doble ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'}`}>{doble ? 'Orden doble' : 'Posible duplicada'}</span>
                          </div>
                          <p className="mt-2 text-[13.5px] leading-relaxed text-slate-700">
                            {doble
                              ? <>El contrato ya tiene la orden <b className="font-medium tabular-nums">{a.relacionada}</b> abierta ({a.relEstado || 'Pendiente'}). Es posible que se atienda dos veces.</>
                              : <>El contrato ya tuvo la orden <b className="font-medium tabular-nums">{a.relacionada}</b>, cerrada efectiva <b className="font-medium">{haceDias(a.relCierre) || 'recientemente'}</b>{a.relTecnico ? <> por <b className="font-medium">{a.relTecnico}</b></> : null}. Probablemente el trabajo ya se hizo.</>}
                          </p>
                          {!doble && (
                            <dl className="mt-2 grid gap-1.5 text-[13px]">
                              {a.relTipoTrabajo && <div className="flex gap-2"><dt className="w-[118px] shrink-0 text-slate-400">Trabajo anterior</dt><dd className="text-slate-600">{a.relTipoTrabajo}</dd></div>}
                              <div className="flex gap-2"><dt className="w-[118px] shrink-0 text-slate-400">Dijo el técnico</dt><dd className="text-slate-600 [overflow-wrap:anywhere]">{a.relComentario ? `«${corto(a.relComentario)}»` : <span className="text-slate-400">No dejó comentario al cerrar.</span>}</dd></div>
                              {a.relObservacion && <div className="flex gap-2"><dt className="w-[118px] shrink-0 text-slate-400">Observación</dt><dd className="text-slate-600 [overflow-wrap:anywhere]">{corto(a.relObservacion)}</dd></div>}
                            </dl>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {depuracion && (
                <section aria-label="Impresión">
                  <h3 className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-slate-500">Impresión</h3>
                  <p className="mt-1 text-[13px] text-slate-500">
                    {yaImpresas.length > 0 ? 'Quité del archivo las órdenes que ya se imprimieron para que no salgan repetidas.' : 'Ninguna orden se había impreso antes.'}
                  </p>
                  <div className="mt-2.5 grid grid-cols-2 gap-3">
                    <div className="rounded-2xl bg-emerald-50 px-4 py-3.5">
                      <div className="text-[26px] leading-none font-semibold text-emerald-800 tabular-nums">{filasOrden.length - yaImpresas.length}</div>
                      <div className="mt-1.5 text-[13px] text-emerald-800">Por imprimir</div>
                    </div>
                    <div className="rounded-2xl bg-amber-50 px-4 py-3.5">
                      <div className="text-[26px] leading-none font-semibold text-amber-800 tabular-nums">{yaImpresas.length}</div>
                      <div className="mt-1.5 text-[13px] text-amber-800">Ya impresas</div>
                    </div>
                  </div>

                  {yaImpresas.length > 0 && (
                    <div className="mt-4">
                      <div className="flex items-baseline justify-between gap-3">
                        <div>
                          <div className="text-[14px] font-medium text-slate-800">Ya impresas</div>
                          <div className="text-[13px] text-slate-500 mt-0.5">Marca solo las que quieras imprimir otra vez.</div>
                        </div>
                        <div className="flex gap-1 shrink-0">
                          <button type="button" className="h-9 px-2.5 rounded-lg text-[13px] font-medium text-[#1B3A73] hover:bg-slate-100" onClick={() => setDepuracion(d => d && ({ ...d, incluir: new Set(yaImpresas.map(f => f.orden as string)) }))}>Todas</button>
                          <button type="button" className="h-9 px-2.5 rounded-lg text-[13px] font-medium text-[#1B3A73] hover:bg-slate-100" onClick={() => setDepuracion(d => d && ({ ...d, incluir: new Set() }))}>Ninguna</button>
                        </div>
                      </div>
                      <ul className="mt-2 flex flex-col gap-2 max-h-[260px] overflow-y-auto pr-1">
                        {yaImpresas.map(f => {
                          const marcada = depuracion.incluir.has(f.orden as string);
                          const tag = {
                            asig: ['Asignada', 'bg-blue-100 text-blue-800'],
                            sin: ['Sin técnico', 'bg-slate-100 text-slate-600'],
                            efe: ['Cerrada · Efectiva', 'bg-green-100 text-green-800'],
                            inc: ['Cerrada · Incumplida', 'bg-red-100 text-red-800'],
                            prog: ['Programada', 'bg-amber-100 text-amber-800'],
                          }[f.etiqueta || 'asig'];
                          return (
                            <li key={f.orden as string}>
                              <label className={`flex items-start gap-3.5 px-4 py-3 rounded-2xl border cursor-pointer transition ${marcada ? 'border-[#1B3A73]/40 bg-[#EEF3FF]' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                                <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[#1B3A73]" checked={marcada} onChange={() => alternarImpresion(f.orden as string)} aria-label={`Imprimir de nuevo la orden ${f.orden}`} />
                                <span className="flex-1 min-w-0 flex flex-col gap-1">
                                  <span className="flex items-center justify-between gap-3 flex-wrap">
                                    <span className="text-[14px] font-medium text-slate-800 tabular-nums">Orden {f.orden}{f.contrato && <span className="font-normal text-slate-500"> · Contrato {f.contrato}</span>}</span>
                                    <span className={`inline-flex items-center h-6 px-2.5 rounded-full text-[12px] font-medium whitespace-nowrap ${tag[1]}`}>{tag[0]}</span>
                                  </span>
                                  <span className="text-[13px] leading-snug text-slate-500">{f.detalle}</span>
                                </span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </section>
              )}
            </div>

            <div className="border-t border-slate-200 bg-slate-50 px-7 py-4 flex flex-wrap items-center justify-between gap-4">
              <div className="text-[13px] leading-snug text-slate-600">
                {depuracion ? <><b className="font-medium text-slate-900 tabular-nums">{aImprimir}</b> de {filasOrden.length} se imprimirán · las observaciones salen completas</> : 'Carga terminada.'}
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={cerrarVentana} className="h-10 px-4 rounded-xl border border-slate-200 bg-white text-[14px] font-medium text-slate-600 hover:bg-slate-50 transition active:scale-[0.98]">Cerrar</button>
                {depuracion && (
                  <>
                    <button type="button" disabled={aImprimir === 0} onClick={abrirParaImprimir} className="h-10 px-4 rounded-xl border border-slate-200 bg-white text-[14px] font-medium text-slate-700 hover:bg-slate-50 transition active:scale-[0.98] disabled:opacity-40">Abrir para imprimir</button>
                    <button type="button" disabled={aImprimir === 0} onClick={descargarDepurado} className="h-10 px-5 rounded-xl bg-[#1B3A73] hover:bg-[#244A8E] text-[14px] font-medium text-white inline-flex items-center gap-2 shadow-[0_1px_2px_rgba(15,42,92,0.25)] transition active:scale-[0.98] disabled:opacity-40">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v11M7 11l5 5 5-5M5 20h14" /></svg>
                      Descargar HTML
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      <input
        type="file"
        ref={inputRef}
        accept=".xlsx, .xls, .csv, .html, .htm"
        className="hidden"
        onChange={handleFileChange}
      />
      <button
        onClick={() => inputRef.current?.click()}
        disabled={loading}
        className="h-9 px-4 rounded-xl bg-[#0F2A5C] hover:bg-[#163a78] disabled:opacity-60 text-white text-[13px] font-semibold transition active:scale-[0.98] flex items-center gap-2 whitespace-nowrap"
      >
        {loading ? (
          <>
            <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            Procesando...
          </>
        ) : (
          <>
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>
            Subir asignación
          </>
        )}
      </button>
    </div>
  );
}
