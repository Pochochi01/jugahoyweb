'use strict';
/**
 * services/disponibilidad.js — Disponibilidad de canchas por RANGO de tiempo (fuente única).
 *
 * La ocupación se sigue guardando como siempre en time_slots (una fila por turno, ver celdas()). Lo que cambia
 * es CÓMO se detecta un choque: en vez de comparar el texto de la hora ("10:00" == "10:00"), se comparan
 * intervalos reales [inicio, fin). Así conviven turnos que arrancan en punto y a la media hora, y los de 90
 * minutos ocupan exactamente lo que duran (09:30 + 90 = hasta las 11:00).
 *
 *  - Fila con reserva (booking_id) → el rango real de la reserva (hora_inicio → hora_fin).
 *  - Fila sin reserva (clase de profesor, bloqueo, etc.) → 60 minutos desde su hora (como hasta ahora).
 *  - Horas de madrugada (antes de la apertura de la cancha) pertenecen al mismo día operativo (+24 h).
 */
const { Op } = require('sequelize');

const DURACIONES = [60, 90, 120];
const INTERVALOS = [60, 30];

const toMin = (h) => { const [a, b] = String(h || '00:00').slice(0, 5).split(':').map(Number); return a * 60 + (b || 0); };
const toHHMM = (min) => { const m = ((min % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const horaApertura = (field) => Math.floor(toMin(field?.hora_apertura || '08:00') / 60);
/** Minuto "lógico" del día operativo de la cancha (la madrugada va después de la noche). */
const logico = (hora, aperturaH) => { const m = toMin(hora); return Math.floor(m / 60) < aperturaH ? m + 1440 : m; };

/** Ventana de la cancha en minutos lógicos: [apertura, cierre). Cierre <= apertura → cierra al día siguiente. */
function ventana(field) {
  const ini = toMin(field?.hora_apertura || '08:00');
  let fin = toMin(field?.hora_cierre || '22:00');
  if (fin <= ini) fin += 1440;
  return [ini, fin];
}

/**
 * Duraciones guardadas → minutos válidos. Compatibilidad: valores viejos en HORAS (1, 1.5, 2) se interpretan
 * como 60 / 90 / 120. Sin datos → [60] (default histórico).
 */
function normalizarDuraciones(lista) {
  const arr = (Array.isArray(lista) ? lista : [lista]).map(Number).filter(n => Number.isFinite(n) && n > 0)
    .map(n => (n <= 4 ? Math.round(n * 60) : Math.round(n)));
  const out = [...new Set(arr)].sort((a, b) => a - b);
  return out.length ? out : [60];
}
const intervaloValido = (v) => (INTERVALOS.includes(Number(v)) ? Number(v) : 60);

/**
 * Horarios de INICIO que ofrece la cancha para una duración: cada `paso` minutos desde la apertura,
 * y solo si el turno completo termina antes del cierre.
 */
function inicios(field, duracion, paso = 60) {
  const [ini, fin] = ventana(field);
  const out = [];
  // Alineado a la grilla del intervalo (apertura 08:15 con paso 30 → 08:30, 09:00…)
  for (let t = Math.ceil(ini / paso) * paso; t + duracion <= fin; t += paso) out.push(toHHMM(t));
  return out;
}

/** Filas de time_slots que escribe una reserva (igual que siempre: una cada 60' desde el inicio). */
const celdas = (hora, duracion) => Array.from({ length: Math.max(1, Math.ceil(duracion / 60)) }, (_, i) => toHHMM(toMin(hora) + i * 60));

/**
 * Intervalos ocupados de una cancha en una fecha: [[ini, fin, fila]] en minutos lógicos.
 * Con `transaction` + `lock` bloquea las filas leídas (las confirmaciones ya bloquean la cancha antes).
 */
async function intervalosOcupados(field, fecha, { transaction, lock = false, excluirBookingId = null } = {}) {
  const { TimeSlot, Booking } = require('../models');
  const ap = horaApertura(field);
  const filas = await TimeSlot.findAll({
    where: { field_id: field.id, fecha, estado: 'ocupado', ...(excluirBookingId && { [Op.or]: [{ booking_id: null }, { booking_id: { [Op.ne]: excluirBookingId } }] }) },
    include: [{ model: Booking, as: 'booking', attributes: ['id', 'hora_inicio', 'hora_fin', 'estado'], required: false }],
    transaction, ...(lock && transaction && { lock: transaction.LOCK.UPDATE, skipLocked: false }),
  });
  return intervalosDeFilas(filas, ap);
}

/**
 * Filas de time_slots (con `booking` incluido) → intervalos [[ini, fin, fila]] sin repetir reservas.
 * Reserva → su rango real; clase / partido / bloqueo sin reserva → 60' (o su hora_fin si la trae el bloqueo).
 */
function intervalosDeFilas(filas, ap) {
  const out = [];
  const vistos = new Set();
  for (const f of filas) {
    const b = f.booking;
    if (b && b.hora_inicio && b.hora_fin && b.estado !== 'cancelado') {
      if (vistos.has(b.id)) continue;   // una reserva = un rango, aunque tenga varias filas
      vistos.add(b.id);
      const a = logico(b.hora_inicio, ap);
      let z = logico(b.hora_fin, ap);
      if (z <= a) z += 1440;
      out.push([a, z, f]);
    } else {
      const a = logico(f.hora, ap);
      out.push([a, a + 60, f]);
    }
  }
  return out;
}

/** Filas de la grilla visual: cada `paso` minutos desde la apertura hasta el cierre (incluye la última fila parcial). */
function filasGrilla(field, paso = 60) {
  const [ini, fin] = ventana(field);
  const out = [];
  for (let t = Math.ceil(ini / paso) * paso; t < fin; t += paso) out.push(t);
  return out;
}

/** Intervalo configurado del complejo (Configuración de Chatbot → única fuente para chatbot y agendas). */
async function intervaloComplejo(complexId) {
  const { ClubIntegration } = require('../models');
  const row = await ClubIntegration.findOne({ where: { club_id: complexId }, attributes: ['chatbot_intervalo'] }).catch(() => null);
  return intervaloValido(row?.chatbot_intervalo);
}

const chocan = (intervalos, ini, fin) => intervalos.some(([a, b]) => a < fin && ini < b);

/** ¿El turno [hora, hora + duracion) entra en la ventana de la cancha y no pisa nada? */
function turnoLibre(field, intervalos, hora, duracion) {
  const [vi, vf] = ventana(field);
  const ini = logico(hora, horaApertura(field));
  const fin = ini + duracion;
  if (ini < vi || fin > vf) return { ok: false, motivo: 'fuera_de_horario' };
  const choque = intervalos.find(([a, b]) => a < fin && ini < b);
  return choque ? { ok: false, motivo: 'ocupado', choque } : { ok: true };
}

/**
 * Control para CREAR una reserva (dentro de la transacción del alta): mismo criterio que el chatbot.
 * @returns {Promise<null|{horas: string[]}>} null si está libre; si choca, las horas en conflicto.
 */
async function conflictoReserva(field, fecha, hora, duracion, { transaction, excluirBookingId } = {}) {
  const ints = await intervalosOcupados(field, fecha, { transaction, lock: true, excluirBookingId });
  const ini = logico(hora, horaApertura(field));
  const choques = ints.filter(([a, b]) => a < ini + duracion && ini < b);
  return choques.length ? { horas: [...new Set(choques.map(([a, b]) => `${toHHMM(a)}–${toHHMM(b)}`))] } : null;
}

module.exports = {
  DURACIONES, INTERVALOS, toMin, toHHMM, logico, ventana, horaApertura, normalizarDuraciones, intervaloValido,
  inicios, celdas, intervalosOcupados, intervalosDeFilas, filasGrilla, intervaloComplejo, chocan, turnoLibre, conflictoReserva,
};
