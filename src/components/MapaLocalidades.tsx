'use client';

import { useEffect, useRef, useState } from 'react';
import { MapContainer, TileLayer, Marker, Tooltip, Popup, useMap, useMapEvents, ZoomControl } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ESCALA_PANEL } from '@/lib/escala';

export type PuntoBarrio = { nombre: string; localidad: string; total: number; direcciones: string[] };
export type PuntoLocalidad = { nombre: string; total: number; porcentaje: number };

// Coordenadas aproximadas (centro urbano) de las localidades donde opera HLGAS.
const COORDENADAS: { clave: string; lat: number; lng: number }[] = [
  { clave: 'SANTANDER DE QUILICHAO', lat: 3.009, lng: -76.4846 },
  { clave: 'PUERTO TEJADA', lat: 3.232, lng: -76.417 },
  { clave: 'VILLA RICA', lat: 3.091, lng: -76.458 },
  { clave: 'CANDELARIA', lat: 3.409, lng: -76.346 },
  { clave: 'JAMUNDI', lat: 3.2605, lng: -76.5412 },
  { clave: 'PALMIRA', lat: 3.5394, lng: -76.3036 },
  { clave: 'PRADERA', lat: 3.421, lng: -76.242 },
  { clave: 'FLORIDA', lat: 3.3234, lng: -76.237 },
  { clave: 'CALOTO', lat: 3.033, lng: -76.409 },
  { clave: 'YUMBO', lat: 3.5855, lng: -76.4948 },
  { clave: 'CALI', lat: 3.4516, lng: -76.532 },
];

const sinTildes = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();

export const coordenadasDe = (nombre: string): [number, number] | null => {
  const n = sinTildes(nombre);
  const hit = COORDENADAS.find((c) => n.includes(c.clave));
  return hit ? [hit.lat, hit.lng] : null;
};

const titulo = (s: string) => s.toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase()).replace(/\bDe\b/g, 'de');


const ZOOM_BARRIOS = 12;
const CLAVE_CACHE = 'hlgas_geo_barrios_v1';

const limpiarBarrio = (b: string) =>
  b
    .replace(/^\s*\d+\s*-\s*/, '')
    .replace(/\(.*?\)/g, '')
    .replace(/^\s*BARRIO\s+/i, '')
    .replace(/^\s*URBANIZACION\s+/i, '')
    .trim();

const distKm = (a: [number, number], b: [number, number]) => {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad, dLng = (b[1] - a[1]) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};

type Geo = Record<string, [number, number] | null>;

function ZoomWatcher({ onZoom }: { onZoom: (z: number) => void }) {
  const map = useMap();
  useEffect(() => onZoom(map.getZoom()), [map, onZoom]);
  useMapEvents({ zoomend: () => onZoom(map.getZoom()) });
  return null;
}

/** Ubica los barrios con OpenStreetMap (Nominatim) una sola vez y guarda el resultado en el navegador. */
function useGeoBarrios(barrios: PuntoBarrio[]) {
  const [geo, setGeo] = useState<Geo>({});
  const firma = barrios.map((b) => `${b.nombre}|${b.localidad}`).sort().join('~');
  useEffect(() => {
    let cancelado = false;
    let cache: Geo = {};
    try { cache = JSON.parse(localStorage.getItem(CLAVE_CACHE) || '{}'); } catch {}
    setGeo({ ...cache });
    const pendientes = barrios
      .filter((b) => !(`${b.nombre}|${b.localidad}` in cache))
      .sort((a, b) => b.total - a.total);
    (async () => {
      for (const b of pendientes) {
        if (cancelado) return;
        const clave = `${b.nombre}|${b.localidad}`;
        let res: [number, number] | null = null;
        try {
          const q = `${limpiarBarrio(b.nombre)}, ${b.localidad.toLowerCase()}, Colombia`;
          const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=co&q=${encodeURIComponent(q)}`);
          const j = await r.json();
          const centro = coordenadasDe(b.localidad);
          if (j[0]) {
            const p: [number, number] = [parseFloat(j[0].lat), parseFloat(j[0].lon)];
            if (!centro || distKm(p, centro) <= 30) res = p;
          }
        } catch {
          return; // sin red: se reintenta en la próxima visita
        }
        cache[clave] = res;
        try { localStorage.setItem(CLAVE_CACHE, JSON.stringify(cache)); } catch {}
        if (!cancelado) setGeo({ ...cache });
        await new Promise((ok) => setTimeout(ok, 1100));
      }
    })();
    return () => { cancelado = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firma]);
  return geo;
}

function Ajustar({ puntos }: { puntos: [number, number][] }) {
  const map = useMap();
  const yaAjustado = useRef(false);
  const firma = puntos.map((p) => p.join(',')).join(';');
  useEffect(() => {
    // Solo se encuadra una vez; después el usuario manda (zoom y arrastre no se reinician)
    if (yaAjustado.current || puntos.length === 0) return;
    yaAjustado.current = true;
    if (puntos.length === 1) map.setView(puntos[0], 11);
    else map.fitBounds(L.latLngBounds(puntos), { padding: [70, 70], maxZoom: 11 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, firma]);
  return null;
}

export default function MapaLocalidades({ puntos, barrios, alto }: { puntos: PuntoLocalidad[]; barrios: PuntoBarrio[]; alto: number }) {
  const [zoom, setZoom] = useState(9);
  const geo = useGeoBarrios(barrios);
  const verBarrios = zoom >= ZOOM_BARRIOS;
  const barriosUbicados = barrios.filter((b) => geo[`${b.nombre}|${b.localidad}`]);
  const pendientesGeo = barrios.length - barrios.filter((b) => `${b.nombre}|${b.localidad}` in geo).length;
  const maxBarrio = Math.max(...barrios.map((b) => b.total), 1);
  const conCoord = puntos
    .map((p) => ({ ...p, pos: coordenadasDe(p.nombre) }))
    .filter((p): p is PuntoLocalidad & { pos: [number, number] } => p.pos !== null && p.total > 0);
  const max = Math.max(...conCoord.map((p) => p.total), 1);

  const icono = (total: number, nombre: string, principal: boolean) => {
    const d = Math.round(26 + Math.sqrt(total / max) * 52); // 26–78 px
    return L.divIcon({
      className: '',
      iconSize: [d, d],
      iconAnchor: [d / 2, d / 2],
      html: `
        <div style="position:relative;width:${d}px;height:${d}px;">
          <div style="width:${d}px;height:${d}px;border-radius:50%;box-sizing:border-box;
            background:${principal ? 'rgba(37,99,235,0.22)' : 'rgba(37,99,235,0.14)'};
            border:1.5px solid ${principal ? '#2563EB' : 'rgba(37,99,235,0.6)'};
            display:flex;align-items:center;justify-content:center;
            font:600 ${d > 50 ? 18 : 13}px Inter,system-ui,sans-serif;color:#0F2A5C;
            backdrop-filter:blur(1px);">${total}</div>
          <div style="position:absolute;left:50%;top:${d + 4}px;transform:translateX(-50%);white-space:nowrap;
            font:500 11.5px Inter,system-ui,sans-serif;color:#334155;text-shadow:0 0 4px #fff,0 0 4px #fff,0 0 4px #fff;">${nombre}</div>
        </div>`,
    });
  };

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
    <style>{`.tiles-minimal{filter:grayscale(1) contrast(1.05) brightness(1) opacity(.65);}`}</style>
    <div style={{ zoom: 1 / ESCALA_PANEL, width: '100%', height: '100%' }}>
    <MapContainer
      center={[3.3, -76.5]}
      zoom={9}
      scrollWheelZoom
      zoomControl={false}
      attributionControl
      style={{ height: '100%', width: '100%', background: '#F4F6FA' }}
      className="z-0"
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        className="tiles-minimal"
      />
      <ZoomControl position="bottomright" />
      <ZoomWatcher onZoom={setZoom} />
      <Ajustar puntos={conCoord.map((p) => p.pos)} />
      {!verBarrios && conCoord
        .slice()
        .sort((a, b) => b.total - a.total)
        .map((p, i) => (
          <Marker key={p.nombre} position={p.pos} icon={icono(p.total, titulo(p.nombre), i === 0)}>
            <Tooltip direction="top" offset={[0, -8]} opacity={1}>
              <div style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
                <strong style={{ fontSize: 13, color: '#0F2A5C' }}>{titulo(p.nombre)}</strong>
                <div style={{ fontSize: 12, color: '#475569' }}>
                  {p.total} {p.total === 1 ? 'orden' : 'órdenes'} · {Math.round(p.porcentaje)}% del total
                </div>
              </div>
            </Tooltip>
          </Marker>
        ))}

      {verBarrios &&
        barriosUbicados.map((b) => {
          const pos = geo[`${b.nombre}|${b.localidad}`] as [number, number];
          const d = Math.round(18 + Math.sqrt(b.total / maxBarrio) * 22);
          const ic = L.divIcon({
            className: '',
            iconSize: [d, d],
            iconAnchor: [d / 2, d / 2],
            html: `<div style="width:${d}px;height:${d}px;border-radius:50%;box-sizing:border-box;background:rgba(37,99,235,.2);border:1.5px solid #2563EB;display:flex;align-items:center;justify-content:center;font:600 11px Inter,system-ui,sans-serif;color:#0F2A5C;">${b.total}</div>`,
          });
          return (
            <Marker key={`${b.nombre}|${b.localidad}`} position={pos} icon={ic}>
              <Tooltip direction="top" offset={[0, -d / 2]} opacity={1}>
                <strong>{titulo(limpiarBarrio(b.nombre))}</strong> · {b.total} {b.total === 1 ? 'orden' : 'órdenes'}
              </Tooltip>
              <Popup maxHeight={220}>
                <div style={{ fontFamily: 'Inter, system-ui, sans-serif', minWidth: 210 }}>
                  <strong style={{ fontSize: 13, color: '#0F2A5C' }}>{titulo(limpiarBarrio(b.nombre))}</strong>
                  <div style={{ fontSize: 11, color: '#64748b', marginBottom: 6 }}>{titulo(b.localidad)}</div>
                  {b.direcciones.length === 0 ? (
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>Sin direcciones registradas</div>
                  ) : (
                    b.direcciones.map((d2, i) => (
                      <div key={i} style={{ fontSize: 12, color: '#334155', padding: '3px 0', borderTop: i ? '1px solid #f1f5f9' : 'none' }}>{d2}</div>
                    ))
                  )}
                </div>
              </Popup>
            </Marker>
          );
        })}
    </MapContainer>
    </div>
    {verBarrios && pendientesGeo > 0 && (
      <div style={{ position: 'absolute', left: 20, bottom: 14, zIndex: 500, font: '500 11px Inter,system-ui,sans-serif', color: '#64748b', background: 'rgba(255,255,255,.9)', padding: '4px 10px', borderRadius: 999, border: '1px solid #e2e8f0' }}>Ubicando barrios… {pendientesGeo} pendientes</div>
    )}
    </div>
  );
}
