const { Op } = require('sequelize');
const {
  Agenda, Field, User, Operation, TimeSlot, Booking, Notification, Complex,
  RecurringBooking, BookingConsumo, CantinaProducto, CantinaVenta,
  CantinaDetalleVenta, CantinaMovimiento, sequelize,
  HorarioProfesor, Profesor, Alumno, TorneoPartido, Torneo, TorneoPareja, TorneoJugador,
  Escuela, EscuelaCategoria, EscuelaHorario, BookingJugador, BookingPago,
} = require('../models');
const cobroTurno = require('../services/cobros/cobroTurno');

/**
 * Entrenamientos de escuela: cada horario de escuela es un turno fijo
 * (recurring_bookings) → sus reservas llevan recurring_id. Devuelve
 * { [recurring_id]: { escuela, deporte, categoria, entrenadores } } para mostrar
 * en la agenda a qué escuela pertenece el turno.
 */
async function escuelasPorTurnoFijo(recurringIds) {
  const ids = [...new Set(recurringIds.filter(Boolean))];
  if (!ids.length) return {};
  const horarios = await EscuelaHorario.findAll({
    where: { recurring_booking_id: ids },
    include: [{ model: EscuelaCategoria, as: 'categoria', attributes: ['id', 'nombre', 'escuela_id'],
      include: [
        { model: Escuela, as: 'escuela', attributes: ['id', 'nombre', 'deporte'] },
        { model: Profesor, as: 'profesores', attributes: ['nombre', 'apellido'], through: { attributes: [] } },
      ] }],
  });
  const out = {};
  for (const h of horarios) {
    const c = h.categoria;
    out[h.recurring_booking_id] = {
      escuela_id: c?.escuela?.id ?? null,
      escuela: c?.escuela?.nombre || 'Escuela',
      deporte: c?.escuela?.deporte || null,
      categoria: c?.nombre || null,
      entrenadores: (c?.profesores || []).map(p => `${p.nombre} ${p.apellido}`),
    };
  }
  return out;
}

// ── Turnos ocupados por una clase de profesor o un partido de torneo ──
// No son reservas (sin booking): se devuelven como `bloqueo` para mostrar quién
// ocupa la cancha. El admin no los cobra ni cancela desde la agenda: se gestionan
// en los módulos Profesores / Torneos.
const INCLUDE_BLOQUEOS = [
  {
    model: HorarioProfesor, as: 'clase', required: false,
    include: [
      { model: Profesor, as: 'profesor', attributes: ['id', 'nombre', 'apellido', 'dni', 'whatsapp'] },
      { model: Alumno, as: 'alumnos', attributes: ['nombre', 'celular'] },
    ],
  },
  {
    model: TorneoPartido, as: 'partidoTorneo', required: false,
    include: [
      { model: Torneo, as: 'torneo', attributes: ['id', 'nombre', 'duracion_partido', 'deporte'],
        include: [{ model: Profesor, as: 'profesores', attributes: ['nombre', 'apellido'], through: { attributes: ['rol'] } }] },
      ...['pareja1', 'pareja2'].map(as => ({
        model: TorneoPareja, as, attributes: ['id'],
        include: [{ model: TorneoJugador, as: 'jugadores', attributes: ['id', 'nombre'] }],
      })),
    ],
  },
];

const nombrePareja = (p) => (p?.jugadores || []).slice().sort((a, b) => a.id - b.id).map(j => j.nombre).join(' / ') || 'A definir';

/** Datos de la clase / partido que ocupa un time_slot (o null si es una reserva). */
function bloqueoDe(slot) {
  const c = slot?.clase;
  if (c) {
    return {
      tipo: 'clase',
      id: c.id,
      titulo: `Clase · Prof. ${c.profesor?.nombre} ${c.profesor?.apellido}`,
      profesor: c.profesor ? { id: c.profesor.id, nombre: `${c.profesor.nombre} ${c.profesor.apellido}`, dni: c.profesor.dni, whatsapp: c.profesor.whatsapp } : null,
      detalle: (c.alumnos || []).map(a => a.nombre).join(', '),
      alumnos: c.alumnos,
      hora_inicio: c.hora_inicio,
      hora_fin: c.hora_fin,
    };
  }
  const p = slot?.partidoTorneo;
  if (p) {
    return {
      tipo: 'torneo',
      id: p.id,
      torneo_id: p.torneo?.id,
      titulo: `Torneo · ${p.torneo?.nombre}`,
      detalle: `${nombrePareja(p.pareja1)} vs ${nombrePareja(p.pareja2)}`,
      deporte: p.torneo?.deporte || null,
      staff: (p.torneo?.profesores || []).map(x => `${x.nombre} ${x.apellido}${x.TorneoProfesor?.rol ? ` (${x.TorneoProfesor.rol})` : ''}`),
      ronda: p.ronda,
      hora_inicio: p.hora,
      hora_fin: addMinutes(p.hora, p.torneo?.duracion_partido || 90),
    };
  }
  return null;
}
const recurring = require('../services/recurringService');
const reservaPago = require('../services/reservaPago.service');
const caja = require('../services/cajaService');
const waitlist = require('../services/waitlistService');
const notifService = require('./../services/notification.service');
const wa = require('../services/whatsappService');
const integrations = require('../services/integrations.service');
const waModulos = require('../services/whatsappModulos.service');
const { todayAR } = require('../utils/time');
const { yaComenzo, MSG_YA_COMENZO } = require('../utils/cancelPolicy');
const { registrarInasistencia, reevaluarTrasCorreccion, listarIncumplidos, habilitarManual } = require('../utils/inasistencias');

// Reserva originada por WhatsApp (para avisar la cancelación al número del cliente)
function esReservaWhatsApp(booking) {
  return Boolean(booking?.telefono_cliente) && /whatsapp/i.test(booking?.notas || '');
}

// ── utilidades ────────────────────────────────────────────────────────────────

// Genera slots de 60 min (hora en punto) entre apertura y cierre de la cancha
// Envuelve correctamente la medianoche: 23:00 + 60min = 00:00
function addMinutes(hora, min) {
  const [h, m] = hora.split(':').map(Number);
  const total = h * 60 + m + min;
  return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

// Slots antes de hora_apertura son de madrugada (día siguiente del calendario)
function isPast(fecha, hora, horaApertura = '08:00') {
  const startH = parseInt(horaApertura.split(':')[0]);
  const [h]    = hora.split(':').map(Number);
  const dt     = new Date(`${fecha}T${hora}:00-03:00`);   // hora de Argentina (GMT-3, sin horario de verano)
  if (h < startH) dt.setDate(dt.getDate() + 1);
  return dt < new Date();
}

function horaToLogicalMin(hora, startH = 8) {
  const [h, m] = hora.split(':').map(Number);
  const min    = h * 60 + m;
  return h < startH ? min + 1440 : min;
}

// ── módulo de agenda por slots ────────────────────────────────────────────────

async function getSlotsForField(req, res) {
  try {
    const { complexId, fieldId } = req.params;
    const date = req.query.date || todayAR();

    // Admin puede ver slots de canchas inactivas (para consulta histórica)
    const field = await Field.findOne({ where: { id: fieldId, complex_id: complexId } });
    if (!field) return res.status(404).json({ message: 'Cancha no encontrada' });

    // Extiende los turnos fijos (crea ocurrencias futuras faltantes) — best-effort.
    await recurring.materializarComplejo(complexId).catch(err => console.error('[turnos-fijos]', err.message));

    const apertura = field.hora_apertura || '08:00';
    const cierre   = field.hora_cierre   || '02:00';
    // Traer todos los time_slots del día con su booking asociado
    const existingSlots = await TimeSlot.findAll({
      where: { field_id: fieldId, fecha: date, estado: 'ocupado' },
      include: [{
        model: Booking,
        as: 'booking',
        where: { estado: { [Op.ne]: 'cancelado' } },
        required: false,
      }, ...INCLUDE_BLOQUEOS],
    });

    const escuelaDe = await escuelasPorTurnoFijo(existingSlots.map(s => s.booking?.recurring_id));

    // Grilla según el intervalo del complejo (Configuración de Chatbot: 60 ó 30 minutos, única fuente) y
    // ocupación por RANGO real (services/disponibilidad): una reserva 09:30–11:00 ocupa 3 filas de 30' (o se
    // ve desde la fila de las 09:00 en la grilla de 60'), sin dividirla ni cambiar su duración.
    const disp = require('../services/disponibilidad');
    const paso = await disp.intervaloComplejo(complexId);
    const ap = disp.horaApertura(field);
    const ocupacion = disp.intervalosDeFilas(existingSlots, ap);
    const filaEn = (t) => ocupacion.find(([a, b]) => a < t + paso && t < b);

    const slots = disp.filasGrilla(field, paso).map((t) => {
      const hora = disp.toHHMM(t);
      const oc = filaEn(t);
      const existing = oc?.[2] ?? null;
      const past     = isPast(date, hora, apertura);
      const booking  = existing?.booking ?? null;
      const bloqueo  = booking ? null : bloqueoDe(existing);
      // Primera fila del bloque: la que contiene su inicio (la anterior no pertenece a la misma ocupación)
      const previo = filaEn(t - paso)?.[2];
      const empiezaAca = Boolean(oc) && previo !== existing;
      const esPrimeroBloque = Boolean(bloqueo) && !(previo && bloqueoDe(previo)?.tipo === bloqueo.tipo && bloqueoDe(previo)?.id === bloqueo.id);

      return {
        hora,
        hora_fin:         disp.toHHMM(t + paso),
        estado:           existing ? 'ocupado' : (past ? 'pasado' : 'libre'),
        time_slot_id:     existing?.id ?? null,
        booking_id:       booking?.id ?? null,
        booking,
        // primera fila de una reserva: es donde se muestra el detalle y el botón de cancelar
        isFirstOfBooking: booking ? empiezaAca : false,
        // hora de fin real de la reserva (puede abarcar varias filas)
        hora_fin_reserva: booking?.hora_fin ?? bloqueo?.hora_fin ?? null,
        // Clase de profesor / partido de torneo que ocupa el turno (sin booking)
        bloqueo,
        // Entrenamiento de una escuela (turno fijo de la escuela)
        escuela:          booking?.recurring_id ? escuelaDe[booking.recurring_id] || null : null,
        isFirstOfBloque:  esPrimeroBloque,
        past,
        field_id: parseInt(fieldId),
        fecha:    date,
      };
    });

    res.json({ field, slots, intervalo: paso });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function reserveSlot(req, res) {
  const t = await sequelize.transaction();
  try {
    const { complexId } = req.params;
    const {
      field_id, fecha, hora, duracion = 60,
      nombre_cliente, telefono_cliente, email_cliente,
      metodo_pago, monto, notas,
      tipo_pago,   // 'complejo' | 'seña' | 'total' (seña/total → link de MercadoPago para el cliente)
    } = req.body;
    if (tipo_pago != null && !reservaPago.TIPOS.includes(tipo_pago)) {
      await t.rollback();
      return res.status(400).json({ message: 'tipo_pago inválido (complejo, seña o total).' });
    }

    if (!nombre_cliente || !field_id || !fecha || !hora) {
      await t.rollback();
      return res.status(400).json({ message: 'Faltan datos requeridos (field_id, fecha, hora, nombre_cliente)' });
    }

    const disp = require('../services/disponibilidad');
    const horasAReservar  = disp.celdas(hora, Number(duracion));
    const horaFin = addMinutes(hora, duracion);

    // Disponibilidad por RANGO completo (services/disponibilidad): ningún turno superpuesto, aunque empiece
    // a otra hora (p. ej. 09:30–11:00 contra una reserva de las 10:00). Cancha bloqueada → sin carreras.
    const fieldLock = await Field.findOne({ where: { id: field_id, complex_id: complexId }, transaction: t, lock: t.LOCK.UPDATE });
    if (!fieldLock) { await t.rollback(); return res.status(404).json({ message: 'Cancha no encontrada' }); }
    const conflicto = await disp.conflictoReserva(fieldLock, fecha, hora, Number(duracion), { transaction: t });

    if (conflicto) {
      await t.rollback();
      const horasOcupadas = conflicto.horas.join(', ');
      return res.status(409).json({
        message: `Los horarios ${horasOcupadas} ya están ocupados. Elegí otra duración o franja.`,
      });
    }

    // Trazabilidad: si el teléfono coincide con una cuenta de jugador (últimos 10
    // dígitos, formato-agnóstico), vincular la reserva a ese usuario.
    const telDig = String(telefono_cliente || '').replace(/\D/g, '');
    const sig = telDig.length >= 8 ? telDig.slice(-10) : null;
    const cuenta = sig
      ? await User.findOne({ where: { telefono: { [Op.like]: `%${sig}%` } }, attributes: ['id'], transaction: t })
      : null;

    // Crear el booking
    const booking = await Booking.create({
      field_id,
      fecha,
      hora_inicio:    hora,
      hora_fin:       horaFin,
      duracion,
      nombre_cliente,
      telefono_cliente,
      email_cliente,
      metodo_pago:    metodo_pago || 'efectivo',
      monto,
      notas,
      estado:     'confirmado',
      // 'complejo' = paga en el lugar (pendiente de cobro offline hasta cobrarlo en la agenda)
      tipo_pago:  tipo_pago || null,
      user_id:    cuenta?.id || null,
      created_by: req.user.id,
    }, { transaction: t });

    // Crear / actualizar todos los time_slots cubiertos por esta reserva
    for (const h of horasAReservar) {
      await TimeSlot.upsert(
        { field_id, fecha, hora: h, estado: 'ocupado', booking_id: booking.id },
        { transaction: t }
      );
    }

    await Operation.create({
      complex_id:  complexId,
      tipo:        'reserva',
      descripcion: `Reserva: ${nombre_cliente} — ${fecha} ${hora}-${horaFin} (${duracion} min)`,
      usuario_id:  req.user.id,
      monto:       monto || 0,
    }, { transaction: t });

    await t.commit();

    // Seña / total con MercadoPago: se genera el link para que el admin se lo
    // mande al cliente (el turno ya quedó tomado; si MP falla, se informa sin
    // perder la reserva).
    let pago = null, pago_error = null;
    if (tipo_pago === 'seña' || tipo_pago === 'total') {
      try { pago = await reservaPago.iniciarPagoReserva(booking.id, tipo_pago); }
      catch (e) { pago_error = e.message; }
      await booking.reload();
    }
    res.status(201).json({ booking, horasReservadas: horasAReservar, pago, pago_error });
  } catch (err) {
    if (!t.finished) await t.rollback();
    res.status(500).json({ message: err.message });
  }
}

// ── GET /agenda/:complexId/opciones-pago?field_id&duracion[&monto] ──
// Modalidades de pago disponibles para ese turno (las de MercadoPago solo si el
// complejo está conectado). monto opcional: el admin puede ajustar el precio.
async function opcionesPagoTurno(req, res) {
  try {
    const field = await Field.findOne({ where: { id: req.query.field_id, complex_id: req.params.complexId } });
    if (!field) return res.status(404).json({ message: 'Cancha no encontrada' });
    const duracion = Number(req.query.duracion) || 60;
    const total = req.query.monto != null && req.query.monto !== '' ? Number(req.query.monto) : reservaPago.montoTurno(field, duracion);
    res.json(await reservaPago.opcionesPago(Number(req.params.complexId), field, total));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function cancelBooking(req, res) {
  const t = await sequelize.transaction();
  try {
    const { complexId, bookingId } = req.params;
    const { motivo } = req.body || {};

    const booking = await Booking.findByPk(bookingId, {
      include: [
        { model: TimeSlot, as: 'timeSlots' },
        { model: Field, as: 'field', attributes: ['nombre', 'deporte'] },
      ],
      transaction: t,
    });
    if (!booking) {
      await t.rollback();
      return res.status(404).json({ message: 'Reserva no encontrada' });
    }
    // Horas liberadas (para avisar a la lista de espera tras el commit).
    const horasLiberadas = booking.timeSlots.map(s => s.hora);
    const deporteCancha = booking.field?.deporte;

    // Cancelar solo ANTES de que empiece el turno (después: Asistido / No asistió).
    if (yaComenzo(booking)) {
      await t.rollback();
      return res.status(400).json({ message: MSG_YA_COMENZO });
    }
    if (booking.cobrado) {
      await t.rollback();
      return res.status(409).json({ message: 'El turno ya fue cobrado: anulá el cobro antes de cancelarlo.' });
    }

    // Liberar todos los slots de esta reserva
    await Promise.all(booking.timeSlots.map(s =>
      s.update({ estado: 'libre', booking_id: null }, { transaction: t })
    ));
    await booking.update({ estado: 'cancelado' }, { transaction: t });

    await Operation.create({
      complex_id:  complexId,
      tipo:        'cancelacion',
      descripcion: `Cancelación admin: ${booking.nombre_cliente} — ${booking.fecha} ${booking.hora_inicio}-${booking.hora_fin}`,
      usuario_id:  req.user.id,
    }, { transaction: t });

    // Notificar al player si la reserva fue hecha desde la web
    if (booking.user_id) {
      await Notification.create({
        user_id:    booking.user_id,
        tipo:       'reserva_rechazada',
        titulo:     'Turno cancelado ❌',
        mensaje:    `Tu turno del ${booking.fecha} de ${booking.hora_inicio} a ${booking.hora_fin} fue cancelado por el complejo. Podés elegir otro horario.`,
        booking_id: booking.id,
      }, { transaction: t });
    }

    await t.commit();

    // Lista de espera: avisar a los inscriptos por cada hora liberada (best-effort).
    for (const hora of horasLiberadas) {
      waitlist.notificarLiberado(complexId, { field_id: booking.field_id, fecha: booking.fecha, hora, deporte: deporteCancha })
        .catch(err => console.error('[waitlist] notificar:', err.message));
    }

    // Push al jugador (turno normal o fijo), ya confirmada la cancelación. Cola persistente con dedupe
    // y respeta la configuración del complejo y las preferencias del usuario.
    if (booking.user_id) require('../services/notifications/pushTurnos').notificarCancelacion(booking, { motivo }).catch(() => {});

    // Aviso por el chatbot (WhatsApp oficial del club) al número del turno,
    // venga la reserva del bot, la web o el panel (best-effort, no bloquea).
    // MULTI-TENANT: se envía con las credenciales del club dueño de la reserva.
    const telAviso = booking.telefono_cliente || (booking.user_id ? (await User.findByPk(booking.user_id, { attributes: ['telefono'] }))?.telefono : null);
    let avisoWhatsApp = false;
    // Módulo "agenda" del número del club; bloqueado = no se avisa (y se informa al panel)
    const credsAviso = telAviso ? await waModulos.credencialesPara(complexId, 'agenda') : null;
    if (telAviso && !credsAviso.bloqueado) {
      avisoWhatsApp = true;
      Promise.resolve(credsAviso)
        .then(creds => wa.sendCancellationNotice(String(telAviso).replace(/\D/g, ''), {
          fecha:  booking.fecha,
          hora:   booking.hora_inicio,
          cancha: booking.field?.nombre || 'la cancha',
          motivo,
        }, creds))
        .catch(err => console.error('[WhatsApp] aviso cancelación:', err.message));
    }

    res.json({ message: avisoWhatsApp ? 'Reserva cancelada. Avisamos al cliente por WhatsApp.' : telAviso ? 'Reserva cancelada (WhatsApp no habilitado para la agenda: no se avisó al cliente).' : 'Reserva cancelada (sin teléfono para avisar).', booking, aviso_whatsapp: avisoWhatsApp });
  } catch (err) {
    await t.rollback();
    res.status(500).json({ message: err.message });
  }
}

// ── legacy ────────────────────────────────────────────────────────────────────

async function getByComplex(req, res) {
  try {
    const { complexId } = req.params;
    const { fecha, field_id } = req.query;
    const where = {};
    if (fecha) where.fecha = fecha;
    const fieldWhere = { complex_id: complexId };
    if (field_id) fieldWhere.id = field_id;
    const slots = await Agenda.findAll({
      where,
      include: [
        { model: Field, as: 'field', where: fieldWhere },
        { model: User, as: 'player', attributes: ['id', 'nombre', 'apellido', 'telefono'] },
      ],
      order: [['fecha', 'ASC'], ['hora_inicio', 'ASC']],
    });
    res.json(slots);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function create(req, res) {
  try {
    const slot = await Agenda.create(req.body);
    await Operation.create({
      complex_id: req.params.complexId,
      tipo: 'reserva',
      descripcion: `Turno creado para el ${slot.fecha} ${slot.hora_inicio}`,
      agenda_id: slot.id,
      usuario_id: req.user.id,
    });
    res.status(201).json(slot);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function update(req, res) {
  try {
    const slot = await Agenda.findByPk(req.params.id);
    if (!slot) return res.status(404).json({ message: 'Turno no encontrado' });
    const prevEstado = slot.estado;
    await slot.update(req.body);
    if (prevEstado !== slot.estado) {
      const tipoMap = { cancelado: 'cancelacion', confirmado: 'confirmacion' };
      if (tipoMap[slot.estado]) {
        await Operation.create({
          complex_id: req.params.complexId,
          tipo: tipoMap[slot.estado],
          descripcion: `Turno ${slot.id} ${slot.estado}`,
          agenda_id: slot.id,
          usuario_id: req.user.id,
        });
      }
    }
    res.json(slot);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function remove(req, res) {
  try {
    const slot = await Agenda.findByPk(req.params.id);
    if (!slot) return res.status(404).json({ message: 'Turno no encontrado' });
    await slot.destroy();
    res.json({ message: 'Turno eliminado' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

// ── reservas pendientes (web) ─────────────────────────────────────────────────

async function getPendingBookings(req, res) {
  try {
    const { complexId } = req.params;
    const fieldIds = (await Field.findAll({ where: { complex_id: complexId }, attributes: ['id'] })).map(f => f.id);
    const bookings = await Booking.findAll({
      where: {
        field_id: { [Op.in]: fieldIds },
        estado:   'pendiente',
        fecha:    { [Op.gte]: todayAR() },
      },
      include: [{ model: Field, as: 'field', attributes: ['id', 'nombre', 'deporte'] }],
      order: [['fecha', 'ASC'], ['hora_inicio', 'ASC']],
    });
    res.json(bookings);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function confirmBooking(req, res) {
  const t = await sequelize.transaction();
  try {
    const { complexId, bookingId } = req.params;
    const booking = await Booking.findByPk(bookingId, {
      include: [{ model: Field, as: 'field', attributes: ['nombre', 'deporte'] }],
      transaction: t,
    });
    if (!booking || booking.estado !== 'pendiente') {
      await t.rollback();
      return res.status(404).json({ message: 'Reserva pendiente no encontrada.' });
    }
    await booking.update({ estado: 'confirmado' }, { transaction: t });

    if (booking.user_id) {
      await Notification.create({
        user_id:    booking.user_id,
        tipo:       'reserva_confirmada',
        titulo:     '¡Turno confirmado! ✅',
        mensaje:    `Tu reserva del ${booking.fecha} de ${booking.hora_inicio} a ${booking.hora_fin} en ${booking.field?.nombre || 'la cancha'} fue confirmada. ¡Te esperamos!`,
        booking_id: booking.id,
      }, { transaction: t });
    }

    await Operation.create({
      complex_id:  complexId,
      tipo:        'confirmacion',
      descripcion: `Reserva confirmada: ${booking.nombre_cliente} — ${booking.fecha} ${booking.hora_inicio}-${booking.hora_fin}`,
      usuario_id:  req.user.id,
    }, { transaction: t });

    await t.commit();

    // Push al jugador: su turno fue confirmado
    if (booking.user_id) {
      notifService.sendToUserAsync(booking.user_id, {
        tipo:   'confirmacion',
        titulo: '¡Turno confirmado! ✅',
        body:   `Tu reserva del ${booking.fecha} ${booking.hora_inicio}–${booking.hora_fin} en ${booking.field?.nombre || 'la cancha'} fue confirmada.`,
        url:    '/mis-turnos',
        data:   { cancha_id: booking.field_id, cancha_nombre: booking.field?.nombre, fecha: booking.fecha, hora: booking.hora_inicio, booking_id: booking.id },
        actions: [{ action: 'ver', title: 'Ver mis turnos' }],
      });
    }

    res.json(booking);
  } catch (err) {
    await t.rollback();
    res.status(500).json({ message: err.message });
  }
}

async function rejectBooking(req, res) {
  const t = await sequelize.transaction();
  try {
    const { complexId, bookingId } = req.params;
    const { motivo } = req.body;
    const booking = await Booking.findByPk(bookingId, {
      include: [
        { model: TimeSlot, as: 'timeSlots' },
        { model: Field, as: 'field', attributes: ['nombre', 'deporte'] },
      ],
      transaction: t,
    });
    if (!booking || booking.estado !== 'pendiente') {
      await t.rollback();
      return res.status(404).json({ message: 'Reserva pendiente no encontrada.' });
    }

    // Liberar los slots
    await Promise.all(booking.timeSlots.map(s =>
      s.update({ estado: 'libre', booking_id: null }, { transaction: t })
    ));
    await booking.update({ estado: 'rechazado' }, { transaction: t });

    if (booking.user_id) {
      const motivoTexto = motivo?.trim() ? `: ${motivo.trim()}.` : '.';
      await Notification.create({
        user_id:    booking.user_id,
        tipo:       'reserva_rechazada',
        titulo:     'Turno no disponible ❌',
        mensaje:    `Tu reserva del ${booking.fecha} a las ${booking.hora_inicio} en ${booking.field?.nombre || 'la cancha'} no pudo confirmarse${motivoTexto} Podés elegir otro horario.`,
        booking_id: booking.id,
      }, { transaction: t });
    }

    await Operation.create({
      complex_id:  complexId,
      tipo:        'cancelacion',
      descripcion: `Reserva rechazada: ${booking.nombre_cliente} — ${booking.fecha} ${booking.hora_inicio}${motivo ? ` (${motivo})` : ''}`,
      usuario_id:  req.user.id,
    }, { transaction: t });

    await t.commit();

    // Push al jugador: su turno fue rechazado/cancelado por el admin
    if (booking.user_id) {
      notifService.sendToUserAsync(booking.user_id, {
        tipo:   'cancelacion',
        titulo: 'Turno no disponible ❌',
        body:   `Tu reserva del ${booking.fecha} ${booking.hora_inicio} en ${booking.field?.nombre || 'la cancha'} no pudo confirmarse${motivo?.trim() ? `: ${motivo.trim()}` : ''}.`,
        url:    '/mis-turnos',
        data:   { cancha_id: booking.field_id, cancha_nombre: booking.field?.nombre, fecha: booking.fecha, hora: booking.hora_inicio, booking_id: booking.id },
      });
    }

    res.json(booking);
  } catch (err) {
    await t.rollback();
    res.status(500).json({ message: err.message });
  }
}

// ── PATCH /:complexId/no-asistido/:bookingId ──────────────────
// Marca un turno como "no asistido" (ausencia). Solo si YA pasó su hora de inicio.
async function markNoShow(req, res) {
  try {
    const { complexId, bookingId } = req.params;

    const booking = await Booking.findByPk(bookingId, {
      include: [{ model: Field, as: 'field', attributes: ['id', 'nombre', 'complex_id'] }],
    });
    if (!booking) return res.status(404).json({ message: 'Reserva no encontrada.' });

    // Pertenencia al complejo (defensa extra sobre requireComplexAccess)
    if (String(booking.field?.complex_id) !== String(complexId)) {
      return res.status(403).json({ message: 'La reserva no pertenece a este complejo.' });
    }

    // Solo turnos confirmados (no ya cancelados/rechazados/marcados)
    if (booking.estado !== 'confirmado') {
      return res.status(409).json({ message: `No se puede marcar ausencia: el turno está "${booking.estado}".` });
    }

    // La hora de inicio DEBE haber pasado (madrugada = día siguiente del calendario)
    const [h] = booking.hora_inicio.split(':').map(Number);
    const inicio = new Date(`${booking.fecha}T${booking.hora_inicio}:00`);
    if (h < 8) inicio.setDate(inicio.getDate() + 1);
    if (inicio.getTime() > Date.now()) {
      return res.status(400).json({
        message: 'El turno todavía no comenzó. La ausencia solo puede marcarse después de la hora de inicio.',
      });
    }

    await booking.update({ estado: 'no_asistido' });

    // Actualizar la lista de incumplidos (puede incorporar al jugador).
    await registrarInasistencia(complexId, {
      userId:   booking.user_id,
      telefono: booking.telefono_cliente,
      nombre:   booking.nombre_cliente,
    }).catch(err => console.error('[inasistencias] registrar:', err.message));

    await Operation.create({
      complex_id:  complexId,
      tipo:        'cancelacion',
      descripcion: `No asistió: ${booking.nombre_cliente} — ${booking.fecha} ${booking.hora_inicio}-${booking.hora_fin}`,
      usuario_id:  req.user.id,
    });

    res.json({ message: 'Turno marcado como no asistido.', booking });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

/**
 * PATCH /api/agenda/:complexId/asistio/:bookingId — SOLO administradores.
 * Corrige un turno mal marcado: de "no_asistido" vuelve a "confirmado" (asistió).
 */
async function correctNoShow(req, res) {
  try {
    const { complexId, bookingId } = req.params;
    const booking = await Booking.findByPk(bookingId, {
      include: [{ model: Field, as: 'field', attributes: ['complex_id'] }],
    });
    if (!booking) return res.status(404).json({ message: 'Reserva no encontrada.' });
    if (String(booking.field?.complex_id) !== String(complexId)) {
      return res.status(403).json({ message: 'La reserva no pertenece a este complejo.' });
    }
    if (booking.estado !== 'no_asistido') {
      return res.status(409).json({ message: `El turno no está marcado como "no asistido" (está "${booking.estado}").` });
    }

    await booking.update({ estado: 'confirmado' });

    // Si con esta corrección ya no supera el límite, sale de la lista de incumplidos.
    await reevaluarTrasCorreccion(complexId, {
      userId:   booking.user_id,
      telefono: booking.telefono_cliente,
    }).catch(err => console.error('[inasistencias] reevaluar:', err.message));

    await Operation.create({
      complex_id:  complexId,
      tipo:        'ajuste',
      descripcion: `Corrección de asistencia: ${booking.nombre_cliente} — ${booking.fecha} ${booking.hora_inicio} → asistió`,
      usuario_id:  req.user.id,
    });

    res.json({ message: 'Turno corregido: marcado como asistido.', booking });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

/**
 * GET /api/agenda/:complexId/conteo?date= — cantidad de turnos agendados por cancha ese día.
 * Cuenta los turnos NO cancelados (confirmados, pendientes, no asistidos).
 */
async function getConteoDia(req, res) {
  try {
    const { complexId } = req.params;
    const date = req.query.date || todayAR();
    const fields = await Field.findAll({ where: { complex_id: complexId }, attributes: ['id'] });
    const fieldIds = fields.map(f => f.id);
    if (!fieldIds.length) return res.json({});

    const rows = await Booking.findAll({
      where: { field_id: { [Op.in]: fieldIds }, fecha: date, estado: { [Op.notIn]: ['cancelado', 'rechazado'] } },
      attributes: ['field_id', [sequelize.fn('COUNT', sequelize.col('id')), 'n']],
      group: ['field_id'], raw: true,
    });
    const map = {};
    rows.forEach(r => { map[r.field_id] = parseInt(r.n); });
    res.json(map);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

/**
 * GET /api/agenda/:complexId/incumplidos — admins.
 * Lista de jugadores incumplidos (activos) por reiteradas inasistencias.
 */
async function getIncumplidos(req, res) {
  try {
    const list = await listarIncumplidos(req.params.complexId);
    res.json(list);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

/**
 * PATCH /api/agenda/:complexId/incumplidos/:id/habilitar — SOLO complex_admin/general_admin.
 * Habilita manualmente al jugador (lo saca de la lista de incumplidos).
 */
async function habilitarIncumplido(req, res) {
  try {
    const { complexId, id } = req.params;
    const entry = await habilitarManual(complexId, id);
    if (!entry) return res.status(404).json({ message: 'No encontrado en la lista.' });
    res.json({ message: 'Jugador habilitado para agendar nuevamente.', entry });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

// ─────────────────────────────────────────────────────────────
//  TURNOS FIJOS (recurrentes)
// ─────────────────────────────────────────────────────────────
async function crearTurnoFijo(req, res) {
  try {
    const { complexId } = req.params;
    const { field_id, fecha, hora, duracion = 60, nombre_cliente, telefono_cliente, monto, metodo_pago } = req.body;
    if (!field_id || !fecha || !hora || !nombre_cliente?.trim()) {
      return res.status(400).json({ message: 'Faltan datos (cancha, fecha, hora y nombre).' });
    }
    const field = await Field.findOne({ where: { id: field_id, complex_id: complexId } });
    if (!field) return res.status(404).json({ message: 'Cancha no encontrada' });

    const dia_semana = new Date(`${fecha}T12:00:00`).getDay();   // 0=Dom..6=Sáb
    const tpl = await RecurringBooking.create({
      complex_id: complexId, field_id, dia_semana,
      hora_inicio: hora, hora_fin: addMinutes(hora, duracion), duracion,
      nombre_cliente: nombre_cliente.trim(), telefono_cliente: telefono_cliente || null,
      monto: monto || 0, metodo_pago: metodo_pago || 'efectivo',
      desde_fecha: fecha, activo: true, created_by: req.user.id,
    });
    const generados = await recurring.materializar(tpl);
    res.status(201).json({ message: `Turno fijo creado (${generados} turnos generados).`, template: tpl, generados });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function listTurnosFijos(req, res) {
  try {
    const list = await RecurringBooking.findAll({
      where: { complex_id: req.params.complexId, activo: true },
      include: [{ model: Field, as: 'field', attributes: ['nombre', 'identificador', 'deporte'] }],
      order: [['dia_semana', 'ASC'], ['hora_inicio', 'ASC']],
    });
    res.json(list);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function bajaTurnoFijo(req, res) {
  try {
    const r = await recurring.darDeBaja(req.params.complexId, req.params.id);
    if (!r) return res.status(404).json({ message: 'Turno fijo no encontrado' });
    res.json({ message: `Turno fijo dado de baja. Se eliminaron ${r.eliminadas} turnos futuros.` });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

// ─────────────────────────────────────────────────────────────
//  CONSUMOS DEL TURNO + COBRO
// ─────────────────────────────────────────────────────────────
const num = (v, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };

// Descuenta/repone stock de un producto y deja registro en el historial.
async function moverStock({ producto, tipo, motivo, cantidad, usuario_id, notas }, t) {
  const anterior = num(producto.stock);
  let resultante = tipo === 'entrada' ? anterior + cantidad : anterior - cantidad;
  if (resultante < 0) resultante = 0;
  await producto.update({ stock: resultante }, { transaction: t });
  await CantinaMovimiento.create({
    producto_id: producto.id, tipo, motivo, cantidad,
    stock_anterior: anterior, stock_resultante: resultante,
    usuario_id: usuario_id || null, notas: notas || null,
  }, { transaction: t });
}

// Carga un turno del complejo (valida pertenencia). Devuelve el booking o null.
async function findBookingDelComplejo(complexId, bookingId, opts = {}) {
  const booking = await Booking.findByPk(bookingId, {
    include: [{ model: Field, as: 'field', attributes: ['id', 'nombre', 'complex_id'] }],
    ...opts,
  });
  if (!booking) return { error: 404, message: 'Turno no encontrado.' };
  if (String(booking.field?.complex_id) !== String(complexId)) {
    return { error: 403, message: 'El turno no pertenece a este complejo.' };
  }
  return { booking };
}

// GET /:complexId/turno/:bookingId — detalle del turno (cancha + consumos + totales)
async function getTurnoDetalle(req, res) {
  try {
    const { complexId, bookingId } = req.params;
    const r = await findBookingDelComplejo(complexId, bookingId);
    if (r.error) return res.status(r.error).json({ message: r.message });
    const consumos = await BookingConsumo.findAll({ where: { booking_id: bookingId }, order: [['id', 'ASC']] });
    const totalConsumos = consumos.reduce((s, c) => s + num(c.subtotal), 0);
    const canchaTotal = num(r.booking.monto);
    // Seña / total pagado online (MercadoPago aprobado): en el complejo solo se cobra el saldo
    const pagadoOnline = r.booking.mp_payment_id && r.booking.estado === 'confirmado' ? Math.min(num(r.booking.monto_pagado), canchaTotal) : 0;
    const cancha = Math.round((canchaTotal - pagadoOnline) * 100) / 100;
    res.json({
      booking: {
        id: r.booking.id, nombre_cliente: r.booking.nombre_cliente, telefono_cliente: r.booking.telefono_cliente,
        fecha: r.booking.fecha, hora_inicio: r.booking.hora_inicio, hora_fin: r.booking.hora_fin,
        monto: canchaTotal, metodo_pago: r.booking.metodo_pago, estado: r.booking.estado, tipo_pago: r.booking.tipo_pago,
        cobrado: r.booking.cobrado, cobrado_at: r.booking.cobrado_at, cobro_detalle: r.booking.cobro_detalle,
        field: r.booking.field,
      },
      consumos,
      // cancha = saldo a cobrar en el complejo (total − pagado online)
      totales: { cancha, cancha_total: canchaTotal, pagado_online: pagadoOnline, consumos: totalConsumos, total: cancha + totalConsumos },
      // Estado del cobro por partes (fuente única: services/cobros/cobroTurno)
      cobro: await cobroTurno.estado(complexId, bookingId).catch(() => null),
    });
  } catch (err) { res.status(500).json({ message: err.message }); }
}

// GET /:complexId/turno-productos — productos disponibles para agregar como consumo
async function listProductosDisponibles(req, res) {
  try {
    const { complexId } = req.params;
    const productos = await CantinaProducto.findAll({
      where: { complex_id: complexId, activo: true },
      attributes: ['id', 'nombre', 'precio_venta', 'stock', 'categoria', 'unidad_medida'],
      order: [['categoria', 'ASC'], ['nombre', 'ASC']],
    });
    res.json(productos.map(p => ({ ...p.toJSON(), disponible: num(p.stock) > 0 })));
  } catch (err) { res.status(500).json({ message: err.message }); }
}

// POST /:complexId/turno/:bookingId/consumos — agrega uno o varios productos al turno
// (descuenta stock; el ingreso a caja se difiere al cobro).
async function agregarConsumos(req, res) {
  const t = await sequelize.transaction();
  try {
    const { complexId, bookingId } = req.params;
    const { items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      await t.rollback(); return res.status(400).json({ message: 'No hay productos para agregar.' });
    }
    const r = await findBookingDelComplejo(complexId, bookingId, { transaction: t });
    if (r.error) { await t.rollback(); return res.status(r.error).json({ message: r.message }); }
    // Con el cobro por partes se pueden agregar consumos aunque ya se haya pagado: el saldo se reabre
    // sin borrar los pagos. Solo los turnos cobrados con el sistema anterior quedan cerrados.
    const ctx = await cobroTurno.cargar(complexId, bookingId, { transaction: t, lock: true });
    if (cobroTurno.esLegacy(ctx.booking, ctx.pagos)) { await t.rollback(); return res.status(409).json({ message: 'El turno ya fue cobrado. No se pueden agregar consumos.' }); }
    if (['cancelado', 'rechazado'].includes(r.booking.estado)) {
      await t.rollback(); return res.status(409).json({ message: `El turno está "${r.booking.estado}".` });
    }

    for (const it of items) {
      const cant = num(it.cantidad);
      if (cant <= 0) { await t.rollback(); return res.status(400).json({ message: 'Cantidad inválida.' }); }
      const producto = await CantinaProducto.findOne({ where: { id: it.producto_id, complex_id: complexId }, transaction: t, lock: true });
      if (!producto)        { await t.rollback(); return res.status(404).json({ message: `Producto ${it.producto_id} no encontrado.` }); }
      if (!producto.activo) { await t.rollback(); return res.status(409).json({ message: `"${producto.nombre}" está inactivo.` }); }
      if (cant > num(producto.stock)) { await t.rollback(); return res.status(409).json({ message: `Sin stock suficiente de "${producto.nombre}" (hay ${num(producto.stock)}).` }); }

      const precio = num(producto.precio_venta);
      // Modalidad: compartido (se divide entre todos) o individual (solo un jugador del turno).
      const modo = it.modo === 'individual' ? 'individual' : 'compartido';
      let jugadorId = null;
      if (modo === 'individual') {
        if (it.jugador_id) jugadorId = Number(it.jugador_id);
        else if (it.jugador_nombre) {   // nombre ingresado a mano → se vincula al turno sin duplicar
          const norm = cobroTurno.normNombre(it.jugador_nombre);
          const ya = ctx.jugadores.find(j => j.nombre_norm === norm);
          if (ya) jugadorId = ya.id;
          else {
            const nombre = String(it.jugador_nombre).trim().replace(/\s+/g, ' ').slice(0, 120);
            const nuevo = await BookingJugador.create({ booking_id: ctx.booking.id, complex_id: Number(complexId), nombre, nombre_norm: norm, orden: ctx.jugadores.length + 1 }, { transaction: t });
            ctx.jugadores.push(nuevo); jugadorId = nuevo.id;
          }
        }
        if (!jugadorId || !ctx.jugadores.some(j => j.id === jugadorId)) { await t.rollback(); return res.status(400).json({ message: 'Elegí a qué jugador del turno se asigna el consumo.' }); }
      }
      // Si ya existe una línea del mismo producto con la misma asignación (y sin venta generada), acumular.
      const existente = await BookingConsumo.findOne({ where: { booking_id: bookingId, producto_id: producto.id, modo, jugador_id: jugadorId, cantina_venta_id: null }, transaction: t });
      if (existente) {
        const nuevaCant = num(existente.cantidad) + cant;
        await existente.update({ cantidad: nuevaCant, precio_unitario: precio, subtotal: precio * nuevaCant }, { transaction: t });
      } else {
        await BookingConsumo.create({
          booking_id: bookingId, producto_id: producto.id, nombre_producto: producto.nombre,
          cantidad: cant, precio_unitario: precio, subtotal: precio * cant, usuario_id: req.user.id, modo, jugador_id: jugadorId,
        }, { transaction: t });
      }
      await moverStock({ producto, tipo: 'salida', motivo: 'venta', cantidad: cant, usuario_id: req.user.id, notas: `Consumo turno #${bookingId}` }, t);
    }

    await cobroTurno.sincronizar(complexId, bookingId, t, req.user.id);   // reabre el saldo si estaba pagado
    await t.commit();
    const consumos = await BookingConsumo.findAll({ where: { booking_id: bookingId }, order: [['id', 'ASC']] });
    const totalConsumos = consumos.reduce((s, c) => s + num(c.subtotal), 0);
    res.status(201).json({ message: 'Consumos agregados.', consumos, total_consumos: totalConsumos });
  } catch (err) { await t.rollback(); res.status(500).json({ message: err.message }); }
}

// DELETE /:complexId/turno/:bookingId/consumos/:consumoId — quita un consumo (repone stock)
async function quitarConsumo(req, res) {
  const t = await sequelize.transaction();
  try {
    const { complexId, bookingId, consumoId } = req.params;
    const r = await findBookingDelComplejo(complexId, bookingId, { transaction: t });
    if (r.error) { await t.rollback(); return res.status(r.error).json({ message: r.message }); }
    const ctx = await cobroTurno.cargar(complexId, bookingId, { transaction: t, lock: true });
    if (cobroTurno.esLegacy(ctx.booking, ctx.pagos)) { await t.rollback(); return res.status(409).json({ message: 'El turno ya fue cobrado.' }); }

    const consumo = await BookingConsumo.findOne({ where: { id: consumoId, booking_id: bookingId }, transaction: t });
    if (!consumo) { await t.rollback(); return res.status(404).json({ message: 'Consumo no encontrado.' }); }
    if (consumo.cantina_venta_id) { await t.rollback(); return res.status(409).json({ message: 'Ese consumo ya fue cobrado y registrado como venta de cantina.' }); }
    try { cobroTurno.validarSinExcedente(ctx, ctx.consumos.filter(x => x.id !== consumo.id)); }
    catch (e) { await t.rollback(); return res.status(e.status || 409).json({ message: e.message }); }

    const producto = await CantinaProducto.findByPk(consumo.producto_id, { transaction: t, lock: true });
    if (producto) await moverStock({ producto, tipo: 'entrada', motivo: 'devolucion', cantidad: num(consumo.cantidad), usuario_id: req.user.id, notas: `Quita consumo turno #${bookingId}` }, t);
    await consumo.destroy({ transaction: t });
    await cobroTurno.sincronizar(complexId, bookingId, t, req.user.id);

    await t.commit();
    const consumos = await BookingConsumo.findAll({ where: { booking_id: bookingId }, order: [['id', 'ASC']] });
    const totalConsumos = consumos.reduce((s, c) => s + num(c.subtotal), 0);
    res.json({ message: 'Consumo eliminado.', consumos, total_consumos: totalConsumos });
  } catch (err) { await t.rollback(); res.status(500).json({ message: err.message }); }
}

// PATCH /:complexId/turno/:bookingId/consumos/:consumoId — cambia la modalidad del consumo
// { modo: 'compartido' } o { modo: 'individual', jugador_id }. No puede dejar pagos por encima de lo debido.
async function asignarConsumo(req, res) {
  const t = await sequelize.transaction();
  try {
    const { complexId, bookingId, consumoId } = req.params;
    const { modo, jugador_id } = req.body || {};
    if (!['compartido', 'individual'].includes(modo)) { await t.rollback(); return res.status(400).json({ message: 'Modalidad inválida.' }); }
    const ctx = await cobroTurno.cargar(complexId, bookingId, { transaction: t, lock: true });
    if (cobroTurno.esLegacy(ctx.booking, ctx.pagos)) { await t.rollback(); return res.status(409).json({ message: 'El turno ya fue cobrado.' }); }
    const consumo = ctx.consumos.find(x => String(x.id) === String(consumoId));
    if (!consumo) { await t.rollback(); return res.status(404).json({ message: 'Consumo no encontrado.' }); }
    const jid = modo === 'individual' ? Number(jugador_id) : null;
    if (modo === 'individual' && !ctx.jugadores.some(j => j.id === jid)) { await t.rollback(); return res.status(400).json({ message: 'El jugador no pertenece a este turno.' }); }
    // Validación sobre el estado hipotético: ningún jugador puede quedar con pagos por encima de su total
    const hipot = ctx.consumos.map(x => (x.id === consumo.id ? { ...x.get({ plain: true }), modo, jugador_id: jid } : x.get({ plain: true })));
    const calc = cobroTurno.calcularDe({ ...ctx, consumos: hipot });
    if (calc.excedente > 0 || calc.jugadores.some(j => j.excedente > 0)) { await t.rollback(); return res.status(409).json({ message: 'El cambio dejaría a un jugador con pagos por encima de lo que le corresponde. Anulá el pago antes.' }); }
    await consumo.update({ modo, jugador_id: jid }, { transaction: t });
    await cobroTurno.sincronizar(complexId, bookingId, t, req.user.id);
    await t.commit();
    res.json({ message: 'Consumo actualizado.', cobro: await cobroTurno.estado(complexId, bookingId) });
  } catch (err) { await t.rollback(); res.status(err.status || 500).json({ message: err.message }); }
}

// POST /:complexId/turno/:bookingId/cobrar — finaliza el cobro del turno.
// Registra en caja el costo de cancha + consumos (recién acá impactan la caja).
async function cobrarTurno(req, res) {
  const t = await sequelize.transaction();
  try {
    const { complexId, bookingId } = req.params;
    const { jugadores = 1, pagos = [], metodo_pago } = req.body;

    const r = await findBookingDelComplejo(complexId, bookingId, { transaction: t });
    if (r.error) { await t.rollback(); return res.status(r.error).json({ message: r.message }); }
    const booking = r.booking;
    if (booking.cobrado) { await t.rollback(); return res.status(409).json({ message: 'El turno ya fue cobrado.' }); }
    // Con pagos parciales registrados, el cierre único duplicaría ingresos: se sigue desde "Cobrar turno".
    if (await BookingPago.count({ where: { booking_id: booking.id, estado: 'confirmado' }, transaction: t })) { await t.rollback(); return res.status(409).json({ message: 'El turno tiene pagos parciales registrados: continuá el cobro desde "Cobrar turno".' }); }
    // Cobro Jugahoy Pay en curso (QR por jugador): cobrarlo también acá duplicaría el ingreso en caja
    const payActivas = await require('../models').PayOrder.count({ where: { modulo: 'reserva', referencia_tipo: 'booking', referencia_id: booking.id, estado: ['pendiente', 'procesando', 'parcial', 'aprobado'] }, transaction: t });
    if (payActivas) { await t.rollback(); return res.status(409).json({ message: 'El turno tiene un cobro por QR (Jugahoy Pay) en curso: completalo o anulalo desde "Generar cobro".' }); }
    if (['cancelado', 'rechazado'].includes(booking.estado)) {
      await t.rollback(); return res.status(409).json({ message: `El turno está "${booking.estado}".` });
    }

    const consumos = await BookingConsumo.findAll({ where: { booking_id: bookingId }, transaction: t });
    const totalConsumos = consumos.reduce((s, c) => s + num(c.subtotal), 0);
    // Pago online aprobado (seña o total por MercadoPago): en el complejo se cobra
    // solo el SALDO de la cancha. Si ese pago no entró a la caja al aprobarse
    // (no había caja abierta), se registra ahora una única vez.
    const canchaTotal = num(booking.monto);
    const pagadoOnline = booking.mp_payment_id && booking.estado === 'confirmado' ? Math.min(num(booking.monto_pagado), canchaTotal) : 0;
    if (pagadoOnline > 0 && !booking.pago_online_en_caja) {
      await caja.registrarEnCaja(complexId, {
        tipo: 'ingreso', metodo_pago: 'mercadopago', categoria: 'turno', usuario_id: req.user.id, agenda_id: booking.id,
        concepto: `${booking.tipo_pago === 'seña' ? 'Seña' : 'Pago'} online turno ${booking.nombre_cliente} — ${booking.fecha} ${booking.hora_inicio} (MercadoPago)`,
        monto: pagadoOnline,
      }, t);
      await booking.update({ pago_online_en_caja: true }, { transaction: t });
    }
    const cancha = Math.round((canchaTotal - pagadoOnline) * 100) / 100;   // saldo a cobrar en el complejo
    const total = cancha + totalConsumos;
    const metodoValido = m => ['efectivo', 'transferencia', 'mercadopago', 'tarjeta'].includes(m);
    const metodo = metodoValido(metodo_pago) ? metodo_pago : (booking.metodo_pago || 'efectivo');
    const nJug = Math.max(1, parseInt(jugadores) || 1);
    const por_jugador = Math.round((total / nJug) * 100) / 100;
    const canchaShare = cancha / nJug;

    // Normaliza los pagos por jugador: soporta [bool] (versión previa) y
    // [{ pagado, metodo }]. Si no se envía nada, se asume que todos pagaron con
    // el método global (comportamiento previo: cobro del total).
    const sinDetalle = !Array.isArray(pagos) || pagos.length === 0;
    const pagosNorm = Array.from({ length: nJug }, (_, i) => {
      if (sinDetalle) return { pagado: true, metodo };
      const p = pagos[i];
      if (typeof p === 'boolean') return { pagado: p, metodo };
      const pagado = !!(p && p.pagado);
      const m = p && metodoValido(p.metodo) ? p.metodo : metodo;
      return { pagado, metodo: m };
    });
    const pagadoTotal = Math.round(pagosNorm.filter(p => p.pagado).length * por_jugador * 100) / 100;

    // Consumos → venta de cantina (para reportes y caja). El stock ya se descontó
    // al agregarlos, por eso NO se generan movimientos nuevos acá.
    if (consumos.length > 0) {
      const venta = await CantinaVenta.create({
        complex_id: complexId, subtotal: totalConsumos, descuento: 0, total: totalConsumos,
        metodo_pago: metodoValido(metodo) && metodo !== 'efectivo' ? metodo : 'efectivo',
        estado: 'completada', usuario_id: req.user.id, notas: `Consumos turno #${booking.id} — ${booking.nombre_cliente}`,
      }, { transaction: t });
      for (const c of consumos) {
        await CantinaDetalleVenta.create({
          venta_id: venta.id, producto_id: c.producto_id, nombre_producto: c.nombre_producto,
          cantidad: num(c.cantidad), precio_unitario: num(c.precio_unitario), descuento_linea: 0, subtotal: num(c.subtotal),
        }, { transaction: t });
      }
      const txC = await caja.registrarEnCaja(complexId, {
        tipo: 'ingreso', concepto: `Consumos turno #${booking.id}`, monto: totalConsumos,
        metodo_pago: metodo, categoria: 'cantina', usuario_id: req.user.id, agenda_id: booking.id,
      }, t);
      if (txC) await venta.update({ cash_transaction_id: txC.id }, { transaction: t });
    }

    // Costo de cancha → ingreso de caja categoría 'turno', DESGLOSADO POR MÉTODO.
    // La porción de cada jugador se atribuye al método con que pagó (los no pagados
    // se imputan al método global para que la suma cubra el costo total de cancha).
    if (cancha > 0) {
      const porMetodo = {};
      pagosNorm.forEach(p => {
        const m = p.pagado ? p.metodo : metodo;
        porMetodo[m] = (porMetodo[m] || 0) + canchaShare;
      });
      const labels = { efectivo: 'Efectivo', transferencia: 'Transferencia', mercadopago: 'MercadoPago', tarjeta: 'Tarjeta' };
      for (const [m, monto] of Object.entries(porMetodo)) {
        const montoR = Math.round(monto * 100) / 100;
        if (montoR <= 0) continue;
        await caja.registrarEnCaja(complexId, {
          tipo: 'ingreso',
          concepto: `Turno ${booking.nombre_cliente} — ${booking.fecha} ${booking.hora_inicio} (${labels[m] || m})`,
          monto: montoR, metodo_pago: m, categoria: 'turno', usuario_id: req.user.id, agenda_id: booking.id,
        }, t);
      }
    }

    await booking.update({
      cobrado: true,
      cobrado_at: new Date(),
      metodo_pago: metodo,
      cobro_detalle: { jugadores: nJug, por_jugador, total, cancha, cancha_total: canchaTotal, pagado_online: pagadoOnline, consumos: totalConsumos, pagado: pagadoTotal, pagos: pagosNorm },
    }, { transaction: t });

    await Operation.create({
      complex_id: complexId, tipo: 'pago',
      descripcion: `Cobro turno: ${booking.nombre_cliente} — ${booking.fecha} ${booking.hora_inicio} — $${total} (${nJug} jug., pagado $${pagadoTotal})`,
      usuario_id: req.user.id, monto: total,
    }, { transaction: t });

    await t.commit();
    res.json({ message: 'Turno cobrado.', total, por_jugador, jugadores: nJug, pagado: pagadoTotal });
  } catch (err) { await t.rollback(); res.status(500).json({ message: err.message }); }
}

module.exports = {
  opcionesPagoTurno, getSlotsForField, reserveSlot, cancelBooking, getPendingBookings, confirmBooking, rejectBooking, markNoShow, correctNoShow, getConteoDia, getIncumplidos, habilitarIncumplido, crearTurnoFijo, listTurnosFijos, bajaTurnoFijo, getTurnoDetalle, listProductosDisponibles, agregarConsumos, quitarConsumo, asignarConsumo, cobrarTurno, getByComplex, create, update, remove };
