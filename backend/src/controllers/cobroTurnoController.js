'use strict';
/**
 * Cobro de turnos por partes / por jugador (agenda). La lógica y validación están en services/cobros/cobroTurno.
 * El complejo viene validado por requireComplexAccess; el servicio verifica que el turno sea de ese complejo.
 */
const svc = require('../services/cobros/cobroTurno');

const usuario = (req) => ({ id: req.user?.id, nombre: [req.user?.nombre, req.user?.apellido].filter(Boolean).join(' ') || req.user?.email });
const run = (fn) => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (e) {
    if (!e.status) console.error('[cobro-turno]', e);
    res.status(e.status || 500).json({ message: e.status ? e.message : 'No se pudo completar la operación de cobro.' });
  }
};

module.exports = {
  estado:          run(req => svc.estado(req.params.complexId, req.params.bookingId)),
  agregarJugadores: run(req => svc.agregarJugadores(req.params.complexId, req.params.bookingId, req.body?.jugadores ?? req.body?.nombres ?? req.body?.nombre)),
  quitarJugador:   run(req => svc.quitarJugador(req.params.complexId, req.params.bookingId, req.params.jugadorId)),
  registrarPago:   run(req => svc.registrarPago(req.params.complexId, req.params.bookingId, req.body, usuario(req))),
  anularPago:      run(req => svc.anularPago(req.params.complexId, req.params.bookingId, req.params.pagoId, req.body || {}, usuario(req))),
  generarQR:       run(req => svc.generarQR(req.params.complexId, req.params.bookingId, req.body || {}, usuario(req))),
};
