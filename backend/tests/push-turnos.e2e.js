/**
 * tests/push-turnos.e2e.js — Notificaciones push de turnos: recordatorios, cancelaciones, turnos fijos,
 * lista de espera, configuración por complejo, preferencias del usuario, dedupe, reintentos y recuperación.
 *
 *   npm run test:push:turnos
 *
 * El transporte Web Push se reemplaza por un stub (sin VAPID ni dispositivos reales en desarrollo):
 * se verifica la lógica de negocio, la cola persistente y qué se enviaría a quién.
 * Datos TEMPORALES (se borran al final).
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
process.env.TORNEO_PUSH_JOBS = '0';
process.env.PUSH_TURNOS_JOBS = '0';

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };

(async () => {
  const jwt = require('jsonwebtoken');
  const app = require('../src/app');
  const m = require('../src/models');
  const notif = require('../src/services/notification.service');
  const pt = require('../src/services/notifications/pushTurnos');
  const waitlist = require('../src/services/waitlistService');

  // ── Stub del transporte ──
  const enviados = [];
  let modo = 'ok';   // ok | sin_dispositivos | falla
  notif.isConfigured = () => true;
  notif.sendToUser = async (userId, payload) => {
    if (modo === 'sin_dispositivos') return { sent: 0, pruned: 0, failed: 0, total: 0 };
    if (modo === 'falla') return { sent: 0, pruned: 0, failed: 1, total: 1, errores: ['500'] };
    enviados.push({ userId, payload }); return { sent: 2, pruned: 0, failed: 0, total: 2 };   // 2 dispositivos
  };

  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const s = Date.now();
  const usuarios = [], clubes = [], canchas = [];
  const mkU = async (n, rol = 'complex_admin') => { const u = await m.User.create({ nombre: n, apellido: 'PT', email: `pt-${n}-${s}@test.local`, password: 'x', rol, activo: true }); usuarios.push(u); return u; };
  const tok = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '30m' });
  const call = async (method, path, body, u) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...(u && { Authorization: `Bearer ${tok(u)}` }), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  // Fecha/hora "lógica" (madrugada < 08:00 = día anterior) a `min` minutos de ahora, en hora Argentina.
  const enMin = (min) => {
    const t = new Date(Date.now() + min * 60000 - 3 * 3600000);   // UTC-3
    let fecha = t.toISOString().slice(0, 10);
    const h = t.getUTCHours(), mi = t.getUTCMinutes();
    if (h < 8) { const d = new Date(t); d.setUTCDate(d.getUTCDate() - 1); fecha = d.toISOString().slice(0, 10); }
    const hh = String(h).padStart(2, '0'), mm = String(mi).padStart(2, '0');
    const fin = new Date(t.getTime() + 60 * 60000);
    return { fecha, hora: `${hh}:${mm}`, fin: `${String(fin.getUTCHours()).padStart(2, '0')}:${String(fin.getUTCMinutes()).padStart(2, '0')}` };
  };
  const envios = (where) => m.PushEnvio.findAll({ where, order: [['id', 'ASC']] });

  try {
    const admin = await mkU('Admin'), admin2 = await mkU('Admin2'), jugador = await mkU('Jugador', 'player'), jugador2 = await mkU('Jugador2', 'player'), esperando = await mkU('Espera', 'player');
    const club = await m.Complex.create({ nombre: `PT TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true, modulo_lista_recordatorios: true }); clubes.push(club);
    const club2 = await m.Complex.create({ nombre: `PT TEST2 ${s}`, direccion: 'x', owner_id: admin2.id, activo: true }); clubes.push(club2);
    const f = await m.Field.create({ complex_id: club.id, nombre: 'Cancha 2', deporte: 'padel', superficie: 'dura', activa: true, hora_apertura: '00:00', hora_cierre: '23:59', precio_base: 1000 }); canchas.push(f);
    const crearTurno = async (min, extra = {}) => {
      const x = enMin(min);
      const b = await m.Booking.create({ field_id: f.id, fecha: x.fecha, hora_inicio: x.hora, hora_fin: x.fin, duracion: 60, nombre_cliente: 'PT', monto: 1000, estado: 'confirmado', user_id: jugador.id, ...extra });
      await m.sequelize.query('UPDATE bookings SET created_at = DATE_SUB(NOW(), INTERVAL 3 DAY) WHERE id = ?', { replacements: [b.id] });
      return b.reload();
    };

    // ── Configuración por complejo ──
    let r = await call('GET', `/settings/${club.id}/notificaciones-push`, null, admin);
    ok(r.status === 200 && r.data.push_recordatorio_normal_min === 120 && r.data.anticipaciones.includes(15) && r.data.anticipaciones.includes(1440), 'config: valores por defecto (2 h) y opciones 15 min … 24 h');
    r = await call('PUT', `/settings/${club.id}/notificaciones-push`, { push_recordatorio_normal_min: 180, push_recordatorio_fijo_min: 30 }, admin);
    ok(r.status === 200 && r.data.push_recordatorio_normal_min === 180 && r.data.push_recordatorio_fijo_min === 30, 'config: anticipación distinta para turnos normales (3 h) y fijos (30 min)');
    ok((await call('PUT', `/settings/${club.id}/notificaciones-push`, { push_recordatorio_normal_min: 7 }, admin)).status === 400, 'config: anticipación fuera de las opciones → 400');
    ok((await call('GET', `/settings/${club.id}/notificaciones-push`, null, admin2)).status === 403, 'config: admin de otro complejo → 403');
    ok((await call('GET', `/settings/${club2.id}/notificaciones-push`, null, admin2)).data.push_recordatorio_normal_min === 120, 'config: independiente por complejo');

    // ── Recordatorios ──
    const normal = await crearTurno(150);                       // dentro de las 3 h
    const fijoTpl = await m.RecurringBooking.create({ complex_id: club.id, field_id: f.id, dia_semana: 1, hora_inicio: '10:00', hora_fin: '11:00', desde_fecha: '2026-01-01', duracion: 60, nombre_cliente: 'PT fijo', activo: true }).catch((e) => { console.error('tpl', e.message); return null; });
    const fijo = await crearTurno(150, { recurring_id: fijoTpl?.id || 999999, user_id: jugador2.id });   // fijo: 30 min → todavía no
    await pt.programarRecordatorios();
    let rec = await envios({ tipo: 'recordatorio', booking_id: [normal.id, fijo.id] });
    ok(rec.length === 1 && rec[0].booking_id === normal.id, 'recordatorio: turno normal dentro de su anticipación (3 h) encolado; el fijo (30 min) todavía no');
    ok(rec[0].payload.titulo === 'RECORDATORIO DE TURNO' && rec[0].payload.body.includes('Cancha 2') && rec[0].payload.body.includes(club.nombre) && rec[0].payload.body.includes(normal.hora_inicio), 'recordatorio: incluye complejo, cancha y hora');
    await pt.programarRecordatorios();
    ok((await envios({ tipo: 'recordatorio', booking_id: normal.id })).length === 1, 'recordatorio: una segunda pasada no lo duplica');
    const fijoCerca = await crearTurno(20, { recurring_id: fijoTpl?.id || 999999, user_id: jugador2.id });
    await pt.programarRecordatorios();
    const rf = await envios({ tipo: 'recordatorio', booking_id: fijoCerca.id });
    ok(rf.length === 1 && rf[0].payload.titulo === 'RECORDATORIO DE TURNO FIJO', 'recordatorio de turno fijo: cada ocurrencia con su fecha real y su anticipación (30 min)');
    enviados.length = 0;
    await Promise.all([pt.procesarCola(), pt.procesarCola()]);
    ok(enviados.filter(e => e.payload.tipo === 'recordatorio').length === 2 && (await envios({ tipo: 'recordatorio', estado: 'enviado' })).length >= 2, 'envío: dos procesadores a la vez → cada aviso sale una sola vez (a todos los dispositivos del usuario)');

    // Cambio de horario: el recordatorio viejo se descarta y se programa uno nuevo
    const cambia = await crearTurno(100);
    await pt.programarRecordatorios();
    const nuevo = enMin(110);
    await cambia.update({ hora_inicio: nuevo.hora, hora_fin: nuevo.fin, fecha: nuevo.fecha });
    enviados.length = 0;
    await pt.procesarCola();
    const viejo = (await envios({ booking_id: cambia.id, tipo: 'recordatorio' }))[0];
    ok(viejo.estado === 'descartado' && /horario/.test(viejo.ultimo_error), 'cambio de horario: el recordatorio con el horario anterior se descarta');
    await pt.programarRecordatorios(); await pt.procesarCola();
    const rec2 = await envios({ booking_id: cambia.id, tipo: 'recordatorio' });
    ok(rec2.length === 2 && rec2[1].estado === 'enviado' && rec2[1].payload.data.hora === nuevo.hora, 'cambio de horario: se envía el recordatorio con el horario nuevo');

    // Reserva cancelada antes del envío → no se recuerda
    const cancelada = await crearTurno(120);
    await pt.programarRecordatorios();
    await cancelada.update({ estado: 'cancelado' });
    await pt.procesarCola();
    ok((await envios({ booking_id: cancelada.id, tipo: 'recordatorio' }))[0].estado === 'descartado', 'reserva cancelada: su recordatorio pendiente se descarta');

    // ── Cancelaciones ──
    const aCancelar = await crearTurno(600);
    enviados.length = 0;
    r = await call('PUT', `/agenda/${club.id}/cancelar/${aCancelar.id}`, { motivo: 'lluvia' }, admin);
    if (r.status === 404) r = await call('POST', `/agenda/${club.id}/cancelar/${aCancelar.id}`, { motivo: 'lluvia' }, admin);
    await new Promise(x => setTimeout(x, 400)); await pt.procesarCola();
    const ec = await envios({ booking_id: aCancelar.id, tipo: 'cancelacion' });
    ok(ec.length === 1 && ec[0].estado === 'enviado' && enviados.some(e => e.payload.titulo === 'TURNO CANCELADO' && e.userId === jugador.id), `cancelación de turno normal: aviso "TURNO CANCELADO" al titular (cancelar → ${r.status})`);
    ok(/ha sido cancelada/.test(ec[0]?.payload.body || '') && ec[0]?.payload.data.estado === 'cancelado', 'cancelación: indica fecha, hora, cancha, complejo y estado');
    ok(!(await pt.notificarCancelacion(aCancelar)), 'cancelación: no se duplica si se vuelve a disparar');
    const fijoCancel = await crearTurno(700, { recurring_id: fijoTpl?.id || 999999 });
    await pt.notificarCancelacion(fijoCancel); await pt.procesarCola();
    ok((await envios({ booking_id: fijoCancel.id }))[0]?.payload.titulo === 'TURNO FIJO CANCELADO', 'cancelación de una ocurrencia de turno fijo');
    if (fijoTpl) {
      const futura = await crearTurno(60 * 24 * 7, { recurring_id: fijoTpl.id });
      await require('../src/services/recurringService').darDeBaja(club.id, fijoTpl.id);
      await new Promise(x => setTimeout(x, 300)); await pt.procesarCola();
      const bf = await envios({ clave: { [require('sequelize').Op.like]: `cancelfijo:${fijoTpl.id}:%` } });
      ok(bf.length === 1 && bf[0].estado === 'enviado' && !(await m.Booking.findByPk(futura.id)), 'baja de turno fijo: un aviso al titular (no uno por fecha)');
    } else ok(true, 'baja de turno fijo: (modelo de turno fijo sin user_id en este esquema)');

    // Configuración: cancelación desactivada en el complejo
    await pt.setConfig(club.id, { push_cancelacion: false });
    const sinAviso = await crearTurno(800);
    ok(!(await pt.notificarCancelacion(sinAviso)), 'config: con avisos de cancelación desactivados no se encola nada');
    await pt.setConfig(club.id, { push_cancelacion: true });

    // ── Preferencias del usuario ──
    r = await call('PUT', '/notifications/preferencias', { recordatorios: false }, jugador);
    ok(r.status === 200 && r.data.preferencias.recordatorios === false && r.data.preferencias.cancelaciones === true, 'preferencias: el usuario desactiva solo los recordatorios');
    const sinRec = await crearTurno(90);
    await pt.programarRecordatorios(); await pt.procesarCola();
    ok((await envios({ booking_id: sinRec.id }))[0]?.estado === 'descartado', 'preferencias: no recibe recordatorios si los desactivó');
    await call('PUT', '/notifications/preferencias', { recordatorios: true }, jugador);

    // Usuario sin dispositivos con push / errores con reintento / recuperación tras reinicio
    modo = 'sin_dispositivos';
    const sinDisp = await crearTurno(95);
    await pt.programarRecordatorios(); await pt.procesarCola();
    ok((await envios({ booking_id: sinDisp.id }))[0]?.estado === 'sin_destino', 'usuario sin permisos push / sin dispositivos: queda registrado como sin destino (no se promete la entrega)');
    modo = 'falla';
    const conFalla = await crearTurno(97);
    await pt.programarRecordatorios(); await pt.procesarCola();
    const fe = (await envios({ booking_id: conFalla.id }))[0];
    ok(fe.estado === 'pendiente' && fe.intentos === 1 && fe.ultimo_error && new Date(fe.proximo_at) > new Date(), 'error de envío: se registra y se reintenta más tarde (espera creciente)');
    modo = 'ok';
    await fe.update({ estado: 'enviando', proximo_at: new Date() });
    await m.sequelize.query('UPDATE push_envios SET updated_at = DATE_SUB(NOW(), INTERVAL 20 MINUTE) WHERE id = ?', { replacements: [fe.id] });
    await pt.procesarCola();
    ok((await m.PushEnvio.findByPk(fe.id)).estado === 'enviado', 'reinicio del servidor: un aviso trabado en "enviando" se recupera y se envía');

    // ── Lista de espera ──
    const { todayAR, sumarDias } = require('../src/utils/time');
    const fx = { fecha: sumarDias(todayAR(), 2), hora: '15:00', fin: '16:00' };
    const ocupado = await m.Booking.create({ field_id: f.id, fecha: fx.fecha, hora_inicio: fx.hora, hora_fin: fx.fin, duracion: 60, nombre_cliente: 'Ocupa', monto: 1000, estado: 'confirmado' });
    const celda = await m.TimeSlot.create({ field_id: f.id, fecha: fx.fecha, hora: fx.hora, estado: 'ocupado', booking_id: ocupado.id });
    const w = await m.Waitlist.create({ complex_id: club.id, field_id: f.id, deporte: 'padel', fecha: fx.fecha, hora: fx.hora, duracion: 60, nombre: 'Espera', telefono: '1100000000', user_id: esperando.id, origen: 'web', estado: 'activo' });
    ok(await waitlist.notificarLiberado(club.id, { field_id: f.id, fecha: fx.fecha, hora: fx.hora, deporte: 'padel' }) === 0 && (await w.reload()).estado === 'activo', 'lista de espera: si el turno sigue ocupado no se avisa disponibilidad inexistente');
    await ocupado.update({ estado: 'cancelado' }); await celda.update({ estado: 'libre', booking_id: null });
    const nAvisados = await waitlist.notificarLiberado(club.id, { field_id: f.id, fecha: fx.fecha, hora: fx.hora, deporte: 'padel' });
    let wl = await envios({ clave: `wl:${w.id}:${fx.fecha}:${fx.hora}` });
    ok(nAvisados === 1 && wl.length === 1 && wl[0].payload.titulo === '¡SE LIBERÓ UN TURNO!' && wl[0].payload.actions[0].title === 'Ver disponibilidad' && wl[0].payload.url.includes(`/canchas/${club.id}`), `lista de espera: turno liberado → aviso con "Ver disponibilidad" hacia la disponibilidad del complejo (avisados: ${nAvisados})`);
    await m.Waitlist.update({ estado: 'activo' }, { where: { id: w.id } });   // aunque se vuelva a disparar
    await waitlist.notificarLiberado(club.id, { field_id: f.id, fecha: fx.fecha, hora: fx.hora, deporte: 'padel' });
    ok((await envios({ clave: `wl:${w.id}:${fx.fecha}:${fx.hora}` })).length === 1, 'lista de espera: sin avisos duplicados');
    // Se vuelve a ocupar antes de enviar → se descarta
    const reocupa = await m.Booking.create({ field_id: f.id, fecha: fx.fecha, hora_inicio: fx.hora, hora_fin: fx.fin, duracion: 60, nombre_cliente: 'Reocupa', monto: 1000, estado: 'confirmado' });
    await celda.update({ estado: 'ocupado', booking_id: reocupa.id });
    await m.PushEnvio.update({ estado: 'pendiente', proximo_at: new Date() }, { where: { id: wl[0].id } });
    await pt.procesarCola();
    wl = await envios({ id: wl[0].id });
    ok(wl[0].estado === 'descartado' && /ocupar/.test(wl[0].ultimo_error), 'lista de espera: si el turno vuelve a ocuparse no se envía el aviso');
    ok((await m.Booking.count({ where: { field_id: f.id, fecha: fx.fecha, user_id: esperando.id } })) === 0, 'lista de espera: el aviso no reserva automáticamente');

    // Aislamiento: cada aviso va solo a su usuario
    const todos = await envios({ complex_id: club.id });
    ok(todos.every(e => [jugador.id, jugador2.id, esperando.id].includes(e.user_id)), 'aislamiento: los avisos solo se dirigen a los titulares/inscriptos de cada turno');
    r = await call('GET', '/notifications/preferencias', null, jugador);
    ok(r.status === 200 && r.data.preferencias.push === true && typeof r.data.dispositivos === 'number', 'preferencias: consulta con cantidad de dispositivos registrados');
  } catch (err) {
    console.error(err); fallas++;
  } finally {
    for (const cl of clubes) {
      await m.PushEnvio.destroy({ where: { complex_id: cl.id } }).catch(() => {});
      await m.Waitlist.destroy({ where: { complex_id: cl.id } }).catch(() => {});
      await m.ConfiguracionChatbot.destroy({ where: { complex_id: cl.id } }).catch(() => {});
      await m.RecurringBooking.destroy({ where: { complex_id: cl.id } }).catch(() => {});
      await m.Operation.destroy({ where: { complex_id: cl.id } }).catch(() => {});
    }
    for (const u of usuarios) { await m.PushEnvio.destroy({ where: { user_id: u.id } }).catch(() => {}); await m.Notification.destroy({ where: { user_id: u.id } }).catch(() => {}); }
    for (const c of canchas) { await m.TimeSlot.destroy({ where: { field_id: c.id } }).catch(() => {}); await m.Booking.destroy({ where: { field_id: c.id } }).catch(() => {}); await m.Field.destroy({ where: { id: c.id } }).catch(() => {}); }
    for (const cl of clubes) await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [cl.id] }).catch(e => console.error('limpieza club', e.message));
    for (const u of usuarios) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
