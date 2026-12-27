'use strict';
/**
 * services/torneos/dniProvisional.js — Identificadores provisionales para jugadores sin DNI informado.
 *
 * Cuando una inscripción (panel, página pública o plantel) llega sin DNI y el autocompletado no encuentra al
 * jugador en el registro del club, el backend le asigna un identificador numérico interno. NO es un documento
 * real: sólo permite registrar al jugador (padel_jugadores / torneo_jugadores exigen DNI) y seguirlo en el ranking.
 *
 * Rango reservado: 9 dígitos que empiezan con 9 (900000000–999999999). Cumple el formato existente
 * (/^\d{7,9}$/, VARCHAR(15)) y no se cruza con DNI argentinos, que tienen hasta 8 dígitos.
 *
 * Unicidad:
 *  - Antes de asignarlo se comprueba que no exista en NINGÚN jugador del sistema (padel_jugadores y
 *    torneo_jugadores de todos los clubes).
 *  - La carrera entre dos inscripciones simultáneas la resuelve el índice único uq_padel_jugador_dni
 *    (id_tenant, dni): el alta se hace con un INSERT dentro de un savepoint; si otra transacción ganó el número,
 *    se revierte sólo el savepoint y se prueba otro. Máximo INTENTOS números; nunca hay bucle infinito.
 *  - Una vez asignado queda persistido en el registro del jugador: no se vuelve a generar para ese registro.
 */
const crypto = require('crypto');
const { sequelize, PadelJugador, TorneoJugador } = require('../../models');

const MIN = 900000000;
const MAX = 999999999;
const INTENTOS = 25;
const RE_PROVISIONAL = /^9\d{8}$/;

const httpError = (status, message) => Object.assign(new Error(message), { status });

/** ¿Es un identificador provisional (no un DNI real)? */
const esProvisional = (dni) => RE_PROVISIONAL.test(String(dni ?? ''));

/** ¿El número ya figura en algún jugador del sistema (cualquier club)? */
async function enUso(dni, transaction) {
  const [a, b] = await Promise.all([
    PadelJugador.count({ where: { dni }, transaction }),
    TorneoJugador.count({ where: { dni }, transaction }),
  ]);
  return a + b > 0;
}

/**
 * Da de alta en el registro del club (padel_jugadores) un jugador sin DNI, con un identificador provisional
 * único. Debe llamarse dentro de la transacción de la inscripción: si la inscripción falla, el alta se revierte.
 * @param {number} clubId
 * @param {{nombre, whatsapp?, email?, genero?, categoria?}} datos
 * @param {Transaction} transaction
 * @param {Set<string>} [reservados] números ya tomados en esta misma operación (p. ej. el compañero)
 * @returns {Promise<PadelJugador>}
 */
async function registrarJugadorProvisional(clubId, datos, transaction, reservados = new Set()) {
  for (let i = 0; i < INTENTOS; i++) {
    const dni = String(crypto.randomInt(MIN, MAX + 1));
    if (reservados.has(dni) || await enUso(dni, transaction)) continue;
    try {
      // Savepoint: un choque con el índice único revierte sólo este INSERT, no la inscripción
      const reg = await sequelize.transaction({ transaction }, (sp) => PadelJugador.create({
        id_tenant: clubId, dni, nombre: datos.nombre, whatsapp: datos.whatsapp || null, email: datos.email || null,
        genero: datos.genero || null, categoria_actual: datos.categoria || null,
      }, { transaction: sp }));
      reservados.add(dni);
      return reg;
    } catch (err) {
      if (err.name !== 'SequelizeUniqueConstraintError') throw err;   // otra inscripción tomó el número: probar otro
    }
  }
  throw httpError(503, 'No se pudo generar un identificador provisional para el jugador. Intentá nuevamente.');
}

/**
 * Reemplaza el identificador provisional de un jugador por su DNI real (edición desde el plantel).
 * Es la misma persona: se conserva su registro del club (y con él sus puntos de ranking) cambiándole el DNI.
 * Si el DNI real ya pertenece a otro jugador del club, se usa ese registro (el jugador ya existía).
 * @returns {Promise<PadelJugador>} registro del club con el DNI real
 */
async function reemplazarPorReal(clubId, registroId, dniReal, transaction) {
  const existente = await PadelJugador.findOne({ where: { id_tenant: clubId, dni: dniReal }, transaction });
  if (existente) return existente;
  const reg = registroId ? await PadelJugador.findOne({ where: { id: registroId, id_tenant: clubId }, transaction, lock: transaction.LOCK.UPDATE }) : null;
  if (!reg || !esProvisional(reg.dni)) return null;   // el llamador usa el alta normal
  await reg.update({ dni: dniReal }, { transaction });
  return reg;
}

module.exports = { esProvisional, registrarJugadorProvisional, reemplazarPorReal, enUso, RANGO: { MIN, MAX }, INTENTOS };
