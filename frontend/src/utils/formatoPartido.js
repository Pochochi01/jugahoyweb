// COPIA de backend/src/services/torneos/formatoPartido.js (mantenerlas iguales).
/**
 * services/torneos/formatoPartido.js — Motor de formatos de partido (puro, sin DB).
 *
 * Un torneo tiene `formato`:
 *   'tradicional' → reglas históricas (6 games, tie-break a 7, 3er set o súper TB según `tercer_set`).
 *   'relampago'   → `formato_partidos` define una REGLA por fase:
 *        { zonas, cuartos, semifinal, final }   (16avos y octavos usan la de cuartos)
 *
 * Regla de partido (extensible: agregar un tipo = agregar una entrada en TIPOS):
 *   { tipo: 'un_set' | 'dos_sets_super_tb' | 'mejor_de_3',
 *     games: G,            games para ganar el set
 *     tiebreak: T,         puntos del tie-break del set
 *     super_tiebreak: S,   puntos del súper tie-break (solo dos_sets_super_tb)
 *     ventaja: true|false } true  → se gana G-x con 2 de diferencia, (G+1)-(G-1), (G+1)-G con TB en G-G
 *                           false → se gana G-x (x ≤ G-2) o G-(G-1) con TB en (G-1)-(G-1)
 *
 * Con { tipo: mejor_de_3, games: 6, tiebreak: 7, ventaja: true } las reglas son idénticas a las tradicionales.
 * ESTE ARCHIVO TIENE UNA COPIA EN frontend/src/utils/formatoPartido.js (mantenerlas iguales).
 */

/**
 * Tipos de partido:
 *   sets       máximo de sets que se cargan
 *   superTb    lleva súper tie-break (índice: indiceSuperTb)
 *   empate     el partido puede terminar empatado (2 sets fijos: 1-1)
 *   soloStb    el partido ES un súper tie-break
 */
const TIPOS = {
  un_set:            { label: 'Un set único',               sets: 1, superTb: false },
  dos_sets_super_tb: { label: 'Dos sets + súper tie-break', sets: 3, superTb: true },
  mejor_de_3:        { label: 'Dos sets (3º set completo)', sets: 3, superTb: false },
  // Zona Única - Todos contra Todos
  dos_sets:          { label: 'Dos sets (puede haber empate)', sets: 2, superTb: false, empate: true },
  super_tb:          { label: 'Súper tie-break',           sets: 1, superTb: true, soloStb: true },
};
/** Métodos de carga del resultado (Zona Única): solo el marcador en sets, o el detalle set por set. */
const CARGAS = { detalle: 'Resultado detallado por set', sets: 'Resultado en sets' };
const FASES = ['zonas', 'cuartos', 'semifinal', 'final'];
const FASE_LABEL = { zonas: 'Zonas', cuartos: 'Cuartos (y rondas previas)', semifinal: 'Semifinales', final: 'Final' };
const LIMITES = { games: [2, 15], tiebreak: [3, 21], super_tiebreak: [5, 25] };
const MAX_PUNTOS = 99;

const DEFAULT_ZONA_UNICA = {
  zonas: { tipo: 'un_set', games: 6, tiebreak: 7, ventaja: true, sets_ui: 1 },
  final: { tipo: 'mejor_de_3', games: 6, tiebreak: 7, ventaja: true, sets_ui: 3 },
};

const DEFAULT_RELAMPAGO = {
  zonas:     { tipo: 'un_set', games: 4, tiebreak: 7, ventaja: true },
  cuartos:   { tipo: 'un_set', games: 6, tiebreak: 7, ventaja: true },
  semifinal: { tipo: 'un_set', games: 6, tiebreak: 7, ventaja: true },
  final:     { tipo: 'dos_sets_super_tb', games: 6, tiebreak: 7, super_tiebreak: 10, ventaja: true },
};

const err400 = (m) => Object.assign(new Error(m), { status: 400 });
const entero = (v, max) => {
  let n = NaN;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && /^\d{1,3}$/.test(v.trim())) n = Number(v.trim());
  return Number.isInteger(n) && n >= 0 && n <= max ? n : NaN;
};
const ok = (n) => Number.isInteger(n) && n >= 0;

/** Valida y completa la regla de una fase. Lanza 400 si algo está fuera de rango. */
function normalizarRegla(r = {}, fase = 'fase') {
  const nombre = FASE_LABEL[fase] || fase;
  const tipo = r.tipo || 'un_set';
  if (!TIPOS[tipo]) throw err400(`${nombre}: formato de partido inválido.`);
  const out = { tipo, ventaja: r.ventaja !== false && r.ventaja !== 'false' && r.ventaja !== 0 };
  // Cantidad de sets elegida en pantalla (1, 2 o 3): solo para volver a mostrarla igual
  if ([1, 2, 3].includes(Number(r.sets_ui))) out.sets_ui = Number(r.sets_ui);
  for (const k of ['games', 'tiebreak', ...(TIPOS[tipo].superTb ? ['super_tiebreak'] : [])]) {
    const [min, max] = LIMITES[k];
    // (en un súper tie-break único los games / tie-break del set no se usan: valores por defecto)
    const v = Number(r[k] ?? (k === 'super_tiebreak' ? 10 : TIPOS[tipo].soloStb ? { games: 6, tiebreak: 7 }[k] : NaN));
    if (!Number.isInteger(v) || v < min || v > max) {
      throw err400(`${nombre}: ${k === 'games' ? 'games por set' : k === 'tiebreak' ? 'tie-break' : 'súper tie-break'} de ${min} a ${max}.`);
    }
    out[k] = v;
  }
  return out;
}

/** Valida el formato relámpago completo (todas las fases). */
function normalizarFormato(cfg) {
  const c = typeof cfg === 'string' ? JSON.parse(cfg) : (cfg || {});
  const base = c.zona_unica ? { ...DEFAULT_RELAMPAGO, ...DEFAULT_ZONA_UNICA } : DEFAULT_RELAMPAGO;
  return {
    ...Object.fromEntries(FASES.map(f => [f, normalizarRegla({ ...base[f], ...(c[f] || {}) }, f)])),
    carga: CARGAS[c.carga] ? c.carga : 'detalle',
    ...(c.zona_unica && { zona_unica: true }),
  };
}

const reglaTradicional = (tercerSet = 'set') => ({
  tipo: tercerSet === 'super_tiebreak' ? 'dos_sets_super_tb' : 'mejor_de_3', games: 6, tiebreak: 7, super_tiebreak: 10, ventaja: true,
});
/**
 * Modalidades (código interno → nombre). El código 'relampago' se conserva (torneos existentes)
 * y se muestra como "Relámpago con Zonas y Llaves APA".
 *   zonas: 'config' = parejas_por_zona del torneo (zonas de 4 con cruces APA) · 'todos_contra_todos' = zonas de 4/5 equilibradas
 */
const FORMATOS = {
  tradicional:  { label: 'Tradicional', relampago: false, zonas: 'config' },
  relampago:    { label: 'Relámpago con Zonas y Llaves APA', relampago: true, zonas: 'config' },
  relampago_rr: { label: 'Relámpago Todos contra Todos por Zonas', relampago: true, zonas: 'todos_contra_todos' },
  // Una sola zona, todos contra todos, 1 punto por set ganado; 1° vs 2° juegan la final
  zona_unica:   { label: 'Zona Única - Todos contra Todos', relampago: true, zonas: 'unica', puntuacion: 'sets', fases: ['zonas', 'final'] },
};
const esRelampago = (torneo) => Boolean(FORMATOS[torneo?.formato]?.relampago);
const esTodosContraTodos = (torneo) => FORMATOS[torneo?.formato]?.zonas === 'todos_contra_todos';
const esZonaUnica = (torneo) => FORMATOS[torneo?.formato]?.zonas === 'unica';
/** Método de carga del resultado ('detalle' salvo Zona Única configurada "en sets"). */
const modoCarga = (torneo) => (esZonaUnica(torneo) ? normalizarFormato({ ...(parse(torneo.formato_partidos)), zona_unica: true }).carga : 'detalle');
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : (v || {}));
/** Opciones de la tabla de posiciones según la modalidad (puntos y criterios de desempate). */
function opcionesTabla(torneo) {
  if (!esZonaUnica(torneo)) return {};
  return { puntosPorSet: true, criterios: ['puntos', 'dif_sets', 'sets_favor', 'h2h', 'manual'] };
}
const nombreFormato = (formato) => FORMATOS[formato]?.label || FORMATOS.tradicional.label;
const faseDeRonda = (ronda) => (ronda === 'zona' ? 'zonas' : ronda === 'semifinal' ? 'semifinal' : ronda === 'final' ? 'final' : 'cuartos');

/** Regla que aplica a un partido de `ronda` en el torneo. */
function reglaPartido(torneo, ronda) {
  if (!esRelampago(torneo)) return reglaTradicional(torneo?.tercer_set);
  const cfg = esZonaUnica(torneo) ? { ...parse(torneo.formato_partidos), zona_unica: true } : torneo.formato_partidos;
  return normalizarFormato(cfg)[faseDeRonda(ronda)];
}

const maxGames = (r) => (r.ventaja ? r.games + 1 : r.games);
const setsParaGanar = (r) => (TIPOS[r.tipo].sets === 1 ? 1 : 2);
const indiceSuperTb = (r) => (TIPOS[r.tipo].soloStb ? 0 : TIPOS[r.tipo].superTb ? 2 : -1);

/** Tie-break a `min` con 2 de diferencia (pasado `min`, diferencia exacta de 2). @returns {1|2} */
function validarTieBreak(tb, min, etiqueta = 'Tie-break') {
  if (!Array.isArray(tb) || tb.length !== 2) throw err400(`Cargá el resultado del ${etiqueta.toLowerCase()}.`);
  const [x, y] = tb.map(v => entero(v, MAX_PUNTOS));
  if (!ok(x) || !ok(y)) throw err400(`${etiqueta}: los puntos son números enteros de 0 a ${MAX_PUNTOS}.`);
  const [w, l] = x > y ? [x, y] : [y, x];
  if (w < min) throw err400(`${etiqueta} ${x}-${y}: el ganador debe llegar a ${min}.`);
  if (w - l < 2) throw err400(`${etiqueta} ${x}-${y}: se gana por 2 puntos de diferencia.`);
  if (w > min && w - l !== 2) throw err400(`${etiqueta} ${x}-${y}: pasados los ${min} puntos termina al sacar 2 de ventaja.`);
  return x > y ? 1 : 2;
}

/** ¿El marcador del set va a tie-break según la regla? */
function esSetConTb([x, y], r) {
  const [w, l] = x > y ? [x, y] : [y, x];
  return r.ventaja ? (w === r.games + 1 && l === r.games) : (w === r.games && l === r.games - 1);
}

/** Texto de los resultados válidos del set (para mensajes y ayudas). */
function ayudaSet(r) {
  const G = r.games;
  const normales = G >= 2 ? `${G}-0 a ${G}-${G - 2}` : `${G}-0`;
  return r.ventaja
    ? `${normales}, ${G + 1}-${G - 1} o ${G + 1}-${G} (tie-break a ${r.tiebreak})`
    : `${normales} o ${G}-${G - 1} (tie-break a ${r.tiebreak})`;
}

/** Valida un set con la regla. @returns {1|2} lado ganador */
function validarSet(set, tb, nro, r) {
  if (!Array.isArray(set) || set.length !== 2) throw err400(`Set ${nro}: cargá los games de las dos parejas.`);
  const max = maxGames(r);
  const [x, y] = set.map(v => entero(v, max));
  const pref = `Set ${nro} (${set.join('-')})`;
  if (!ok(x) || !ok(y)) throw err400(`${pref}: cada set va de 0 a ${max} games (números enteros).`);
  const [w, l] = x > y ? [x, y] : [y, x];
  const G = r.games;
  const conTb = esSetConTb([x, y], r);
  const valido = (w === G && l <= G - 2) || conTb || (r.ventaja && w === G + 1 && l === G - 1);
  if (!valido) throw err400(`${pref}: con sets a ${G} games se gana ${ayudaSet(r)}.`);
  const lado = x > y ? 1 : 2;
  if (conTb) {
    if (validarTieBreak(tb, r.tiebreak, `Tie-break del set ${nro}`) !== lado) throw err400(`${pref}: el tie-break lo tiene que ganar quien ganó el set.`);
  } else if (tb != null) {
    throw err400(`${pref}: solo un ${r.ventaja ? `${G + 1}-${G}` : `${G}-${G - 1}`} lleva tie-break.`);
  }
  return lado;
}

/**
 * Resultado completo según la regla.
 * @returns {{ lado: 1|2, sets: number[][], tie_breaks: Array<number[]|null> }}
 */
function validarResultado(sets, tieBreaks, r) {
  // Dos sets fijos (Zona Única): siempre 2 sets; 1-1 = empate (lado 0)
  if (TIPOS[r.tipo].empate) {
    if (!Array.isArray(sets) || sets.length !== 2) throw err400('Este partido se juega a 2 sets: cargá los dos.');
    if (tieBreaks != null && !Array.isArray(tieBreaks)) throw err400('tie_breaks inválido.');
    const lados = sets.map((s, i) => validarSet(s, tieBreaks?.[i] ?? null, i + 1, r));
    const a = lados.filter(l => l === 1).length;
    return {
      lado: a === 2 ? 1 : a === 0 ? 2 : 0,
      sets: sets.map(s => s.map(v => entero(v, maxGames(r)))),
      tie_breaks: sets.map((_, i) => (tieBreaks?.[i] ? tieBreaks[i].map(v => entero(v, MAX_PUNTOS)) : null)),
    };
  }
  const necesarios = setsParaGanar(r);
  const maxSets = TIPOS[r.tipo].sets;
  if (!Array.isArray(sets) || sets.length < necesarios || sets.length > maxSets) {
    throw err400(maxSets === 1 ? 'Este partido se juega a un set: cargá un solo set.' : 'Cargá 2 o 3 sets.');
  }
  if (tieBreaks != null && !Array.isArray(tieBreaks)) throw err400('tie_breaks inválido.');
  const iStb = indiceSuperTb(r);
  let a = 0, b = 0;
  const tbs = [];
  sets.forEach((s, i) => {
    if (a === necesarios || b === necesarios) throw err400(`Hay sets de más: el partido ya estaba definido en ${necesarios} set${necesarios > 1 ? 's' : ''}.`);
    const tb = tieBreaks?.[i] ?? null;
    let lado;
    if (i === iStb) {
      if (tb != null) throw err400(`El súper tie-break se carga como ${iStb === 0 ? 'resultado' : '3er set'} (ej. ${r.super_tiebreak}-${r.super_tiebreak - 2}).`);
      lado = validarTieBreak(s, r.super_tiebreak, 'Súper tie-break');
    } else {
      lado = validarSet(s, tb, i + 1, r);
    }
    tbs.push(tb ? tb.map(v => entero(v, MAX_PUNTOS)) : null);
    lado === 1 ? a++ : b++;
  });
  if (a !== necesarios && b !== necesarios) throw err400('El resultado no define un ganador.');
  return {
    lado: a === necesarios ? 1 : 2,
    sets: sets.map((s, i) => s.map(v => entero(v, i === iStb ? MAX_PUNTOS : maxGames(r)))),
    tie_breaks: tbs,
  };
}

/** Sets que se registran por W.O. (G-0 en cada set necesario para ganar; súper TB: N-0). */
function setsWalkover(lado, r) {
  const g = TIPOS[r.tipo].soloStb ? r.super_tiebreak : r.games;
  const s = lado === 1 ? [g, 0] : [0, g];
  return Array.from({ length: setsParaGanar(r) }, () => [...s]);
}

/** Marcadores en sets posibles según la regla (carga "Resultado en sets"). */
function marcadoresValidos(r) {
  if (TIPOS[r.tipo].empate) return [[2, 0], [1, 1], [0, 2]];
  if (TIPOS[r.tipo].sets === 1) return [[1, 0], [0, 1]];
  return [[2, 0], [2, 1], [1, 2], [0, 2]];
}

/**
 * Valida un resultado cargado solo en sets (ej. 2-1). El ganador y los puntos salen de los sets.
 * @returns {{ lado: 0|1|2, sets: [], tie_breaks: [], marcador_sets: [number, number] }}
 */
function validarMarcador(marcador, r) {
  if (!Array.isArray(marcador) || marcador.length !== 2) throw err400('Cargá los sets ganados por cada pareja (ej. 2-1).');
  const [a, b] = marcador.map(v => entero(v, 3));
  if (!ok(a) || !ok(b)) throw err400('Los sets ganados son números enteros de 0 a 3.');
  const validos = marcadoresValidos(r);
  if (!validos.some(([x, y]) => x === a && y === b)) {
    throw err400(`${a}-${b} no es un resultado posible con ${describirRegla(r)}. Válidos: ${validos.map(v => v.join('-')).join(', ')}.`);
  }
  return { lado: a > b ? 1 : b > a ? 2 : 0, sets: [], tie_breaks: [], marcador_sets: [a, b] };
}

/** "1 set a 4 games · TB a 7", "2 sets a 6 + súper TB a 10"… */
function describirRegla(r) {
  const v = r.ventaja ? '' : ' (sin ventaja)';
  if (r.tipo === 'un_set') return `1 set a ${r.games} games${v} · tie-break a ${r.tiebreak}`;
  if (r.tipo === 'dos_sets_super_tb') return `2 sets a ${r.games} games${v} + súper tie-break a ${r.super_tiebreak}`;
  if (r.tipo === 'dos_sets') return `2 sets a ${r.games} games${v} (puede terminar empatado) · tie-break a ${r.tiebreak}`;
  if (r.tipo === 'super_tb') return `Súper tie-break a ${r.super_tiebreak}`;
  return `2 sets a ${r.games} games${v} (3º set completo) · tie-break a ${r.tiebreak}`;
}

/** Resumen por fase para pantallas: [{ fase, label, texto }] */
function resumenFormato(torneo) {
  if (!esRelampago(torneo)) return null;
  if (esZonaUnica(torneo)) {
    const f = normalizarFormato({ ...parse(torneo.formato_partidos), zona_unica: true });
    return [
      { fase: 'zonas', label: 'Fase regular', texto: `${describirRegla(f.zonas)} · 1 punto por set ganado` },
      { fase: 'final', label: 'Final (1° vs 2°)', texto: describirRegla(f.final) },
      { fase: 'carga', label: 'Carga', texto: CARGAS[f.carga] },
    ];
  }
  const f = normalizarFormato(torneo.formato_partidos);
  return FASES.map(k => ({ fase: k, label: FASE_LABEL[k], texto: describirRegla(f[k]) }));
}

export {
  TIPOS, CARGAS, DEFAULT_ZONA_UNICA, esZonaUnica, modoCarga, opcionesTabla, marcadoresValidos, validarMarcador,
  FORMATOS, esTodosContraTodos, nombreFormato, FASES, FASE_LABEL, LIMITES, DEFAULT_RELAMPAGO, MAX_PUNTOS,
  normalizarRegla, normalizarFormato, reglaTradicional, esRelampago, faseDeRonda, reglaPartido,
  maxGames, setsParaGanar, indiceSuperTb, esSetConTb, ayudaSet,
  validarTieBreak, validarSet, validarResultado, setsWalkover, describirRegla, resumenFormato,
};
