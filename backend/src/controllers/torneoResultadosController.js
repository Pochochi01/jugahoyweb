'use strict';
const permisos = require('../services/torneos/torneoPermisos');
/**
 * controllers/torneoResultadosController.js
 * Carga / corrección / borrado de resultados. La lógica (tabla de posiciones,
 * avance en la llave, armado automático de cruces, avisos) vive en torneoService.
 */
const { Op } = require('sequelize');
const { TorneoPartido } = require('../models');
const svc = require('../services/torneos/torneoService');

const send = (res, err) => res.status(err.status || 500).json({ message: err.message });

async function list(req, res) {
  try {
    const where = { torneo_id: req.torneo.id, es_bye: false };
    if (req.query.ronda) where.ronda = req.query.ronda;
    if (req.query.pendientes === '1') where.estado = { [Op.notIn]: ['jugado', 'walkover'] };
    const partidos = await TorneoPartido.findAll({
      where, include: svc.incluirPartido(false), order: [['fecha', 'ASC'], ['hora', 'ASC']],
    });
    res.json(partidos);
  } catch (err) { send(res, err); }
}

/** PUT /partidos/:partidoId/resultado  body: { sets: [[6,3],[6,4]] } | { walkover_ganador: 1|2 } */
async function upsert(req, res) {
  try {
    if (!['zonas', 'llaves'].includes(req.torneo.estado) && req.torneo.estado !== 'finalizado') {
      return res.status(409).json({ message: 'El torneo no está en juego.' });
    }
    const quien = req.user
      ? { id: req.user.id, nombre: `${req.user.nombre} ${req.user.apellido || ''}`.trim() }
      : req.organizador ? { id: null, nombre: `${req.organizador.nombre || req.organizador.usuario} (organizador)` } : {};
    const { avanzar_siguiente: avanzar, ...datos } = req.body || {};
    // avanzar_siguiente (Grilla): al finalizar un partido EN CURSO, su cancha arranca el PRÓXIMO (requiere permiso de juego)
    const avanzarSiguiente = avanzar === true && permisos.puede(req, 'tournament.play.manage');
    res.json(await svc.registrarResultado(req.torneo, req.params.partidoId, datos, { usuario: quien, avanzarSiguiente }));
    // Notificaciones push de resultado / clasificación / final: en segundo plano, sin demorar la respuesta
    require('../jobs/tournamentNotifications').dispararResultados();
  } catch (err) { send(res, err); }
}

/** Borra un resultado de zona (solo antes de armar la llave). */
async function remove(req, res) {
  try { res.json(await svc.quitarResultado(req.torneo, req.params.partidoId)); } catch (err) { send(res, err); }
}

module.exports = { list, upsert, remove };
