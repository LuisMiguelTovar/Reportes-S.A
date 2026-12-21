'use client';

import { useEffect, useRef, useState } from 'react';

type Estado = 'estable' | 'baja' | 'sin' | 'midiendo';

const INTERVALO_MS = 15000;
const UMBRAL_BAJA_MS = 900; // por encima de esto la señal se considera baja

/** Indicador de calidad de conexión: mide el tiempo de respuesta del servidor cada 15 s. */
export default function IndicadorSenal() {
  const [estado, setEstado] = useState<Estado>('midiendo');
  const [ms, setMs] = useState<number | null>(null);
  const fallos = useRef(0);

  useEffect(() => {
    let vivo = true;
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    const medir = async () => {
      if (!navigator.onLine) {
        if (vivo) { setEstado('sin'); setMs(null); }
        return;
      }
      const t0 = performance.now();
      try {
        const ctrl = new AbortController();
        const corte = setTimeout(() => ctrl.abort(), 6000);
        await fetch(`${url}/auth/v1/health`, {
          headers: key ? { apikey: key } : undefined,
          cache: 'no-store',
          signal: ctrl.signal,
        });
        clearTimeout(corte);
        const t = Math.round(performance.now() - t0);
        fallos.current = 0;
        if (!vivo) return;
        setMs(t);
        const conn = (navigator as unknown as { connection?: { effectiveType?: string } }).connection;
        const lenta = conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g';
        setEstado(t > UMBRAL_BAJA_MS || lenta ? 'baja' : 'estable');
      } catch {
        fallos.current += 1;
        if (!vivo) return;
        setMs(null);
        // un fallo aislado = señal baja; dos seguidos = sin conexión
        setEstado(fallos.current >= 2 ? 'sin' : 'baja');
      }
    };

    medir();
    const id = setInterval(medir, INTERVALO_MS);
    const alCambiar = () => medir();
    window.addEventListener('online', alCambiar);
    window.addEventListener('offline', alCambiar);
    return () => {
      vivo = false;
      clearInterval(id);
      window.removeEventListener('online', alCambiar);
      window.removeEventListener('offline', alCambiar);
    };
  }, []);

  const cfg = {
    midiendo: { texto: 'Conexión', color: '#94A3B8', fondo: 'rgba(255,255,255,0.06)', barras: 0 },
    estable: { texto: 'Estable', color: '#34D399', fondo: 'rgba(52,211,153,0.12)', barras: 3 },
    baja: { texto: 'Señal baja', color: '#FBBF24', fondo: 'rgba(251,191,36,0.14)', barras: 1 },
    sin: { texto: 'Sin conexión', color: '#F87171', fondo: 'rgba(248,113,113,0.14)', barras: 0 },
  }[estado];

  const titulo =
    estado === 'estable' ? `Conexión estable · ${ms} ms`
    : estado === 'baja' ? (ms ? `Señal baja · el servidor responde en ${ms} ms` : 'Señal baja · el servidor tardó en responder')
    : estado === 'sin' ? 'Sin conexión a internet'
    : 'Midiendo conexión…';

  return (
    <div
      role="status"
      aria-live="polite"
      title={titulo}
      className="inline-flex items-center gap-2 h-8 px-3 rounded-full text-[12px] font-medium whitespace-nowrap max-[1100px]:px-2"
      style={{ background: cfg.fondo, color: cfg.color }}
    >
      <svg width="14" height="12" viewBox="0 0 14 12" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <rect
            key={i}
            x={i * 5}
            y={8 - i * 3.5}
            width="3.5"
            height={4 + i * 3.5}
            rx="1"
            fill="currentColor"
            opacity={i < cfg.barras ? 1 : 0.25}
          />
        ))}
      </svg>
      <span className="max-[1100px]:hidden">{cfg.texto}</span>
    </div>
  );
}
