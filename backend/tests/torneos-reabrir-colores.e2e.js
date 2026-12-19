/**
 * tests/torneos-reabrir-colores.e2e.js — Reapertura por división y colores de la grilla.
 *   npm run test:torneos:reabrir-colores
 *
 * Torneo con 8va y 7ma × Femenino / Masculino (SUMA 15 = 8va, relámpago). Reabrir 8:femenino no toca
 * 8:masculino ni el estado del torneo; sin género → 400. Grilla: color estable por división (categoría +
 * género), igual tras intercambiar y recargar.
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
  const base = `http://127.0.0.1:${server.address().port}/api/torneos`;
  const s = Date.now();
  const sfx = String(s % 100000).padStart(5, '0');
  const admin = await m.User.create({ nombre: 'Rita', apellido: 'Reabre', email: `rc-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const colabU = await m.User.create({ nombre: 'Colo', apellido: 'Rc', email: `rcc-${s}@test.local`, password: 'x', rol: 'collaborator', activo: true });
  const club = await m.Complex.create({ nombre: `RC TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  await m.Collaborator.create({ complex_id: club.id, user_id: colabU.id, activo: true, permisos: { torneos: true } });
  const canchas = [];
  for (let i = 1; i <= 4; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body, u = admin) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tk(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  let n = 0;
  const jug = (categoria, genero) => { n++; return { nombre: `Jug${n}`, dni: String(59000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `rc${n}-${s}@test.local`, categoria, genero }; };
  const franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }];
  try {
    const liga = (await call('POST', '/ligas', { nombre: 'Liga RC' })).data;
    const t = (await call('POST', '/torneos', { nombre: 'Reabrir', liga_id: liga.id, categorias: [7, 8], generos: ['masculino', 'femenino'], tipo: 'unico', formato: 'relampago_rr', nombres_categorias: { 8: 'SUMA 15' }, fecha_inicio: '2027-05-08', fecha_fin: '2027-05-08', cupo_parejas: 60, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0 })).data;
    ids.push(t.id);
    await call('PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    await call('PUT', `/torneos/${t.id}/estado`, { estado: 'inscripcion' });
    for (const [cat, g] of [[8, 'femenino'], [8, 'masculino'], [7, 'femenino'], [7, 'masculino']]) {
      for (let i = 0; i < 4; i++) await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: cat, genero: g, jugadores: [jug(cat, g), jug(cat, g)], horarios_preferidos: franja, pagado: true });
      const z = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: `${cat}:${g}` });
      if (z.status !== 200) console.log('zonas', cat, g, z.status, z.data?.message);
    }
    const parejasAntes = JSON.stringify(await m.TorneoPareja.findAll({ where: { torneo_id: t.id }, order: [['id', 'ASC']], raw: true }));
    const partidosAntes = JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: t.id }, attributes: ['id', 'pareja1_id', 'pareja2_id', 'estado'], order: [['id', 'ASC']], raw: true }));
    const estadoTorneo = (await m.Torneo.findByPk(t.id)).estado;
    const est = async () => Object.fromEntries((await call('GET', `/torneos/${t.id}/inscripciones/estado`)).data.categorias.map(c => [c.clave, c]));

    const e0 = await est();
    ok(Object.values(e0).every(c => c.inscripciones_cerradas), 'las 4 divisiones con inscripciones cerradas (zonas armadas)');
    ok(e0['8:femenino'].nombre === 'SUMA 15 Femenino', 'P5: el estado de la división trae el nombre personalizado (SUMA 15 Femenino) para el formulario');

    // Seguridad: sin género o sin división → 400; colaborador → 403
    const sinGen = await call('POST', `/torneos/${t.id}/inscripciones/reabrir`, { categoria_id: '8', motivo: 'Prueba sin género' });
    ok(sinGen.status === 400 && /género/.test(sinGen.data?.message), `solo la categoría (sin género) → 400 ("${sinGen.data?.message}")`);
    ok((await call('POST', `/torneos/${t.id}/inscripciones/reabrir`, { motivo: 'Prueba sin división' })).status === 400, 'sin división con varias divisiones → 400 (no hay reapertura general implícita)');
    ok((await call('POST', `/torneos/${t.id}/inscripciones/reabrir`, { categoria_id: '3:femenino', motivo: 'Prueba división ajena' })).status === 404, 'división que no es del torneo → 404');
    ok((await call('POST', `/torneos/${t.id}/inscripciones/reabrir`, { categoria_id: '8:femenino', motivo: 'Prueba colaborador' }, colabU)).status === 403, 'colaborador sin rol de administrador → 403');
    ok(Object.values(await est()).every(c => c.inscripciones_cerradas), 'los intentos rechazados no reabrieron nada');

    // P1 / P4: reabrir 8va Femenino (clave real "8:femenino", no el nombre visible)
    const r1 = await call('POST', `/torneos/${t.id}/inscripciones/reabrir`, { categoria_id: '8:femenino', motivo: 'Pareja faltante' });
    const e1 = await est();
    ok(r1.status === 200 && r1.data.reabiertas.join() === '8:femenino', 'P1/P4: reabre exactamente 8:femenino');
    ok(!e1['8:femenino'].inscripciones_cerradas && e1['8:masculino'].inscripciones_cerradas && e1['7:femenino'].inscripciones_cerradas && e1['7:masculino'].inscripciones_cerradas,
      'P7: 8va Masculino, 7ma Femenino y 7ma Masculino siguen cerradas');
    ok((await m.Torneo.findByPk(t.id)).estado === estadoTorneo, `P6: el estado general del torneo no cambió (${estadoTorneo})`);
    const ins = await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: 8, genero: 'masculino', jugadores: [jug(8, 'masculino'), jug(8, 'masculino')], horarios_preferidos: franja });
    ok(ins.status === 409, 'P2: 8va Masculino sigue sin admitir parejas (409)');
    // P2: reabrir 8va Masculino no afecta a 8va Femenino
    const r2 = await call('POST', `/torneos/${t.id}/inscripciones/reabrir`, { categoria_id: '8:masculino', motivo: 'Otra pareja faltante' });
    const e2 = await est();
    ok(r2.status === 200 && r2.data.reabiertas.join() === '8:masculino' && !e2['8:femenino'].inscripciones_cerradas && e2['7:masculino'].inscripciones_cerradas, 'P2: reabrir 8va Masculino solo afecta a 8va Masculino');
    const aud = (await call('GET', `/torneos/${t.id}/inscripciones/auditoria?categoria_id=8:femenino`)).data;
    ok(aud.some(a => a.accion === 'inscripciones_reabiertas' && a.genero === 'femenino' && a.motivo === 'Pareja faltante'), 'auditoría de la reapertura con su división');
    ok(JSON.stringify(await m.TorneoPareja.findAll({ where: { torneo_id: t.id }, order: [['id', 'ASC']], raw: true })) === parejasAntes, 'P17: las inscripciones existentes no cambiaron');

    // ── Grilla: colores ──
    const g1 = (await call('GET', `/torneos/${t.id}/grilla`)).data;
    const ps = g1.ordenes.flatMap(o => o.celdas.map(c => c.partido)).filter(Boolean);
    const color = new Map();
    let mismo = true;
    for (const p of ps) { if (color.has(p.division_clave) && color.get(p.division_clave) !== p.division_color) mismo = false; color.set(p.division_clave, p.division_color); }
    ok(color.size === 4 && new Set(color.values()).size === 4, `P8: 4 divisiones → 4 colores distintos (${[...color].map(([k, v]) => `${k}=${v}`).join(', ')})`);
    ok(mismo, 'P9: todos los partidos de una misma división tienen el mismo color');
    ok(color.get('8:femenino') !== color.get('8:masculino'), 'P10: 8va Femenino y 8va Masculino con colores diferentes');
    // P11: intercambio
    let hecho = null;
    for (const a of ps) {
      for (const b of ps) {
        if (hecho || a.division_clave === b.division_clave || a.orden === b.orden) continue;
        const posiciones = { [a.id]: { field_id: a.field_id, fecha: a.fecha, hora: a.hora }, [b.id]: { field_id: b.field_id, fecha: b.fecha, hora: b.hora } };
        const r = await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: a.id, b: b.id, posiciones });
        if (r.status === 200) hecho = { a, b, g: r.data.grilla };
      }
      if (hecho) break;
    }
    if (hecho) {
      const pos = (g, id) => g.ordenes.flatMap(o => o.celdas.map(c => c.partido)).find(x => x?.id === id);
      const na = pos(hecho.g, hecho.a.id), nb = pos(hecho.g, hecho.b.id);
      ok(na.orden === hecho.b.orden && na.division_color === hecho.a.division_color && nb.division_color === hecho.b.division_color,
        `P11: tras intercambiar #${hecho.a.numero} (${hecho.a.division}) y #${hecho.b.numero} (${hecho.b.division}) cada uno conserva el color de su división`);
    } else ok(false, 'P11: no se encontró un intercambio válido entre divisiones distintas');
    const g2 = (await call('GET', `/torneos/${t.id}/grilla`)).data;
    ok(g2.ordenes.flatMap(o => o.celdas.map(c => c.partido)).filter(Boolean).every(p => color.get(p.division_clave) === p.division_color), 'P12: al recargar, los colores son los mismos');
    // P13: estados intactos con color
    await call('POST', `/torneos/${t.id}/iniciar`);
    const g3 = (await call('GET', `/torneos/${t.id}/grilla`)).data;
    ok(g3.en_curso.filter(x => x.partido).length > 0 && g3.en_curso.every(x => !x.partido || (x.partido.estado === 'en_curso' && x.partido.division_color === color.get(x.partido.division_clave))),
      'P13: EN CURSO sigue identificado (estado) y conserva el color de su división');
    ok(JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: t.id }, attributes: ['id', 'pareja1_id', 'pareja2_id', 'estado'], order: [['id', 'ASC']], raw: true })) === partidosAntes, 'P18: parejas y estados de los partidos intactos (no se modificó el fixture)');
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PadelJugador.destroy({ where: { id_tenant: club.id } });
    await m.TorneoLiga.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } });
    await m.Collaborator.destroy({ where: { complex_id: club.id } }).catch(() => {});
    await m.Field.destroy({ where: { id: canchas.map(c => c.id) } });
    await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [club.id] }).catch(() => {});
    for (const u of [admin, colabU]) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
