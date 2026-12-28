/**
 * tests/agenda-intervalo.e2e.js — Agendas (administrador, colaborador y pública) con el intervalo del complejo.
 *
 *   npm run test:agenda:intervalo
 *
 * Complejos TEMPORALES (se borran al final). Pruebas 16–28: misma configuración (Configuración de Chatbot) para
 * las tres agendas, horarios intermedios, reservas de 60/90/120 con su duración real, sin superposiciones,
 * cambio 30 → 60 sin tocar reservas, persistencia, aislamiento entre complejos y permisos del colaborador.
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
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const s = Date.now();
  const usuarios = [], clubes = [], canchas = [], colabs = [];
  const mkU = async (n, rol = 'complex_admin') => { const u = await m.User.create({ nombre: n, apellido: 'AG', email: `ag-${n}-${s}@test.local`, password: 'x', rol, activo: true }); usuarios.push(u); return u; };
  const tok = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '30m' });
  const call = async (method, path, body, u) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...(u && { Authorization: `Bearer ${tok(u)}` }), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const FECHA = '2027-04-14';
  try {
    const admin = await mkU('Admin'), admin2 = await mkU('Admin2'), colabU = await mkU('Colab', 'collaborator'), sinAgenda = await mkU('SinAgenda', 'collaborator');
    const club = await m.Complex.create({ nombre: `AG TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true }); clubes.push(club);
    const club2 = await m.Complex.create({ nombre: `AG TEST2 ${s}`, direccion: 'x', owner_id: admin2.id, activo: true }); clubes.push(club2);
    colabs.push(await m.Collaborator.create({ complex_id: club.id, user_id: colabU.id, nombre: 'Colab', activo: true, permisos: { agenda: true } }));
    colabs.push(await m.Collaborator.create({ complex_id: club.id, user_id: sinAgenda.id, nombre: 'SinAgenda', activo: true, permisos: { reservas: false, torneos: true } }));
    const crear = async (c, u, body = {}) => { const r = await call('POST', `/settings/${c.id}/fields`, { nombre: `Cancha ${canchas.length + 1}`, deporte: 'padel', superficie: 'dura', activa: true, hora_apertura: '08:00', hora_cierre: '13:00', precio_base: 1000, duraciones_permitidas: [60, 90, 120], ...body }, u); if (r.status !== 201) throw new Error(`cancha: ${r.status} ${JSON.stringify(r.data)}`); canchas.push(r.data); return r.data; };
    const f1 = await crear(club, admin), f2 = await crear(club2, admin2);
    const agenda = (u = admin, f = f1, c = club) => call('GET', `/agenda/${c.id}/cancha/${f.id}?date=${FECHA}`, null, u);
    const horas = (r) => r.data.slots.map(x => x.hora);
    const intervalo = (v, c = club, u = admin) => call('PUT', `/settings/${c.id}/chatbot`, { chatbot_intervalo: v }, u);

    // ── 16–19: 60 minutos en las tres agendas ──
    const a60 = await agenda();
    ok(a60.status === 200 && a60.data.intervalo === 60 && horas(a60).join() === '08:00,09:00,10:00,11:00,12:00', `16/18: administrador cada 60' (${horas(a60).join(' ')})`);
    const c60 = await agenda(colabU);
    ok(c60.status === 200 && horas(c60).join() === horas(a60).join(), '19: el colaborador ve la misma grilla');
    const p60 = await call('GET', `/public/complexes/${club.id}/slots?date=${FECHA}`);
    ok(p60.status === 200 && p60.data.intervalo === 60 && p60.data.slots.map(x => x.hora).join() === '08:00,09:00,10:00,11:00,12:00', '17: agenda pública cada 60\'');

    // ── 20–21: 30 minutos ──
    await intervalo(30);
    const a30 = await agenda();
    ok(horas(a30).join() === '08:00,08:30,09:00,09:30,10:00,10:30,11:00,11:30,12:00,12:30', `20/21: administrador cada 30' con 08:30, 09:30, 10:30 (${horas(a30).join(' ')})`);
    ok(horas(await agenda(colabU)).join() === horas(a30).join(), '21: colaborador también cada 30\'');
    const p30 = await call('GET', `/public/complexes/${club.id}/slots?date=${FECHA}`);
    ok(p30.data.intervalo === 30 && p30.data.slots.map(x => x.hora).includes('09:30') && !p30.data.slots.map(x => x.hora).includes('12:30'), '17: pública cada 30\' (sin turnos que terminen después del cierre)');

    // ── 22–24 / 4.6: reservas A 08:00–09:30, B 09:30–10:30, C 10:30–12:30 desde la agenda (19:30 sin redondeo) ──
    const res = (hora, duracion, u = admin) => call('POST', `/agenda/${club.id}/reservar`, { field_id: f1.id, fecha: FECHA, hora, duracion, nombre_cliente: `R ${hora}` }, u);
    const rA = await res('08:00', 90), rB = await res('09:30', 60, colabU), rC = await res('10:30', 120);
    ok([rA, rB, rC].every(r => r.status === 201), `22: tres reservas de 90, 60 (colaborador, a las 09:30 sin redondear) y 120 minutos (${[rA, rB, rC].map(r => r.status).join(', ')})`);
    const b = await m.Booking.findAll({ where: { field_id: f1.id, fecha: FECHA }, order: [['hora_inicio', 'ASC']] });
    ok(b.map(x => `${x.hora_inicio}-${x.hora_fin}`).join() === '08:00-09:30,09:30-10:30,10:30-12:30', '22: horarios y duraciones reales guardados tal cual');
    const g = (await agenda()).data.slots;
    const de = (bk) => g.filter(x => x.booking_id === bk.id);
    ok(de(b[0]).length === 3 && de(b[1]).length === 2 && de(b[2]).length === 4, '23: con grilla de 30\' cada reserva ocupa tantas filas como su duración (3 · 2 · 4)');
    ok(b.every(bk => de(bk).filter(x => x.isFirstOfBooking).length === 1 && de(bk).find(x => x.isFirstOfBooking).hora === bk.hora_inicio), '23: una sola fila "inicio" por reserva, justo en su hora real (no se divide en varias reservas)');
    ok(g.filter(x => x.hora < '12:30').every(x => x.estado === 'ocupado') && g.find(x => x.hora === '12:30').estado === 'libre', '24: 08:00–12:30 ocupado sin huecos y 12:30 libre (C termina 12:30: no se redondea)');
    const sup = await res('09:00', 60);
    ok(sup.status === 409, '24: reservar 09:00 encima de A/B → bloqueado');

    // ── 25–26: cambiar a 60 → las reservas mantienen sus horarios reales ──
    await intervalo(60);
    const g60 = (await agenda()).data.slots;
    ok(g60.map(x => x.hora).join() === '08:00,09:00,10:00,11:00,12:00', '25: vuelve a la grilla de 60\'');
    const primeras = g60.filter(x => x.isFirstOfBooking).map(x => `${x.hora}:${x.booking.hora_inicio}-${x.booking.hora_fin}`);
    ok(primeras.includes('08:00:08:00-09:30') && primeras.includes('10:00:09:30-10:30') && g60.every(x => x.estado === 'ocupado'), `26: en 60' cada reserva conserva su horario real (sin redondear ni desplazar: ${primeras.join(' · ')})`);
    ok((await m.Booking.findAll({ where: { field_id: f1.id, fecha: FECHA } })).map(x => `${x.hora_inicio}-${x.hora_fin}`).sort().join() === '08:00-09:30,09:30-10:30,10:30-12:30', '26: cambiar el intervalo no modifica ninguna reserva');

    // ── 27–28: persistencia y aislamiento ──
    await intervalo(30);
    ok((await call('GET', `/settings/${club.id}/chatbot`, null, admin)).data.chatbot_intervalo === 30 && (await agenda()).data.intervalo === 30, '27: el intervalo persiste al volver a entrar');
    const a2 = await agenda(admin2, f2, club2);
    ok(a2.data.intervalo === 60 && horas(a2).every(x => x.endsWith(':00')), '28: el otro complejo mantiene su propio intervalo (60)');
    ok((await agenda(admin2)).status === 403 && (await agenda(sinAgenda)).status === 403, 'permisos: admin de otro complejo y colaborador sin permiso de agenda → 403');
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    for (const c of canchas) { await m.TimeSlot.destroy({ where: { field_id: c.id } }).catch(() => {}); await m.Booking.destroy({ where: { field_id: c.id } }).catch(() => {}); }
    for (const cl of clubes) { await m.Operation.destroy({ where: { complex_id: cl.id } }).catch(() => {}); await m.ClubIntegration.destroy({ where: { club_id: cl.id } }).catch(() => {}); await m.RecurringBooking.destroy({ where: { complex_id: cl.id } }).catch(() => {}); }
    for (const c of colabs) await c.destroy().catch(() => {});
    for (const c of canchas) await m.Field.destroy({ where: { id: c.id } }).catch(() => {});
    for (const cl of clubes) await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [cl.id] }).catch(e => console.error('limpieza club', e.message));
    for (const u of usuarios) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
