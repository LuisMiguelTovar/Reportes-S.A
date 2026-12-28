// Texto que se copia a Open Smartflex para una entrada «Efectiva».
// Solo arma el texto al copiar: el comentario guardado en la base NO cambia.

export interface ItemEfectiva {
  codigo: string;
  descripcion: string;
  cantidad: number;
}

const minuscula = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** Motivo elegido por el técnico → complemento de «debido a que …». */
function motivoComoCausa(motivoCrudo: string): string {
  const m = motivoCrudo.trim().replace(/[.\s]+$/, '');
  const mb = m.toLowerCase();
  if (mb === 'serie ilegible') return 'la serie es ilegible';
  if (mb === 'otro') return 'otro motivo';
  const otro = m.match(/^otro:\s*(.+)$/i);
  if (otro) return minuscula(otro[1].trim());
  return minuscula(m);
}

/** Convierte las notas de medidor que guarda la app en frases de reporte. Lo que no reconoce lo deja igual. */
export function redactarNotaMedidor(comentario: string): string {
  const partes: string[] = [];
  for (const linea of String(comentario || '').split(/\n+/)) {
    const l = linea.trim();
    if (!l) continue;
    const a = l.match(/^Serie no verificada:\s*(.+?)(?:\s*\(serie esperada[^)]*\))?\.\s*(Sin|Ver) foto del medidor retirado\.?$/i);
    if (a) {
      let t = `No se valida el medidor existente debido a que ${motivoComoCausa(a[1])}.`;
      if (/^sin$/i.test(a[2])) t += ' Sin registro fotográfico del medidor retirado.';
      partes.push(t);
      continue;
    }
    const b = l.match(/^Medidor retirado sin foto:\s*(.+?)(?:\s*\(serie[^)]*\))?\.?$/i);
    if (b) {
      partes.push(`Sin registro fotográfico del medidor retirado debido a que ${motivoComoCausa(b[1])}.`);
      continue;
    }
    partes.push(/[.!?]$/.test(l) ? l : `${l}.`);
  }
  return partes.join(' ');
}

function listaConY(xs: string[]): string {
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`;
}

export function textoEfectiva(p: {
  fecha: string;
  tecnico: string;
  comentario?: string | null;
  items: ItemEfectiva[];
  cuotas?: number | string | null;
}): string {
  const frases: string[] = [];
  if (p.items.length > 0) {
    const lista = p.items.map((it) => {
      const cant = Number(it.cantidad);
      return `${it.descripcion} (cód. ${it.codigo}${cant > 1 ? `, x${cant}` : ''})`;
    });
    frases.push(`Se realizó: ${listaConY(lista)}.`);
  }
  if (p.cuotas != null && p.cuotas !== '') frases.push(`Número de cuotas: ${p.cuotas}.`);
  const nota = redactarNotaMedidor(p.comentario || '');
  if (nota) frases.push(nota);
  return `${p.fecha} · Efectiva · ${p.tecnico}${frases.length ? ` / ${frases.join(' ')}` : ''}`;
}
