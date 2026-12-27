'use strict';
/**
 * services/torneos/clasificacion.js — Reglas de clasificación de zonas a la llave.
 *
 * Config: torneos.clasificacion (JSON) — NULL = comportamiento anterior (clasifican_por_zona por zona, nada más).
 *   { modo: 'tradicional' | 'terceros_zonas4' | 'mejores_terceros' | 'personalizada', extra?: n, desempates?: {...} }
 *
 * K = torneos.clasifican_por_zona (puestos que clasifican directo en cada zona). Los "terceros" son el puesto
 * K+1 de las zonas que tienen MÁS de K+1 parejas (con K=2: el 3° de las zonas de 4 o más; el 3° de una zona
 * de 3 es el último y nunca es candidato).
 *
 *  - tradicional       K por zona, sin adicionales.
 *  - terceros_zonas4   + TODOS los terceros candidatos, solo si así se completa una llave exacta (4, 8, 16, 32).
 *                      Si no la completan (ej. 4+3+3 → 6+1 = 7) no entra ninguno y se usa la llave con pases
 *                      directos (BYE) de los 6 clasificados.
 *  - mejores_terceros  + los MEJORES terceros necesarios para completar la llave (potencia de 2 siguiente).
 *                      Si no alcanzan los candidatos, no entra ninguno (misma llave con BYE).
 *  - personalizada     + `extra` mejores terceros (los que pida el organizador, hasta los candidatos que haya).
 *
 * Mejores terceros: criterios del sistema (puntos, diferencia de sets, diferencia de games: los mismos que
 * rankingClasificados). Si los candidatos jugaron distinta cantidad de partidos se comparan POR PARTIDO
 * jugado (comparación justa entre zonas de 4 y de 5). Empate absoluto en el corte → desempate manual
 * registrado (desempates[división] = { orden, usuario, fecha }); sin él, la llave no se arma (409).
 *
 * Sin adicionales, la llave se arma EXACTAMENTE como antes (plantillas / armado genérico): compatibilidad total.
 */
const MODOS = {
  tradicional:      { label: 'Clasifican los primeros de cada zona' },
  terceros_zonas4:  { label: 'Primeros + terceros de las zonas de 4 (si completan la llave)' },
  mejores_terceros: { label: 'Primeros + los mejores terceros necesarios' },
  personalizada:    { label: 'Personalizada' },
};
const MAX_LLAVE = 32;
const RONDA_DE = { 2: 'final', 4: 'semifinal', 8: 'cuartos', 16: 'octavos', 32: '16avos' };
const RONDA_LABEL = { final: 'Final', semifinal: 'Semifinales', cuartos: 'Cuartos de final', octavos: 'Octavos de final', '16avos': '16avos de final' };

const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const parse = (v) => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v);
const esPot2 = (n) => n >= 2 && (n & (n - 1)) === 0;
const pot2Desde = (n) => { let t = 2; while (t < n) t *= 2; return t; };

/** Config guardada → normalizada (null = sin config: comportamiento anterior). */
function normalizar(cfg) {
  const c = parse(cfg);
  if (!c || !MODOS[c.modo]) return null;
  return {
    modo: c.modo,
    extra: c.modo === 'personalizada' ? Math.max(0, Math.min(16, Number(c.extra) || 0)) : 0,
    ...(c.desempates && typeof c.desempates === 'object' && { desempates: c.desempates }),
  };
}

/** Valida lo que manda el formulario. Devuelve la config a guardar (o null para "sin config"). */
function validar(body, anterior = null) {
  if (body == null || body === '') return null;
  const c = parse(body);
  if (!c || typeof c !== 'object') throw httpError(400, 'Configuración de clasificación inválida.');
  if (!MODOS[c.modo]) throw httpError(400, `Modalidad de clasificación inválida (${Object.keys(MODOS).join(', ')}).`);
  const extra = Number(c.extra ?? 0);
  if (c.modo === 'personalizada' && !(Number.isInteger(extra) && extra >= 0 && extra <= 16)) throw httpError(400, 'Adicionales por mejor posición: 0 a 16.');
  const prev = normalizar(anterior);
  return { modo: c.modo, ...(c.modo === 'personalizada' && { extra }), ...(prev?.desempates && { desempates: prev.desempates }) };
}

/** Los modos A, B y C son "clasifican los dos primeros": fuerzan K = 2. */
const fuerzaDos = (cfg) => Boolean(cfg && cfg.modo !== 'personalizada');

/**
 * Plan de clasificación con los TAMAÑOS de las zonas (sin resultados).
 * @param {number} K clasifican_por_zona
 * @param {number[]} tamanios parejas de cada zona
 * @returns {{ modo, zonas, zonas_de_4, zonas_de_3, por_posicion, candidatos, adicionales, total, llave, ronda, ronda_label, byes, aviso, candidatas_idx }}
 */
function plan(K, tamanios, cfg) {
  const c = normalizar(cfg);
  const base = tamanios.reduce((a, n) => a + Math.min(K, n), 0);
  const candidatas = tamanios.map((n, i) => (n > K + 1 ? i : -1)).filter(i => i >= 0);
  let adicionales = 0, aviso = null;
  if (c?.modo === 'terceros_zonas4') {
    if (candidatas.length && esPot2(base + candidatas.length)) adicionales = candidatas.length;
    else if (candidatas.length) aviso = `Los ${candidatas.length} tercero(s) no completan una llave (${base} + ${candidatas.length} = ${base + candidatas.length}): no se suman y se usan pases directos.`;
  } else if (c?.modo === 'mejores_terceros') {
    const faltan = esPot2(base) ? 0 : pot2Desde(base) - base;
    if (faltan && candidatas.length >= faltan) adicionales = faltan;
    else if (faltan) aviso = `Para completar la llave faltan ${faltan} y hay ${candidatas.length} tercero(s) candidatos: no se suman y se usan pases directos.`;
  } else if (c?.modo === 'personalizada' && c.extra) {
    adicionales = Math.min(c.extra, candidatas.length);
    if (adicionales < c.extra) aviso = `Se pidieron ${c.extra} adicionales pero solo hay ${candidatas.length} candidato(s).`;
  }
  const total = Math.min(MAX_LLAVE, base + adicionales);
  const llave = total >= 2 ? pot2Desde(total) : 0;
  const ronda = RONDA_DE[llave] || null;
  const byes = llave ? llave - total : 0;
  return {
    modo: c?.modo || null, K, zonas: tamanios.length,
    zonas_de_4: tamanios.filter(n => n >= 4).length, zonas_de_3: tamanios.filter(n => n <= 3).length,
    por_posicion: base, candidatos: candidatas.length, adicionales, total, llave, ronda,
    ronda_label: ronda ? RONDA_LABEL[ronda] : null, byes,
    estructura: !ronda ? 'Sin llave (menos de 2 clasificados).'
      : byes ? `${RONDA_LABEL[ronda]} con ${byes} pase(s) directo(s) a la ronda siguiente.` : `${RONDA_LABEL[ronda]} completos.`,
    aviso, candidatas_idx: candidatas,
  };
}

/** Comparación de terceros: puntos, dif. sets, dif. games (por partido si jugaron distinta cantidad). */
function comparadorTerceros(filas) {
  const mismoPj = new Set(filas.map(f => f.pj || 0)).size <= 1;
  const v = (f, k) => (mismoPj ? (f[k] || 0) : (f.pj ? (f[k] || 0) / f.pj : 0));
  return (a, b) => (v(b, 'puntos') - v(a, 'puntos')) || (v(b, 'dif_sets') - v(a, 'dif_sets')) || (v(b, 'dif_games') - v(a, 'dif_games'));
}

/**
 * Elige los terceros que clasifican con los resultados reales.
 * @param {{ zona_id, nombre, tabla: {pareja_id, posicion, puntos, dif_sets, dif_games, pj}[] }[]} zonas
 * @param {string} claveDiv clave de la división (desempate manual guardado)
 * @returns {{ plan, ranking: object[], elegidos: {zona_idx, posicion, pareja_id}[], empate: object[]|null }}
 */
function seleccionar(zonas, K, cfg, claveDiv = null) {
  const c = normalizar(cfg);
  const p = plan(K, zonas.map(z => z.tabla.length), c);
  const filas = p.candidatas_idx
    .map(i => ({ ...zonas[i].tabla.find(r => r.posicion === K + 1), zona_idx: i, zona: zonas[i].nombre }))
    .filter(r => r.pareja_id);
  const cmp = comparadorTerceros(filas);
  const manual = c?.desempates?.[claveDiv]?.orden || null;
  const idxManual = (id) => { const i = manual ? manual.indexOf(id) : -1; return i < 0 ? Infinity : i; };
  const ranking = [...filas].sort((a, b) => cmp(a, b) || (idxManual(a.pareja_id) - idxManual(b.pareja_id)) || (a.zona_idx - b.zona_idx));
  const n = p.adicionales;
  let empate = null;
  if (n > 0 && n < ranking.length) {
    // Empate absoluto en el corte (el último que entra vs el primero que queda afuera) sin desempate manual
    const corte = ranking[n - 1];
    const grupo = ranking.filter(r => cmp(r, corte) === 0);
    const resuelto = grupo.every(r => idxManual(r.pareja_id) !== Infinity);
    if (grupo.length > 1 && grupo.some(r => ranking.indexOf(r) >= n) && !resuelto) empate = grupo;
  }
  const elegidos = ranking.slice(0, n).map(r => ({ zona_idx: r.zona_idx, posicion: K + 1, pareja_id: r.pareja_id }));
  return {
    plan: p,
    ranking: ranking.map((r, i) => ({ pareja_id: r.pareja_id, pareja: r.pareja, zona: r.zona, zona_idx: r.zona_idx, pj: r.pj, puntos: r.puntos, dif_sets: r.dif_sets, dif_games: r.dif_games, clasifica: i < n })),
    elegidos, empate,
  };
}

/**
 * Plazas de la llave con adicionales: las de siempre (puesto ≤ K de cada zona) + los terceros.
 * `terceros`: [{ zona_idx }] concretos, o null para usar lugares genéricos "Mejor 3° (n)" (llave de referencia).
 */
function plazasConAdicionales(tamanios, K, p, terceros, nombreZona) {
  const out = [];
  for (let pos = 1; pos <= K; pos++) {
    tamanios.forEach((n, z) => { if (n >= pos) out.push({ zona_idx: z, posicion: pos, key: `${pos}-${z}`, etiqueta: `${pos}° ${nombreZona(z)}` }); });
  }
  const fijos = p.adicionales === p.candidatas_idx.length;   // entran todos: se sabe de qué zonas
  const lista = terceros || (fijos ? p.candidatas_idx.map(z => ({ zona_idx: z })) : null);
  if (lista) lista.forEach(t => out.push({ zona_idx: t.zona_idx, posicion: K + 1, key: `${K + 1}-${t.zona_idx}`, etiqueta: `${K + 1}° ${nombreZona(t.zona_idx)}` }));
  else for (let i = 1; i <= p.adicionales; i++) out.push({ zona_idx: null, posicion: K + 1, key: `M${K + 1}-${i}`, etiqueta: `Mejor ${K + 1}° (${i})` });
  return out.slice(0, MAX_LLAVE);
}

/** Desempate manual de terceros (autorizado y registrado). */
function conDesempate(cfg, claveDiv, orden, usuario) {
  const c = normalizar(cfg) || { modo: 'tradicional' };
  return { ...c, desempates: { ...(c.desempates || {}), [claveDiv]: { orden: orden.map(Number), usuario: usuario || null, fecha: new Date().toISOString() } } };
}

module.exports = { MODOS, normalizar, validar, fuerzaDos, plan, seleccionar, plazasConAdicionales, conDesempate, comparadorTerceros, esPot2 };
