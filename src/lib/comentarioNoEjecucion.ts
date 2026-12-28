// Redacción de reporte para órdenes Incumplidas (p. ej. «Inmueble solo»).
// Ordena las líneas que genera la app y quita datos internos (como «Fotos (4): galería…»).
// Solo se usa al copiar: el comentario guardado NO cambia. Devuelve null si no reconoce nada.

const minuscula = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const conPunto = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

function listaConY(xs: string[]): string {
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`;
}

export function redactarNoEjecucion(comentario: string | null | undefined): string | null {
  const lineas = String(comentario || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (lineas.length === 0) return null;
  const frases: string[] = [];
  let visita = '';
  const libres: string[] = [];
  let reconocio = false;

  for (const l of lineas) {
    let m: RegExpMatchArray | null;
    if ((m = l.match(/^Llamadas:\s*(.+)$/i))) {
      reconocio = true;
      const v = m[1].trim().replace(/\.$/, '');
      if (/^no realiz[oó] llamadas$/i.test(v)) frases.push('No se realizaron llamadas.');
      else if (/^sin n[uú]meros registrados$/i.test(v)) frases.push('Sin números de contacto registrados.');
      else {
        const items = v.split(/\s*;\s*/).filter(Boolean).map((x) => {
          const mm = x.match(/^(.*?)\s*\((.+)\)$/);
          return mm ? `${mm[1].trim()} (${minuscula(mm[2].trim())})` : x;
        });
        frases.push(`Llamadas realizadas: ${listaConY(items)}.`);
      }
    } else if ((m = l.match(/^Verificaci[oó]n:\s*(no\s+)?(?:se\s+)?visit[oó] el inmueble\.?$/i))) {
      reconocio = true;
      visita = m[1] ? 'No se visitó el inmueble.' : 'Se visitó el inmueble.';
    } else if (/^Fotos \(\d+\):/i.test(l)) {
      reconocio = true; // dato interno de la app: no se copia
    } else if ((m = l.match(/^(Direcci[oó]n correcta|Habl[oó] con):\s*(.+)$/i))) {
      reconocio = true;
      frases.push(conPunto(`${m[1]}: ${m[2].trim()}`));
    } else {
      libres.push(l);
    }
  }
  if (!reconocio) return null;
  if (visita) frases.unshift(visita);
  if (libres.length) frases.push(`Observación: ${conPunto(libres.join(' '))}`);
  return frases.join(' ');
}
