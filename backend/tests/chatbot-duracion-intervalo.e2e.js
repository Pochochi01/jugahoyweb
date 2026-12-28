/**
 * tests/chatbot-duracion-intervalo.e2e.js — Configuración de Chatbot: duraciones 60/90/120 e intervalo 60/30.
 *
 *   npm run test:chatbot:horarios
 *
 * Complejos TEMPORALES (se borran al final). Pruebas 7–15: duraciones ofrecidas, intervalo, 09:30 + 90 = 11:00,
 * superposiciones (chatbot, agenda y turnos de distinto inicio), persistencia, aislamiento entre complejos y
 * compatibilidad con reservas / duraciones viejas.
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
process.env.TORNEO_PUSH_JOBS = '0';

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };

(async () => {
  const jwt = require('jsonwebtoken');
  const app = require('../src/app');
  const m = require('../src/models');
  const bot = require('../src/controllers/chatbotController');
  const disp = require('../src/services/disponibilidad');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const s = Date.now();
  const usuarios = [], clubes = [], canchas = [];
  const mkU = async (n) => { const u = await m.User.create({ nombre: n, apellido: 'CB', email: `cb-${n}-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true }); usuarios.push(u); return u; };
  const tok = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '30m' });
  const call = async (method, path, body, u) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...(u && { Authorization: `Bearer ${tok(u)}` }), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const FECHA = '2027-03-10';
  try {
    const admin = await mkU('Admin'), admin2 = await mkU('Admin2');
    const club = await m.Complex.create({ nombre: `CB TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true }); clubes.push(club);
    const club2 = await m.Complex.create({ nombre: `CB TEST2 ${s}`, direccion: 'x', owner_id: admin2.id, activo: true }); clubes.push(club2);

    // Canchas creadas por la API (valida duraciones)
    const crear = async (c, u, body) => { const r = await call('POST', `/settings/${c.id}/fields`, { nombre: `Cancha ${canchas.length + 1}`, deporte: 'padel', superficie: 'dura', activa: true, hora_apertura: '08:00', hora_cierre: '13:00', precio_base: 1000, ...body }, u); if (r.status === 201) canchas.push(r.data); else if (!body.duraciones_permitidas?.includes(45)) console.log('crear cancha:', r.status, JSON.stringify(r.data)); return r; };
    const malo = await crear(club, admin, { duraciones_permitidas: [45] });
    ok(malo.status === 400 && /60, 90 o 120/.test(malo.data?.message), 'validación: una duración distinta de 60/90/120 se rechaza');
    const c1 = (await crear(club, admin, { duraciones_permitidas: [60] })).data;

    // ── 7: solo 60 minutos ──
    ok(JSON.stringify(await bot._duracionesOfrecidas(club.id)) === '[60]', '7: con solo 60 minutos el chatbot ofrece únicamente 60 minutos');
    // ── 8: 60, 90 y 120 ──
    const up = await call('PUT', `/settings/${club.id}/fields/${c1.id}`, { duraciones_permitidas: [60, 90, 120] }, admin);
    ok(up.status === 200 && JSON.stringify(up.data.duraciones_permitidas) === '[60,90,120]', '8: guardar 60, 90 y 120 minutos');
    ok(JSON.stringify(await bot._duracionesOfrecidas(club.id)) === '[60,90,120]', '8: el chatbot ofrece las tres duraciones');

    // ── 9: cada 60 minutos (comportamiento actual) ──
    ok(await bot._intervaloDe(club.id) === 60, '9: sin configurar, el intervalo es 60 (default de configuraciones existentes)');
    let h = Object.keys(await bot._getAvailableByHour(FECHA, club.id, 60)).sort();
    ok(h.join() === '08:00,09:00,10:00,11:00,12:00', `9: cada 60' → horarios en punto (${h.join(' ')})`);

    // ── 10: cada 30 minutos (y 13: persiste) ──
    const pi = await call('PUT', `/settings/${club.id}/chatbot`, { chatbot_intervalo: 30 }, admin);
    const gi = await call('GET', `/settings/${club.id}/chatbot`, null, admin);
    ok(pi.status === 200 && gi.data.chatbot_intervalo === 30, '13: el intervalo se guarda y se recupera al volver a entrar');
    ok((await call('PUT', `/settings/${club.id}/chatbot`, { chatbot_intervalo: 45 }, admin)).status === 400, 'validación: intervalo distinto de 60/30 → 400');
    h = Object.keys(await bot._getAvailableByHour(FECHA, club.id, 60)).sort();
    ok(h.join() === '08:00,08:30,09:00,09:30,10:00,10:30,11:00,11:30,12:00', `10: cada 30' → aparecen los horarios intermedios (${h.join(' ')})`);
    h = Object.keys(await bot._getAvailableByHour(FECHA, club.id, 90)).sort();
    ok(h.at(-1) === '11:30' && !h.includes('12:00'), '10: no ofrece turnos que terminen después del cierre (90\' último inicio 11:30 si cierra 13:00)');

    // ── 14: el otro complejo conserva su configuración ──
    const c2 = (await crear(club2, admin2, { duraciones_permitidas: [60] })).data;
    ok(await bot._intervaloDe(club2.id) === 60 && Object.keys(await bot._getAvailableByHour(FECHA, club2.id, 60)).every(x => x.endsWith(':00')), '14: el otro complejo sigue cada 60 minutos');
    ok((await call('PUT', `/settings/${club.id}/chatbot`, { chatbot_intervalo: 60 }, admin2)).status === 403, '14: un administrador de otro complejo no puede cambiar la configuración');

    // ── 11: reservar 90 minutos a las 09:30 → ocupa hasta las 11:00 ──
    const r11 = await call('POST', '/chatbot/confirm', { field_id: c1.id, fecha: FECHA, hora_inicio: '09:30', duracion: 90, nombre_cliente: 'Prueba 90', telefono_whatsapp: '5493810000001' });
    const b11 = await m.Booking.findByPk(r11.data?.booking_id);
    ok(r11.status === 201 && b11.hora_inicio === '09:30' && b11.hora_fin === '11:00' && b11.duracion === 90, '11: reserva 09:30 + 90 minutos → hasta las 11:00');
    const libres = Object.keys(await bot._getAvailableByHour(FECHA, club.id, 60)).sort();
    ok(['08:00', '08:30', '11:00', '11:30', '12:00'].every(x => libres.includes(x)) && ['09:00', '09:30', '10:00', '10:30'].every(x => !libres.includes(x)), `11: el chatbot deja de ofrecer todo lo que pisa 09:30–11:00 y vuelve a ofrecer desde las 11:00 (${libres.join(' ')})`);
    const occ = Object.keys(await bot._getOccupiedByHour(FECHA, club.id, 60)).sort();
    ok(occ.includes('10:00') && occ.includes('09:00'), '11: esos horarios aparecen como ocupados (lista de espera)');

    // ── 12: superposiciones bloqueadas (aunque empiecen a otra hora) ──
    const r12a = await call('POST', '/chatbot/confirm', { field_id: c1.id, fecha: FECHA, hora_inicio: '10:00', duracion: 60 });
    ok(r12a.status === 409, '12: chatbot 10:00 sobre 09:30–11:00 → bloqueado');
    const r12b = await call('POST', `/agenda/${club.id}/reservar`, { field_id: c1.id, fecha: FECHA, hora: '09:00', duracion: 60, nombre_cliente: 'Agenda' }, admin);
    ok(r12b.status === 409, '12: agenda 09:00–10:00 sobre 09:30–11:00 → bloqueado');
    const r12c = await call('POST', `/agenda/${club.id}/reservar`, { field_id: c1.id, fecha: FECHA, hora: '11:00', duracion: 60, nombre_cliente: 'Agenda 11' }, admin);
    ok(r12c.status === 201 || r12c.status === 200, `12: agenda 11:00 (justo al terminar) → permitido (${r12c.status})`);
    const r12d = await call('POST', '/chatbot/confirm', { field_id: c1.id, fecha: FECHA, hora_inicio: '10:30', duracion: 90 });
    ok(r12d.status === 409, '12: 10:30–12:00 contra dos reservas → bloqueado');
    const r12e = await call('POST', '/chatbot/confirm', { field_id: c1.id, fecha: FECHA, hora_inicio: '08:00', duracion: 90 });
    ok(r12e.status === 201, '12: 08:00–09:30 termina justo cuando empieza la otra → permitido (los bordes no se superponen)');
    const nOk = await m.Booking.count({ where: { field_id: c1.id, fecha: FECHA } });
    ok(nOk === 3, `12: quedan exactamente 3 reservas, sin duplicados (${nOk})`);

    // ── 15: reservas y configuraciones anteriores ──
    // Reserva vieja "en punto" creada como antes (celdas 12:00) → sigue bloqueando por su rango
    const vieja = await m.Booking.create({ field_id: c2.id, fecha: FECHA, hora_inicio: '10:00', hora_fin: '12:00', duracion: 120, nombre_cliente: 'Vieja', estado: 'confirmado', metodo_pago: 'efectivo' });
    for (const hh of ['10:00', '11:00']) await m.TimeSlot.create({ field_id: c2.id, fecha: FECHA, hora: hh, estado: 'ocupado', booking_id: vieja.id });
    const h15 = Object.keys(await bot._getAvailableByHour(FECHA, club2.id, 60)).sort();
    ok(h15.join() === '08:00,09:00,12:00', `15: una reserva existente (10–12) se respeta en la disponibilidad (${h15.join(' ')})`);
    const r15 = await call('POST', `/agenda/${club2.id}/reservar`, { field_id: c2.id, fecha: FECHA, hora: '11:00', duracion: 60, nombre_cliente: 'Choque' }, admin2);
    ok(r15.status === 409, '15: la agenda sigue impidiendo reservar sobre una reserva vieja');
    const ag = await call('GET', `/agenda/${club.id}/cancha/${c1.id}?date=${FECHA}`, null, admin);
    const est = Object.fromEntries(ag.data.slots.map(x => [x.hora, x.estado]));
    ok(ag.status === 200 && est['09:00'] === 'ocupado' && est['10:00'] === 'ocupado' && est['12:00'] === 'libre', '15: la agenda (grilla por hora) muestra ocupadas las horas que toca el turno de 09:30');
    // Duraciones viejas guardadas en horas → se interpretan en minutos
    await m.Field.update({ duraciones_permitidas: [1, 2] }, { where: { id: c2.id } });
    ok(JSON.stringify(await bot._duracionesOfrecidas(club2.id)) === '[60,120]', '15: duraciones viejas en horas (1, 2) se interpretan como 60 y 120 minutos');
    ok(JSON.stringify(disp.normalizarDuraciones([1.5])) === '[90]' && JSON.stringify(disp.normalizarDuraciones(null)) === '[60]', '15: 1.5 h → 90 min; sin datos → 60 (default histórico)');
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    for (const c of canchas) { await m.TimeSlot.destroy({ where: { field_id: c.id } }).catch(() => {}); await m.Booking.destroy({ where: { field_id: c.id } }).catch(() => {}); }
    for (const cl of clubes) { await m.Operation.destroy({ where: { complex_id: cl.id } }).catch(() => {}); await m.ClubIntegration.destroy({ where: { club_id: cl.id } }).catch(() => {}); }
    for (const c of canchas) await m.Field.destroy({ where: { id: c.id } }).catch(() => {});
    for (const cl of clubes) await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [cl.id] }).catch(e => console.error('limpieza club', e.message));
    for (const u of usuarios) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
