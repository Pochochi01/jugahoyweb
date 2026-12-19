'use strict';
/**
 * services/torneos/visibilidad.js — Divisiones (categoría × género) con menos de 3 inscripciones.
 *
 * Solo VISUAL y calculado (no se guarda nada): con las inscripciones cerradas, una división con
 * menos de MINIMO parejas válidas y sin actividad deportiva se oculta de las vistas públicas y
 * operativas. Nada se borra; el panel puede verlas con "Mostrar categorías con menos de 3 inscripciones".
 *
 *  - Inscripción válida = pareja activa (estado_pago pendiente | pagado), la misma regla que el cupo.
 *    Se cuentan PAREJAS, no jugadores. Canceladas / reembolsadas no cuentan.
 *  - Inscripciones cerradas (por torneo): el torneo pasó la etapa de inscripción (zonas / llaves /
 *    finalizado; pasa solo al armar zonas) y ninguna división fue reabierta (inscripciones_cerradas = false
 *    con fixture armado). Reabrir muestra todo otra vez; al volver a cerrar (armar zonas) se recalcula.
 *  - Actividad (partido con resultado o en curso): la división NUNCA se oculta (integridad del torneo).
 *  - Se evalúa por torneo y por división (categoria_id + genero): no usa el nombre visible.
 */
const { Op } = require('sequelize');
const m = require('../../models');
const dv = require('./divisiones');

const MINIMO = 3;
const ACTIVAS = ['pendiente', 'pagado'];
const TORNEO_CERRADO = ['zonas', 'llaves', 'finalizado'];

/** ¿Inscripciones cerradas en el torneo? cats = sus divisiones. */
const cerrada = (torneo, cats) => TORNEO_CERRADO.includes(torneo.estado) && !cats.some(c => c.estado !== 'pendiente' && !c.inscripciones_cerradas);

/**
 * @param torneos  torneo o lista de torneos
 * @param cats     filas de torneo_categorias de esos torneos
 * @returns Map("torneoId|5:femenino" → { inscriptas, cerrada, actividad, oculta })
 */
async function calcular(torneos, cats) {
  const lista = Array.isArray(torneos) ? torneos : [torneos];
  const out = new Map();
  if (!lista.length || !cats.length) return out;
  const ids = lista.map(t => t.id);
  const porId = new Map(lista.map(t => [t.id, t]));
  // Torneos de una sola categoría (anteriores a las divisiones): la pareja puede no tener categoría / género
  const claveFila = (r) => { const t = porId.get(r.torneo_id); return `${r.torneo_id}|${dv.clave(r.categoria_id || t.categoria, r.genero || t.genero)}`; };
  const [parejas, actividad] = await Promise.all([
    m.TorneoPareja.findAll({ where: { torneo_id: ids, estado_pago: ACTIVAS }, attributes: ['torneo_id', 'categoria_id', 'genero', [m.sequelize.fn('COUNT', '*'), 'n']], group: ['torneo_id', 'categoria_id', 'genero'], raw: true }),
    m.TorneoPartido.findAll({
      where: { torneo_id: ids, es_bye: false, [Op.or]: [{ estado: ['jugado', 'walkover'] }, { iniciado_at: { [Op.ne]: null } }] },
      attributes: ['torneo_id', 'categoria_id', 'genero'], group: ['torneo_id', 'categoria_id', 'genero'], raw: true,
    }),
  ]);
  const n = new Map();
  for (const r of parejas) n.set(claveFila(r), (n.get(claveFila(r)) || 0) + Number(r.n));
  const activas = new Set(actividad.map(claveFila));
  const cierre = new Map(lista.map(t => [t.id, cerrada(t, cats.filter(c => c.torneo_id === t.id))]));
  for (const c of cats) {
    const t = porId.get(c.torneo_id);
    if (!t) continue;
    const k = `${c.torneo_id}|${dv.claveDe(c)}`;
    const inscriptas = n.get(k) || 0;
    const ce = cierre.get(t.id);
    const act = activas.has(k);
    out.set(k, { inscriptas, cerrada: ce, actividad: act, oculta: ce && inscriptas < MINIMO && !act });
  }
  return out;
}

/** Campos de visibilidad de una división (para las respuestas de la API). */
const campos = (mapa, c) => {
  const v = mapa.get(`${c.torneo_id}|${dv.claveDe(c)}`) || { inscriptas: 0, cerrada: false, actividad: false, oculta: false };
  return { inscriptas: v.inscriptas, oculta: v.oculta };
};

module.exports = { MINIMO, calcular, campos, cerrada };
