const router = require('express').Router();
const ctrl = require('../controllers/agendaController');
const { authenticate } = require('../middlewares/auth');
const { requireCanchas } = require('../middlewares/canchas');
const { requireComplexAccess, requirePermission, requireAnyPermission, requireRole } = require('../middlewares/roles');
const cobro = require('../controllers/cobroTurnoController');

router.use(authenticate);
// Módulo deportivo: no disponible en complejos sin canchas (modo Almacén)
router.use('/:complexId', requireCanchas);

// Slots y reservas del módulo nuevo
router.get('/:complexId/cancha/:fieldId',     requireComplexAccess, requirePermission('agenda'), ctrl.getSlotsForField);
router.get('/:complexId/pendientes',          requireComplexAccess, requirePermission('agenda'), ctrl.getPendingBookings);
router.get('/:complexId/conteo',              requireComplexAccess, requirePermission('agenda'), ctrl.getConteoDia);
router.get('/:complexId/opciones-pago',     requireComplexAccess, requirePermission('agenda'), ctrl.opcionesPagoTurno);
router.post('/:complexId/reservar',           requireComplexAccess, requirePermission('agenda'), ctrl.reserveSlot);
// Cancelar exige, además del acceso a la agenda, el permiso específico 'cancelar_turnos'.
router.put('/:complexId/cancelar/:bookingId', requireComplexAccess, requirePermission('agenda'), requirePermission('cancelar_turnos'), ctrl.cancelBooking);
router.put('/:complexId/confirmar/:bookingId', requireComplexAccess, requirePermission('agenda'), ctrl.confirmBooking);
router.put('/:complexId/rechazar/:bookingId', requireComplexAccess, requirePermission('agenda'), ctrl.rejectBooking);
router.patch('/:complexId/no-asistido/:bookingId', requireComplexAccess, requirePermission('agenda'), ctrl.markNoShow);
// Cancelado (no_asistido) → Asistido (confirmado): mismo permiso que marcar la ausencia.
router.patch('/:complexId/asistio/:bookingId', requireComplexAccess, requirePermission('agenda'), ctrl.correctNoShow);

// Turnos fijos (recurrentes): admins y colaboradores con permiso de agenda.
router.get   ('/:complexId/fijos',      requireComplexAccess, requirePermission('agenda'), ctrl.listTurnosFijos);
router.post  ('/:complexId/fijos',      requireComplexAccess, requirePermission('agenda'), ctrl.crearTurnoFijo);
router.delete('/:complexId/fijos/:id',  requireComplexAccess, requirePermission('agenda'), ctrl.bajaTurnoFijo);

// Cobro de turnos y consumos (admins y colaboradores con permiso de agenda).
router.get   ('/:complexId/turno-productos',                 requireComplexAccess, requirePermission('agenda'), ctrl.listProductosDisponibles);
router.get   ('/:complexId/turno/:bookingId',                requireComplexAccess, requirePermission('agenda'), ctrl.getTurnoDetalle);
router.post  ('/:complexId/turno/:bookingId/consumos',       requireComplexAccess, requirePermission('agenda'), ctrl.agregarConsumos);
router.delete('/:complexId/turno/:bookingId/consumos/:consumoId', requireComplexAccess, requirePermission('agenda'), ctrl.quitarConsumo);
router.post  ('/:complexId/turno/:bookingId/cobrar',         requireComplexAccess, requirePermission('agenda'), ctrl.cobrarTurno);
router.patch ('/:complexId/turno/:bookingId/consumos/:consumoId', requireComplexAccess, requirePermission('agenda'), ctrl.asignarConsumo);
// Cobro por partes / por jugador (libro de pagos del turno). Anular un pago exige permiso de caja.
router.get   ('/:complexId/turno/:bookingId/cobro',          requireComplexAccess, requirePermission('agenda'), cobro.estado);
router.post  ('/:complexId/turno/:bookingId/jugadores',      requireComplexAccess, requirePermission('agenda'), cobro.agregarJugadores);
router.delete('/:complexId/turno/:bookingId/jugadores/:jugadorId', requireComplexAccess, requirePermission('agenda'), cobro.quitarJugador);
router.post  ('/:complexId/turno/:bookingId/pagos',          requireComplexAccess, requirePermission('agenda'), cobro.registrarPago);
router.post  ('/:complexId/turno/:bookingId/pagos/:pagoId/anular', requireComplexAccess, requireAnyPermission('caja'), cobro.anularPago);
router.post  ('/:complexId/turno/:bookingId/qr',             requireComplexAccess, requirePermission('agenda'), cobro.generarQR);

// Lista de incumplidos + habilitación manual (SOLO administradores).
router.get('/:complexId/incumplidos', requireComplexAccess, requireRole('general_admin', 'complex_admin'), ctrl.getIncumplidos);
router.patch('/:complexId/incumplidos/:id/habilitar', requireComplexAccess, requireRole('general_admin', 'complex_admin'), ctrl.habilitarIncumplido);

// Legacy
router.get('/:complexId',        requireComplexAccess, requirePermission('agenda'), ctrl.getByComplex);
router.post('/:complexId',       requireComplexAccess, requirePermission('agenda'), ctrl.create);
router.put('/:complexId/:id',    requireComplexAccess, requirePermission('agenda'), ctrl.update);
router.delete('/:complexId/:id', requireComplexAccess, requirePermission('agenda'), ctrl.remove);

module.exports = router;
