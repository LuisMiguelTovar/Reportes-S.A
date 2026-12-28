'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { avisarCambioSmartflex } from '@/lib/smartflex';

// Editar el comentario de una entrada del historial (solo personal de oficina) y, si se quiere,
// mejorar su redacción con IA (función de Supabase `mejorar-comentario`: solo ortografía y puntuación).
// Cada cambio queda registrado en `comentarios_historial` (texto original, texto final, quién y si usó IA).

type DatosUsuario = { puede: boolean; email: string | null; rol: string | null };

let cacheUsuario: Promise<DatosUsuario> | null = null;

// «Administrativos» = cualquier cuenta del panel que no sea de campo (Técnico o Supervisor).
function cargarUsuario(): Promise<DatosUsuario> {
  if (!cacheUsuario) {
    cacheUsuario = (async () => {
      try {
        const { data } = await supabase.auth.getUser();
        const user = data?.user;
        if (!user) {
          cacheUsuario = null;
          return { puede: false, email: null, rol: null };
        }
        const { data: perfil } = await supabase
          .from('perfiles')
          .select('rol')
          .eq('id_usuario', user.id)
          .maybeSingle();
        const rol = ((perfil as { rol?: string | null } | null)?.rol ?? '').toString().trim();
        const r = rol.toLowerCase();
        const esDeCampo = r === 'técnico' || r === 'tecnico' || r === 'supervisor';
        return { puede: rol !== '' && !esDeCampo, email: user.email ?? null, rol: rol || null };
      } catch {
        cacheUsuario = null;
        return { puede: false, email: null, rol: null };
      }
    })();
  }
  return cacheUsuario;
}

// Líneas que genera la app del técnico (llamadas, verificación, fotos, notas del medidor…).
// No se editan ni se envían a la IA: solo se edita lo que escribió el técnico.
const LINEA_DE_LA_APP =
  /^(Llamadas|Verificaci[oó]n|Habl[oó] con|Direcci[oó]n correcta|Serie no verificada|Medidor retirado sin foto):|^Fotos \(\d+\):/i;

function separarComentario(comentario: string): { fijas: string[]; libre: string } {
  const fijas: string[] = [];
  const libres: string[] = [];
  for (const linea of String(comentario || '').split('\n')) {
    if (LINEA_DE_LA_APP.test(linea.trim())) fijas.push(linea.trim());
    else libres.push(linea);
  }
  return { fijas, libre: libres.join('\n').trim() };
}

function unirComentario(fijas: string[], libre: string): string {
  return [...fijas, libre.trim()].filter(Boolean).join('\n');
}

type Props = {
  id: string;
  ordenTrabajo: string;
  comentario: string;
  smartflex?: string | null;
  onGuardado: () => void;
};

const azul = '#0F2A5C';

const botonBase: React.CSSProperties = {
  minHeight: 44,
  padding: '0 16px',
  borderRadius: 10,
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
};

export default function EditorComentario({ id, ordenTrabajo, comentario, smartflex, onGuardado }: Props) {
  const [usuario, setUsuario] = useState<DatosUsuario | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [texto, setTexto] = useState(comentario);
  const [antesDeMejorar, setAntesDeMejorar] = useState<string | null>(null);
  const [iaUsada, setIaUsada] = useState(false);
  const [mejorando, setMejorando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [mensaje, setMensaje] = useState<{ texto: string; ok: boolean } | null>(null);

  useEffect(() => {
    let activo = true;
    cargarUsuario().then((u) => {
      if (activo) setUsuario(u);
    });
    return () => {
      activo = false;
    };
  }, []);

  if (!usuario?.puede) return null;

  const abrir = () => {
    setTexto(separarComentario(comentario).libre);
    setAntesDeMejorar(null);
    setIaUsada(false);
    setMensaje(null);
    setAbierto(true);
  };

  const mejorar = async () => {
    const t = texto.trim();
    if (t.length < 5 || mejorando) return;
    setMejorando(true);
    setMensaje(null);
    try {
      const { data, error } = await supabase.functions.invoke('mejorar-comentario', { body: { texto: t } });
      if (error) {
        const status = (error as { context?: { status?: number } }).context?.status;
        const m =
          status === 429 ? 'Se alcanzó el límite de mejoras de hoy.'
          : status === 422 ? 'No se pudo mejorar sin alterar datos. Revisa el texto a mano.'
          : status === 401 ? 'La sesión venció. Vuelve a iniciar sesión.'
          : 'No se pudo mejorar ahora. Intenta de nuevo en un momento.';
        setMensaje({ texto: m, ok: false });
        return;
      }
      const r = data as { mejorado?: string; cambio?: boolean } | null;
      if (!r?.mejorado) {
        setMensaje({ texto: 'No se pudo mejorar ahora. Intenta de nuevo en un momento.', ok: false });
        return;
      }
      if (!r.cambio) {
        setMensaje({ texto: 'El texto ya está bien escrito.', ok: true });
        return;
      }
      setAntesDeMejorar(texto);
      setTexto(r.mejorado);
      setIaUsada(true);
      setMensaje({ texto: 'Redacción mejorada. Revísala antes de guardar.', ok: true });
    } catch {
      setMensaje({ texto: 'Sin conexión. Intenta de nuevo.', ok: false });
    } finally {
      setMejorando(false);
    }
  };

  const volverAMiTexto = () => {
    if (antesDeMejorar !== null) setTexto(antesDeMejorar);
    setAntesDeMejorar(null);
    setIaUsada(false);
    setMensaje(null);
  };

  const { fijas } = separarComentario(comentario);

  const guardar = async () => {
    const nuevo = unirComentario(fijas, texto);
    if (!nuevo) {
      setMensaje({ texto: 'El comentario no puede quedar vacío.', ok: false });
      return;
    }
    if (nuevo === comentario.trim()) {
      setAbierto(false);
      return;
    }
    setGuardando(true);
    setMensaje(null);
    try {
      const { data, error } = await supabase
        .from('historial_ordenes')
        .update({ comentario: nuevo })
        .eq('id', id)
        .select('id');
      if (error || !data || data.length === 0) {
        setMensaje({
          texto: error ? 'No se pudo guardar. Intenta de nuevo.' : 'No tienes permiso para editar este comentario.',
          ok: false,
        });
        return;
      }
      // Registro del cambio (mejor esfuerzo: si falla, el comentario ya quedó guardado).
      const u = await cargarUsuario();
      const { error: errReg } = await supabase.from('comentarios_historial').insert({
        orden_trabajo: ordenTrabajo,
        texto_original: comentario,
        texto_final: nuevo,
        editado_por: u.email,
        rol: u.rol,
        origen: 'oficina',
        ia: iaUsada,
      });
      if (errReg) console.warn('No se pudo registrar el cambio del comentario:', errReg.message);
      avisarCambioSmartflex();
      setAbierto(false);
      onGuardado();
    } finally {
      setGuardando(false);
    }
  };

  if (!abierto) {
    return (
      <button
        type="button"
        onClick={abrir}
        style={{
          minHeight: 44, marginTop: 4, padding: '0 4px', border: 0, background: 'transparent',
          color: '#1A4D8F', fontSize: 13, fontWeight: 600, cursor: 'pointer',
          display: 'inline-flex', alignItems: 'center', gap: 6,
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
        </svg>
        Editar comentario
      </button>
    );
  }

  return (
    <div
      style={{
        marginTop: 10, padding: 12, border: '1px solid #CBD5E1', borderRadius: 12, background: '#F8FAFC',
      }}
    >
      {smartflex === 'pasado' && (
        <p style={{ margin: '0 0 8px', fontSize: 12.5, lineHeight: 1.5, color: '#92400E' }}>
          Este comentario ya está registrado en Open Smartflex. Si lo cambias, actualízalo allá también.
        </p>
      )}
      {fijas.length > 0 && (
        <div
          style={{
            margin: '0 0 8px', padding: '8px 12px', borderRadius: 10, background: '#EEF2F7',
            border: '1px solid #E2E8F0', fontSize: 13, lineHeight: 1.55, color: '#64748B',
          }}
        >
          <div style={{ fontSize: 11.5, fontWeight: 600, letterSpacing: 0.2, marginBottom: 2 }}>
            Datos de la app (no se editan)
          </div>
          {fijas.map((l, i) => (
            <div key={i}>{l}</div>
          ))}
        </div>
      )}
      <textarea
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        rows={5}
        spellCheck
        lang="es"
        disabled={guardando}
        aria-label={fijas.length > 0 ? 'Observación del técnico' : 'Comentario'}
        style={{
          width: '100%', boxSizing: 'border-box', padding: '10px 12px', border: '1px solid #CBD5E1',
          borderRadius: 10, fontSize: 14, lineHeight: 1.6, color: '#24324A', background: '#fff',
          resize: 'vertical', fontFamily: 'inherit',
        }}
      />
      {mensaje && (
        <p
          role="status"
          style={{ margin: '8px 0 0', fontSize: 13, fontWeight: 500, color: mensaje.ok ? '#166534' : '#B91C1C' }}
        >
          {mensaje.texto}
        </p>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 10 }}>
        <button
          type="button"
          onClick={mejorar}
          disabled={mejorando || guardando || texto.trim().length < 5}
          style={{
            ...botonBase, border: '1px solid #C7D2E4', background: '#fff', color: azul,
            opacity: mejorando || guardando || texto.trim().length < 5 ? 0.6 : 1,
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3z" />
            <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z" />
          </svg>
          {mejorando ? 'Mejorando…' : 'Mejorar redacción'}
        </button>
        {iaUsada && (
          <button
            type="button"
            onClick={volverAMiTexto}
            disabled={guardando}
            style={{ minHeight: 44, padding: '0 8px', border: 0, background: 'transparent', color: '#475569', fontSize: 13, textDecoration: 'underline', cursor: 'pointer' }}
          >
            Volver a mi texto
          </button>
        )}
        <span style={{ flex: 1 }} />
        <button
          type="button"
          onClick={() => setAbierto(false)}
          disabled={guardando}
          style={{ ...botonBase, border: '1px solid #CBD5E1', background: '#fff', color: '#334155' }}
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={guardar}
          disabled={guardando || mejorando}
          style={{
            ...botonBase, border: `1px solid ${azul}`, background: azul, color: '#fff',
            opacity: guardando || mejorando ? 0.7 : 1,
          }}
        >
          {guardando ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
    </div>
  );
}
