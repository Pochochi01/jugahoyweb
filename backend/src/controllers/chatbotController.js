/**
 * src/controllers/chatbotController.js
 *
 * chatbotSkill: lógica del chatbot de reservas para JugaHoyWeb.
 *
 * Usa los modelos Sequelize existentes del proyecto:
 *   - Field    → canchas del complejo (tabla `fields`)
 *   - TimeSlot → slots libre/ocupado  (tabla `time_slots`)
 *   - Booking  → reservas confirmadas (tabla `bookings`)
 *
 * No crea ni modifica ninguna tabla existente.
 *
 * Flujo de conversación WhatsApp:
 *   1. Texto libre ("hola", "reservar") → menú de días (list message)
 *   2. Elige día        → horarios disponibles por cancha (list message, 1 sección por cancha)
 *   3. Elige slot       → confirmación (reply buttons)
 *   4. Confirma         → booking creado + extras CTA
 *   5. "cancelar #ID"   → cancela la reserva
 *
 * MULTI-TENANT:
 *   El webhook entrante se enruta al club por `metadata.phone_number_id` (el número
 *   de WhatsApp que recibió el mensaje) usando la tabla `club_integrations`.
 *   Todas las respuestas se envían con las credenciales de ESE club.
 *   `CHATBOT_COMPLEX_ID` queda solo como fallback legacy de los endpoints REST.
 *
 * Endpoints REST (para cualquier frontend):
 *   GET  /api/chatbot/days
 *   GET  /api/chatbot/schedules/:day
 *   POST /api/chatbot/confirm
 *   POST /api/chatbot/cancel
 *   GET  /api/chatbot/extras
 *   GET  /api/chatbot/webhook   ← verificación Meta
 *   POST /api/chatbot/webhook   ← mensajes entrantes WhatsApp
 */
const crypto       = require('crypto');
const { Op }       = require('sequelize');
const { Field, TimeSlot, Booking, Complex, Operation, Notification, User, ClubIntegration, sequelize } = require('../models');
const wa           = require('../services/whatsappService');
const integrations = require('../services/integrations.service');
const notifService = require('../services/notification.service');
const reservaPago  = require('../services/reservaPago.service');
const actividades  = require('../services/actividadesService');
const waModulos    = require('../services/whatsappModulos.service');

// Opciones 5 y 6 del menú (escuelas, profesores y torneos) — DESHABILITADAS por ahora.
// Para reactivarlas: CHATBOT_ACTIVIDADES=true en backend/.env y reiniciar.
const ACTIVIDADES_ON = String(process.env.CHATBOT_ACTIVIDADES || '').toLowerCase() === 'true';
// Además del flag, el número del club debe tener autorizado el módulo (Configuración → WhatsApp → Módulos autorizados).
const actividadesOn = (ctx) => ACTIVIDADES_ON && Boolean(ctx?.mod?.escuelas || ctx?.mod?.profesores || ctx?.mod?.torneos);
const { todayAR }  = require('../utils/time');
const { frontendUrl } = require('../config/urls');
const { abbrDeporte, abbrSuperficie, nombreCancha, tipoCanchaCompleto, labelDeporte } = require('../utils/canchas');
const { evaluarCancelacion, avisoAlReservar, yaComenzo, MSG_YA_COMENZO } = require('../utils/cancelPolicy');
const { accesoReserva } = require('../utils/inasistencias');
const waitlist     = require('../services/waitlistService');
const waWindow     = require('../services/whatsappWindowService');
const disp         = require('../services/disponibilidad');

// ─────────────────────────────────────────────────────────────
//  Helpers de fecha/hora
//  (misma lógica que agendaController — duplicada intencionalmente
//   para no crear dependencia circular entre controladores)
// ─────────────────────────────────────────────────────────────

const DIAS  = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
const MESES = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];

/** 'YYYY-MM-DD' → Date local (sin desfase de zona horaria) */
function parseLocalDate(str) {
  const [y, m, d] = str.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** 'YYYY-MM-DD' desde las partes locales (ART con TZ forzado), sin desfase UTC */
function ymd(date) {
  const y  = date.getFullYear();
  const m  = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

/** Devuelve "Hoy 17 jun" / "Mañana 18 jun" / "Sábado 20 jun" */
function formatFechaLabel(dateOrStr) {
  const d = typeof dateOrStr === 'string' ? parseLocalDate(dateOrStr) : dateOrStr;
  // "Hoy" anclado a la fecha de Argentina (no a la UTC del proceso)
  const [ty, tm, td] = todayAR().split('-').map(Number);
  const hoy = new Date(ty, tm - 1, td);
  const tgt = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diff = Math.round((tgt - hoy) / 86_400_000);
  const prefix = diff === 0 ? 'Hoy' : diff === 1 ? 'Mañana' : DIAS[d.getDay()];
  return `${prefix} ${d.getDate()} ${MESES[d.getMonth()]}`;
}

/** Genera los próximos 8 días { value: 'YYYY-MM-DD', label } — en hora Argentina */
function getNext8Days() {
  const [y, m, d] = todayAR().split('-').map(Number);
  return Array.from({ length: 8 }, (_, i) => {
    const dt = new Date(y, m - 1, d + i);   // fecha local (Argentina)
    return { value: ymd(dt), label: formatFechaLabel(dt) };
  });
}

/**
 * Genera slots de 60 min (hora en punto) entre apertura y cierre.
 * Turnos de hora completa: 08:00, 09:00, 10:00... Soporta cierre después de
 * medianoche (ej. cierre '02:00').
 */
function generateSlots(apertura = '08:00', cierre = '22:00') {
  const startH = parseInt(apertura.split(':')[0]);
  const closeH = parseInt(cierre.split(':')[0]);
  const endH   = closeH <= startH ? closeH + 24 : closeH;
  const slots  = [];
  for (let h = startH; h < endH; h++) {
    const d = h % 24;
    slots.push(`${String(d).padStart(2, '0')}:00`);
  }
  return slots;
}

/** Suma `min` minutos a 'HH:MM', wrap a medianoche */
function addMinutes(hora, min) {
  const [h, m] = hora.split(':').map(Number);
  const total  = h * 60 + m + min;
  return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Devuelve true si el slot ya pasó (slots de madrugada se tratan como día siguiente) */
function isPast(fecha, hora, apertura = '08:00') {
  const startH = parseInt(apertura.split(':')[0]);
  const [h]    = hora.split(':').map(Number);
  const dt     = new Date(`${fecha}T${hora}:00-03:00`);   // hora de Argentina (GMT-3, sin horario de verano)
  if (h < startH) dt.setDate(dt.getDate() + 1);
  return dt < new Date();
}

/** ID compacto para WhatsApp: "20260617_1_0800_60" (fecha_cancha_hora_duración) */
function buildSlotId(fecha, fieldId, hora, duracion = 60) {
  return `${fecha.replace(/-/g, '')}_${fieldId}_${hora.replace(':', '')}_${duracion}`;
}

/** Descompone el ID compacto → { fecha, fieldId, hora, duracion } */
function parseSlotId(raw) {
  const [fc, fid, hc, dur] = raw.split('_');
  return {
    fecha:    `${fc.slice(0,4)}-${fc.slice(4,6)}-${fc.slice(6,8)}`,
    fieldId:  parseInt(fid),
    hora:     `${hc.slice(0,2)}:${hc.slice(2)}`,
    duracion: dur ? parseInt(dur) : 60,
  };
}

// Duraciones ofrecidas: 60, 90 y 120 minutos. Cada cancha habilita las suyas (duraciones_permitidas)
// y el chatbot muestra solo las que habilita alguna cancha activa (del deporte elegido).
const DURACIONES = disp.DURACIONES.map(min => ({ min, label: `${min} minutos` }));
const duracionLabel = (min) => `${min} minutos`;
const duracionesDe = (field) => disp.normalizarDuraciones(field.duraciones_permitidas);

/** Intervalo de horarios del chatbot del complejo (Configuración de Chatbot): 60 (default) o 30 minutos. */
async function intervaloDe(complexId) {
  const row = await ClubIntegration.findOne({ where: { club_id: complexId }, attributes: ['chatbot_intervalo'] }).catch(() => null);
  return disp.intervaloValido(row?.chatbot_intervalo);
}

/** Duraciones que ofrece el chatbot: las habilitadas en al menos una cancha activa (del deporte, si se eligió). */
async function duracionesOfrecidas(complexId, deporte = null) {
  const fields = await Field.findAll({ where: { complex_id: complexId, activa: true }, attributes: ['deporte', 'duraciones_permitidas'] });
  const set = new Set(fields.filter(f => !deporte || (f.deporte || 'otro') === deporte).flatMap(duracionesDe));
  return [...set].sort((a, b) => a - b);
}

// Estado en memoria: número → { slotRaw, name } mientras se pide el nombre.
// (PM2 fork = 1 instancia; si se reinicia mid-flujo, el usuario reintenta.)
const pendingName = new Map();
function setPending(from, data) {
  pendingName.set(from, { ...data, ts: Date.now() });
  // limpieza simple de entradas viejas (> 15 min)
  for (const [k, v] of pendingName) if (Date.now() - v.ts > 15 * 60 * 1000) pendingName.delete(k);
}

// Emoji por deporte para los menús.
const DEPORTE_EMOJI = { futbol: '⚽', padel: '🎾', tenis: '🎾', basquet: '🏀', squash: '🥎', voley: '🏐', otro: '🏟️' };
const depEmoji = (d) => DEPORTE_EMOJI[d] || '🏟️';

/** Deportes distintos de las canchas activas del complejo (para el menú de filtro). */
async function getDeportesComplejo(complexId) {
  const fields = await Field.findAll({ where: { complex_id: complexId, activa: true }, attributes: ['deporte'] });
  const set = new Set(fields.map(f => f.deporte || 'otro'));
  return [...set];
}

/** Obtiene el complex_id configurado para este chatbot */
function getChatbotComplexId() {
  return parseInt(process.env.CHATBOT_COMPLEX_ID || '1');
}

/** Solo dígitos de un teléfono (para comparar el WhatsApp con user.telefono) */
function soloDigitos(tel) {
  return String(tel || '').replace(/\D/g, '');
}

/**
 * Últimos 10 dígitos (área + número) de un teléfono. Es la parte que NO cambia
 * entre formatos: +549 / 54 / 0381 / con o sin el 15 de celular. Sirve para
 * comparar el WhatsApp (549…) con el teléfono guardado en la cuenta/reserva.
 */
function telSignificativo(tel) {
  const d = soloDigitos(tel);
  return d.length >= 8 ? d.slice(-10) : null;
}

/** Busca la cuenta (User) cuyo teléfono coincide (últimos 10 dígitos) con el WhatsApp. */
async function cuentaPorTelefono(from, transaction) {
  const sig = telSignificativo(from);
  if (!sig) return null;
  return User.findOne({
    where: { telefono: { [Op.like]: `%${sig}%` } },
    attributes: ['id'],
    transaction,
  });
}

// ─────────────────────────────────────────────────────────────
//  Lógica compartida: slots disponibles para una fecha
// ─────────────────────────────────────────────────────────────

/**
 * Devuelve slots disponibles agrupados por cancha.
 * @returns {Array<{ field, slots: Array }>}
 */
async function getAvailableSlotsGrouped(fecha, complexId) {
  const fields = await Field.findAll({
    where: { complex_id: complexId, activa: true },
    order: [['nombre', 'ASC']],
  });

  const result = [];

  for (const field of fields) {
    const apertura = field.hora_apertura || '08:00';
    const cierre   = field.hora_cierre   || '22:00';
    const allHoras = generateSlots(apertura, cierre);

    // Slots ya ocupados en esta cancha para la fecha
    const ocupados = await TimeSlot.findAll({
      where: { field_id: field.id, fecha, estado: 'ocupado' },
      attributes: ['hora'],
    });
    const ocupadosSet = new Set(ocupados.map(s => s.hora));

    // Solo mostrar slots en punto (HH:00) para no saturar la lista
    const libres = allHoras
      .filter(h => h.endsWith(':00') && !ocupadosSet.has(h) && !isPast(fecha, h, apertura))
      .map(hora => ({
        id:      buildSlotId(fecha, field.id, hora),
        hora,
        tipo:    field.deporte,
        precio:  field.precio_base,
        fieldId: field.id,
      }));

    if (libres.length) {
      result.push({ field, slots: libres });
    }
  }

  return result;
}

// ─────────────────────────────────────────────────────────────
//  Nuevo flujo: franja horaria → horas (con canchas) → cancha
// ─────────────────────────────────────────────────────────────

const FRANJAS = {
  manana: {
    title: '🌅 Mañana', rango: '09 a 13 hs', label: '🌅 Mañana (09–13 hs)',
    test: h => h >= 9 && h <= 13,
    horas: ['09:00', '10:00', '11:00', '12:00', '13:00'],
  },
  tarde: {
    title: '☀️ Tarde', rango: '14 a 18 hs', label: '☀️ Tarde (14–18 hs)',
    test: h => h >= 14 && h <= 18,
    horas: ['14:00', '15:00', '16:00', '17:00', '18:00'],
  },
  noche: {
    title: '🌙 Noche', rango: '19 a 02 hs', label: '🌙 Noche (19–02 hs)',
    test: h => h >= 19 || h <= 2,
    horas: ['19:00', '20:00', '21:00', '22:00', '23:00', '00:00', '01:00', '02:00'],
  },
};

/**
 * Una franja sigue disponible si tiene al menos una hora de inicio que NO pasó.
 * Para un día futuro siempre da true; para HOY descarta las franjas ya vencidas
 * según la hora del sistema (isPast trata la madrugada 00–02 como día siguiente).
 */
function franjaTieneFuturo(fecha, franja) {
  return franja.horas.some(h => !isPast(fecha, h));
}

const fechaCompact     = (fecha) => fecha.replace(/-/g, '');
const fechaFromCompact = (fc)    => `${fc.slice(0, 4)}-${fc.slice(4, 6)}-${fc.slice(6, 8)}`;
// Ordena horas con la madrugada (00–02) después de las 23
const horaSortKey      = (hora)  => { const h = parseInt(hora); return h <= 3 ? h + 24 : h; };

/**
 * Abrevia el nombre de una cancha para que quepan todas en la fila de WhatsApp.
 * - "Cancha 3" → "C3", "Pista 12" → "P12", "Fútbol 5" → "F5"
 * - Sin número: primeras 4 letras sin espacios ("Central" → "Cent").
 */
function abreviarCancha(nombre) {
  const n = String(nombre).trim();
  const m = n.match(/^(.*?)(\d+)\s*$/);      // texto opcional + número al final
  if (m) {
    const prefix = m[1].trim();
    const inicial = prefix ? prefix[0].toUpperCase() : 'C';
    return `${inicial}${m[2]}`;
  }
  return n.replace(/\s+/g, '').slice(0, 4) || n;
}

/**
 * Lista de canchas para la descripción de la fila (máx. 72 chars en WhatsApp).
 * 1) Nombres completos si entran (legible cuando son pocas).
 * 2) Abreviadas separadas por coma → TODAS visibles ("C1, C2, C3, C4").
 * 3) Último recurso: "N canchas".
 */
function formatCanchas(names) {
  if (!names.length) return '';
  const full = names.length === 1
    ? names[0]
    : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
  if (full.length <= 72) return full;

  const abbr = names.map(abreviarCancha).join(', ');
  if (abbr.length <= 72) return abbr;

  return `${names.length} canchas`;
}

/**
 * Agrupa las canchas disponibles por Deporte + Superficie y lista sus
 * identificadores. Formato (una línea, máx. 72 chars):
 *   "Futb Sint C1 C3 C5, Futb Natu C2 C4, Pade Sint C1 C2"
 * Cada cancha ya viene filtrada por disponibilidad.
 * @param {Array<{deporte,superficie,identificador,nombre}>} courts
 */
function formatCanchasAgrupadas(courts) {
  if (!courts.length) return '';
  const grupos = new Map();  // "Futb Sint" → ['C1','C3']
  for (const c of courts) {
    const sup = abbrSuperficie(c.superficie);
    const key = `${abbrDeporte(c.deporte)}${sup ? ' ' + sup : ''}`;
    if (!grupos.has(key)) grupos.set(key, []);
    grupos.get(key).push(c.identificador || abreviarCancha(c.nombre));
  }
  const partes = [...grupos.entries()].map(([k, ids]) => `${k} ${ids.join(' ')}`);
  const joined = partes.join(', ');
  return joined.length <= 72 ? joined : `${courts.length} canchas`;
}

/**
 * Horarios en punto con al menos una cancha libre para reservar `duracion` minutos.
 * Solo incluye la hora si TODOS los slots del turno están libres, dentro del
 * horario de la cancha, no pasados, y la cancha permite esa duración.
 * @returns {Object} { '09:00': [{ fieldId, nombre, deporte, precio }], ... }
 */
async function getAvailableByHour(fecha, complexId, duracion = 60, deporte = null) {
  const fields = await Field.findAll({
    where: { complex_id: complexId, activa: true },
    order: [['nombre', 'ASC']],
  });
  const paso = await intervaloDe(complexId);
  const byHour = {};

  for (const field of fields) {
    // Filtro por deporte (si se indicó)
    if (deporte && (field.deporte || 'otro') !== deporte) continue;
    // La cancha debe permitir esta duración
    if (!duracionesDe(field).includes(duracion)) continue;

    const apertura = field.hora_apertura || '08:00';
    // Ocupación real por rango (services/disponibilidad): valida el turno COMPLETO, no solo la hora de inicio
    const ocupados = await disp.intervalosOcupados(field, fecha);

    for (const hora of disp.inicios(field, duracion, paso)) {
      if (!disp.turnoLibre(field, ocupados, hora, duracion).ok || isPast(fecha, hora, apertura)) continue;
      (byHour[hora] ??= []).push({
        fieldId: field.id, nombre: field.nombre, deporte: field.deporte,
        superficie: field.superficie, identificador: field.identificador,
        precio: field.precio_base,
      });
    }
  }
  return byHour;
}

/**
 * Horarios OCUPADOS (para lista de espera): canchas que no se pueden reservar esa
 * hora+duración porque algún slot está tomado (pero el horario es válido y futuro).
 * @returns {Object} { '20:00': [{ fieldId, nombre, deporte, superficie, identificador }], ... }
 */
async function getOccupiedByHour(fecha, complexId, duracion = 60, deporte = null) {
  const fields = await Field.findAll({ where: { complex_id: complexId, activa: true }, order: [['nombre', 'ASC']] });
  const paso = await intervaloDe(complexId);
  const byHour = {};

  for (const field of fields) {
    if (deporte && (field.deporte || 'otro') !== deporte) continue;
    if (!duracionesDe(field).includes(duracion)) continue;

    const apertura = field.hora_apertura || '08:00';
    const ocupados = await disp.intervalosOcupados(field, fecha);

    for (const hora of disp.inicios(field, duracion, paso)) {
      // Dentro del horario y futuro, pero pisado (al menos en parte) por otra ocupación
      if (disp.turnoLibre(field, ocupados, hora, duracion).motivo !== 'ocupado' || isPast(fecha, hora, apertura)) continue;
      (byHour[hora] ??= []).push({
        fieldId: field.id, nombre: field.nombre, deporte: field.deporte,
        superficie: field.superficie, identificador: field.identificador,
      });
    }
  }
  return byHour;
}

// ─────────────────────────────────────────────────────────────
//  REST API handlers
// ─────────────────────────────────────────────────────────────

/** GET /api/chatbot/days */
async function getDays(_req, res) {
  return res.json({ ok: true, days: getNext8Days() });
}

/**
 * GET /api/chatbot/schedules/:day
 * :day = YYYY-MM-DD
 */
async function getSchedules(req, res) {
  try {
    const { day } = req.params;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      return res.status(400).json({ message: 'Formato de fecha inválido (usar YYYY-MM-DD).' });
    }

    const complexId = req.query.complex_id
      ? parseInt(req.query.complex_id)
      : getChatbotComplexId();

    const groups = await getAvailableSlotsGrouped(day, complexId);

    return res.json({
      ok:     true,
      fecha:  day,
      label:  formatFechaLabel(day),
      canchas: groups.map(g => ({
        field_id: g.field.id,
        nombre:   g.field.nombre,
        deporte:  g.field.deporte,
        slots:    g.slots,
      })),
    });
  } catch (err) {
    console.error('[chatbot.getSchedules]', err);
    return res.status(500).json({ message: 'Error al consultar horarios.' });
  }
}

/**
 * POST /api/chatbot/confirm
 * Body: { field_id, fecha, hora_inicio, nombre_cliente?, telefono_whatsapp? }
 * Crea Booking + actualiza TimeSlots en una transacción.
 */
async function confirmBooking(req, res) {
  const t = await sequelize.transaction();
  try {
    const {
      field_id,
      fecha,
      hora_inicio,
      duracion         = 60,
      nombre_cliente,
      telefono_whatsapp,
      metodo_pago      = 'efectivo',
      monto,
    } = req.body;

    if (!field_id || !fecha || !hora_inicio) {
      await t.rollback();
      return res.status(400).json({ message: 'field_id, fecha y hora_inicio son requeridos.' });
    }

    const field = await Field.findByPk(field_id, { transaction: t });
    if (!field) {
      await t.rollback();
      return res.status(404).json({ message: 'Cancha no encontrada.' });
    }

    // Filas que ocupa la reserva + control por rango completo (services/disponibilidad)
    const horasAReservar = disp.celdas(hora_inicio, Number(duracion));
    const hora_fin = addMinutes(hora_inicio, Number(duracion));
    await Field.findByPk(field_id, { transaction: t, lock: t.LOCK.UPDATE });
    const conflicto = await disp.conflictoReserva(field, fecha, hora_inicio, Number(duracion), { transaction: t });

    if (conflicto) {
      await t.rollback();
      const horas = conflicto.horas.join(', ');
      return res.status(409).json({
        message: `El horario ${horas} ya está ocupado. Elegí otro.`,
      });
    }

    // Crear booking
    const booking = await Booking.create({
      field_id,
      fecha,
      hora_inicio,
      hora_fin,
      duracion,
      nombre_cliente:   nombre_cliente || `WhatsApp ${(telefono_whatsapp || '').slice(-4)}`,
      telefono_cliente: telefono_whatsapp || null,
      metodo_pago,
      monto:            monto ?? field.precio_base,
      estado:           'confirmado',
      notas:            'Reserva realizada por WhatsApp',
      created_by:       null,
    }, { transaction: t });

    // Marcar slots como ocupados
    for (const hora of horasAReservar) {
      await TimeSlot.upsert(
        { field_id, fecha, hora, estado: 'ocupado', booking_id: booking.id },
        { transaction: t }
      );
    }

    await t.commit();
    return res.status(201).json({ ok: true, message: 'Turno confirmado.', booking_id: booking.id });

  } catch (err) {
    await t.rollback();
    console.error('[chatbot.confirmBooking]', err);
    return res.status(500).json({ message: 'Error al confirmar el turno.' });
  }
}

/**
 * POST /api/chatbot/cancel
 * Body: { booking_id, telefono_whatsapp? }
 * Libera los TimeSlots y marca el Booking como cancelado.
 */
async function cancelBooking(req, res) {
  const t = await sequelize.transaction();
  try {
    const { booking_id, telefono_whatsapp } = req.body;

    if (!booking_id) {
      await t.rollback();
      return res.status(400).json({ message: 'booking_id es requerido.' });
    }

    const booking = await Booking.findByPk(booking_id, {
      include: [
        { model: TimeSlot, as: 'timeSlots' },
        { model: Field, as: 'field', attributes: ['deporte', 'complex_id'] },
      ],
      transaction: t,
    });

    if (!booking) {
      await t.rollback();
      return res.status(404).json({ message: 'Reserva no encontrada.' });
    }
    if (booking.estado === 'cancelado') {
      await t.rollback();
      return res.status(409).json({ message: 'La reserva ya estaba cancelada.' });
    }
    const horasLiberadas = booking.timeSlots.map(s => s.hora);

    // Verificar que el número de WhatsApp coincida (solo si se proporciona)
    if (telefono_whatsapp && booking.telefono_cliente !== telefono_whatsapp) {
      await t.rollback();
      return res.status(403).json({ message: 'No podés cancelar una reserva de otro número.' });
    }

    // Liberar slots
    await Promise.all(
      booking.timeSlots.map(s =>
        s.update({ estado: 'libre', booking_id: null }, { transaction: t })
      )
    );

    await booking.update({ estado: 'cancelado' }, { transaction: t });
    await t.commit();

    // Lista de espera: avisar a los inscriptos por cada hora liberada.
    const complexId = booking.field?.complex_id;
    if (complexId) {
      for (const hora of horasLiberadas) {
        waitlist.notificarLiberado(complexId, { field_id: booking.field_id, fecha: booking.fecha, hora, deporte: booking.field?.deporte })
          .catch(err => console.error('[waitlist] notificar:', err.message));
      }
    }

    return res.json({ ok: true, message: 'Reserva cancelada correctamente.' });

  } catch (err) {
    await t.rollback();
    console.error('[chatbot.cancelBooking]', err);
    return res.status(500).json({ message: 'Error al cancelar la reserva.' });
  }
}

/** GET /api/chatbot/extras — botones CTA para mostrar tras confirmar */
async function getExtras(_req, res) {
  return res.json({
    ok: true,
    extras: [
      { id: 'web',        label: 'Visitar la web del club',  url: process.env.CLUB_WEB_URL        || 'https://jugahoy.com.ar' },
      { id: 'reglamento', label: 'Ver reglamento de uso',    url: process.env.CLUB_REGLAMENTO_URL || 'https://jugahoy.com.ar/reglamento' },
      { id: 'pago',       label: 'Pagar online',              url: process.env.CLUB_PAGO_URL       || 'https://jugahoy.com.ar/pagar' },
    ],
  });
}

// ─────────────────────────────────────────────────────────────
//  WhatsApp Webhook
// ─────────────────────────────────────────────────────────────

/**
 * Valida la firma X-Hub-Signature-256 que Meta envía en cada POST.
 * Es un HMAC-SHA256 del cuerpo CRUDO usando el App Secret (META_APP_SECRET).
 * Requiere que express.json haya guardado el buffer en req.rawBody (ver app.js).
 *
 * Si META_APP_SECRET no está configurado (ej. desarrollo), no se valida.
 */
function isValidSignature(req, appSecret) {
  if (!appSecret) return true;                     // sin secret → no validar (dev)

  const signature = req.get('x-hub-signature-256');
  if (!signature || !req.rawBody) return false;

  const expected = 'sha256=' + crypto
    .createHmac('sha256', appSecret)
    .update(req.rawBody)
    .digest('hex');

  // Comparación en tiempo constante (evita timing attacks)
  try {
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * GET /api/chatbot/webhook
 * Meta envía una petición GET para verificar el endpoint antes de activarlo.
 *
 * MULTI-TENANT: acepta el verify token de PLATAFORMA (.env) o el de CUALQUIER
 * club, para que cada club pueda dar de alta el mismo webhook con su token propio.
 */
async function verifyWebhook(req, res) {
  const mode      = req.query['hub.mode'];
  const token     = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode !== 'subscribe' || !token) return res.sendStatus(403);

  // 1) Token de plataforma
  if (process.env.META_WEBHOOK_VERIFY_TOKEN && token === process.env.META_WEBHOOK_VERIFY_TOKEN) {
    console.log('[WhatsApp] Webhook verificado (token de plataforma) ✓');
    return res.status(200).send(challenge);
  }

  // 2) Token propio de algún club
  try {
    const row = await ClubIntegration.findOne({
      where: { meta_webhook_verify_token: token, activo: true },
      attributes: ['club_id'],
    });
    if (row) {
      console.log(`[WhatsApp] Webhook verificado (club ${row.club_id}) ✓`);
      return res.status(200).send(challenge);
    }
  } catch (err) {
    console.error('[WhatsApp] verifyWebhook:', err.message);
  }

  return res.sendStatus(403);
}

/**
 * POST /api/chatbot/webhook
 * Recibe mensajes entrantes de WhatsApp y responde con mensajes interactivos.
 * Responde 200 inmediatamente (Meta requiere respuesta en < 5 s).
 */
async function handleWebhook(req, res) {
  const body  = req.body;
  const value = body?.entry?.[0]?.changes?.[0]?.value;

  // ── MULTI-TENANT: el número destino identifica al club ──
  // Meta incluye metadata.phone_number_id = el número del CLUB que recibió el mensaje.
  const phoneNumberId = value?.metadata?.phone_number_id;
  const clubId = await integrations.findClubIdByPhoneNumberId(phoneNumberId);
  const creds  = await integrations.getMetaCredentials(clubId);

  // Firma validada con el App Secret del club (o el de plataforma como fallback)
  if (!isValidSignature(req, creds.appSecret)) {
    console.warn('[WhatsApp] Webhook con firma inválida — rechazado.');
    return res.sendStatus(403);
  }

  res.sendStatus(200);   // ACK inmediato (Meta exige < 5 s)

  try {
    if (body.object !== 'whatsapp_business_account') return;

    const entry = value;
    const msg   = entry?.messages?.[0];
    // Meta también envía webhooks de "statuses" (entregado/leído) sin `messages`.
    if (!msg) {
      if (entry?.statuses) console.log('[WhatsApp] ← status:', entry.statuses[0]?.status);
      return;
    }

    if (!clubId) {
      console.warn(`[WhatsApp] Mensaje al número phone_number_id=${phoneNumberId} sin complejo asociado. ` +
        'Cargá ese número en la integración del complejo (Configuración → WhatsApp) para que responda su chatbot.');
      return;
    }
    // El número se mapeó a un complejo, pero sus credenciales NO son propias de ese
    // complejo (falta token / integración incompleta y el fallback de plataforma no
    // aplica). Responder acá usaría el número de otro complejo → NO se responde.
    if (!creds.configured || creds.source !== 'club') {
      // Se permite el fallback de plataforma solo si es el complejo del .env.
      const esComplejoEnv = process.env.CHATBOT_COMPLEX_ID && Number(clubId) === parseInt(process.env.CHATBOT_COMPLEX_ID);
      if (!(creds.configured && esComplejoEnv)) {
        console.warn(`[WhatsApp] Complejo ${clubId} (phone_number_id=${phoneNumberId}) con integración de WhatsApp incompleta ` +
          `(source=${creds.source}). No se responde para no usar el número de otro complejo. Completá el token en Configuración → WhatsApp.`);
        return;
      }
    }
    if (creds.expired) {
      console.warn(`[WhatsApp] Token vencido para el club ${clubId} — no se responde.`);
      return;
    }

    await procesarMensaje({ clubId, creds, origen: `phone_number_id=${phoneNumberId}` }, msg);
  } catch (err) {
    console.error('[chatbot.webhook]', err);
  }
}

/**
 * Procesa UN mensaje entrante ya enrutado a su complejo, sea cual sea el
 * proveedor (Meta Cloud API o Baileys). `msg` tiene el formato de Meta
 * (from, type, text.body | interactive.list_reply/button_reply); el adaptador
 * de Baileys convierte sus mensajes a ese formato. Las respuestas salen por
 * wa.sendMessage(payload, ctx.creds), que despacha al adaptador del proveedor
 * (services/chat/chatService.js).
 * @param {{clubId:number, creds:object, origen:string}} ctx
 */
async function procesarMensaje(ctx, msg) {
  try {
    const { clubId } = ctx;
    // Permisos por módulo del número: el chatbot es el módulo "reservas". Sin permiso no se procesa el evento.
    ctx.mod = await waModulos.permisosDe(clubId).catch(() => ({}));
    // Canal "WhatsApp Web" interno (chat de la aplicación): no pasa por el número de WhatsApp del
    // club, así que el permiso de módulos del número no aplica a las reservas.
    if (ctx.canal === 'web') ctx.mod = { ...ctx.mod, reservas: true };
    if (!ctx.mod.reservas) {
      console.warn(`[WhatsApp][módulos] mensaje entrante IGNORADO · club ${clubId} · módulo "reservas" no autorizado para este número`);
      return;
    }
    const send = p => wa.sendMessage(p, ctx.creds);

    const from    = msg.from;   // número WhatsApp del remitente
    const msgType = msg.type;

    // Auditoría del enrutamiento multi-tenant: qué número → qué complejo.
    const complejoNombre = (await Complex.findByPk(clubId, { attributes: ['nombre'] }).catch(() => null))?.nombre || '?';
    console.log(`[WhatsApp] ← ${ctx.origen} → complejo ${clubId} "${complejoNombre}" · de ${from} · tipo=${msgType}` +
      (msgType === 'text' ? ` · texto="${msg.text?.body}"` : ''));

    // Renueva la ventana de servicio de 24 h (define texto libre vs plantilla). Solo WhatsApp real:
    // el chat web no abre la ventana del número del club.
    if (ctx.canal !== 'web') waWindow.registrarInbound(clubId, from).catch(() => {});

    // ¿Responde a un pedido de confirmación de asistencia? (cualquier mensaje confirma;
    // "no"/"cancelar" cancela). "cancelar #N" sigue yendo al flujo de cancelación.
    const textoResp = msgType === 'text' ? (msg.text?.body || '') : '';
    if (!/^\s*cancelar\s+#\d+/i.test(textoResp)
      && await require('../services/recordatorioService').procesarRespuesta(ctx, from, textoResp)) return;

    // ── Mensaje de texto ───────────────────────────────────────
    if (msgType === 'text') {
      const raw  = msg.text?.body || '';
      const text = raw.toLowerCase().trim();

      // Cancelar reserva por texto: "cancelar #123"
      const cancelMatch = text.match(/^cancelar\s+#(\d+)$/i);
      if (cancelMatch) {
        pendingName.delete(from);
        await _handleTextCancel(ctx, from, parseInt(cancelMatch[1]));
        return;
      }

      // Selección numérica del menú principal (1 a 4; 5 y 6 si están las escuelas), igual que tocar la lista.
      if (['1', '2', '3', '4', ...(actividadesOn(ctx) ? ['5', '6'] : [])].includes(text)) {
        if (text === '1') { await _sendContactButton(ctx, from); return; }
        if (text === '2') { await _sendWebButton(ctx, from); return; }
        if (text === '3') { await _sendChatWeb(ctx, from); return; }       // Turnos por WhatsApp (chat web)
        if (text === '4') { await _sendMisTurnos(ctx, from); return; }     // Ver mis turnos (web)
        if (text === '5') { await _sendActividadesMenu(ctx, from); return; }
        await _sendMisActividades(ctx, from);                              // 6
        return;
      }

      // Saludos / palabras de menú → mostrar el menú de bienvenida.
      // OJO: NO arranca el flujo de turnos (eso solo pasa con "3. Turnos por WhatsApp", en el chat web).
      const resetWords = [
        'hola', 'hi', 'hello', 'buenas', 'buen dia', 'buen día', 'buenos dias', 'buenos días',
        'buenas tardes', 'buenas noches', 'reservar', 'reserva', 'turno', 'turnos',
        'inicio', 'menu', 'menú', 'volver', 'ola',
      ];
      if (resetWords.includes(text)) {
        pendingName.delete(from);
        await _sendWelcome(ctx, from);
        return;
      }

      // ¿Estábamos esperando el nombre del titular? → armar la confirmación
      if (pendingName.has(from)) {
        const nombre = raw.trim().replace(/\s+/g, ' ').slice(0, 80);
        if (nombre.length < 2) {
          await send({ to: from, type: 'text', text: { body: '⚠️ Escribí un nombre válido (nombre y apellido).' } });
          return;
        }
        const pend = pendingName.get(from);
        pend.name = nombre;
        pendingName.set(from, pend);

        const { fecha, fieldId, hora, duracion } = parseSlotId(pend.slotRaw);
        const field = await Field.findByPk(fieldId);
        const inicio = new Date(`${fecha}T${hora}:00`);
        await send(wa.buildConfirmMessage(from, {
          slotId:        pend.slotRaw,
          fechaLabel:    formatFechaLabel(fecha),
          hora,
          cancha:        nombreCancha(field?.identificador, field?.nombre) || `Cancha ${fieldId}`,
          nombre,
          duracionLabel: duracionLabel(duracion),
          aviso:         avisoAlReservar(inicio),   // política según cuánto falte
        }));
        return;
      }

      // "mis horarios" / "mis clases" / "mis torneos" → lo de esta persona en el club
      if (actividadesOn(ctx) && /\bmis?\s+(horarios?|clases?|torneos?|entrenamientos?|actividades)\b/.test(text)) {
        await _sendMisActividades(ctx, from);
        return;
      }
      // "escuela de tenis", "profesores de pádel", "torneos" → catálogo del club (por deporte)
      if (actividadesOn(ctx) && /escuela|profe|clase|torneo|entrenador|actividades/.test(text)) {
        await _sendActividades(ctx, from, actividades.deporteDeTexto(text), _tipoActividad(text));
        return;
      }

      // Cualquier otro texto no relacionado con turnos → saludo + menú
      await _sendWelcome(ctx, from);
      return;
    }

    // ── Respuesta de lista (eligió día o slot) ─────────────────
    if (msgType === 'interactive' && msg.interactive?.type === 'list_reply') {
      const replyId = msg.interactive.list_reply.id;

      // ── Opciones del menú de bienvenida ──
      // "Turnos por WhatsApp": abre el chat web (menu_turnos = botón de menús viejos ya enviados)
      if (replyId === 'menu_waweb' || replyId === 'menu_turnos') {
        await _sendChatWeb(ctx, from);
        return;
      }
      if (replyId === 'menu_web') {
        await _sendWebButton(ctx, from);
        return;
      }
      if (replyId === 'menu_contacto') {
        await _sendContactButton(ctx, from);
        return;
      }
      if (replyId === 'menu_misturnos') {
        await _sendMisTurnos(ctx, from);
        return;
      }
      // Botones viejos de 5/6 (mensajes ya enviados) con la opción apagada → menú principal
      if (!actividadesOn(ctx) && (replyId === 'menu_actividades' || replyId === 'menu_mishorarios' || replyId.startsWith('act_'))) {
        await _sendWelcome(ctx, from);
        return;
      }
      if (replyId === 'menu_actividades') {
        await _sendActividadesMenu(ctx, from);
        return;
      }
      if (replyId === 'menu_mishorarios') {
        await _sendMisActividades(ctx, from);
        return;
      }
      if (replyId.startsWith('act_')) {
        const dep = replyId.slice(4);
        await _sendActividades(ctx, from, dep === 'todos' ? null : dep);
        return;
      }

      if (replyId.startsWith('day_')) {
        // Eligió un día → mostrar el menú de DEPORTES (o saltar si hay uno solo)
        const fecha = replyId.replace('day_', '');
        await _sendSportsMenu(ctx, from, fecha);
        return;
      }

      if (replyId.startsWith('dep_')) {
        // Eligió un deporte → mostrar las franjas horarias
        const [fc, deporte] = replyId.replace('dep_', '').split('_');
        await _sendGroupsMenu(ctx, from, fechaFromCompact(fc), deporte);
        return;
      }

      if (replyId.startsWith('grp_')) {
        // Eligió una franja → mostrar el menú de duración
        const [fc, group, deporte] = replyId.replace('grp_', '').split('_');
        await _sendDurationMenu(ctx, from, fechaFromCompact(fc), group, deporte);
        return;
      }

      if (replyId.startsWith('dur_')) {
        // Eligió la duración → mostrar horas libres (franja + duración + deporte)
        const [fc, group, deporte, dur] = replyId.replace('dur_', '').split('_');
        await _sendHoursMenu(ctx, from, fechaFromCompact(fc), group, parseInt(dur), deporte);
        return;
      }

      if (replyId.startsWith('hrm_')) {
        // "Más horarios" (horarios cada 30 minutos que no entran en una sola lista)
        const [fc, group, deporte, dur, desde] = replyId.replace('hrm_', '').split('_');
        await _sendHoursMenu(ctx, from, fechaFromCompact(fc), group, parseInt(dur), deporte, parseInt(desde) || 0);
        return;
      }

      if (replyId.startsWith('hr_')) {
        // Eligió una hora → mostrar las canchas disponibles (hora + duración + deporte)
        const [fc, deporte, dur, hc] = replyId.replace('hr_', '').split('_');
        const hora = `${hc.slice(0, 2)}:${hc.slice(2)}`;
        await _sendCourtsMenu(ctx, from, fechaFromCompact(fc), hora, parseInt(dur), deporte);
        return;
      }

      // ── Lista de espera (módulo opcional) ──
      if (replyId.startsWith('wla_')) {
        // Toca un turno ocupado → queda anotado al instante (sin confirmar)
        if (!(await waitlist.moduloHabilitado(ctx.clubId))) {
          await send({ to: from, type: 'text', text: { body: 'ℹ️ La función de lista de espera no está disponible actualmente.' } });
          return;
        }
        const { fecha, fieldId, hora, duracion } = parseSlotId(replyId.replace('wla_', ''));
        const field = await Field.findByPk(fieldId, { attributes: ['nombre', 'identificador', 'deporte'] });
        const pend = pendingName.get(from);
        const { duplicado } = await waitlist.agregar(ctx.clubId, {
          field_id: fieldId, deporte: field?.deporte, fecha, hora, duracion,
          nombre: pend?.name || null, telefono: from,
        });
        const canchaLbl = nombreCancha(field?.identificador, field?.nombre) || `Cancha ${fieldId}`;
        await send({
          to: from, type: 'text',
          text: { body:
            (duplicado ? 'ℹ️ Ya estabas anotado en ' : '✅ Te agregamos a la lista de espera de ') +
            `*${canchaLbl}* · ${formatFechaLabel(fecha)} ${hora} hs.` },
        });
        // Tras anotar: ofrecer "Reservar otro" (re-muestra los ocupados restantes) o "Salir".
        const group = Object.keys(FRANJAS).find(g => FRANJAS[g].test(parseInt(hora)));
        const deporte = field?.deporte || 'otro';
        if (group) await _sendReservarOtroOSalir(ctx, from, { fecha, group, deporte, duracion });
        return;
      }

      if (replyId.startsWith('wl_')) {
        // Eligió "Lista de espera" → verificar módulo y mostrar turnos ocupados
        const [fc, group, deporte, dur] = replyId.replace('wl_', '').split('_');
        if (!(await waitlist.moduloHabilitado(ctx.clubId))) {
          await send({ to: from, type: 'text', text: { body: 'ℹ️ La función de lista de espera no está disponible actualmente.' } });
          return;
        }
        await _sendWaitlistMenu(ctx, from, fechaFromCompact(fc), group, parseInt(dur), deporte);
        return;
      }

      if (replyId.startsWith('slot_')) {
        // Eligió la cancha → pedir el nombre del titular antes de confirmar
        const slotRaw = replyId.replace('slot_', '');
        setPending(from, { slotRaw });
        await send({
          to: from, type: 'text',
          text: { body: '✍️ ¿A nombre de quién ponemos el turno?\nEscribí el *nombre y apellido* del titular.' },
        });
        return;
      }
    }

    // ── Reply button (confirmar o descartar) ───────────────────
    if (msgType === 'interactive' && msg.interactive?.type === 'button_reply') {
      const btnId = msg.interactive.button_reply.id;

      if (btnId.startsWith('confirm_')) {
        await _handleConfirm(ctx, from, btnId.replace('confirm_', ''));
        return;
      }

      if (btnId.startsWith('pago_')) {
        const [, bookingId, tipo] = btnId.split('_');           // pago_<id>_<complejo|sena|total>
        await _handlePago(ctx, from, Number(bookingId), tipo === 'sena' ? 'seña' : tipo);
        return;
      }

      if (btnId.startsWith('discard_')) {
        pendingName.delete(from);
        await send({
          to: from, type: 'text',
          text: { body: '❌ Reserva no realizada.\nEscribí *hola* para volver al menú cuando quieras.' },
        });
        return;
      }

      // Tras anotarse en la lista de espera: "Reservar otro" (re-mostrar los turnos
      // ocupados restantes) o "Salir".
      if (btnId.startsWith('wlmas_')) {
        if (!(await waitlist.moduloHabilitado(ctx.clubId))) {
          await send({ to: from, type: 'text', text: { body: 'ℹ️ La función de lista de espera no está disponible actualmente.' } });
          return;
        }
        const [fc, group, deporte, dur] = btnId.replace('wlmas_', '').split('_');
        await _sendWaitlistMenu(ctx, from, fechaFromCompact(fc), group, parseInt(dur), deporte);
        return;
      }
      if (btnId === 'wlsalir') {
        pendingName.delete(from);
        await send({
          to: from, type: 'text',
          text: { body: '👋 ¡Listo! Te avisamos si se libera alguno de tus turnos. Que tengas un buen día. Escribí *hola* cuando quieras volver.' },
        });
        return;
      }
    }

  } catch (err) {
    console.error('[chatbot.mensaje]', err);
  }
}

// ─────────────────────────────────────────────────────────────
//  Helpers internos del webhook
// ─────────────────────────────────────────────────────────────

/** Saludo según la hora de Argentina (robusto ante la TZ del server). */
function saludoActual() {
  const h = parseInt(new Intl.DateTimeFormat('es-AR', {
    hour: '2-digit', hour12: false, timeZone: 'America/Argentina/Buenos_Aires',
  }).format(new Date()), 10);
  if (h < 12) return 'Buen día';
  if (h < 20) return 'Buenas tardes';
  return 'Buenas noches';
}

/**
 * Interacción inicial: saludo amigable con el nombre del club + menú de 3 opciones.
 * El flujo de turnos NO arranca acá: se activa con "3. Turnos por WhatsApp" (chat web con el mismo motor).
 */
async function _sendWelcome(ctx, to) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const complex = await Complex.findByPk(ctx.clubId, { attributes: ['nombre'] });
  const nombre = complex?.nombre || 'nosotros';

  // Saludo simple (sin listar las opciones en el texto).
  await send({
    to, type: 'text',
    text: {
      body:
        `${saludoActual()}, gracias por comunicarte con *${nombre}* 👋\n\n` +
        `_Recordá tocar las opciones desplegables como "Ver Opciones"._`,
    },
  });

  // Lista interactiva con las mismas opciones numeradas (para tocar).
  await send(wa.buildRowsListMessage(to, {
    headerText:   'Menú principal',
    bodyText:     '¿En qué te podemos ayudar? Elegí una opción:',
    footerText:   nombre,
    button:       'Ver opciones',
    sectionTitle: 'Opciones',
    rows: [
      { id: 'menu_contacto',  title: '1. Comunicarse Cancha', description: 'Chateá directo con la cancha' },
      { id: 'menu_web',       title: '2. Turnos por la Web',  description: 'Reservá desde la web' },
      { id: 'menu_waweb',     title: '3. Turnos por WhatsApp', description: 'Sacá tu turno en el chat' },
      { id: 'menu_misturnos', title: '4. Ver mis turnos',     description: 'Consultá tus turnos agendados' },
      ...(actividadesOn(ctx) ? [
        { id: 'menu_actividades', title: '5. Escuelas y torneos', description: 'Escuelas, profesores y torneos' },
        { id: 'menu_mishorarios', title: '6. Mis clases/torneos', description: 'Tus horarios de escuela y torneos' },
      ] : []),
    ],
  }));
}

// ── Escuelas · profesores · torneos ───────────────────────────
const _tipoActividad = (t) => (/torneo/.test(t) ? 'torneos' : /profe|clase|entrenador/.test(t) ? 'profesores' : /escuela/.test(t) ? 'escuelas' : null);
const _fechaCorta = (f) => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}` : '');
const _money = (n) => `$${Number(n || 0).toLocaleString('es-AR')}`;
const _horariosTxt = (hs) => hs.map(h => `${h.dia} ${h.hora_inicio}–${h.hora_fin}`).join(', ');
const _corte = (s, max = 3800) => (s.length > max ? `${s.slice(0, max)}…\n\n_(ver todo en la web)_` : s);

/** Si el club tiene actividades de varios deportes, primero pregunta cuál. */
async function _sendActividadesMenu(ctx, to) {
  const cat = await actividades.catalogoComplejo(ctx.clubId);
  const deportes = [...new Set([...cat.escuelas.map(e => e.deporte), ...cat.torneos.map(t => t.deporte), ...cat.profesores.flatMap(p => p.deportes)])];
  if (deportes.length <= 1) return _sendActividades(ctx, to, null, null, cat);
  await wa.sendMessage(wa.buildRowsListMessage(to, {
    headerText: 'Escuelas y torneos', bodyText: '¿De qué deporte?', footerText: 'Elegí una opción',
    button: 'Ver deportes', sectionTitle: 'Deportes',
    rows: [
      ...deportes.slice(0, 9).map(d => ({ id: `act_${d}`, title: actividades.DEPORTE_LABEL[d] || d, description: 'Escuelas, profesores y torneos' })),
      { id: 'act_todos', title: 'Todos', description: 'Ver todo lo del club' },
    ],
  }), ctx.creds);
}

/**
 * Catálogo del club por WhatsApp: escuelas (categorías, cupos, horarios),
 * profesores y torneos (inscripción abierta / en juego), opcionalmente de un
 * deporte y/o de un solo tipo. Termina con el link a la web para inscribirse.
 */
async function _sendActividades(ctx, to, deporte = null, tipo = null, catalogo = null) {
  const send = p => wa.sendMessage(p, ctx.creds);
  // Solo los tipos cuyo módulo está autorizado para el número del club
  if (tipo && !ctx.mod?.[tipo]) return _sendWelcome(ctx, to);
  const cat = catalogo || await actividades.catalogoComplejo(ctx.clubId, deporte);
  const dl = deporte ? ` de ${(actividades.DEPORTE_LABEL[deporte] || deporte).toLowerCase()}` : '';
  const partes = [];
  if ((!tipo || tipo === 'escuelas') && ctx.mod?.escuelas) {
    partes.push(cat.escuelas.length
      ? `🏫 *Escuelas${dl}*\n` + cat.escuelas.map(e => [
        `• *${e.nombre}* (${e.deporte_label})${e.entrenadores.length ? ` — Prof. ${e.entrenadores.join(', ')}` : ''}`,
        ...e.categorias.map(c => `   ▸ ${c.nombre} (${c.edad_min}-${c.edad_max} años)${c.cuota_mensual ? ` · ${_money(c.cuota_mensual)}/mes` : ''} · ${c.cupos_libres ? `${c.cupos_libres} cupos` : 'sin cupos'}${c.horarios.length ? `\n     🕒 ${_horariosTxt(c.horarios)}` : ''}`),
      ].join('\n')).join('\n')
      : `🏫 No hay escuelas${dl} abiertas por ahora.`);
  }
  if ((!tipo || tipo === 'profesores') && ctx.mod?.profesores) {
    partes.push(cat.profesores.length
      ? `👨‍🏫 *Profesores${dl}*\n` + cat.profesores.map(p => `• ${p.nombre}${p.deportes.length ? ` (${p.deportes.map(d => actividades.DEPORTE_LABEL[d] || d).join(', ')})` : ''}`).join('\n')
      : `👨‍🏫 No hay profesores${dl} cargados.`);
  }
  if ((!tipo || tipo === 'torneos') && ctx.mod?.torneos) {
    const activos = cat.torneos.filter(t => actividades.TORNEO_ACTIVO.includes(t.estado));
    partes.push(activos.length
      ? `🏆 *Torneos${dl}*\n` + activos.map(t => `• *${t.nombre}* (${t.deporte_label}) · ${_fechaCorta(t.fecha_inicio)} al ${_fechaCorta(t.fecha_fin)}\n   ${t.inscripcion_abierta ? `✅ Inscripción abierta · ${t.cupos_libres} cupos${t.precio_inscripcion ? ` · ${_money(t.precio_inscripcion)}` : ''}` : t.estado === 'inscripcion' ? '⛔ Cupo completo' : '🎾 En juego'} · ${t.inscriptas} inscriptos`).join('\n')
      : `🏆 No hay torneos${dl} activos.`);
  }
  await send({ to, type: 'text', text: { body: _corte(partes.join('\n\n')) } });
  await send(webLinkText(to, frontendUrl(`/complejo/${ctx.clubId}/actividades${deporte ? `?deporte=${deporte}` : ''}`), {
    titulo: '📝 *Inscripciones*', intro: 'Mirá el detalle e inscribite desde la web:',
  }));
}

/** "Mis clases y torneos": alumnos a cargo, actividades como profesor e inscripciones, por su WhatsApp. */
async function _sendMisActividades(ctx, from) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const a = await actividades.actividadesPorTelefono(ctx.clubId, from);
  const partes = [];
  for (const al of (ctx.mod?.escuelas ? a.alumnos : [])) {
    partes.push(`🏫 *${al.nombre}* — ${al.escuela || 'Escuela'} · ${al.categoria}${al.estado === 'pendiente' ? ' _(pre‑inscripción pendiente)_' : ''}\n   🕒 ${al.horarios.length ? _horariosTxt(al.horarios) : 'horarios a confirmar'}`);
  }
  if (a.profesor && ctx.mod?.profesores) {
    for (const e of (ctx.mod?.escuelas ? a.profesor.escuelas : [])) {
      partes.push(`👨‍🏫 *${e.nombre}* (${e.deporte_label})\n` + (e.categorias.length
        ? e.categorias.map(c => `   ▸ ${c.nombre}: ${c.horarios.length ? _horariosTxt(c.horarios) : 'sin horarios'}`).join('\n')
        : '   (sin categorías asignadas)'));
    }
    for (const t of (ctx.mod?.torneos ? a.profesor.torneos : [])) partes.push(`🏆 *${t.nombre}*${t.rol ? ` — ${t.rol}` : ''} · ${_fechaCorta(t.fecha_inicio)} al ${_fechaCorta(t.fecha_fin)}`);
  }
  for (const t of (ctx.mod?.torneos ? a.torneos : [])) partes.push(`🏆 *${t.nombre}* (jugador) · ${_fechaCorta(t.fecha_inicio)} al ${_fechaCorta(t.fecha_fin)}${t.pago === 'pendiente' ? ' · inscripción a pagar' : ''}`);
  await send({ to: from, type: 'text', text: { body: partes.length
    ? _corte(`📋 *Tus clases y torneos*\n\n${partes.join('\n\n')}`)
    : 'ℹ️ No encontramos escuelas, clases ni torneos asociados a este número en el club.\nEscribí *5* para ver las escuelas y torneos disponibles.' } });
}

/**
 * "Ver mis turnos": lista los turnos del jugador unificando ambos canales
 * (web + WhatsApp), buscando por su número de WhatsApp y por su cuenta.
 * Muestra fecha/hora, cancha, complejo, estado y cómo cancelar cada uno.
 */
/**
 * Próximos turnos de un teléfono EN UN COMPLEJO (única consulta: chatbot y web de turnos).
 * Identifica igual que el chatbot: últimos 10 dígitos de bookings.telefono_cliente (formato-agnóstico)
 * o la cuenta vinculada a ese número. Aislado por complejo (fields.complex_id).
 */
async function turnosProximos(from, { complexId, limite = 10 } = {}) {
  const sig = telSignificativo(from);
  const cuenta = await cuentaPorTelefono(from);
  const orConds = [];
  if (sig) orConds.push({ telefono_cliente: { [Op.like]: `%${sig}%` } });
  if (cuenta) orConds.push({ user_id: cuenta.id });
  if (!orConds.length) return [];
  return Booking.findAll({
    where: {
      [Op.or]:  orConds,
      estado:   { [Op.notIn]: ['cancelado', 'rechazado'] },
      fecha:    { [Op.gte]: todayAR() },   // próximos (activos)
    },
    include: [{
      model: Field, as: 'field', required: true,
      where: { complex_id: Number(complexId) },
      attributes: ['nombre', 'identificador', 'deporte', 'superficie'],
      include: [{ model: Complex, as: 'complex', attributes: ['nombre'] }],
    }],
    order: [['fecha', 'ASC'], ['hora_inicio', 'ASC']],
    limit: limite,
  });
}

/**
 * Opción 4 · "Ver mis turnos".
 *  - WhatsApp: botón "Ver mis turnos" hacia la web de turnos, identificado con ESTE número
 *    (token firmado, el mismo del chat de turnos): muestra solo los turnos de ese número en este complejo.
 *  - Chat web: la lista en el chat (ya está en la web).
 */
async function _sendMisTurnos(ctx, from) {
  const send = p => wa.sendMessage(p, ctx.creds);
  if (ctx.canal !== 'web') {
    const token = require('../services/chat/webChatService').tokenAcceso(ctx.clubId, from);
    await send({
      recipient_type: 'individual', to: from, type: 'interactive',
      interactive: {
        type: 'cta_url',
        header: { type: 'text', text: '📋 Tus turnos' },
        body: { text: 'Consultá tus próximos turnos en la web, con este mismo número.' },
        action: { name: 'cta_url', parameters: { display_text: 'Ver mis turnos', url: frontendUrl(`mis-turnos/${ctx.clubId}?t=${encodeURIComponent(token)}`) } },
      },
    });
    return;
  }
  const turnos = await turnosProximos(from, { complexId: ctx.clubId });

  if (!turnos.length) {
    await send({
      to: from, type: 'text',
      text: { body: '📭 No tenés turnos próximos.\n\nEscribí *hola* para volver al menú y sacar uno nuevo.' },
    });
    return;
  }

  const ESTADO = {
    confirmado:     '🟡 Asignado',
    pendiente:      '🟠 Pendiente',
    pendiente_pago: '🟠 Pendiente de pago',
    no_asistido:    '🔴 No asistió',
  };

  const bloques = turnos.map(t => {
    const cancha  = nombreCancha(t.field?.identificador, t.field?.nombre);
    const complejo = t.field?.complex?.nombre || '';
    return (
      `🗓️ *${formatFechaLabel(t.fecha)}* · ${t.hora_inicio}→${t.hora_fin}\n` +
      `🏟️ ${cancha}${complejo ? ` — ${complejo}` : ''}\n` +
      `${ESTADO[t.estado] || t.estado}\n` +
      `Para cancelar: *cancelar #${t.id}*`
    );
  });

  await send({
    to: from, type: 'text',
    text: {
      body:
        `📋 *Tus próximos turnos* (${turnos.length})\n\n` +
        bloques.join('\n\n────────\n\n') +
        `\n\nEscribí *hola* para volver al menú (comunicarte con la cancha o sacar otro turno).`,
    },
  });
}

/**
 * Payload de un link "web" como TEXTO (no como botón cta_url).
 *
 * Motivo: los botones cta_url de WhatsApp SIEMPRE abren el navegador interno
 * (WebView). Enviando el link como texto, WhatsApp respeta la preferencia del
 * usuario y abre el navegador EXTERNO del dispositivo (Safari/Chrome/Edge);
 * si igual se abre adentro, se le indica cómo abrirlo afuera.
 */
function webLinkText(to, webUrl, { titulo = '🌐 *Ver la web*', intro = 'Entrá desde acá:' } = {}) {
  return {
    to,
    type: 'text',
    text: {
      preview_url: true,   // muestra la vista previa del link
      body:
        `${titulo}\n\n` +
        `${intro}\n${webUrl}\n\n` +
        `_Consejo: si el link se abre dentro de WhatsApp, tocá el menú *⋮* (arriba a la derecha) y elegí *"Abrir en el navegador"*._`,
    },
  };
}

/**
 * "Turnos por la Web" (menú): envía el link como texto para abrir el navegador
 * externo. Destino: link de invitación del complejo (+ teléfono) o home.
 */
async function _sendWebButton(ctx, to) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const complex = await Complex.findByPk(ctx.clubId, { attributes: ['link_invitacion'] });
  const telParam = encodeURIComponent(to);
  const webUrl = complex?.link_invitacion
    ? `${complex.link_invitacion}${complex.link_invitacion.includes('?') ? '&' : '?'}tel=${telParam}`
    : 'https://www.jugahoyweb.com';

  await send(webLinkText(to, webUrl, { titulo: '🌐 *Turnos por la Web*', intro: 'Reservá desde acá:' }));
}

/** Botón "Comunicate con la cancha": chat con el número configurado (o aviso si no hay). */
/**
 * Opción 3 · "Turnos por WhatsApp" (chat de turnos de la web, mismo motor).
 *  - Dentro del chat web: arranca directamente el flujo de turnos ("¿Qué día querés jugar?").
 *  - En WhatsApp: botón nativo "Abrir chat" (sin URL a la vista). Lleva un token firmado con ESTE
 *    número de WhatsApp (`to`) y el complejo: el chat se abre ya identificado, sin login ni pedir el
 *    teléfono, y retoma la conversación si existe (services/chat/webChatService). WhatsApp no permite
 *    abrir una pantalla sin que la persona toque: un toque es el mínimo posible.
 */
async function _sendChatWeb(ctx, to) {
  pendingName.delete(to);
  if (ctx.canal === 'web') { await _sendDaysMenu(ctx, to); return; }
  const token = require('../services/chat/webChatService').tokenAcceso(ctx.clubId, to);
  const complex = await Complex.findByPk(ctx.clubId, { attributes: ['nombre'] });
  await wa.sendMessage({
    recipient_type: 'individual', to, type: 'interactive',
    interactive: {
      type: 'cta_url',
      header: { type: 'text', text: '💬 Turnos por WhatsApp' },
      body: { text: `Sacá tu turno en el chat de ${complex?.nombre || 'la cancha'}, con este mismo número y sin registrarte.` },
      action: { name: 'cta_url', parameters: { display_text: 'Abrir chat', url: frontendUrl(`chat-turnos/${ctx.clubId}?t=${encodeURIComponent(token)}`) } },
    },
  }, ctx.creds);
}

async function _sendContactButton(ctx, to) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const complex = await Complex.findByPk(ctx.clubId, { attributes: ['whatsapp_contacto'] });
  if (complex?.whatsapp_contacto) {
    await send(wa.buildContactCanchaMessage(to, complex.whatsapp_contacto));
  } else {
    await send({
      to, type: 'text',
      text: { body: 'ℹ️ La cancha todavía no configuró un número de contacto directo.' },
    });
  }
}

async function _sendDaysMenu(ctx, to) {
  const send = p => wa.sendMessage(p, ctx.creds);

  // Bloqueo por inasistencias: se avisa al INICIO del flujo (no al confirmar).
  // Lista global de incumplidos: sin Mercado Pago → contactar a la cancha;
  // con Mercado Pago → puede seguir, pero el turno se paga online.
  const acceso = await accesoReserva(ctx.clubId, { telefono: to });
  if (acceso.blocked) {
    await send({ to, type: 'text', text: { body: `⛔ ${acceso.mensaje}` } });
    if (acceso.whatsapp) await send(wa.buildContactCanchaMessage(to, acceso.whatsapp));
    return;
  }
  if (acceso.soloPagoOnline) {
    await send({ to, type: 'text', text: { body: `⚠️ ${acceso.mensaje}\n\nPodés seguir: al confirmar te enviamos el link de pago.` } });
    if (acceso.whatsapp) await send(wa.buildContactCanchaMessage(to, acceso.whatsapp));
  }

  await send(wa.buildDaysListMessage(to, getNext8Days()));
}

/**
 * Menú de DEPORTES disponibles en el complejo (paso posterior a elegir el día).
 *  - Si hay más de un deporte → muestra el menú de selección.
 *  - Si hay exactamente uno → omite el paso y sigue directo a las franjas.
 */
async function _sendSportsMenu(ctx, to, fecha) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const deportes = await getDeportesComplejo(ctx.clubId);

  if (!deportes.length) {
    await send({ to, type: 'text', text: { body: '😔 Este complejo todavía no tiene canchas activas.' } });
    return;
  }
  // Un solo deporte → saltear el filtro y continuar con las franjas.
  if (deportes.length === 1) {
    await _sendGroupsMenu(ctx, to, fecha, deportes[0]);
    return;
  }

  const fc = fechaCompact(fecha);
  const rows = deportes.map(d => ({
    id:          `dep_${fc}_${d}`,
    title:       `${depEmoji(d)} ${labelDeporte(d)}`.substring(0, 24),
    description: 'Ver turnos de este deporte',
  }));

  await send(wa.buildRowsListMessage(to, {
    headerText:   `🏅 ${formatFechaLabel(fecha)}`,
    bodyText:     '¿Qué deporte querés jugar?',
    footerText:   'JugaHoy — Reservas deportivas',
    button:       'Ver deportes',
    sectionTitle: 'Deportes disponibles',
    rows,
  }));
}

/**
 * Menú de franjas horarias (mañana / tarde / noche) para una fecha + deporte.
 * Si la fecha es HOY, se deshabilitan automáticamente las franjas ya pasadas
 * (solo se muestran las que todavía tienen horarios futuros).
 */
async function _sendGroupsMenu(ctx, to, fecha, deporte) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const fc = fechaCompact(fecha);
  const dep = deporte || '';

  const rows = Object.entries(FRANJAS)
    .filter(([, franja]) => franjaTieneFuturo(fecha, franja))
    .map(([key, franja]) => ({
      id:          `grp_${fc}_${key}_${dep}`,
      title:       franja.title,
      description: franja.rango,
    }));

  // Todas las franjas del día ya pasaron → ofrecer elegir otro día.
  if (!rows.length) {
    await send({
      to, type: 'text',
      text: { body: `😔 Ya no quedan horarios disponibles para el ${formatFechaLabel(fecha)}.\nElegí otro día:` },
    });
    await _sendDaysMenu(ctx, to);
    return;
  }

  const depTxt = deporte ? ` · ${depEmoji(deporte)} ${labelDeporte(deporte)}` : '';
  await send(wa.buildRowsListMessage(to, {
    headerText:   `🕐 ${formatFechaLabel(fecha)}${depTxt}`.substring(0, 60),
    bodyText:     '¿En qué franja horaria querés jugar?',
    footerText:   'JugaHoy — Reservas deportivas',
    button:       'Ver franjas',
    sectionTitle: 'Franjas horarias',
    rows,
  }));
}

/** Menú de duración del turno (1 h / 1½ h / 2 h) para una franja + deporte */
async function _sendDurationMenu(ctx, to, fecha, group, deporte) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const franja = FRANJAS[group];
  const fc = fechaCompact(fecha);
  const dep = deporte || '';
  // Solo las duraciones habilitadas por alguna cancha activa (del deporte elegido)
  const ofrecidas = await duracionesOfrecidas(ctx.clubId, deporte || null);
  const rows = (ofrecidas.length ? ofrecidas : [60]).map(min => ({
    id:          `dur_${fc}_${group}_${dep}_${min}`,
    title:       duracionLabel(min),
    description: `Turno de ${min} minutos`,
  }));
  await send(wa.buildRowsListMessage(to, {
    headerText:   `⏱️ ${formatFechaLabel(fecha)} · ${franja?.label || ''}`.substring(0, 60),
    bodyText:     '¿Cuánto tiempo querés jugar?',
    footerText:   'Elegí la duración del turno',
    button:       'Ver duraciones',
    sectionTitle: 'Duración del turno',
    rows,
  }));
}

/** Menú de horas libres dentro de una franja+duración+deporte, con sus canchas */
async function _sendHoursMenu(ctx, to, fecha, group, duracion, deporte, desde = 0) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const franja = FRANJAS[group];
  if (!franja) return _sendGroupsMenu(ctx, to, fecha, deporte);
  const dep = deporte || '';

  const byHour = await getAvailableByHour(fecha, ctx.clubId, duracion, deporte);
  const horas  = Object.keys(byHour)
    .filter(h => franja.test(parseInt(h)))
    .sort((a, b) => horaSortKey(a) - horaSortKey(b));

  // Horarios OCUPADOS en la franja → habilitan la opción de lista de espera.
  const occByHour = await getOccupiedByHour(fecha, ctx.clubId, duracion, deporte);
  const hayOcupados = Object.keys(occByHour).some(h => franja.test(parseInt(h)));

  const fc = fechaCompact(fecha);
  const waitlistRow = {
    id:          `wl_${fc}_${group}_${dep}_${duracion}`,
    title:       '📋 Lista de espera',
    description: 'Anotarte en turnos ocupados y avisarte si se liberan',
  };

  if (!horas.length) {
    // Sin horarios libres: si hay ocupados, ofrecer solo la lista de espera.
    if (hayOcupados) {
      await send(wa.buildRowsListMessage(to, {
        headerText:   `⏰ ${formatFechaLabel(fecha)} · ${franja.label}`.substring(0, 60),
        bodyText:     `😔 No hay horarios de ${duracionLabel(duracion)} libres en la franja ${franja.label}, pero podés anotarte en la lista de espera de los turnos ocupados.`,
        footerText:   `Duración: ${duracionLabel(duracion)}`,
        button:       'Ver opciones',
        sectionTitle: 'Opciones',
        rows:         [waitlistRow],
      }));
      return;
    }
    await send({
      to, type: 'text',
      text: { body: `😔 No hay horarios de ${duracionLabel(duracion)} libres en la franja ${franja.label} para el ${formatFechaLabel(fecha)}.\nProbá con otra duración:` },
    });
    await _sendDurationMenu(ctx, to, fecha, group, deporte);
    return;
  }

  let rows = horas.map(hora => ({
    id:          `hr_${fc}_${dep}_${duracion}_${hora.replace(':', '')}`,
    title:       `${hora} hs`,
    // Canchas libres agrupadas por deporte + superficie (ej. "Futb Sint C1 C3")
    description: formatCanchasAgrupadas(byHour[hora]),
  }));
  // Máximo 10 filas por lista (WhatsApp). Con horarios cada 30' pueden ser más: "Más horarios" pagina.
  const extras = hayOcupados ? 1 : 0;
  const inicio = Math.min(Math.max(0, desde), Math.max(0, rows.length - 1));
  const lugar = 10 - extras;
  const hayMas = rows.length - inicio > lugar;
  const pagina = rows.slice(inicio, inicio + (hayMas ? lugar - 1 : lugar));
  rows = [
    ...pagina,
    ...(hayMas ? [{ id: `hrm_${fc}_${group}_${dep}_${duracion}_${inicio + pagina.length}`, title: '➡️ Más horarios', description: `Desde las ${horas[inicio + pagina.length]} hs` }] : []),
    ...(hayOcupados ? [waitlistRow] : []),
  ];

  await send(wa.buildRowsListMessage(to, {
    headerText:   `⏰ ${formatFechaLabel(fecha)} · ${franja.label}`.substring(0, 60),
    bodyText:     `Turnos de ${duracionLabel(duracion)}. Elegí un horario (se indican las canchas libres)${hayOcupados ? ' o anotate en lista de espera' : ''}:`,
    footerText:   `Duración: ${duracionLabel(duracion)}`,
    button:       'Ver horarios',
    sectionTitle: 'Horarios disponibles',
    rows,
  }));
}

/**
 * Menú de lista de espera: turnos ocupados de una franja+duración+deporte.
 * Cada turno se anota en la lista de espera al tocarlo (sin paso de confirmación).
 * Excluye turnos vencidos y los que el usuario ya tiene anotados.
 */
async function _sendWaitlistMenu(ctx, to, fecha, group, duracion, deporte) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const franja = FRANJAS[group];
  if (!franja) return _sendGroupsMenu(ctx, to, fecha, deporte);

  // Borra automáticamente las inscripciones vencidas del complejo.
  await waitlist.limpiarVencidos(ctx.clubId).catch(() => {});
  // Turnos que el usuario YA tiene en lista de espera (para no repetirlos).
  const yaAnotado = await waitlist.slotsActivosDeTelefono(ctx.clubId, to).catch(() => new Set());

  const occByHour = await getOccupiedByHour(fecha, ctx.clubId, duracion, deporte);
  const horas = Object.keys(occByHour)
    .filter(h => franja.test(parseInt(h)))
    .sort((a, b) => horaSortKey(a) - horaSortKey(b));

  // Una fila por turno ocupado (excluye los que el usuario ya anotó). Máx. 10.
  const rows = [];
  for (const hora of horas) {
    for (const c of occByHour[hora]) {
      if (yaAnotado.has(`${c.fieldId}_${fecha}_${hora}`)) continue;
      rows.push({
        id:          `wla_${buildSlotId(fecha, c.fieldId, hora, duracion)}`,
        title:       `${hora} · ${nombreCancha(c.identificador, c.nombre)}`.substring(0, 24),
        description: `${tipoCanchaCompleto(c.deporte, c.superficie)} · ocupado`.substring(0, 72),
      });
      if (rows.length >= 10) break;
    }
    if (rows.length >= 10) break;
  }

  // Sin turnos ocupados para anotarse → avisar y salir.
  if (!rows.length) {
    await send({ to, type: 'text', text: { body: '✅ No quedan turnos ocupados para anotarte en esa franja. Escribí *hola* para volver al menú.' } });
    return;
  }

  await send(wa.buildRowsListMessage(to, {
    headerText:   `📋 Lista de espera · ${franja.label}`.substring(0, 60),
    bodyText:     'Tocá un turno ocupado para anotarte en la lista de espera. Podés tocar varios; cada uno queda anotado al instante. Te avisamos si se libera alguno.',
    footerText:   'Escribí *hola* cuando termines',
    button:       'Ver turnos ocupados',
    sectionTitle: 'Turnos ocupados',
    rows,
  }));
}

/** Menú de canchas disponibles para una hora + duración + deporte concretos */
async function _sendCourtsMenu(ctx, to, fecha, hora, duracion, deporte) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const byHour = await getAvailableByHour(fecha, ctx.clubId, duracion, deporte);
  const courts = byHour[hora] || [];

  if (!courts.length) {
    await send({
      to, type: 'text',
      text: { body: `⚠️ El horario ${hora} hs ya no tiene canchas libres para ${duracionLabel(duracion)}. Elegí otro:` },
    });
    await _sendGroupsMenu(ctx, to, fecha, deporte);
    return;
  }

  const rows = courts.map(c => ({
    id:          `slot_${buildSlotId(fecha, c.fieldId, hora, duracion)}`,
    // "Cancha 1" (un solo nombre, sin abreviar ni duplicar)
    title:       nombreCancha(c.identificador, c.nombre).substring(0, 24),
    // Descripción completa: "$4.000/hr · Fútbol Sintético"
    description: `$${Number(c.precio || 0).toLocaleString('es-AR')}/hr · ${tipoCanchaCompleto(c.deporte, c.superficie)}`,
  }));

  await send(wa.buildRowsListMessage(to, {
    headerText:   `🏟️ ${formatFechaLabel(fecha)} · ${hora} hs (${duracionLabel(duracion)})`.substring(0, 60),
    bodyText:     'Elegí la cancha para tu turno:',
    footerText:   'Después te pido el nombre',
    button:       'Ver canchas',
    sectionTitle: 'Canchas disponibles',
    rows,
  }));
}

/**
 * Pregunta si anotarse en otro turno o salir (tras agregarse a la lista de espera).
 * "Reservar otro" re-muestra los turnos ocupados restantes de la misma franja/deporte
 * (el recién agregado ya no aparece). Requiere el contexto para poder re-mostrarlos.
 */
async function _sendReservarOtroOSalir(ctx, to, wctx) {
  const fc = fechaCompact(wctx.fecha);
  const masId = `wlmas_${fc}_${wctx.group}_${wctx.deporte || ''}_${wctx.duracion}`;
  await wa.sendMessage({
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: '¿Querés anotarte en otro turno ocupado o salir para finalizar la conversación?' },
      action: {
        buttons: [
          { type: 'reply', reply: { id: masId,     title: '🔁 Reservar otro' } },
          { type: 'reply', reply: { id: 'wlsalir', title: '👋 Salir' } },
        ],
      },
    },
  }, ctx.creds);
}

async function _sendSchedulesMenu(ctx, to, fecha) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const groups = await getAvailableSlotsGrouped(fecha, ctx.clubId);

  if (!groups.length) {
    await send({
      to, type: 'text',
      text: { body: `😔 No hay horarios disponibles para el ${formatFechaLabel(fecha)}.\nElegí otro día:` },
    });
    await _sendDaysMenu(ctx, to);
    return;
  }

  const sections = groups.map(g => ({
    title: g.field.nombre,
    rows:  g.slots,
  }));

  await send(wa.buildSchedulesListMessage(to, formatFechaLabel(fecha), sections));
}

async function _handleConfirm(ctx, from, slotRaw) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const { fecha, fieldId, hora, duracion } = parseSlotId(slotRaw);
  // Nombre del titular ingresado por el usuario (fallback si se perdió el estado)
  const pend = pendingName.get(from);
  const nombreTitular = pend?.name || `WhatsApp ${from.slice(-4)}`;

  const t = await sequelize.transaction();
  let booking, field, complex, hora_fin, monto;
  try {
    // Lock de la CANCHA: serializa las confirmaciones simultáneas de la misma cancha (WhatsApp y chat
    // web). Sin esto, si el horario todavía no tenía fila en time_slots, dos confirmaciones pasaban el
    // control de "ocupado" y el upsert de la segunda pisaba a la primera (doble reserva).
    field = await Field.findByPk(fieldId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!field) {
      await t.rollback();
      await send({ to: from, type: 'text', text: { body: '⚠️ Cancha no encontrada.' } });
      return;
    }

    // Bloqueo por reiteradas inasistencias (2 en un mes / 3 en 2+ meses).
    const acceso = await accesoReserva(ctx.clubId, { telefono: from });
    ctx.soloPagoOnline = acceso.soloPagoOnline;
    if (acceso.blocked) {
      await t.rollback();
      pendingName.delete(from);
      await send({ to: from, type: 'text', text: { body: `⛔ ${acceso.mensaje}` } });
      const contacto = field.whatsapp_contacto || acceso.whatsapp;
      if (contacto) await send(wa.buildContactCanchaMessage(from, contacto));
      return;
    }

    // Filas de time_slots que ocupa la reserva y su fin real (09:30 + 90' → 11:00)
    const horasAReservar = disp.celdas(hora, duracion);
    hora_fin = addMinutes(hora, duracion);

    // Disponibilidad en tiempo real por RANGO completo (con la cancha bloqueada arriba): duración habilitada,
    // dentro del horario de la cancha y sin pisar ninguna otra ocupación (aunque empiece a otra hora)
    const enHorario = duracionesDe(field).includes(duracion) && disp.turnoLibre(field, [], hora, duracion).ok;
    const conflicto = enHorario ? await disp.conflictoReserva(field, fecha, hora, duracion, { transaction: t }) : true;

    if (conflicto) {
      await t.rollback();
      await send({
        to: from, type: 'text',
        text: { body: '⚠️ Ese horario acaba de ser reservado. Elegí otro:' },
      });
      await _sendGroupsMenu(ctx, from, fecha, field?.deporte);
      return;
    }

    // Monto según duración: precios_por_duracion o precio_base proporcional
    const precios = field.precios_por_duracion || {};
    monto = precios[String(duracion)] != null
      ? parseFloat(precios[String(duracion)])
      : parseFloat(field.precio_base || 0) * (duracion / 60);

    // Si el WhatsApp pertenece a una cuenta, vincular la reserva a ese usuario
    // (así aparece en su "Mis turnos" de la web y se mantiene la trazabilidad).
    const cuenta = await cuentaPorTelefono(from, t);

    booking = await Booking.create({
      field_id:         fieldId,
      fecha,
      hora_inicio:      hora,
      hora_fin,
      duracion,
      nombre_cliente:   nombreTitular,
      telefono_cliente: from,
      metodo_pago:      'efectivo',
      tipo_pago:        'complejo',   // si elige pagar con MercadoPago se actualiza (ver _handlePago)
      monto,
      // Incumplido (lista global) en complejo con Mercado Pago: queda pendiente hasta que pague online
      estado:           ctx.soloPagoOnline ? 'pendiente_pago' : 'confirmado',
      notas:            'Reserva por WhatsApp',
      user_id:          cuenta?.id || null,
      created_by:       null,
    }, { transaction: t });

    for (const h of horasAReservar) {
      await TimeSlot.upsert(
        { field_id: fieldId, fecha, hora: h, estado: 'ocupado', booking_id: booking.id },
        { transaction: t }
      );
    }

    // ── Traza en "Operaciones" (mismo mecanismo que la PWA, origen 'chatbot') ──
    // La fecha/hora exacta la guarda Operation.fecha (defaultValue NOW).
    const canchaLbl = nombreCancha(field.identificador, field.nombre);
    await Operation.create({
      complex_id:  ctx.clubId,
      tipo:        'reserva',
      origen:      'chatbot',
      descripcion: `Reserva por WhatsApp: ${nombreTitular} — ${fecha} ${hora}→${hora_fin} (${duracion}min) · ${canchaLbl}`,
      agenda_id:   booking.id,
      monto:       monto || 0,
    }, { transaction: t });

    // ── Notificación in-app al dueño del complejo (como la PWA) ──
    complex = await Complex.findByPk(ctx.clubId, {
      attributes: ['owner_id', 'nombre', 'link_invitacion', 'whatsapp_contacto'],
      transaction: t,
    });
    if (complex?.owner_id) {
      await Notification.create({
        user_id:    complex.owner_id,
        tipo:       'nueva_reserva',
        titulo:     '🔔 Nueva reserva por WhatsApp',
        mensaje:    `${nombreTitular} reservó ${canchaLbl} el ${fecha} de ${hora} a ${hora_fin} (${duracion} min) desde el chatbot.`,
        booking_id: booking.id,
      }, { transaction: t });
    }

    await t.commit();
    pendingName.delete(from);   // limpiar el estado de "esperando nombre"

    // Log de auditoría de la acción crítica
    console.log(`[audit] chatbot RESERVA booking#${booking.id} complejo=${ctx.clubId} cancha=${field.identificador || field.nombre} ${fecha} ${hora}-${hora_fin} tel=${from} @ ${new Date().toISOString()}`);

  } catch (err) {
    // Solo revertir si la transacción sigue activa (evita el error engañoso
    // "cannot be rolled back ... state: commit" cuando falla algo post-commit).
    if (!t.finished) await t.rollback();
    console.error('[chatbot._handleConfirm]', err);
    await send({
      to: from, type: 'text',
      text: { body: '⚠️ Hubo un error al confirmar. Intentalo de nuevo.' },
    });
    return;
  }

  // ── Push al dueño del complejo (best-effort, mismo mecanismo que la PWA) ──
  if (complex?.owner_id) {
    notifService.sendToUserAsync(complex.owner_id, {
      tipo:   'reserva',
      titulo: '🔔 Nueva reserva por WhatsApp',
      body:   `${nombreTitular} reservó ${nombreCancha(field.identificador, field.nombre)} el ${fecha} ${hora}–${hora_fin}.`,
      url:    '/dashboard',
      data:   { cancha_id: field.id, cancha_nombre: field.nombre, fecha, hora, booking_id: booking.id },
    });
    console.log(`[audit] chatbot NOTIFICACION push→owner#${complex.owner_id} booking#${booking.id} @ ${new Date().toISOString()}`);
  }

  // ── Post-commit: mensajería (FUERA de la transacción) ──────────────────
  // La reserva ya está confirmada en la DB. Si un envío de WhatsApp falla,
  // NO debe revertir nada: solo se loguea para no romper el flujo del bot.
  try {
    await send({
      to: from, type: 'text',
      text: {
        body: `✅ ¡Turno confirmado!\n\n` +
              `📅 ${formatFechaLabel(fecha)}\n` +
              `⏰ ${hora} hs (${duracionLabel(duracion)})\n` +
              `🏟️ ${nombreCancha(field.identificador, field.nombre)} · ${tipoCanchaCompleto(field.deporte, field.superficie)}\n` +
              `👤 ${nombreTitular}\n\n` +
              `ID de reserva: *#${booking.id}*\n` +
              `Para cancelar escribí: *cancelar #${booking.id}*`,
      },
    });

    // Opciones de pago (MercadoPago conectado por OAuth → seña / total por link)
    await _ofrecerPago(ctx, from, booking, field);

    // Config del complejo ya cargada dentro de la transacción (link + WhatsApp).
    // Botón "Ver la web". En ambos casos viaja el teléfono de WhatsApp (tel) para
    // guardarlo en la cuenta del jugador al iniciar sesión/registrarse:
    //   1) Con link de invitación del admin → se usa ese link + tel anexado.
    //   2) Sin link → login?complex=<id>&tel=<tel> (auto-vínculo al complejo + teléfono).
    const telParam = encodeURIComponent(from);
    const webUrl = complex?.link_invitacion
      ? `${complex.link_invitacion}${complex.link_invitacion.includes('?') ? '&' : '?'}tel=${telParam}`
      : frontendUrl(`login?complex=${ctx.clubId}&tel=${telParam}`);
    // Link como TEXTO (no botón cta_url) → abre el navegador externo del dispositivo.
    await send(webLinkText(from, webUrl, { titulo: '🌐 *Ver la web del complejo*', intro: 'Gestioná tu reserva desde acá:' }));

    // Segundo botón OPCIONAL: "Comunicate con la cancha".
    // Prioridad: número propio de la cancha → número del complejo.
    const waContacto = field?.whatsapp_contacto || complex?.whatsapp_contacto;
    if (waContacto) {
      await send(wa.buildContactCanchaMessage(from, waContacto));
    }
  } catch (err) {
    console.error('[chatbot._handleConfirm] aviso post-confirmación falló (la reserva SÍ se guardó):', err.message);
  }
}

// ── Pago de la reserva por el chatbot ───────────────────────────────────────
const fmtPesos = (n) => '$' + Number(n || 0).toLocaleString('es-AR');
const PAGO_BTN = { complejo: 'complejo', 'seña': 'sena', total: 'total' };

/**
 * Si el complejo tiene MercadoPago conectado, ofrece las modalidades de pago con
 * botones (WhatsApp permite hasta 3): en el complejo · seña · total. La
 * predeterminada del complejo va primero. Sin MercadoPago no se envía nada
 * (la reserva queda "paga en el complejo").
 */
async function _ofrecerPago(ctx, from, booking, field) {
  const { mp_conectado, predeterminada, opciones } = await reservaPago.opcionesPago(ctx.clubId, field, Number(booking.monto));
  if (!mp_conectado) return;
  const disponibles = opciones.filter(o => o.disponible && !(ctx.soloPagoOnline && o.tipo === 'complejo'))
    .sort((a, b) => (a.tipo === predeterminada ? -1 : b.tipo === predeterminada ? 1 : 0));
  if (disponibles.length < (ctx.soloPagoOnline ? 1 : 2)) return;   // solo "en el complejo": no hay nada que elegir
  const titulo = { complejo: '🏟️ En el complejo', 'seña': `💳 Seña ${fmtPesos(disponibles.find(o => o.tipo === 'seña')?.monto)}`, total: `💳 Total ${fmtPesos(Number(booking.monto))}` };
  await wa.sendMessage({
    recipient_type: 'individual', to: from, type: 'interactive',
    interactive: {
      type: 'button',
      header: { type: 'text', text: '💰 ¿Cómo querés pagar?' },
      body: { text: `Turno #${booking.id} · total ${fmtPesos(booking.monto)}.\nPodés pagar en el complejo o asegurarlo ahora con MercadoPago.` },
      footer: { text: 'Pago seguro con MercadoPago' },
      action: {
        buttons: disponibles.slice(0, 3).map(o => ({
          type: 'reply',
          reply: { id: `pago_${booking.id}_${PAGO_BTN[o.tipo]}`, title: titulo[o.tipo].substring(0, 20) },   // límite 20 chars
        })),
      },
    },
  }, ctx.creds);
}

/** Respuesta al botón de pago: "en el complejo" o link de MercadoPago (seña / total). */
async function _handlePago(ctx, from, bookingId, tipo) {
  const send = p => wa.sendMessage(p, ctx.creds);
  if (tipo === 'complejo' && (await accesoReserva(ctx.clubId, { telefono: from })).soloPagoOnline) {
    await send({ to: from, type: 'text', text: { body: '⚠️ Por reiteradas inasistencias este turno se paga online. Elegí seña o total con Mercado Pago.' } });
    return;
  }
  const booking = await Booking.findByPk(bookingId, { include: [{ model: Field, as: 'field', attributes: ['complex_id', 'nombre', 'identificador'] }] });
  const tel = (t) => String(t || '').replace(/\D/g, '').slice(-10);
  // Solo el titular (mismo WhatsApp) y solo reservas de ESTE complejo
  if (!booking || booking.field?.complex_id !== ctx.clubId || tel(booking.telefono_cliente) !== tel(from)) {
    return send({ to: from, type: 'text', text: { body: '⚠️ No encontramos esa reserva.' } });
  }
  if (['cancelado', 'rechazado'].includes(booking.estado)) {
    return send({ to: from, type: 'text', text: { body: `⚠️ La reserva #${booking.id} está cancelada.` } });
  }
  if (booking.mp_payment_id && booking.estado === 'confirmado') {
    return send({ to: from, type: 'text', text: { body: `✅ La reserva #${booking.id} ya está pagada.` } });
  }

  if (tipo === 'complejo') {
    await booking.update({ tipo_pago: 'complejo', metodo_pago: 'efectivo', ...(booking.estado === 'pendiente_pago' ? { estado: 'confirmado' } : {}) });
    return send({ to: from, type: 'text', text: { body: `🏟️ Listo: pagás ${fmtPesos(booking.monto)} en el complejo.\nTu turno #${booking.id} está confirmado.` } });
  }
  try {
    const pago = await reservaPago.iniciarPagoReserva(booking.id, tipo);
    await send(webLinkText(from, pago.init_point, {
      titulo: `💳 *Pagá ${tipo === 'seña' ? 'la seña' : 'el total'} (${fmtPesos(pago.amount)}) con MercadoPago*`,
      intro: `Turno #${booking.id}. Tocá el link para pagar; cuando MercadoPago lo apruebe te confirmamos por acá:`,
    }));
  } catch (err) {
    console.error('[chatbot._handlePago]', err.message);
    await send({ to: from, type: 'text', text: { body: `⚠️ No pudimos generar el link de pago (${err.message}). Tu turno sigue reservado: podés pagar en el complejo.` } });
  }
}

async function _handleTextCancel(ctx, from, bookingId) {
  const send = p => wa.sendMessage(p, ctx.creds);
  const t = await sequelize.transaction();
  try {
    const booking = await Booking.findByPk(bookingId, {
      include: [{ model: TimeSlot, as: 'timeSlots' }, { model: Field, as: 'field', attributes: ['complex_id'] }],
      transaction: t,
    });

    // Match por últimos 10 dígitos (formato-agnóstico): permite cancelar tanto los
    // turnos hechos por WhatsApp como los sacados por la WEB con el mismo celular.
    const dig = s => String(s || '').replace(/\D/g, '');
    const sigFrom = dig(from).slice(-10);
    const sigBooking = dig(booking?.telefono_cliente).slice(-10);
    // Aislamiento por complejo: desde el chatbot de un club solo se cancelan turnos de ESE club
    if (!booking || !sigFrom || sigBooking !== sigFrom || Number(booking.field?.complex_id) !== Number(ctx.clubId)) {
      await t.rollback();
      await send({
        to: from, type: 'text',
        text: { body: `⚠️ No encontramos la reserva *#${bookingId}* asociada a tu número.` },
      });
      return;
    }

    if (booking.estado === 'cancelado') {
      await t.rollback();
      await send({
        to: from, type: 'text',
        text: { body: `ℹ️ La reserva *#${bookingId}* ya estaba cancelada.` },
      });
      return;
    }

    // Un turno que ya comenzó o pasó no puede cancelarse.
    if (yaComenzo(booking)) {
      await t.rollback();
      await send({
        to: from, type: 'text',
        text: { body: `⛔ No se puede cancelar la reserva *#${bookingId}*.\n\n${MSG_YA_COMENZO}` },
      });
      return;
    }

    // ── Regla de cancelación (2 h de anticipación / 15 min de gracia) ──
    const regla = evaluarCancelacion(booking);
    if (!regla.allowed) {
      await t.rollback();
      await send({
        to: from, type: 'text',
        text: { body: `⛔ No se puede cancelar la reserva *#${bookingId}*.\n\n${regla.mensaje}` },
      });
      return;
    }

    await Promise.all(
      booking.timeSlots.map(s =>
        s.update({ estado: 'libre', booking_id: null }, { transaction: t })
      )
    );
    await booking.update({ estado: 'cancelado' }, { transaction: t });

    // ── Traza en "Operaciones" (origen 'chatbot'); fecha exacta = Operation.fecha ──
    await Operation.create({
      complex_id:  ctx.clubId,
      tipo:        'cancelacion',
      origen:      'chatbot',
      descripcion: `Cancelación por WhatsApp: ${booking.nombre_cliente} — ${booking.fecha} ${booking.hora_inicio} (reserva #${booking.id})`,
      agenda_id:   booking.id,
    }, { transaction: t });

    await t.commit();

    console.log(`[audit] chatbot CANCELACION booking#${booking.id} complejo=${ctx.clubId} ${booking.fecha} ${booking.hora_inicio} tel=${from} @ ${new Date().toISOString()}`);

    await send({
      to: from, type: 'text',
      text: { body: `✅ Reserva *#${bookingId}* cancelada.\n\nEscribí *hola* para volver al menú.` },
    });

    // ── Lista de espera: avisar a los inscriptos por cada hora liberada ──
    try {
      const fieldWl = await Field.findByPk(booking.field_id, { attributes: ['deporte'] });
      for (const hora of booking.timeSlots.map(s => s.hora)) {
        waitlist.notificarLiberado(ctx.clubId, { field_id: booking.field_id, fecha: booking.fecha, hora, deporte: fieldWl?.deporte })
          .catch(err => console.error('[waitlist] notificar:', err.message));
      }
    } catch (e) { console.error('[chatbot._handleTextCancel] waitlist:', e.message); }

    // ── Notificación + push al dueño del complejo (mismo mecanismo que la PWA) ──
    try {
      const complex = await Complex.findByPk(ctx.clubId, { attributes: ['owner_id'] });
      if (complex?.owner_id) {
        await Notification.create({
          user_id:    complex.owner_id,
          tipo:       'reserva_cancelada',
          titulo:     '🚫 Turno cancelado por WhatsApp',
          mensaje:    `${booking.nombre_cliente} canceló su turno del ${booking.fecha} a las ${booking.hora_inicio} (reserva #${booking.id}) desde el chatbot.`,
          booking_id: booking.id,
        });
        notifService.sendToUserAsync(complex.owner_id, {
          tipo:   'cancelacion',
          titulo: '🚫 Turno cancelado por WhatsApp',
          body:   `${booking.nombre_cliente} canceló el ${booking.fecha} ${booking.hora_inicio}.`,
          url:    '/dashboard',
          data:   { booking_id: booking.id },
        });
        console.log(`[audit] chatbot NOTIFICACION push→owner#${complex.owner_id} cancelacion booking#${booking.id} @ ${new Date().toISOString()}`);
      }
    } catch (e) {
      console.error('[chatbot._handleTextCancel] traza/notif falló (la cancelación SÍ se guardó):', e.message);
    }

  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error('[chatbot._handleTextCancel]', err);
  }
}

module.exports = {
  procesarMensaje,
  // pruebas: disponibilidad que ofrece el chatbot (duración + intervalo del complejo)
  _getAvailableByHour: getAvailableByHour, _getOccupiedByHour: getOccupiedByHour, _duracionesOfrecidas: duracionesOfrecidas, _intervaloDe: intervaloDe,
  // Canal web (services/chat/webChatService): inicio del flujo y estado "esperando nombre" persistible
  _sendDaysMenu,
  turnosProximos,
  _cuentaPorTelefono: (tel) => cuentaPorTelefono(tel),   // mismo criterio de vínculo de cuenta (últimos 10 dígitos)
  _pendiente: {
    get: (k) => pendingName.get(k) || null,
    set: (k, v) => (v ? pendingName.set(k, { ...v, ts: Date.now() }) : pendingName.delete(k)),
  },
  getDays,
  getSchedules,
  confirmBooking,
  cancelBooking,
  getExtras,
  verifyWebhook,
  handleWebhook,
};
