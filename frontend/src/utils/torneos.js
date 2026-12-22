// Etiquetas y helpers compartidos del módulo Torneos.


export const CATEGORIAS = [1, 2, 3, 4, 5, 6, 7, 8];
export const catLabel = (c) => `${c}ª`;

export const GENEROS = { masculino: 'Masculino', femenino: 'Femenino', mixto: 'Mixto' };

export const ESTADO_TORNEO = {
  borrador:    { label: 'Borrador',          cls: 'badge-yellow' },
  inscripcion: { label: 'Inscripción abierta', cls: 'badge-green' },
  zonas:       { label: 'Fase de zonas',     cls: 'badge-blue' },
  llaves:      { label: 'Llaves',            cls: 'badge-blue' },
  finalizado:  { label: 'FINALIZADO',        cls: 'badge-finalizado' },   // sólido: se distingue de los estados en curso
  cancelado:   { label: 'Cancelado',         cls: 'badge-red' },
};

export const ESTADO_PAGO = {
  pendiente:   { label: 'Pendiente',   cls: 'badge-yellow' },
  pagado:      { label: 'Pagado',      cls: 'badge-green' },
  cancelado:   { label: 'Cancelado',   cls: 'badge-red' },
  reembolsado: { label: 'Reembolsado', cls: 'badge-blue' },
};

export const RONDA_LABEL = {
  zona: 'Zona', '16avos': '16avos', octavos: 'Octavos', cuartos: 'Cuartos', semifinal: 'Semifinal', final: 'Final',
};

export const money = (n) => '$' + Number(n || 0).toLocaleString('es-AR');

export const fechaCorta = (f) => !f ? '' : new Date(`${f}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short' });

/**
 * Horario de un partido (columna TIME "HH:MM[:SS]" de torneo_partidos, hora local del complejo): "19:30 hs".
 * Se formatea como texto, sin Date ni conversiones UTC. Sin dato válido → null (la UI muestra "Horario sin asignar").
 */
export const horaHs = (h) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(h ?? ''));
  return m ? `${m[1].padStart(2, '0')}:${m[2]} hs` : null;
};
/** Fecha DATEONLY "2026-12-20" → "20/12/2026" (texto, sin zona horaria). Inválida → ''. */
export const fechaNum = (f) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(f ?? ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};

/** "6-3  7-6(5)": en un 7-6 se muestra entre paréntesis los puntos del perdedor del tie-break. */
export const setsTxt = (sets, tbs = []) =>
  (sets || []).map(([a, b], i) => `${a}-${b}${tbs?.[i] ? `(${Math.min(...tbs[i])})` : ''}`).join('  ');

export const TIPO_TORNEO = {
  unico: { label: 'Único', hint: 'Zonas por ranking de la liga: cabezas de serie + serpiente' },
  anual: { label: 'Anual (suma puntos)', hint: 'Zonas por ranking de la liga: cabezas de serie + serpiente' },
};

// ── Validación de resultados (misma regla que el backend) ─────
// Set: 6-0…6-4, 7-5 o 7-6 con tie-break (a 7, dif. 2; pasado el 7, dif. exacta de 2).
export const MAX_GAMES = 7;
export const MAX_TIEBREAK = 99;
export function errorTieBreak([x, y], min = 7, etiqueta = 'Tie-break') {
  if (![x, y].every(v => Number.isInteger(v) && v >= 0)) return `${etiqueta}: cargá los puntos.`;
  if (x > MAX_TIEBREAK || y > MAX_TIEBREAK) return `${etiqueta}: máximo ${MAX_TIEBREAK} puntos.`;
  const w = Math.max(x, y), l = Math.min(x, y);
  if (w < min) return `${etiqueta} ${x}-${y}: el ganador llega a ${min}.`;
  if (w - l < 2) return `${etiqueta} ${x}-${y}: se gana por 2.`;
  if (w > min && w - l !== 2) return `${etiqueta} ${x}-${y}: pasados los ${min} termina al sacar 2 de ventaja.`;
  return null;
}
export function errorSet([x, y], tb, nro) {
  if (![x, y].every(v => Number.isInteger(v) && v >= 0 && v <= 7)) return `Set ${nro}: games de 0 a 7.`;
  const w = Math.max(x, y), l = Math.min(x, y);
  if (!((w === 6 && l <= 4) || (w === 7 && (l === 5 || l === 6)))) {
    return w === 7 ? `Set ${nro} ${x}-${y}: el 7 va solo con 5 o 6.` : `Set ${nro} ${x}-${y}: se gana 6-0 a 6-4, 7-5 o 7-6.`;
  }
  if (w === 7 && l === 6) {
    const e = errorTieBreak(tb || [], 7, `Tie-break set ${nro}`);
    if (e) return e;
    if ((tb[0] > tb[1]) !== (x > y)) return `Set ${nro}: el tie-break lo gana quien ganó el set.`;
  }
  return null;
}
/** Primer error del resultado completo, o null si es válido. */
export function errorResultado(sets, tbs, tercerSet = 'set') {
  let a = 0, b = 0;
  for (let i = 0; i < sets.length; i++) {
    if (a === 2 || b === 2) return 'Hay sets de más: el partido ya se definió en 2 sets.';
    const [x, y] = sets[i];
    const e = i === 2 && tercerSet === 'super_tiebreak' ? errorTieBreak([x, y], 10, 'Súper tie-break') : errorSet([x, y], tbs[i], i + 1);
    if (e) return e;
    x > y ? a++ : b++;
  }
  return a === 2 || b === 2 ? null : 'Falta definir el ganador (mejor de 3 sets).';
}

export const nombrePareja = (p) => (p?.jugadores || []).slice().sort((a, b) => a.id - b.id).map(j => j.nombre).join(' / ');

/** Días del torneo (YYYY-MM-DD) para los selectores de franjas. */
export function diasTorneo(desde, hasta) {
  if (!desde || !hasta) return [];
  const out = [];
  const d = new Date(`${desde}T12:00:00Z`);
  const fin = new Date(`${hasta}T12:00:00Z`);
  while (d <= fin && out.length < 60) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}

export const errMsg = (e, fallback = 'Ocurrió un error') => e?.message || fallback;

// ── Ligas y categorías ────────────────────────────────────────
/** "7ma", "1ra", "8va" (nombre de catálogo de la categoría). */
export const catNombre = (c) => `${c}${{ 1: 'ra', 2: 'da', 3: 'ra', 4: 'ta', 5: 'ta', 6: 'ta', 7: 'ma', 8: 'va' }[c] || 'ª'}`;
/** Categorías de un torneo (sin repetir: una categoría puede tener varias divisiones de género). */
export const categoriasDe = (t) => (t?.categorias?.length ? [...new Set(t.categorias.map(c => c.categoria_id))] : (t?.categoria ? [t.categoria] : []));
/** Géneros habilitados (torneos anteriores: el único `genero`). */
export const generosDe = (t) => (Array.isArray(t?.generos) && t.generos.length ? t.generos : (t?.genero ? [t.genero] : []));
/** "Masculino · Femenino · Mixto" */
export const generosTexto = (t) => generosDe(t).map(g => GENEROS[g] || g).join(' · ');
/** Clave de una división (categoría + género): "5:femenino". */
export const claveDivision = (c) => c?.clave || (c ? `${c.categoria_id}:${c.genero}` : null);
/** Nombre de la división del torneo por su clave ("5ta Femenino"). */
export const divNombre = (torneo, clave) => {
  const d = (torneo?.categorias || []).find(c => claveDivision(c) === clave || String(c.categoria_id) === String(clave));
  if (d?.nombre) return d.nombre;
  const [cat, gen] = String(clave || '').split(':');
  return `${catNombre(Number(cat))}${gen ? ` ${GENEROS[gen] || gen}` : ''}`;
};
/** Nombre de la categoría dentro del torneo: el personalizado (relámpago, ej. "SUMA 15") o el del catálogo. */
export const catNombreTorneo = (t, c) => (t?.categorias || []).find(x => Number(x.categoria_id) === Number(c) && x.nombre_personalizado)?.nombre_personalizado || catNombre(Number(c));
/** "8va · 7ma · 5ta" (con los nombres personalizados del torneo) */
export const catsTexto = (t) => categoriasDe(t).map(c => catNombreTorneo(t, c)).join(' · ');
/**
 * Divisiones REALES del torneo (categoría + género), sin las ocultas (< 3 inscripciones con la inscripción
 * cerrada). Nunca combina categorías × géneros: "8va Femenino · 7ma Masculino · 6ta Femenino / Masculino".
 * Torneos sin divisiones cargadas (anteriores): "8va · 7ma · Masculino".
 */
export const divisionesTexto = (t) => {
  const divs = (t?.categorias || []).filter(c => !c.oculta);
  if (!t?.categorias?.length) return [catsTexto(t), generosTexto(t)].filter(Boolean).join(' · ');
  if (!divs.length) return 'Sin categorías con 3 o más inscripciones';
  const porCat = new Map();
  for (const d of divs) porCat.set(d.categoria_id, [...(porCat.get(d.categoria_id) || []), d.genero]);
  const orden = Object.keys(GENEROS);
  return [...porCat].map(([c, gs]) => `${catNombreTorneo(t, c)} ${gs.sort((a, b) => orden.indexOf(a) - orden.indexOf(b)).map(g => GENEROS[g] || g).join(' / ')}`).join(' · ');
};
/** Límite y validación del nombre personalizado (el backend valida lo mismo). */
export const NOMBRE_CAT_MAX = 30;
export const nombreCatValido = (s) => /^[\p{L}\p{N} .,:;'"()+\-#/&ºª°!?]+$/u.test(s);
export const ESTADO_CATEGORIA = {
  pendiente:  { label: 'Sin fixture', cls: 'badge-neutral' },
  zonas:      { label: 'Zonas',       cls: 'badge-blue' },
  llaves:     { label: 'Llave',       cls: 'badge-blue' },
  finalizado: { label: 'Finalizada',  cls: 'badge-green' },
};
