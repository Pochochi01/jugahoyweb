'use strict';
/**
 * services/torneos/fixtureService.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Motor PURO del torneo (sin acceso a BD → fácil de testear):
 *
 *   generateSnakeSeedingZones()  ranking (puntos + desempates) → zonas en serpiente (Snake Seeding)
 *   crucesZona4()       zonas de 4: 1v3, 2v4, G1 v P2, G2 v P1
 *   roundRobin()        todos contra todos (zonas de 2, 3, 5+)
 *   validarResultado()  sets 6-x / 7-5 / 7-6 + tie-break, súper tie-break opcional
 *   generarSlots()      turnos libres de las canchas cedidas (menos reservas existentes)
 *   programar()         asigna cancha + horario a cada partido respetando:
 *                         · disponibilidad de la cancha
 *                         · horarios preferidos de AMBAS parejas
 *                         · que ninguna pareja juegue dos partidos superpuestos
 *                           (con descanso mínimo entre partidos)
 *                         · en la llave: que cada partido sea posterior a los que lo alimentan
 *   tablaZona()         posiciones de una zona (puntos, dif. sets, dif. games)
 *   armarLlave()        cuadro eliminatorio (octavos → final) con BYES a los mejores
 *
 * Convenciones:
 *   - Horas 'HH:MM'. '00:00' como hora de FIN = medianoche (24:00).
 *   - Franjas: [{ fecha: 'YYYY-MM-DD' | null, desde: 'HH:MM', hasta: 'HH:MM' }]
 *     fecha null = todos los días del torneo.
 *   - Tiempo absoluto de un slot: minutos desde el inicio del torneo (día*1440 + min).
 */


const PUNTOS_VICTORIA = 2;
const PUNTOS_DERROTA  = 1;   // en pádel se suele premiar el partido jugado
const PUNTOS_WO       = 0;   // perder por walkover no suma

const RONDAS_POR_TAMANIO = { 32: '16avos', 16: 'octavos', 8: 'cuartos', 4: 'semifinal', 2: 'final' };
const ORDEN_RONDAS = ['16avos', 'octavos', 'cuartos', 'semifinal', 'final'];
const MAX_LLAVE = 32;   // 16avos → final

// ── Tiempo ────────────────────────────────────────────────────
function toMin(hhmm, esFin = false) {
  const [h, m] = String(hhmm).split(':').map(Number);
  const v = h * 60 + (m || 0);
  return esFin && v === 0 ? 1440 : v;
}
function toHHMM(min) {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
function diasEntre(desde, hasta) {
  const out = [];
  const d = new Date(`${desde}T12:00:00Z`);
  const fin = new Date(`${hasta}T12:00:00Z`);
  while (d <= fin) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}
function franjasDelDia(franjas, fecha) {
  return (franjas || []).filter(f => !f.fecha || f.fecha === fecha);
}

// ── Validación de franjas (se usa en controllers) ─────────────
/**
 * Normaliza y valida una lista de franjas horarias.
 * @throws {Error} status 400 si alguna es inválida
 */
function validarFranjas(franjas, { fechaInicio, fechaFin, requerida = false } = {}) {
  if (!Array.isArray(franjas)) franjas = [];
  const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  const out = franjas.map((f) => {
    const fecha = f.fecha || null;
    if (!hhmm.test(f.desde || '') || !hhmm.test(f.hasta || '')) throw badRequest('Horario inválido (formato HH:MM).');
    if (toMin(f.desde) >= toMin(f.hasta, true)) throw badRequest(`La franja ${f.desde}–${f.hasta} es inválida.`);
    if (fecha && fechaInicio && (fecha < fechaInicio || fecha > fechaFin)) {
      throw badRequest(`La fecha ${fecha} está fuera del torneo.`);
    }
    return { fecha, desde: f.desde, hasta: f.hasta };
  });
  if (requerida && out.length === 0) throw badRequest('Cargá al menos una franja horaria.');
  return out;
}
function badRequest(msg) { const e = new Error(msg); e.status = 400; return e; }

// ── Zonas ─────────────────────────────────────────────────────
/**
 * Cantidad de zonas: n / parejas por zona, redondeado HACIA ABAJO: ninguna zona queda con menos
 * parejas que las configuradas y el resto se reparte (de a 3: 6–8 → 2 zonas, 9–11 → 3, 12–14 → 4,
 * 15–17 → 5, como en el reglamento de las llaves oficiales).
 */
function cantidadZonas(n, parejasPorZona) {
  if (n < 2) throw badRequest('Se necesitan al menos 2 parejas para armar zonas.');
  return Math.max(1, Math.floor(n / Math.max(2, parejasPorZona)));
}

/**
 * Distribución en SERPENTINA sobre k zonas:
 *   ronda 1 (ascendente):  1→A, 2→B, … k→último
 *   ronda 2 (descendente): k+1→último, … 2k→A
 *   ronda 3 (ascendente) … y así hasta ubicar a todas.
 * Con 18 parejas y 6 zonas: A={1,12,13}, B={2,11,14}, … F={6,7,18}.
 * Cada pareja recibe `numero_zona` = orden de llegada a su zona (1 = cabeza de serie).
 *
 * @param {Array} ordenadas  parejas ya ordenadas (ranking o sorteo)
 * @returns {Array<Array<{...pareja, numero_zona}>>}
 */
function serpentina(ordenadas, k) {
  const zonas = Array.from({ length: k }, () => []);
  ordenadas.forEach((p, i) => {
    const ronda = Math.floor(i / k);
    const pos = i % k;
    const z = ronda % 2 === 0 ? pos : k - 1 - pos;
    zonas[z].push({ ...p, numero_zona: zonas[z].length + 1 });
  });
  return zonas;
}

// ── Siembra (Snake Seeding) ───────────────────────────────────
const n0 = (v) => Number(v) || 0;   // COALESCE(v, 0)
const ts = (v) => (v ? new Date(v).getTime() : Number.MAX_SAFE_INTEGER);

/**
 * Orden del ranking de parejas (determinista, sin azar). Fuente: Ranking Anual de la liga
 * (misma liga + categoría + circuito + temporada), sumando a los dos jugadores:
 *   0. más puntos (puntaje_jugador_1 + puntaje_jugador_2, nulos = 0)
 *   1. más títulos obtenidos
 *   2. más finales jugadas
 *   3. más torneos disputados
 *   4. inscripción más antigua
 *   5. id ascendente
 */
function compararSiembra(a, b) {
  return (n0(b.puntos_totales) - n0(a.puntos_totales))
    || (n0(b.titulos) - n0(a.titulos))
    || (n0(b.finales) - n0(a.finales))
    || (n0(b.torneos_jugados) - n0(a.torneos_jugados))
    || (ts(a.inscripcion) - ts(b.inscripcion))
    || (a.id - b.id);
}

/** Ranking de parejas: ordenadas y con `siembra` = posición (1 = mejor). */
function ordenarPorRanking(parejas) {
  return [...parejas].sort(compararSiembra).map((p, i) => ({ ...p, puntos_totales: n0(p.puntos_totales), siembra: i + 1 }));
}

/**
 * Función central de armado: ranking + distribución en serpiente.
 *   Zona 1 ← siembra 1, Zona 2 ← siembra 2 … Zona N ← siembra N (cabezas de serie),
 *   luego N → 1, después 1 → N, y así hasta ubicar a todas.
 * @param {Array<{id, puntos_totales?, titulos?, finales?, torneos_jugados?, inscripcion?}>} parejas
 * @param {{parejasPorZona?:number, zonas?:number}} opts  zonas fija N; si no, se deriva de parejasPorZona
 * @returns {Array<{zona:string, parejas:Array<{...pareja, siembra, numero_zona, cabeza_serie}>}>}
 */
function generateSnakeSeedingZones(parejas, { parejasPorZona = 3, zonas } = {}) {
  const k = zonas ?? cantidadZonas(parejas.length, parejasPorZona);
  if (!Number.isInteger(k) || k < 1) throw badRequest('Cantidad de zonas inválida.');
  if (parejas.length < k) throw badRequest(`Hay menos parejas (${parejas.length}) que zonas (${k}).`);
  return serpentina(ordenarPorRanking(parejas), k).map((grupo, i) => ({
    zona: nombreZona(i),
    parejas: grupo.map(p => ({ ...p, cabeza_serie: p.numero_zona === 1 })),
  }));
}

/** Compatibilidad: devuelve solo los grupos (siempre por siembra en serpiente). */
function armarZonas(parejas, { parejasPorZona = 3 } = {}) {
  return generateSnakeSeedingZones(parejas, { parejasPorZona }).map(z => z.parejas);
}

/**
 * Cruces de una zona de 4 (según número de pareja en la zona):
 *   P1: 1 vs 3 · P2: 2 vs 4 · P3: ganador P1 vs perdedor P2 · P4: ganador P2 vs perdedor P1
 * @param {number[]} ids  ids de pareja ordenados por numero_zona (1..4)
 * @returns {Array<{n, pareja1_id, pareja2_id, ganador?:{n,slot}, perdedor?:{n,slot}, despuesDe:number[]}>}
 */
/**
 * Zona de 4: P1 y P2 iniciales; P3 y P4 se completan con ganadores / perdedores (referencias, no parejas fijas).
 * `segunda`: 'cruzada' (APA, por defecto: G1 vs P2 · G2 vs P1) | 'ganadores' (G1 vs G2 · P1 vs P2).
 * `[p1, p2, p3, p4]` en orden de la zona: armado clásico 1v3 · 2v4.
 */
function crucesZona4([p1, p2, p3, p4], segunda = 'cruzada') {
  const e = enlacesZona4(segunda);
  return [
    { n: 1, pareja1_id: p1, pareja2_id: p3, ...e[1], despuesDe: [] },
    { n: 2, pareja1_id: p2, pareja2_id: p4, ...e[2], despuesDe: [] },
    { n: 3, pareja1_id: null, pareja2_id: null, despuesDe: [1, 2] },
    { n: 4, pareja1_id: null, pareja2_id: null, despuesDe: [1, 2] },
  ];
}
/** Destino del ganador y del perdedor de P1 y P2 según la segunda ronda elegida. */
function enlacesZona4(segunda = 'cruzada') {
  return segunda === 'ganadores'
    ? { 1: { ganador: { n: 3, slot: 1 }, perdedor: { n: 4, slot: 1 } }, 2: { ganador: { n: 3, slot: 2 }, perdedor: { n: 4, slot: 2 } } }
    : { 1: { ganador: { n: 3, slot: 1 }, perdedor: { n: 4, slot: 2 } }, 2: { ganador: { n: 4, slot: 1 }, perdedor: { n: 3, slot: 2 } } };
}

// ── Validación de resultados ──────────────────────────────────
const esEntero = (v) => Number.isInteger(v) && v >= 0;
/**
 * Número entero ESTRICTO entre 0 y `max`: acepta 6 o "6"; rechaza "", null, "6.5", "-1", "abc",
 * "1e1", booleanos y valores fuera de rango (devuelve NaN). Así nada inválido se convierte en 0.
 */
function enteroEstricto(v, max) {
  let n = NaN;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && /^\d{1,3}$/.test(v.trim())) n = Number(v.trim());
  return Number.isInteger(n) && n >= 0 && n <= max ? n : NaN;
}
const MAX_GAMES = 7;
const MAX_TIEBREAK = 99;

/**
 * Tie-break: termina cuando alguien llega a `min` puntos con 2 de diferencia.
 * Si se pasa de `min` (ej. 8-6, 12-10), la diferencia debe ser EXACTAMENTE 2.
 * @returns {1|2} lado ganador
 */
function validarTieBreak(tb, min = 7, etiqueta = 'tie-break') {
  if (!Array.isArray(tb) || tb.length !== 2) throw badRequest(`Cargá el resultado del ${etiqueta}.`);
  const [x, y] = tb.map(v => enteroEstricto(v, MAX_TIEBREAK));
  if (!esEntero(x) || !esEntero(y)) throw badRequest(`${etiqueta}: los puntos son números enteros de 0 a ${MAX_TIEBREAK}.`);
  const [w, l] = x > y ? [x, y] : [y, x];
  if (w < min) throw badRequest(`${etiqueta} ${x}-${y}: el ganador debe llegar a ${min}.`);
  if (w - l < 2) throw badRequest(`${etiqueta} ${x}-${y}: se gana por 2 puntos de diferencia.`);
  if (w > min && w - l !== 2) throw badRequest(`${etiqueta} ${x}-${y}: pasados los ${min} puntos termina al sacar 2 de ventaja.`);
  return x > y ? 1 : 2;
}

/**
 * Valida un set de pádel. Valores 0 a 7; resultados válidos:
 *   6-0 … 6-4 · 7-5 · 7-6 (con tie-break a 7, dif. 2)
 * Se rechaza todo lo demás (6-5, 6-6, 7-4, 5-3, 8-6…).
 * @returns {1|2} lado ganador
 */
function validarSet(set, tb, nro) {
  if (!Array.isArray(set) || set.length !== 2) throw badRequest(`Set ${nro}: cargá los games de las dos parejas.`);
  const [x, y] = set.map(v => enteroEstricto(v, MAX_GAMES));
  const pref = `Set ${nro} (${set.join('-')})`;
  if (!esEntero(x) || !esEntero(y)) throw badRequest(`${pref}: cada set va de 0 a ${MAX_GAMES} games (números enteros).`);
  const [w, l] = x > y ? [x, y] : [y, x];
  const valido = (w === 6 && l <= 4) || (w === 7 && (l === 5 || l === 6));
  if (!valido) {
    throw badRequest(w === 7
      ? `${pref}: el 7 solo va con 5 (7-5) o con 6 (7-6 con tie-break).`
      : `${pref}: un set se gana 6-0 a 6-4, 7-5 o 7-6.`);
  }
  const lado = x > y ? 1 : 2;
  if (w === 7 && l === 6) {
    if (validarTieBreak(tb, 7, `Tie-break del set ${nro}`) !== lado) {
      throw badRequest(`${pref}: el tie-break lo tiene que ganar quien ganó el set.`);
    }
  } else if (tb != null) {
    throw badRequest(`${pref}: solo un 7-6 lleva tie-break.`);
  }
  return lado;
}

/**
 * Valida el resultado completo (mejor de 3 sets).
 * @param {number[][]} sets
 * @param {Array<number[]|null>} tieBreaks  alineado con sets
 * @param {'set'|'super_tiebreak'} tercerSet  el 3º puede ser súper tie-break a 10
 * @returns {{ lado: 1|2, sets: number[][], tie_breaks: Array<number[]|null> }}
 */
function validarResultado(sets, tieBreaks = [], tercerSet = 'set') {
  if (!Array.isArray(sets) || sets.length < 2 || sets.length > 3) throw badRequest('Cargá 2 o 3 sets.');
  let a = 0, b = 0;
  const tbs = [];
  sets.forEach((s, i) => {
    if (a === 2 || b === 2) throw badRequest('Hay sets de más: el partido ya estaba definido en 2 sets.');
    const tb = tieBreaks?.[i] ?? null;
    let lado;
    if (i === 2 && tercerSet === 'super_tiebreak') {
      if (tb != null) throw badRequest('El súper tie-break se carga como 3er set (ej. 10-8).');
      lado = validarTieBreak(s, 10, 'Súper tie-break');
    } else {
      lado = validarSet(s, tb, i + 1);
    }
    tbs.push(tb ? tb.map(v => enteroEstricto(v, MAX_TIEBREAK)) : null);
    lado === 1 ? a++ : b++;
  });
  if (a !== 2 && b !== 2) throw badRequest('El resultado no define un ganador (mejor de 3 sets).');
  return { lado: a === 2 ? 1 : 2, sets: sets.map((s, i) => s.map(v => enteroEstricto(v, i === 2 && tercerSet === 'super_tiebreak' ? MAX_TIEBREAK : MAX_GAMES))), tie_breaks: tbs };
}

function nombreZona(i) { return `Zona ${String.fromCharCode(65 + i)}`; }

/** Todos contra todos (método del círculo → alterna descansos). */
function roundRobin(ids) {
  const lista = [...ids];
  if (lista.length % 2) lista.push(null);
  const n = lista.length;
  const cruces = [];
  for (let r = 0; r < n - 1; r++) {
    for (let i = 0; i < n / 2; i++) {
      const a = lista[i], b = lista[n - 1 - i];
      if (a != null && b != null) cruces.push([a, b]);
    }
    lista.splice(1, 0, lista.pop()); // rota dejando fijo el primero
  }
  return cruces;
}

// ── Relámpago Todos contra Todos por Zonas ──────────────────────
/**
 * Cantidad de zonas para "todos contra todos": zonas de 4 y, cuando sobran parejas, zonas de 5.
 *   k = ⌊n/4⌋ zonas; resto r = n mod 4 → r zonas quedan de 5 (la serpiente reparte el sobrante).
 *   Si r > k (n = 6, 7, 11) no alcanza con zonas de 4 y 5 → k = ⌈n/4⌉ y hay zonas de 3
 *   (caso límite, se informa en la vista previa). n < 4 → 1 zona.
 * Ej.: 8 → 4+4 · 9 → 5+4 · 12 → 4+4+4 · 13 → 5+4+4 · 17 → 5+4+4+4 · 21 → 5+4+4+4+4.
 */
function cantidadZonasTodosContraTodos(n) {
  if (n < 2) throw badRequest('Se necesitan al menos 2 parejas para armar zonas.');
  if (n < 4) return 1;
  const k = Math.floor(n / 4);
  return n % 4 <= k ? k : Math.ceil(n / 4);
}

/** Tamaños de zona que resultan de la serpiente (para vistas previas y tests). */
function tamaniosZonas(n, k) {
  return Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0));
}

/** Generador pseudoaleatorio reproducible (mulberry32): con la semilla guardada el sorteo se puede verificar. */
function rngDesdeSemilla(semilla) {
  let a = Number(semilla) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const elegirUno = (lista, rng) => lista[Math.floor(rng() * lista.length)];

/**
 * Fixture equilibrado de una zona (todos contra todos):
 *  - Zonas de 2, 3 o 4: todos contra todos, todos los partidos puntúan (cada pareja juega n-1).
 *  - Zona de 5 (regla de equilibrio): cada pareja tiene EXACTAMENTE 3 partidos puntuables.
 *      Sorteo transparente (semilla guardada): S = "pareja sorteada", R = su rival compensatorio y
 *      X (otra pareja). Con Y y Z (las dos restantes) se juegan los 10 cruces posibles MENOS
 *      R–X e Y–Z (7 partidos normales) + S–R "partido compensatorio" (8 en total):
 *        S: 3 normales + compensatorio (no puntúa para S) → 4 jugados, 3 puntuables
 *        R: 2 normales + compensatorio (sí puntúa para R) → 3 jugados, 3 puntuables
 *        X, Y, Z: 3 normales cada una.
 * @param {number[]} ids  ids de pareja de la zona (orden de numero_zona)
 * @param {() => number} rng
 * @returns {{ cruces: Array<{pareja1_id, pareja2_id, compensatorio, puntua_pareja1, puntua_pareja2}>, sorteo: object|null }}
 */
function fixtureZonaEquilibrada(ids, rng = Math.random) {
  const normal = (a, b) => ({ pareja1_id: a, pareja2_id: b, compensatorio: false, puntua_pareja1: true, puntua_pareja2: true });
  if (ids.length !== 5) return { cruces: roundRobin(ids).map(([a, b]) => normal(a, b)), sorteo: null };
  const S = elegirUno(ids, rng);
  const otros = ids.filter(x => x !== S);
  const R = elegirUno(otros, rng);
  const restantes = otros.filter(x => x !== R);
  const X = elegirUno(restantes, rng);
  const [Y, Z] = restantes.filter(x => x !== X);
  const clave = (a, b) => [a, b].sort((p, q) => p - q).join('|');
  const fuera = new Set([clave(R, X), clave(Y, Z), clave(S, R)]);
  const cruces = roundRobin(ids).filter(([a, b]) => !fuera.has(clave(a, b))).map(([a, b]) => normal(a, b));
  // El compensatorio va último (la sorteada ya jugó sus 3 puntuables) y puntúa solo para el rival
  cruces.push({ pareja1_id: R, pareja2_id: S, compensatorio: true, puntua_pareja1: true, puntua_pareja2: false });
  return { cruces, sorteo: { pareja_sorteada_id: S, rival_id: R, cruces_excluidos: [[R, X], [Y, Z]], candidatos: [...ids] } };
}

/** Partidos puntuables por pareja (validación del equilibrio). */
function puntuablesPorPareja(cruces) {
  const m = new Map();
  const sumar = (id, ok) => { if (ok) m.set(id, (m.get(id) || 0) + 1); };
  for (const c of cruces) { sumar(c.pareja1_id, c.puntua_pareja1 !== false); sumar(c.pareja2_id, c.puntua_pareja2 !== false); }
  return m;
}

// ── Slots ─────────────────────────────────────────────────────
/**
 * Turnos disponibles de las canchas cedidas.
 * @param {Array<{field_id, disponibilidad_horaria}>} canchas
 * @param {{fecha_inicio, fecha_fin, duracion_partido}} torneo
 * @param {Array<{field_id, fecha, hora_inicio, hora_fin}>} ocupados  reservas del complejo
 */
function generarSlots(canchas, torneo, ocupados = []) {
  const dias = diasEntre(torneo.fecha_inicio, torneo.fecha_fin);
  const dur = Number(torneo.duracion_partido) || 90;
  const slots = [];

  dias.forEach((fecha, di) => {
    for (const c of canchas) {
      const reservas = ocupados.filter(o => o.field_id === c.field_id && o.fecha === fecha)
        .map(o => [toMin(o.hora_inicio), toMin(o.hora_fin, true)]);
      for (const f of franjasDelDia(c.disponibilidad_horaria, fecha)) {
        const fin = toMin(f.hasta, true);
        for (let t = toMin(f.desde); t + dur <= fin; t += dur) {
          const choca = reservas.some(([a, b]) => t < b && a < t + dur);
          if (!choca) slots.push({ field_id: c.field_id, fecha, hora: toHHMM(t), abs: di * 1440 + t, dur });
        }
      }
    }
  });
  // Dedup (franjas superpuestas de una misma cancha) y orden cronológico
  const vistos = new Set();
  return slots
    .filter(s => { const k = `${s.field_id}|${s.abs}`; if (vistos.has(k)) return false; vistos.add(k); return true; })
    .sort((a, b) => a.abs - b.abs || a.field_id - b.field_id);
}

/** ¿El slot cae completo dentro de alguna franja preferida de la pareja? Sin preferencias = sí. */
function encajaPreferencia(pareja, slot) {
  const prefs = pareja?.horarios_preferidos || [];
  if (!pareja || prefs.length === 0) return true;
  const ini = toMin(slot.hora), fin = ini + slot.dur;
  return franjasDelDia(prefs, slot.fecha).some(f => ini >= toMin(f.desde) && fin <= toMin(f.hasta, true));
}

/**
 * Asigna cancha y horario a cada partido.
 *
 * @param {Array<{key, pareja1_id, pareja2_id, despuesDe?: key[]}>} partidos
 *        despuesDe → claves de partidos que deben terminar antes (llave)
 * @param {Array} slots        salida de generarSlots()
 * @param {Map<number,object>} parejas  id → pareja (con horarios_preferidos)
 * @param {object} opts
 *   - descanso: minutos mínimos entre partidos de una misma pareja
 *   - agenda:   Map<parejaId, Array<[ini,fin]>> partidos ya programados (se respeta)
 *   - usados:   Set<'field|abs'> slots ya tomados
 *   - minAbs:   ningún partido antes de este minuto absoluto
 *   - minDe:    (partido) => minuto absoluto mínimo propio (ej. semis/final el último día)
 *   - previos:  Map<key, asignación> de una pasada anterior (para despuesDe)
 * @returns {Map<key, {field_id, fecha, hora, abs, fuera_preferencia} | null>}
 */
/**
 * Orden de programación de los partidos de zona en un torneo RELÁMPAGO: por número de partido
 * dentro de la zona, intercalando zonas (A·P1, B·P1, C·P1, A·P2, B·P2…). Así cada zona recibe sus
 * horarios en el orden en que se generaron sus partidos y todas las zonas avanzan en paralelo.
 * @param {Array<{zona_id, orden}>} cruces
 */
function ordenSecuencial(cruces) {
  return [...cruces].sort((a, b) => (a.orden - b.orden) || (a.zona_id - b.zona_id));
}

/**
 * Asigna cancha y horario a cada partido.
 * opts.secuencial (torneos relámpago): los partidos se programan en el orden recibido (sin el
 * "más restringido primero") y dentro de cada grupo (`zona_id`) cada partido recibe un horario
 * mayor o igual al del partido anterior del mismo grupo: P1 ≤ P2 ≤ P3… Con el mismo horario
 * (distintas canchas) el de menor número toma la primera cancha.
 */
function programar(partidos, slots, parejas, opts = {}) {
  const descanso = Number(opts.descanso ?? 60);
  const secuencial = Boolean(opts.secuencial);
  const ultimoDelGrupo = new Map();   // zona_id → abs del último partido programado (modo secuencial)
  const agenda = opts.agenda || new Map();
  const usados = opts.usados || new Set();
  const minAbs = opts.minAbs || 0;
  const minDe = opts.minDe || (() => 0);
  const asignado = new Map(opts.previos || []);

  const libre = (s) => !usados.has(`${s.field_id}|${s.abs}`) && s.abs >= minAbs;
  const sinChoque = (pid, s) => (agenda.get(pid) || [])
    .every(([a, b]) => s.abs + s.dur + descanso <= a || b + descanso <= s.abs);
  const reservar = (p, s, fuera) => {
    usados.add(`${s.field_id}|${s.abs}`);
    for (const pid of [p.pareja1_id, p.pareja2_id]) {
      if (pid == null) continue;
      if (!agenda.has(pid)) agenda.set(pid, []);
      agenda.get(pid).push([s.abs, s.abs + s.dur]);
    }
    asignado.set(p.key, { field_id: s.field_id, fecha: s.fecha, hora: s.hora, abs: s.abs, fuera_preferencia: fuera });
    if (secuencial && p.zona_id != null) ultimoDelGrupo.set(p.zona_id, s.abs);
  };

  // Los partidos más restringidos (menos slots preferidos) se programan primero;
  // los de llave respetan el orden de dependencia (se asume que vienen por ronda).
  const candidatos = (p) => slots.filter(s =>
    encajaPreferencia(parejas.get(p.pareja1_id), s) && encajaPreferencia(parejas.get(p.pareja2_id), s)).length;
  const conDeps = partidos.some(p => p.despuesDe?.length);
  const orden = conDeps || secuencial ? partidos : [...partidos].sort((a, b) => candidatos(a) - candidatos(b));

  // ── Distribución COMPACTA (slot por slot) ──
  // Se recorren los slots en orden cronológico (y por cancha) y cada slot libre toma el primer partido
  // compatible de la lista de prioridad. Así se completan todas las canchas de un horario antes de pasar
  // al siguiente y no quedan huecos mientras haya partidos que podían jugarse ahí. (Antes cada partido
  // tomaba su primer slot posible: si uno no entraba por descanso/dependencia, su lugar quedaba vacío.)
  // Pasada 1: solo slots dentro de las preferencias horarias de ambas parejas.
  // Pasada 2: lo que quedó, en cualquier slot libre (fuera_preferencia = true).
  const pendientes = [...orden];
  const enLote = new Set(partidos.map(p => p.key));
  const habilitado = (p) => {
    // Relámpago: el partido entra solo cuando el anterior de su zona ya tiene horario (P1 ≤ P2 ≤ …)
    if (secuencial && p.zona_id != null && pendientes.find(q => q.zona_id === p.zona_id) !== p) return false;
    // Dependencias: espera a que estén programados los partidos que lo alimentan (si están en este lote)
    return (p.despuesDe || []).every(dep => !enLote.has(dep) || asignado.get(dep));
  };
  const desdeDe = (p) => {
    let desde = minDe(p);
    if (secuencial && p.zona_id != null && ultimoDelGrupo.has(p.zona_id)) desde = Math.max(desde, ultimoDelGrupo.get(p.zona_id));
    for (const dep of p.despuesDe || []) {
      const d = asignado.get(dep);
      if (d) desde = Math.max(desde, d.abs + (slots[0]?.dur || 90) + descanso);
    }
    return desde;
  };
  const entra = (p, s) => s.abs >= desdeDe(p) && [p.pareja1_id, p.pareja2_id].every(pid => pid == null || sinChoque(pid, s));
  const prefiere = (p, s) => encajaPreferencia(parejas.get(p.pareja1_id), s) && encajaPreferencia(parejas.get(p.pareja2_id), s);
  // Sin ningún slot preferido posible: compite desde la 1ª pasada (igual va a quedar fuera de preferencia)
  const sinPreferibles = new Set(partidos.filter(p => !slots.some(s => prefiere(p, s))).map(p => p.key));
  for (const soloPreferidos of [true, false]) {
    for (const s of slots) {
      if (!pendientes.length) break;
      if (!libre(s)) continue;
      const i = pendientes.findIndex(p => habilitado(p) && entra(p, s) && (!soloPreferidos || sinPreferibles.has(p.key) || prefiere(p, s)));
      if (i < 0) continue;
      const [p] = pendientes.splice(i, 1);
      reservar(p, s, !prefiere(p, s));
    }
  }
  for (const p of pendientes) asignado.set(p.key, null);   // sin lugar: el organizador lo programa a mano
  return asignado;
}

// ── Posiciones ────────────────────────────────────────────────
/** Suma sets y games de un resultado desde el punto de vista de cada pareja. */
function resumenSets(sets, superTb = -1) {
  let s1 = 0, s2 = 0, g1 = 0, g2 = 0;
  for (const [i, [a, b]] of (sets || []).entries()) {
    if (i !== superTb) { g1 += a; g2 += b; }   // súper TB (relámpago): suma set, no games
    if (a > b) s1++; else if (b > a) s2++;
  }
  return { s1, s2, g1, g2 };
}

/**
 * Criterios de desempate (en orden). Cada uno compara dos filas; 0 = siguen empatadas.
 * Arquitectura abierta: agregar un criterio = agregar una entrada y nombrarlo en `criterios`.
 *   h2h     resultado entre sí (solo partidos que puntúan para las dos)
 *   manual  sorteo del administrador (torneo_zonas.desempate)
 */
const CRITERIOS = {
  puntos:      (x, y) => y.puntos - x.puntos,
  dif_sets:    (x, y) => y.dif_sets - x.dif_sets,
  dif_games:   (x, y) => y.dif_games - x.dif_games,
  sets_favor:  (x, y) => y.sf - x.sf,
  h2h:         (x, y, ctx) => { const g = ctx.h2h.get([x.pareja_id, y.pareja_id].sort().join('|')); return g === x.pareja_id ? -1 : g === y.pareja_id ? 1 : 0; },
  manual:      (x, y, ctx) => { const a = ctx.desempate?.[x.pareja_id], b = ctx.desempate?.[y.pareja_id]; return a != null && b != null ? a - b : 0; },
};
const CRITERIOS_DEFAULT = ['puntos', 'dif_sets', 'dif_games', 'h2h'];

/**
 * Tabla de posiciones de una zona.
 * @param {Array<{id}>} parejas
 * @param {Array<{pareja1_id, pareja2_id, estado, resultado:{sets, ganador_id, marcador_sets?}}>} partidos
 * @param {{ superTb?: number, puntosPorSet?: boolean, criterios?: string[], desempate?: object }} opts
 *   superTb       índice del súper tie-break en los sets (suma set, no games)
 *   puntosPorSet  Zona Única: puntos = sets ganados (1 por set); admite empates (2 sets 1-1)
 *   criterios     orden de desempate (default: puntos, dif. sets, dif. games, entre sí)
 *   desempate     sorteo manual { pareja_id: orden } (criterio 'manual')
 * @returns {Array<{pareja_id, pj, pg, pp, pe, puntos, sf, sc, gf, gc, dif_sets, dif_games, posicion, empate_grupo}>}
 */
function tablaZona(parejas, partidos, { superTb = -1, puntosPorSet = false, criterios = null, desempate = null } = {}) {
  const agrupado = Array.isArray(criterios);
  if (!agrupado) criterios = CRITERIOS_DEFAULT;
  const t = new Map(parejas.map(p => [p.id, {
    pareja_id: p.id, pj: 0, pg: 0, pp: 0, pe: 0, puntos: 0, sf: 0, sc: 0, gf: 0, gc: 0, no_puntuables: 0,
  }]));
  const h2h = new Map(); // 'a|b' → ganador

  for (const m of partidos) {
    if (!['jugado', 'walkover'].includes(m.estado) || !m.resultado) continue;
    const empate = !m.resultado.ganador_id;
    if (empate && !puntosPorSet) continue;   // en las demás modalidades no hay empates
    const a = t.get(m.pareja1_id), b = t.get(m.pareja2_id);
    if (!a || !b) continue;
    // Resultado cargado solo en sets (ej. 2-1): sets sin games
    const ms = m.resultado.marcador_sets;
    const { s1, s2, g1, g2 } = Array.isArray(ms) ? { s1: Number(ms[0]) || 0, s2: Number(ms[1]) || 0, g1: 0, g2: 0 } : resumenSets(m.resultado.sets, superTb);
    const ganaA = m.resultado.ganador_id === m.pareja1_id;
    const wo = m.estado === 'walkover';
    // Partido compensatorio (Relámpago todos contra todos, zona de 5): para la pareja sorteada NO cuenta
    // nada (PJ, PG/PP, sets, games ni puntos) → nunca la beneficia; para el rival cuenta completo.
    const cuentaA = m.puntua_pareja1 !== false, cuentaB = m.puntua_pareja2 !== false;
    if (!cuentaA) a.no_puntuables++;
    if (!cuentaB) b.no_puntuables++;
    if (cuentaA) { a.pj++; a.sf += s1; a.sc += s2; a.gf += g1; a.gc += g2; }
    if (cuentaB) { b.pj++; b.sf += s2; b.sc += s1; b.gf += g2; b.gc += g1; }
    if (empate) {
      if (cuentaA) a.pe++;
      if (cuentaB) b.pe++;
      continue;
    }
    const [gan, per] = ganaA ? [a, b] : [b, a];
    const [cuentaGan, cuentaPer] = ganaA ? [cuentaA, cuentaB] : [cuentaB, cuentaA];
    if (cuentaGan) { gan.pg++; gan.puntos += puntosPorSet ? 0 : PUNTOS_VICTORIA; }
    if (cuentaPer) { per.pp++; per.puntos += puntosPorSet ? 0 : (wo ? PUNTOS_WO : PUNTOS_DERROTA); }
    // El enfrentamiento directo solo vale entre partidos que puntúan para las dos
    if (cuentaA && cuentaB) h2h.set([m.pareja1_id, m.pareja2_id].sort().join('|'), m.resultado.ganador_id);
  }

  const filas = [...t.values()].map(r => ({ ...r, ...(puntosPorSet && { puntos: r.sf }), dif_sets: r.sf - r.sc, dif_games: r.gf - r.gc }));
  const ctx = { h2h, desempate };
  // Modalidades existentes (criterios por defecto): ordenamiento de siempre (comparación de a pares)
  if (!agrupado) {
    const lista = criterios.filter(c => CRITERIOS[c]);
    filas.sort((x, y) => { for (const c of lista) { const dd = CRITERIOS[c](x, y, ctx); if (dd) return dd; } return x.pareja_id - y.pareja_id; });
    filas.forEach((f, i) => { f.posicion = i + 1; f.empate_grupo = null; });
    return filas;
  }
  // Zona Única: desempate POR GRUPOS. Se aplica cada criterio solo a las parejas que siguen empatadas;
  // "entre sí" = mini tabla de victorias entre las empatadas (con 3 o más, un empate circular sigue
  // empatado); lo que no resuelve ningún criterio queda para el sorteo del administrador.
  const valor = (c, f, grupo) => {
    if (c === 'h2h') return -grupo.filter(o => o !== f && h2h.get([f.pareja_id, o.pareja_id].sort().join('|')) === f.pareja_id).length;
    if (c === 'manual') return desempate?.[f.pareja_id] ?? Infinity;
    // criterios numéricos: comparar contra cero da -valor (menor = mejor posición)
    return CRITERIOS[c](f, { puntos: 0, dif_sets: 0, dif_games: 0, sf: 0 }, ctx);
  };
  const orden = (grupo, i) => {
    if (grupo.length < 2 || i >= criterios.length) return [grupo];
    const c = criterios[i];
    if (c === 'manual' && !grupo.every(f => desempate?.[f.pareja_id] != null)) return [grupo];   // sorteo incompleto: sigue empatado
    const v = new Map(grupo.map(f => [f, valor(c, f, grupo)]));
    const ordenado = [...grupo].sort((x, y) => (v.get(x) - v.get(y)) || (x.pareja_id - y.pareja_id));
    const sub = [];
    for (const f of ordenado) { const ult = sub.at(-1); if (ult && v.get(ult[0]) === v.get(f)) ult.push(f); else sub.push([f]); }
    return sub.flatMap(g => orden(g, i + 1));
  };
  const grupos = orden(filas, 0);
  let n = 0, nGrupo = 0;
  filas.length = 0;
  for (const g of grupos) {
    const empate = g.length > 1 ? ++nGrupo : null;
    for (const f of g) filas.push({ ...f, posicion: ++n, empate_grupo: empate });
  }
  return filas;
}

// ── Llave eliminatoria ────────────────────────────────────────
/** Orden estándar de siembra: para 8 → [1,8,4,5,2,7,3,6] (1 y 2 sólo se cruzan en la final). */
function ordenSiembra(tam) {
  let orden = [1, 2];
  while (orden.length < tam) {
    const n = orden.length * 2 + 1;
    orden = orden.flatMap(s => [s, n - s]);
  }
  return orden;
}

/**
 * Ranking de clasificados: primero todos los 1° de zona, luego los 2°, etc.
 * Dentro de cada posición: puntos, dif. sets, dif. games.
 * @param {Array<{zona_id, tabla}>} zonas  tabla = salida de tablaZona()
 * @returns {Array<{pareja_id, zona_id, posicion, seed}>}
 */
function rankingClasificados(zonas, clasificanPorZona) {
  const out = [];
  for (let pos = 1; pos <= clasificanPorZona; pos++) {
    const fila = zonas
      .map(z => ({ ...z.tabla.find(r => r.posicion === pos), zona_id: z.zona_id }))
      .filter(r => r.pareja_id)
      .sort((a, b) => (b.puntos - a.puntos) || (b.dif_sets - a.dif_sets) || (b.dif_games - a.dif_games));
    out.push(...fila);
  }
  return out.map((r, i) => ({ pareja_id: r.pareja_id, zona_id: r.zona_id, posicion: r.posicion, seed: i + 1 }));
}

/**
 * Arma el cuadro eliminatorio.
 *
 * Casos especiales:
 *  - Si los clasificados no completan la llave (ej. 11 para una llave de 16),
 *    los lugares vacíos son BYES y los reciben los MEJORES sembrados
 *    (orden de siembra estándar → el seed 1 enfrenta al lugar 16, que queda vacío).
 *  - Se intenta que dos parejas de la misma zona no se crucen en la primera ronda.
 *  - Máximo 32 parejas (16avos). Si hay más, entran los 32 mejores.
 *
 * @param {Array<{pareja_id, zona_id, seed}>} clasificados ordenados por seed
 * @returns {{ tam, rondas: Array<{ronda, partidos: Array<{key, orden, pareja1_id, pareja2_id, es_bye, siguiente_key, siguiente_slot, despuesDe}>}> }}
 */
function armarLlave(clasificados) {
  const lista = clasificados.slice(0, MAX_LLAVE);
  if (lista.length < 2) throw badRequest('Se necesitan al menos 2 clasificados para armar la llave.');
  // Un lugar sin pareja (pareja_id null) se trata como BYE
  let tam = 2;
  while (tam < lista.length) tam *= 2;

  // posiciones del cuadro → pareja (o null = bye)
  const porSeed = new Map(lista.map((c, i) => [i + 1, c]));
  const posiciones = ordenSiembra(tam).map(s => porSeed.get(s) || null);

  // Evitar cruces de misma zona en 1ª ronda: intercambia el "de abajo" con el de otro cruce
  for (let i = 0; i < posiciones.length; i += 2) {
    const a = posiciones[i], b = posiciones[i + 1];
    if (!a || !b || a.zona_id !== b.zona_id) continue;
    for (let j = 0; j < posiciones.length; j += 2) {
      if (j === i) continue;
      const c = posiciones[j], d = posiciones[j + 1];
      if (!d || !c) continue;
      if (d.zona_id !== a.zona_id && b.zona_id !== c.zona_id) {
        posiciones[i + 1] = d; posiciones[j + 1] = b; break;
      }
    }
  }

  const rondas = [];
  let actual = [];
  for (let i = 0; i < tam; i += 2) {
    const p1 = posiciones[i], p2 = posiciones[i + 1];
    actual.push({
      pareja1_id: p1?.pareja_id ?? null,
      pareja2_id: p2?.pareja_id ?? null,
      es_bye: !p1?.pareja_id || !p2?.pareja_id,
    });
  }
  let t = tam;
  while (t >= 2) {
    const ronda = RONDAS_POR_TAMANIO[t];
    actual.forEach((p, i) => { p.key = `${ronda}-${i + 1}`; p.orden = i + 1; });
    rondas.push({ ronda, partidos: actual });
    if (t === 2) break;
    const sig = [];
    for (let i = 0; i < actual.length; i += 2) {
      const m = { pareja1_id: null, pareja2_id: null, es_bye: false, despuesDe: [] };
      [actual[i], actual[i + 1]].forEach((prev, slot) => {
        prev.siguiente_slot = slot + 1;
        prev.siguiente_ref = m;
        // Un bye avanza directo: su pareja ya ocupa el lugar en la ronda siguiente
        if (prev.es_bye) m[`pareja${slot + 1}_id`] = prev.pareja1_id ?? prev.pareja2_id;
        else m.despuesDe.push(prev);
      });
      sig.push(m);
    }
    actual = sig;
    t /= 2;
  }
  // Referencias → claves (tras asignar key a todas las rondas)
  for (const r of rondas) for (const p of r.partidos) {
    p.siguiente_key = p.siguiente_ref?.key ?? null;
    p.despuesDe = (p.despuesDe || []).map(d => d.key);
    delete p.siguiente_ref;
  }
  return { tam, rondas };
}

// ── Llave por zonas (cuadro de referencia) ─────────────────────
/**
 * Lugares de la llave en orden de siembra: primero los 1° de cada zona (A, B, C…),
 * después los 2° (A, B, C…), etc. Máximo 32 (16avos).
 * Con la siembra estándar el k-ésimo 2° enfrenta al 1° de la zona N+1-k, y armarLlave
 * evita cruces de la misma zona en primera ronda: el cuadro es FIJO y se conoce antes
 * de jugar las zonas ("1° Zona A vs 2° Zona D").
 */
function plazasLlave(numZonas, clasificanPorZona) {
  const out = [];
  for (let pos = 1; pos <= clasificanPorZona; pos++) {
    for (let z = 0; z < numZonas; z++) out.push({ zona_idx: z, posicion: pos, key: `${pos}-${z}`, etiqueta: `${pos}° ${nombreZona(z)}` });
  }
  return out.slice(0, MAX_LLAVE);
}

/** Ronda en la que empieza la llave según zonas y clasificados (ej. 4 zonas × 2 → cuartos). */
function rondaInicial(numZonas, clasificanPorZona) {
  const clasificados = Math.min(MAX_LLAVE, numZonas * clasificanPorZona);
  let tam = 2;
  while (tam < clasificados) tam *= 2;
  return { tam, ronda: RONDAS_POR_TAMANIO[tam], clasificados, byes: tam - clasificados };
}

/**
 * Cuadro de la llave por zona y posición. `asignar(plaza)` devuelve el pareja_id real del
 * lugar (o null = BYE); sin `asignar` el cuadro queda con las claves de los lugares
 * (referencia). Placeholder y llave real salen del MISMO algoritmo → coinciden siempre.
 */
const { generateBracketFromZones } = require('../brackets/bracketService');

function armarLlavePorZonas(numZonas, clasificanPorZona, asignar = null, opts = {}) {
  if (numZonas * clasificanPorZona < 2) throw badRequest('Se necesitan al menos 2 clasificados para armar la llave.');
  // Cruces por PLANTILLA (services/brackets: club → global → reglas oficiales) cuando hay una para
  // zonas × clasificados y están todos los clasificados; si no, armado genérico por siembra.
  const oficial = generateBracketFromZones(numZonas, clasificanPorZona, asignar, opts);
  if (oficial && (!asignar || oficial.plazas.every(pl => asignar(pl) != null))) return oficial;
  const plazas = plazasLlave(numZonas, clasificanPorZona);
  const lista = plazas.map(p => ({ pareja_id: asignar ? asignar(p) : p.key, zona_id: p.zona_idx, plaza: p }));
  return { ...armarLlave(lista), plazas };
}

module.exports = {
  plazasLlave, rondaInicial, armarLlavePorZonas,
  PUNTOS_VICTORIA, PUNTOS_DERROTA, ORDEN_RONDAS,
  toMin, toHHMM, diasEntre, validarFranjas,
  ordenSecuencial, CRITERIOS, CRITERIOS_DEFAULT,
  cantidadZonasTodosContraTodos, tamaniosZonas, rngDesdeSemilla, fixtureZonaEquilibrada, puntuablesPorPareja,
  armarZonas, serpentina, cantidadZonas, generateSnakeSeedingZones, ordenarPorRanking, compararSiembra, crucesZona4, enlacesZona4, franjasDelDia, nombreZona, roundRobin,
  validarSet, validarTieBreak, validarResultado,
  generarSlots, encajaPreferencia, programar,
  resumenSets, tablaZona, rankingClasificados,
  ordenSiembra, armarLlave,
};
