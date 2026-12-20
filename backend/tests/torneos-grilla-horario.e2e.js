/**
 * tests/torneos-grilla-horario.e2e.js — Horario asignado en cada tarjeta de la Grilla.
 * Verifica que cada partido de la grilla trae SU fecha/hora/cancha (las de torneo_partidos), que al
 * reprogramarlo aparece el horario vigente, y los formateadores del frontend (horaHs / fechaNum).
 *   npm run test:torneos:grilla:horario
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
process.env.TORNEO_PUSH_JOBS = '0';
const path = require('path');
const { pathToFileURL } = require('url');

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };

(async () => {
  const fe = (f) => import(pathToFileURL(path.join(__dirname, '../../frontend/src/utils', f)).href);
  const { horaHs, fechaNum } = await fe('torneos.js');
  const { proximosDe } = await fe('grillaProximos.js');

  // Formateadores: texto puro, sin Date / UTC; nunca undefined, null ni Invalid Date
  ok(horaHs('19:30:00') === '19:30 hs' && horaHs('09:05') === '09:05 hs' && horaHs('9:05') === '09:05 hs', 'formato 24 h: "19:30:00" → "19:30 hs", "9:05" → "09:05 hs"');
  ok(horaHs('00:00:00') === '00:00 hs' && horaHs('23:59:00') === '23:59 hs', 'medianoche y 23:59 sin conversión de zona horaria');
  ok([null, undefined, '', 'abc', 'Invalid Date', NaN].every(v => horaHs(v) === null), 'sin hora válida → null (la tarjeta muestra "Horario sin asignar")');
  ok(fechaNum('2026-12-20') === '20/12/2026' && fechaNum(null) === '' && fechaNum('x') === '', 'fecha "2026-12-20" → "20/12/2026" (inválida → vacío)');

  const jwt = require('jsonwebtoken');
  const app = require('../src/app');
  const m = require('../src/models');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/torneos`;
  const s = Date.now();
  const sfx = String(s % 100000).padStart(5, '0');
  const admin = await m.User.create({ nombre: 'Hora', apellido: 'Grilla', email: `gh-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `GH TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const canchas = [];
  for (let i = 1; i <= 2; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, p, body) => {
    const r = await fetch(`${base}/club/${club.id}${p}`, { method, headers: { Authorization: `Bearer ${tk(admin)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  let n = 0;
  const jug = (cat) => { n++; return { nombre: `Jugadora con un apellido larguísimo número ${n}`, dni: String(60000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `gh${n}-${s}@test.local`, categoria: cat, genero: 'femenino' }; };
  const franja = [{ fecha: null, desde: '17:00', hasta: '23:00' }];
  const todos = (g) => g.ordenes.flatMap(o => o.celdas.filter(c => c.partido).map(c => ({ ...c.partido, celda: c, ordenFila: o })));

  try {
    const liga = (await call('POST', '/ligas', { nombre: 'Liga GH' })).data;
    const t = (await call('POST', '/torneos', { nombre: 'Horario grilla', liga_id: liga.id, categorias: [8, 7], generos: ['femenino'], tipo: 'unico', formato: 'relampago_rr', fecha_inicio: '2027-11-13', fecha_fin: '2027-11-13', cupo_parejas: 60, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0 })).data;
    ids.push(t.id);
    await call('PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    await call('PUT', `/torneos/${t.id}/estado`, { estado: 'inscripcion' });
    for (const [cat, cant] of [[8, 8], [7, 4]]) {
      for (let i = 0; i < cant; i++) await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: cat, genero: 'femenino', jugadores: [jug(cat), jug(cat)], horarios_preferidos: franja, pagado: true });
      await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: `${cat}:femenino` });
    }
    const grilla = async () => (await call('GET', `/torneos/${t.id}/grilla`)).data;
    let g = await grilla();
    const db = new Map((await m.TorneoPartido.findAll({ where: { torneo_id: t.id }, raw: true })).map(p => [p.id, p]));
    const ps = todos(g);

    // P1 / P2: cada tarjeta trae la fecha / hora / cancha de SU fila en torneo_partidos (y coincide con su celda)
    ok(ps.length === 18 && ps.every(p => p.fecha === db.get(p.id).fecha && p.hora === db.get(p.id).hora), 'P1: los 18 partidos traen la fecha y hora guardadas en torneo_partidos');
    ok(ps.every(p => p.field_id === db.get(p.id).field_id && p.cancha === canchas.find(c => c.id === p.field_id)?.nombre), 'P1: cada uno trae su cancha');
    ok(ps.every(p => p.hora.slice(0, 5) === p.celda.hora.slice(0, 5) && p.fecha === p.celda.fecha && p.field_id === p.celda.field_id), 'P2: el horario de la tarjeta es el de su propio slot (nunca el de otro partido)');
    ok(new Set(ps.map(p => horaHs(p.hora))).size > 1 && ps.every(p => /^\d{2}:\d{2} hs$/.test(horaHs(p.hora))), `P2: horarios distintos según el slot (${[...new Set(ps.map(p => horaHs(p.hora)))].join(', ')})`);
    // P5: categorías y zonas no se mezclan
    ok(ps.every(p => p.division_clave === `${db.get(p.id).categoria_id}:femenino`) && new Set(ps.map(p => p.division_clave)).size === 2, 'P5: cada partido con su categoría / zona y su horario (2 categorías)');

    // P3: sin horario → la grilla lo manda con hora null (la UI muestra "Horario sin asignar")
    const sinHora = ps.find(p => p.division_clave === '7:femenino');
    await m.TorneoPartido.update({ fecha: null, hora: null, field_id: null, estado: 'pendiente' }, { where: { id: sinHora.id } });
    g = await grilla();
    const sp = g.sin_programar.find(p => p.id === sinHora.id);
    ok(sp && sp.hora == null && horaHs(sp.hora) === null && !todos(g).some(p => p.id === sinHora.id), 'P3: partido sin horario → "Horario sin asignar" (sin undefined / Invalid Date) y fuera de las celdas');

    // P4: reprogramar (mover a un slot libre) → la grilla muestra el horario NUEVO
    const libre = g.ordenes.flatMap(o => o.celdas).find(c => !c.partido && c.slot?.estado === 'libre');
    const aMover = todos(g).find(p => p.intercambiable);
    const mv = await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: aMover.id, field_id: libre.field_id, fecha: libre.fecha, hora: libre.hora });
    g = await grilla();
    const movido = todos(g).find(p => p.id === aMover.id);
    ok(mv.status === 200 && movido.hora.slice(0, 5) === libre.hora.slice(0, 5) && movido.field_id === libre.field_id, `P4: reprogramado ${horaHs(aMover.hora)} → ${horaHs(movido?.hora)}: la grilla muestra el horario vigente`);
    ok((await m.TorneoPartido.findByPk(aMover.id)).hora.slice(0, 5) === libre.hora.slice(0, 5), 'P4: el horario nuevo quedó guardado en la base');

    // P6 / P9: Ver próximos (criterio por estado, sin cambios) + cada uno con su horario; estados intactos
    await call('POST', `/torneos/${t.id}/iniciar`);
    g = await grilla();
    const prox = proximosDe(g);
    ok(prox.length > 0 && prox.every(p => p.estado === 'proximo' && horaHs(p.hora) && p.hora === db.get(p.id)?.hora || p.id === aMover.id), 'P6: "Ver próximos" sigue mostrando solo PRÓXIMOS, cada uno con su horario');
    const enCurso = todos(g).filter(p => p.estado === 'en_curso');
    ok(enCurso.length === 2 && enCurso.every(p => horaHs(p.hora)), 'P9: los EN CURSO también muestran su horario');
    await call('PUT', `/torneos/${t.id}/partidos/${enCurso[0].id}/resultado`, { sets: [[4, 2]] });
    g = await grilla();
    const fin = todos(g).find(p => p.id === enCurso[0].id);
    ok(fin.estado === 'finalizado' && fin.hora === enCurso[0].hora && fin.resultado?.sets?.length === 1, 'P9: el FINALIZADO conserva su horario programado y muestra el resultado');
  } catch (err) {
    console.error(err); ok(false, `excepción: ${err.message}`);
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PadelJugador.destroy({ where: { id_tenant: club.id } });
    await m.TorneoLiga.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } });
    await m.Field.destroy({ where: { id: canchas.map(c => c.id) } });
    await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [club.id] }).catch(() => {});
    await admin.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
