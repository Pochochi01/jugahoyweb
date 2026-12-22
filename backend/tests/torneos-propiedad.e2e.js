/**
 * tests/torneos-propiedad.e2e.js — Propiedad de torneos, independencia entre torneos y finalización automática.
 *   npm run test:torneos:propiedad
 *
 * Usuarios: A y B (colaboradores con módulo Torneos), el dueño del complejo y un Administrador General.
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
process.env.TORNEO_PUSH_JOBS = '0';

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };

(async () => {
  const jwt = require('jsonwebtoken');
  const { Op } = require('sequelize');
  const app = require('../src/app');
  const m = require('../src/models');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/torneos`;
  const s = Date.now();
  const sfx = String(s % 100000).padStart(5, '0');
  const mk = (nombre, rol) => m.User.create({ nombre, apellido: 'Prop', email: `prop-${nombre}-${s}@test.local`, password: 'x', rol, activo: true });
  const duenio = await mk('Dueño', 'complex_admin');
  const general = await mk('General', 'general_admin');
  const A = await mk('Ana', 'collaborator'), B = await mk('Beto', 'collaborator'), C = await mk('Caro', 'collaborator');
  const club = await m.Complex.create({ nombre: `PROP TEST ${s}`, direccion: 'x', owner_id: duenio.id, activo: true });
  for (const u of [A, B, C]) await m.Collaborator.create({ complex_id: club.id, user_id: u.id, nombre: u.nombre, activo: true, permisos: { torneos: true } });
  const canchas = [];
  for (let i = 1; i <= 3; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Cancha ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (u, method, p, body) => {
    const r = await fetch(`${base}/club/${club.id}${p}`, { method, headers: { Authorization: `Bearer ${tk(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  let n = 0;
  const jug = (cat) => { n++; return { nombre: `Jug${n}`, dni: String(61000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `prop${n}-${s}@test.local`, categoria: cat, genero: 'femenino' }; };
  const DIA = '2027-12-20';
  const franja = [{ fecha: null, desde: '09:00', hasta: '18:00' }];
  const liga = (await call(duenio, 'POST', '/ligas', { nombre: 'Liga Prop' })).data;
  const crear = async (u, nombre, cats = [8]) => {
    const r = await call(u, 'POST', '/torneos', { nombre, liga_id: liga.id, categorias: cats, generos: ['femenino'], tipo: 'unico', formato: 'relampago_rr', fecha_inicio: DIA, fecha_fin: DIA, cupo_parejas: 40, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0 });
    if (r.status !== 201) throw new Error(`crear ${nombre}: ${r.status} ${r.data?.message}`);
    ids.push(r.data.id);
    return r.data;
  };
  const preparar = async (u, t, parejas, cat = 8) => {
    await call(u, 'PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    await call(u, 'PUT', `/torneos/${t.id}/estado`, { estado: 'inscripcion' });
    for (let i = 0; i < parejas; i++) await call(u, 'POST', `/torneos/${t.id}/parejas`, { categoria_id: cat, genero: 'femenino', jugadores: [jug(cat), jug(cat)], horarios_preferidos: franja, pagado: true });
    return call(u, 'POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: `${cat}:femenino` });
  };
  const partidosDe = (tid) => m.TorneoPartido.findAll({ where: { torneo_id: tid }, order: [['id', 'ASC']], raw: true });
  const snap = async (tid) => JSON.stringify([await m.Torneo.findByPk(tid, { raw: true }), await partidosDe(tid), await m.TorneoPareja.count({ where: { torneo_id: tid } })]);

  try {
    // ── P1: A crea y administra el Torneo A ──
    const tA = await crear(A, 'Torneo A');
    ok(tA.creador?.tipo === 'usuario' && tA.creador.id === A.id && tA.es_mio && tA.puede_modificar, 'P1: el creador queda registrado (Ana) y puede modificar');
    ok((await call(A, 'PUT', `/torneos/${tA.id}`, { nombre: 'Torneo A (editado)' })).status === 200, 'P1: Ana edita su torneo');
    const g1 = await preparar(A, tA, 8);
    ok(g1.status === 200, 'P1: Ana configura canchas, abre inscripción, inscribe y genera zonas');

    // ── P2: B ve el Torneo A, solo lectura ──
    const vistaB = await call(B, 'GET', `/torneos/${tA.id}`);
    ok(vistaB.status === 200 && !vistaB.data.es_mio && vistaB.data.puede_modificar === false && vistaB.data.creador.nombre.startsWith('Ana'), 'P2: Beto ve el Torneo A (creador Ana) en solo lectura');
    const lecturas = await Promise.all(['', '/fixture', '/grilla', '/parejas', '/partidos', '/canchas'].map(p => call(B, 'GET', `/torneos/${tA.id}${p}`)));
    ok(lecturas.every(r => r.status === 200), 'P2: Beto consulta detalle, fixture, grilla, parejas, partidos y canchas');

    // ── P3: B intenta modificar A por API ──
    const antesA = await snap(tA.id);
    const pA = (await partidosDe(tA.id))[0];
    const intentos = [
      ['PUT', '', { nombre: 'Hackeado' }], ['PUT', '/estado', { estado: 'cancelado' }],
      ['PUT', '/canchas', { canchas: [] }], ['POST', '/parejas', { categoria_id: 8, genero: 'femenino', jugadores: [jug(8), jug(8)], pagado: true }],
      ['POST', '/zonas/generar', { notificar: false, categoria_id: '8:femenino' }], ['POST', '/iniciar'],
      ['PUT', `/partidos/${pA.id}/resultado`, { sets: [[4, 0]] }], ['POST', '/grilla/mover', { partido_id: pA.id }],
      ['POST', '/grilla/intercambiar', { a: pA.id, b: pA.id }], ['PUT', `/partidos/${pA.id}/programacion`, { hora: '17:00' }],
      ['POST', '/inscripciones/reabrir', {}], ['POST', '/reabrir'], ['DELETE', ''],
    ];
    const res3 = [];
    for (const [mt, p, b] of intentos) res3.push((await call(B, mt, `/torneos/${tA.id}${p}`, b)));
    ok(res3.every(r => r.status === 403), `P3: las ${intentos.length} escrituras de Beto sobre el Torneo A → 403 (${[...new Set(res3.map(r => r.status))].join(',')})`);
    ok(res3.filter(r => r.data?.codigo).every(r => r.data.codigo === 'NO_ES_CREADOR'), 'P3: con código NO_ES_CREADOR y mensaje claro');
    ok(await snap(tA.id) === antesA, 'P3: el Torneo A quedó intacto');
    // El dueño del complejo tampoco (solo el creador; excepción: Admin General)
    ok((await call(duenio, 'PUT', `/torneos/${tA.id}`, { nombre: 'Dueño' })).status === 403, 'el dueño del complejo tampoco modifica un torneo con creador');
    const gen = await call(general, 'PUT', `/torneos/${tA.id}`, { nombre: 'Torneo A' });
    ok(gen.status === 200, 'el Administrador General sí puede (soporte)');

    // ── P4: B crea y administra el Torneo B; A no puede tocarlo ──
    const tB = await crear(B, 'Torneo B');
    ok((await preparar(B, tB, 8)).status === 200 && (await call(A, 'PUT', `/torneos/${tB.id}`, { nombre: 'x' })).status === 403, 'P4: Beto administra el Torneo B; Ana no puede modificarlo');
    const listaA = (await call(A, 'GET', '/torneos')).data.torneos;
    ok(listaA.length >= 2 && listaA.find(t => t.id === tA.id).es_mio && !listaA.find(t => t.id === tB.id).es_mio && listaA.find(t => t.id === tB.id).puede_modificar === false, 'listado: Ana ve todos (Mis torneos / Otros torneos con es_mio y puede_modificar)');

    // ── P5: tres torneos, mismo día, mismas canchas y franjas ──
    const tC = await crear(C, 'Torneo C');
    ok((await preparar(C, tC, 8)).status === 200, 'P5: el Torneo C también se programa');
    const prog = async (tid) => (await partidosDe(tid)).filter(p => p.fecha);
    const [pa, pb, pc] = [await prog(tA.id), await prog(tB.id), await prog(tC.id)];
    const k = (p) => `${p.field_id}|${p.fecha}|${String(p.hora).slice(0, 5)}`;
    const comunes = pa.filter(p => pb.some(q => k(q) === k(p)) && pc.some(q => k(q) === k(p)));
    ok(pa.length === 12 && pb.length === 12 && pc.length === 12, 'P5: los 3 torneos programaron sus 12 partidos');
    ok(comunes.length > 0, `P5: ${comunes.length} turnos (misma cancha, día y hora) usados a la vez por los 3 torneos`);
    ok((await m.TimeSlot.count({ where: { torneo_partido_id: [...pa, ...pb, ...pc].map(p => p.id) } })) === 0, 'P5: no se crean reservas globales en la agenda del complejo');
    const gB = (await call(B, 'GET', `/torneos/${tB.id}/grilla`)).data;
    ok(gB.slots.bloqueados === 0, 'P5: en la grilla de B ningún turno figura bloqueado por los torneos A y C');
    // Las reservas REALES siguen bloqueando
    const tD = await crear(C, 'Torneo D');
    await m.TimeSlot.create({ field_id: canchas[0].id, fecha: DIA, hora: '09:00', estado: 'ocupado' });
    await preparar(C, tD, 4);
    const pd = await prog(tD.id);
    ok(pd.length === 6 && !pd.some(p => p.field_id === canchas[0].id && String(p.hora).slice(0, 5) === '09:00'), 'reservas reales del complejo (agenda) siguen bloqueando ese turno');

    // ── P6: dentro de un torneo, dos partidos en la misma cancha y hora → rechazado ──
    const [x, y] = pa.filter(p => p.field_id !== null).slice(0, 2);
    const mv = await call(A, 'POST', `/torneos/${tA.id}/grilla/mover`, { partido_id: x.id, field_id: y.field_id, fecha: y.fecha, hora: String(y.hora).slice(0, 5) });
    ok(mv.status === 409, `P6: mover un partido de A encima de otro de A → 409 (${mv.data?.codigo || mv.data?.message})`);
    const rp = await call(A, 'PUT', `/torneos/${tA.id}/partidos/${x.id}/programacion`, { fecha: y.fecha, hora: String(y.hora).slice(0, 5), field_id: y.field_id, motivo: 'test' });
    ok(rp.status === 409, `P6: reprogramar encima de otro partido del mismo torneo → 409`);

    // ── P7: modificar la grilla de A no toca B ni C ──
    const antesB = await snap(tB.id), antesC = await snap(tC.id);
    const gA = (await call(A, 'GET', `/torneos/${tA.id}/grilla`)).data;
    const libre = gA.ordenes.flatMap(o => o.celdas).find(c => !c.partido && c.slot?.estado === 'libre');
    const mover = gA.ordenes.flatMap(o => o.celdas).map(c => c.partido).find(p => p?.intercambiable);
    const mvOk = await call(A, 'POST', `/torneos/${tA.id}/grilla/mover`, { partido_id: mover.id, field_id: libre.field_id, fecha: libre.fecha, hora: libre.hora });
    ok(mvOk.status === 200 && await snap(tB.id) === antesB && await snap(tC.id) === antesC, 'P7: Ana reprograma en su grilla; los torneos B y C no cambian');
    // un turno que en A quedó ocupado sigue libre para B
    const libreEnB = (await call(B, 'GET', `/torneos/${tB.id}/grilla`)).data.ordenes.flatMap(o => o.celdas).find(c => c.field_id === libre.field_id && c.fecha === libre.fecha && c.hora === libre.hora);
    ok(libreEnB && libreEnB.slot.estado !== 'bloqueado', 'P7: el turno que ocupó A no aparece bloqueado en la grilla de B');

    // ── P8 / P9: finalización automática ──
    // Torneo E: 8va con 4 parejas (1 zona → final) + 7ma sin parejas (nunca puede jugar)
    const tE = await crear(C, 'Torneo E', [8, 7]);
    await preparar(C, tE, 4, 8);
    await call(C, 'POST', `/torneos/${tE.id}/iniciar`);
    const jugar = async (u, tid, hasta = () => true) => {
      for (let vuelta = 0; vuelta < 40; vuelta++) {
        const ps = (await partidosDe(tid)).filter(p => !p.es_bye && p.pareja1_id && p.pareja2_id && !['jugado', 'walkover'].includes(p.estado) && hasta(p));
        if (!ps.length) return;
        for (const p of ps) {
          for (const sets of [[[4, 2]], [[6, 2], [6, 3]], [[6, 2]]]) {
            const r = await call(u, 'PUT', `/torneos/${tid}/partidos/${p.id}/resultado`, { sets });
            if (r.status === 200) break;
          }
        }
      }
    };
    await jugar(C, tE.id, (p) => p.ronda === 'zona');
    let e = (await call(C, 'GET', `/torneos/${tE.id}`)).data;
    const finalE = (await partidosDe(tE.id)).find(p => p.ronda === 'final');
    ok(finalE && e.estado !== 'finalizado', `P9: zonas jugadas pero la final pendiente → NO finaliza (${e.estado})`);
    await jugar(C, tE.id);
    e = (await call(C, 'GET', `/torneos/${tE.id}`)).data;
    ok(e.estado === 'finalizado', 'P8: al cargar la final el torneo pasa solo a FINALIZADO (la 7ma sin parejas no lo bloquea)');
    ok((await m.Torneo.findByPk(tE.id)).estado === 'finalizado', 'P8: persistido en la base');
    // Torneo F: dos categorías con parejas; termina solo una → no finaliza
    const tF = await crear(C, 'Torneo F', [8, 7]);
    await preparar(C, tF, 4, 8);
    for (let i = 0; i < 4; i++) await call(C, 'POST', `/torneos/${tF.id}/parejas`, { categoria_id: 7, genero: 'femenino', jugadores: [jug(7), jug(7)], horarios_preferidos: franja, pagado: true });
    await call(C, 'POST', `/torneos/${tF.id}/zonas/generar`, { notificar: false, categoria_id: '7:femenino' });
    await jugar(C, tF.id, (p) => p.categoria_id === 8);
    ok((await m.Torneo.findByPk(tF.id)).estado !== 'finalizado', 'P9: 8va terminó pero 7ma no → el torneo NO se finaliza');

    // ── P10: finalizado: consulta sí, modificaciones no (ni el creador), reapertura explícita del creador ──
    const lect = await Promise.all(['', '/fixture', '/grilla', '/partidos'].map(p => call(B, 'GET', `/torneos/${tE.id}${p}`)));
    ok(lect.every(r => r.status === 200) && (await fetch(`${base}/public/${tE.id}/fixture`)).status === 200, 'P10: el torneo finalizado se sigue consultando (staff y página pública)');
    const antesE = await snap(tE.id);
    const w1 = await call(C, 'PUT', `/torneos/${tE.id}/partidos/${finalE.id}/resultado`, { sets: [[6, 0], [6, 0]] });
    const w2 = await call(C, 'PUT', `/torneos/${tE.id}`, { nombre: 'Otro' });
    ok(w1.status === 409 && w1.data.codigo === 'TORNEO_FINALIZADO' && w2.status === 409 && await snap(tE.id) === antesE, 'P10: ni el creador puede cambiar resultados o datos de un torneo finalizado (409)');
    ok((await call(B, 'POST', `/torneos/${tE.id}/reabrir`)).status === 403, 'reabrir: otro usuario → 403');
    const re = await call(C, 'POST', `/torneos/${tE.id}/reabrir`);
    ok(re.status === 200 && re.data.estado === 'llaves' && re.data.puede_modificar, 'reabrir: el creador lo reabre explícitamente (resultados intactos)');
    const corr = await call(C, 'PUT', `/torneos/${tE.id}/partidos/${finalE.id}/resultado`, { sets: [[6, 1], [6, 1]] });
    ok(corr.status === 200 && (await m.Torneo.findByPk(tE.id)).estado === 'finalizado', 'reabrir: al corregir la final se vuelve a finalizar solo');

    // ── Torneos anteriores sin creador: asignación explícita ──
    const viejo = await crear(A, 'Torneo viejo');
    await m.Torneo.update({ creado_por_tipo: null, creado_por_id: null, creado_por_nombre: null }, { where: { id: viejo.id } });
    const vv = (await call(A, 'GET', `/torneos/${viejo.id}`)).data;
    ok(vv.creador === null && vv.puede_modificar === false && (await call(A, 'PUT', `/torneos/${viejo.id}`, { nombre: 'x' })).status === 403, 'sin creador: no se asigna solo; un colaborador no lo modifica');
    ok((await call(duenio, 'PUT', `/torneos/${viejo.id}`, { nombre: 'Torneo viejo' })).status === 200 && (await call(duenio, 'GET', `/torneos/${viejo.id}`)).data.puede_asignar_creador, 'sin creador: el dueño del complejo lo administra y puede asignarlo');
    ok((await call(A, 'PUT', `/torneos/${viejo.id}/creador`, { tipo: 'usuario', id: A.id })).status === 403, 'sin creador: un colaborador no puede adjudicárselo');
    const cand = (await call(duenio, 'GET', `/torneos/${viejo.id}/creador/candidatos`)).data;
    ok(cand.some(c => c.tipo === 'usuario' && c.id === A.id) && !cand.some(c => c.id === general.id), 'candidatos: solo personal de este complejo');
    const asig = await call(duenio, 'PUT', `/torneos/${viejo.id}/creador`, { tipo: 'usuario', id: A.id });
    ok(asig.status === 200 && (await call(A, 'PUT', `/torneos/${viejo.id}`, { nombre: 'Torneo viejo (Ana)' })).status === 200, 'asignación explícita: el dueño asigna a Ana y desde ahí Ana lo administra');
    ok((await call(duenio, 'PUT', `/torneos/${viejo.id}/creador`, { tipo: 'usuario', id: B.id })).status === 409, 'un torneo con creador no se reasigna (409)');
    ok((await call(duenio, 'PUT', `/torneos/${viejo.id}/creador`, { tipo: 'usuario', id: general.id })).status !== 200, 'no se puede asignar a alguien ajeno al complejo');
  } catch (err) {
    console.error(err); ok(false, `excepción: ${err.message}`);
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PadelJugador.destroy({ where: { id_tenant: club.id } });
    await m.TorneoLiga.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } });
    await m.Field.destroy({ where: { id: canchas.map(c => c.id) } });
    await m.Collaborator.destroy({ where: { complex_id: club.id } });
    await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [club.id] }).catch(() => {});
    for (const u of [duenio, general, A, B, C]) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
