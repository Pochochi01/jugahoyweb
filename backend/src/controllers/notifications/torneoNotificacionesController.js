'use strict';
/**
 * controllers/notifications/torneoNotificacionesController.js
 * Administración > Notificaciones (por club): historial, filtros, métricas y reenvío.
 */
const svc = require('../../services/notifications/NotificationService');
const { NotificationLog, Torneo } = require('../../models');
const propiedad = require('../../services/torneos/torneoPropiedad');

const send = (res, err) => res.status(err.status || 500).json({ message: err.status ? err.message : 'Error interno' });

async function listar(req, res) {
  try { res.json(await svc.listar(req.clubId, req.query)); } catch (e) { send(res, e); }
}
async function metricas(req, res) {
  try { res.json(await svc.metricas(req.clubId, req.query)); } catch (e) { send(res, e); }
}
async function reenviar(req, res) {
  try {
    // Una notificación de un torneo la reenvía solo quien administra ese torneo (creador / Admin General)
    const o = await NotificationLog.findOne({ where: { id: Number(req.params.id), id_tenant: req.clubId }, attributes: ['torneo_id'] });
    if (o?.torneo_id) {
      const torneo = await Torneo.findOne({ where: { id: o.torneo_id, id_tenant: req.clubId } });
      if (torneo && !propiedad.puedeModificar(req, torneo)) return res.status(403).json({ message: 'Solo quien administra el torneo puede reenviar sus notificaciones.', codigo: 'NO_ES_CREADOR' });
    }
    res.status(201).json(await svc.reenviar(req.clubId, Number(req.params.id)));
  } catch (e) { send(res, e); }
}

module.exports = { listar, metricas, reenviar };
