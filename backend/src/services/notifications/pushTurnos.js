'use strict';
/**
 * services/notifications/pushTurnos.js — Avisos push de turnos (canal ADICIONAL a WhatsApp).
 *
 *  - Recordatorios (turnos normales y fijos) con anticipación configurable por complejo.
 *  - Cancelaciones confirmadas (después del commit).
 *  - Lista de espera: turno liberado.
 *
 * Reutiliza Web Push (VAPID) de services/notification.service y las suscripciones push_subscriptions
 * (varios dispositivos por usuario; las caducadas 404/410 se eliminan).
 *
 * Cola persistente `push_envios`:
 *  - `clave` única → el mismo aviso nunca se encola dos veces (aunque corran varios procesos o se reinicie).
 *  - Cada fila se "reclama" con un UPDATE condicional (estado pendiente → enviando): un solo procesador la envía.
 *  - Antes de enviar se REVALIDA el turno (sigue vigente, mismo horario, turno aún libre, preferencias).
 *  - Errores → reintentos con espera creciente (máx. 5). Filas trabadas en "enviando" se recuperan.
 *  - Nada importante vive solo en memoria: el setInterval solo dispara pasadas sobre la BD.
 *
 * Zona horaria: el sistema trabaja en hora de Argentina (utils/cancelPolicy.inicioDe, -03:00), igual que
 * los recordatorios por WhatsApp. Los complejos no tienen una zona horaria propia configurada.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const m = require('../../models');
const notif = require('../notification.service');
const { inicioDe } = require('../../utils/cancelPolicy');
const { todayAR, sumarDias } = require('../../utils/time');

const ANTICIPACIONES = [15, 30, 60, 120, 180, 360, 720, 1440];   // minutos
const MAX_INTENTOS = 5;
const PREFS_DEF = { push: true, recordatorios: true, cancelaciones: true, lista_espera: true };
const CONFIG_DEF = { push_recordatorios: true, push_recordatorio_normal_min: 120, push_recordatorio_fijo_min: 120, push_cancelacion: true, push_lista_espera: true };
const log = (...a) => console.log('[push-turnos]', ...a);

const fmtFecha = (f) => { const [y, mo, d] = String(f).split('-'); return `${d}/${mo}`; };
const cuando = (b) => {
  const hoy = todayAR();
  if (b.fecha === hoy) return 'hoy';
  if (b.fecha === sumarDias(hoy, 1)) return 'mañana';
  return `el ${fmtFecha(b.fecha)}`;
};
const anticipacionLabel = (min) => (min < 60 ? `${min} minutos` : min === 60 ? '1 hora' : `${min / 60} horas`);

/** Preferencias del usuario (null = todo activado). */
const prefsDe = (user) => ({ ...PREFS_DEF, ...(user?.notif_prefs || {}) });

/** Configuración push del complejo (valores por defecto si no hay fila). */
async function configDe(complexId) {
  const c = await m.ConfiguracionChatbot.findOne({ where: { complex_id: complexId } });
  const out = { ...CONFIG_DEF };
  if (c) for (const k of Object.keys(CONFIG_DEF)) if (c[k] != null) out[k] = c[k];
  return out;
}

async function setConfig(complexId, body = {}) {
  const cambios = {};
  for (const k of ['push_recordatorios', 'push_cancelacion', 'push_lista_espera']) if (k in body) cambios[k] = Boolean(body[k]);
  for (const k of ['push_recordatorio_normal_min', 'push_recordatorio_fijo_min']) {
    if (k in body) {
      const v = Number(body[k]);
      if (!ANTICIPACIONES.includes(v)) throw Object.assign(new Error('Anticipación inválida.'), { status: 400 });
      cambios[k] = v;
    }
  }
  const [row] = await m.ConfiguracionChatbot.findOrCreate({ where: { complex_id: complexId }, defaults: { complex_id: complexId } });
  if (Object.keys(cambios).length) await row.update(cambios);
  return configDe(complexId);
}

/** Encola un aviso. Devuelve la fila o null si ya existía (dedupe por clave). */
async function encolar({ clave, tipo, userId, complexId, bookingId, payload, cuandoEnviar }) {
  if (!userId || !notif.isConfigured()) return null;
  try {
    return await m.PushEnvio.create({
      clave: String(clave).slice(0, 191), tipo, user_id: userId, complex_id: complexId || null, booking_id: bookingId || null,
      payload, estado: 'pendiente', proximo_at: cuandoEnviar || new Date(),
    });
  } catch (e) {
    if (e instanceof UniqueConstraintError) return null;
    throw e;
  }
}

/** Datos para el texto del aviso. */
async function contexto(booking) {
  const field = booking.field?.complex_id ? booking.field : await m.Field.findByPk(booking.field_id, { attributes: ['id', 'nombre', 'complex_id'] });
  const complejo = field ? await m.Complex.findByPk(field.complex_id, { attributes: ['id', 'nombre'] }) : null;
  return { field, complejo };
}

// ── Cancelaciones ────────────────────────────────────────────────────────────

/**
 * Llamar DESPUÉS del commit de la cancelación. Turnos normales y fijos (booking.recurring_id).
 * @returns {Promise<boolean>} true si quedó encolado
 */
async function notificarCancelacion(booking, { motivo } = {}) {
  try {
    if (!booking?.user_id) return false;
    const { field, complejo } = await contexto(booking);
    if (!field || !(await configDe(field.complex_id)).push_cancelacion) return false;
    const fijo = !!booking.recurring_id;
    const fila = await encolar({
      clave: `cancel:${booking.id}:${booking.user_id}`, tipo: 'cancelacion', userId: booking.user_id, complexId: field.complex_id, bookingId: booking.id,
      payload: {
        tipo: 'cancelacion', titulo: fijo ? 'TURNO FIJO CANCELADO' : 'TURNO CANCELADO',
        body: `Tu reserva del día ${fmtFecha(booking.fecha)} a las ${booking.hora_inicio} en ${field.nombre}${complejo ? ` (${complejo.nombre})` : ''} ha sido cancelada.${motivo ? ` Motivo: ${motivo}` : ''}`,
        url: '/mis-turnos', tag: `cancel-${booking.id}`,
        data: { booking_id: booking.id, complejo: complejo?.nombre, cancha_nombre: field.nombre, fecha: booking.fecha, hora: booking.hora_inicio, estado: 'cancelado' },
        actions: [{ action: 'ver', title: 'Ver mis turnos' }],
      },
    });
    if (fila) setImmediate(() => procesarCola().catch(() => {}));
    return !!fila;
  } catch (e) { console.error('[push-turnos] cancelación:', e.message); return false; }
}

/** Baja de un turno fijo completo (un aviso por plantilla, no por cada ocurrencia). */
async function notificarBajaTurnoFijo(tpl, ocurrencias) {
  try {
    const userId = tpl.user_id || ocurrencias.find(b => b.user_id)?.user_id;
    if (!userId || !ocurrencias.length) return false;
    if (!(await configDe(tpl.complex_id)).push_cancelacion) return false;
    const primera = ocurrencias[0];
    const { field, complejo } = await contexto(primera);
    const fila = await encolar({
      clave: `cancelfijo:${tpl.id}:${userId}`, tipo: 'cancelacion', userId, complexId: tpl.complex_id, bookingId: null,
      payload: {
        tipo: 'cancelacion', titulo: 'TURNO FIJO CANCELADO',
        body: `Tu turno fijo de las ${primera.hora_inicio} en ${field?.nombre || 'la cancha'}${complejo ? ` (${complejo.nombre})` : ''} fue dado de baja desde el ${fmtFecha(primera.fecha)} (${ocurrencias.length} fecha${ocurrencias.length === 1 ? '' : 's'}).`,
        url: '/mis-turnos', tag: `cancelfijo-${tpl.id}`,
        data: { complejo: complejo?.nombre, cancha_nombre: field?.nombre, fecha: primera.fecha, hora: primera.hora_inicio, estado: 'cancelado' },
        actions: [{ action: 'ver', title: 'Ver mis turnos' }],
      },
    });
    if (fila) setImmediate(() => procesarCola().catch(() => {}));
    return !!fila;
  } catch (e) { console.error('[push-turnos] baja turno fijo:', e.message); return false; }
}

// ── Lista de espera ──────────────────────────────────────────────────────────

/** Encola el aviso "¡Se liberó un turno!" para un inscripto con usuario. Se revalida antes de enviar. */
async function notificarListaEspera(w, { field_id, fecha, hora, canchaLbl, deporteLbl, horaFin }) {
  try {
    if (!w.userId) return false;
    if (!(await configDe(w.complex_id)).push_lista_espera) return false;
    const [y, mo, d] = String(fecha).split('-');
    const dia = new Date(Number(y), Number(mo) - 1, Number(d)).toLocaleDateString('es-AR', { weekday: 'long' });
    const fila = await encolar({
      clave: `wl:${w.id}:${fecha}:${hora}`, tipo: 'lista_espera', userId: w.userId, complexId: w.complex_id, bookingId: null,
      payload: {
        tipo: 'lista_espera', titulo: '¡SE LIBERÓ UN TURNO!',
        body: `Hay una cancha disponible para el ${dia} ${fmtFecha(fecha)} a las ${hora} (${canchaLbl} · ${deporteLbl}, hasta ${horaFin}).`,
        url: `/canchas/${w.complex_id}?fecha=${fecha}`, tag: `wl-${w.complex_id}-${fecha}-${hora}`,
        data: { complex_id: w.complex_id, field_id: w.field_id || field_id, fecha, hora, duracion: w.duracion || 60, deporte: w.deporte || null },
        actions: [{ action: 'disponibilidad', title: 'Ver disponibilidad' }],
      },
    });
    if (fila) setImmediate(() => procesarCola().catch(() => {}));
    return !!fila;
  } catch (e) { console.error('[push-turnos] lista de espera:', e.message); return false; }
}

// ── Recordatorios ────────────────────────────────────────────────────────────

/**
 * Programa (encola) los recordatorios cuyo momento ya llegó. La clave incluye fecha y hora del turno:
 * si el horario cambia, se genera un recordatorio nuevo y el viejo se descarta al revalidar.
 */
async function programarRecordatorios(now = new Date()) {
  if (!notif.isConfigured()) return 0;
  const hoy = todayAR();
  const fechas = [sumarDias(hoy, -1), hoy, sumarDias(hoy, 1), sumarDias(hoy, 2)];   // -1: madrugada; +2: 24 h + madrugada
  const bookings = await m.Booking.findAll({
    where: { estado: 'confirmado', user_id: { [Op.ne]: null }, fecha: { [Op.in]: fechas } },
    include: [{ model: m.Field, as: 'field', attributes: ['id', 'nombre', 'complex_id'] }],
  });
  const configs = new Map();
  let n = 0;
  for (const b of bookings) {
    if (!b.field) continue;
    if (!configs.has(b.field.complex_id)) configs.set(b.field.complex_id, await configDe(b.field.complex_id));
    const cfg = configs.get(b.field.complex_id);
    if (!cfg.push_recordatorios) continue;
    const fijo = !!b.recurring_id;
    const min = fijo ? cfg.push_recordatorio_fijo_min : cfg.push_recordatorio_normal_min;
    const inicio = inicioDe(b).getTime();
    const desde = inicio - min * 60000;
    if (now.getTime() < desde || now.getTime() >= inicio) continue;
    // Reservado dentro de la ventana del recordatorio: el usuario lo acaba de reservar, no se recuerda.
    const creado = new Date(b.created_at || b.createdAt).getTime();
    if (creado > desde) continue;
    const { complejo } = await contexto(b);
    const fila = await encolar({
      clave: `rec:${b.id}:${b.fecha}:${b.hora_inicio}:${b.user_id}`, tipo: 'recordatorio', userId: b.user_id, complexId: b.field.complex_id, bookingId: b.id,
      payload: {
        tipo: 'recordatorio', titulo: fijo ? 'RECORDATORIO DE TURNO FIJO' : 'RECORDATORIO DE TURNO',
        body: `Tenés una reserva ${cuando(b)} a las ${b.hora_inicio} en ${b.field.nombre}${complejo ? ` · ${complejo.nombre}` : ''} (${b.hora_inicio}–${b.hora_fin}).`,
        url: '/mis-turnos', tag: `rec-${b.id}`,
        data: { booking_id: b.id, complejo: complejo?.nombre, cancha_nombre: b.field.nombre, fecha: b.fecha, hora: b.hora_inicio, anticipacion: anticipacionLabel(min) },
        actions: [{ action: 'ver', title: 'Ver mis turnos' }],
      },
    });
    if (fila) n++;
  }
  return n;
}

// ── Procesamiento de la cola ─────────────────────────────────────────────────

/** ¿El aviso sigue teniendo sentido? (turno vigente, mismo horario, turno aún libre, preferencias). */
async function sigueVigente(envio) {
  const user = await m.User.findByPk(envio.user_id, { attributes: ['id', 'activo', 'notif_prefs'] });
  if (!user || user.activo === false) return 'usuario inactivo';
  const prefs = prefsDe(user);
  if (!prefs.push) return 'push desactivado por el usuario';
  const pref = { recordatorio: 'recordatorios', cancelacion: 'cancelaciones', lista_espera: 'lista_espera' }[envio.tipo];
  if (pref && !prefs[pref]) return `el usuario desactivó ${pref}`;
  const d = envio.payload?.data || {};
  if (envio.tipo === 'recordatorio') {
    const b = await m.Booking.findByPk(envio.booking_id);
    if (!b || b.estado !== 'confirmado') return 'turno cancelado o inexistente';
    if (b.fecha !== d.fecha || b.hora_inicio !== d.hora) return 'el turno cambió de horario';
    if (b.user_id !== envio.user_id) return 'el turno cambió de titular';
    if (inicioDe(b).getTime() <= Date.now()) return 'el turno ya comenzó';
  }
  if (envio.tipo === 'lista_espera') {
    const disp = require('../disponibilidad');
    const fields = d.field_id
      ? await m.Field.findAll({ where: { id: d.field_id, complex_id: envio.complex_id } })
      : await m.Field.findAll({ where: { complex_id: envio.complex_id, deporte: d.deporte, activa: true } });
    let libre = false;
    for (const f of fields) {
      const ocup = await disp.intervalosOcupados(f, d.fecha);
      if (disp.turnoLibre(f, ocup, d.hora, d.duracion || 60).ok) { libre = true; break; }
    }
    if (!libre) return 'el turno volvió a ocuparse';
  }
  return null;
}

let procesando = false;
/** Envía los avisos pendientes cuyo momento llegó. Seguro ante varios procesos (reclamo atómico por fila). */
async function procesarCola({ limite = 100 } = {}) {
  if (procesando || !notif.isConfigured()) return { enviados: 0 };
  procesando = true;
  let enviados = 0;
  try {
    // Recuperación: filas que quedaron "enviando" por un reinicio a mitad de envío.
    await m.PushEnvio.update({ estado: 'pendiente' }, { where: { estado: 'enviando', updated_at: { [Op.lt]: new Date(Date.now() - 10 * 60000) } } });
    const filas = await m.PushEnvio.findAll({ where: { estado: 'pendiente', proximo_at: { [Op.lte]: new Date() } }, order: [['id', 'ASC']], limit: limite });
    for (const f of filas) {
      const [tomada] = await m.PushEnvio.update({ estado: 'enviando', intentos: f.intentos + 1 }, { where: { id: f.id, estado: 'pendiente' } });
      if (!tomada) continue;   // otro proceso la tomó
      await f.reload();        // estado 'enviando' + intentos ya incrementados
      try {
        const motivo = await sigueVigente(f);
        if (motivo) { await f.update({ estado: 'descartado', ultimo_error: motivo }); continue; }
        const r = await notif.sendToUser(f.user_id, f.payload);
        if (r.sent > 0) { await f.update({ estado: 'enviado', enviado_at: new Date(), ultimo_error: r.failed ? `fallaron ${r.failed} dispositivo(s)` : null }); enviados++; }
        else if (!r.total || (r.pruned && !r.failed)) await f.update({ estado: 'sin_destino', ultimo_error: 'el usuario no tiene dispositivos con push activo' });
        else throw new Error(`envío fallido (${(r.errores || []).join(', ') || 'sin detalle'})`);
      } catch (e) {
        const intentos = f.intentos;
        const fin = intentos >= MAX_INTENTOS;
        await f.update({ estado: fin ? 'error' : 'pendiente', intentos, ultimo_error: String(e.message).slice(0, 300), proximo_at: new Date(Date.now() + Math.min(60, 2 ** intentos) * 60000) }).catch(() => {});
        console.error('[push-turnos] envío', f.id, '→', e.message);
      }
    }
  } finally { procesando = false; }
  if (enviados) log(`enviados: ${enviados}`);
  return { enviados };
}

let timer = null;
/** Arranca las pasadas periódicas (cada `segundos`). Idempotente. */
function iniciar(segundos = 60) {
  if (timer || process.env.PUSH_TURNOS_JOBS === '0') return;
  const tick = async () => {
    try { await programarRecordatorios(); await procesarCola(); }
    catch (e) { console.error('[push-turnos] tick:', e.message); }
  };
  timer = setInterval(tick, segundos * 1000);
  if (timer.unref) timer.unref();
  setTimeout(tick, 20 * 1000);
  console.log(`✓ Push de turnos activo (cada ${segundos} s).`);
}

module.exports = {
  ANTICIPACIONES, PREFS_DEF, prefsDe, configDe, setConfig, encolar,
  notificarCancelacion, notificarBajaTurnoFijo, notificarListaEspera, programarRecordatorios, procesarCola, sigueVigente, iniciar,
};
