/**
 * tests/torneos-grilla-resultado.e2e.js — Cargar el resultado de un partido EN CURSO desde la grilla:
 * finaliza el partido y arranca el PRÓXIMO de esa cancha, todo en una transacción.
 *   npm run test:torneos:grilla:resultado
 *
 * Relámpago todos contra todos, 8 parejas (Zona A y B, 12 partidos), 3 canchas.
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
  const admin = await m.User.create({ nombre: 'Rosa', apellido: 'Resultado', email: `gr-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `GR TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const canchas = [];
  for (let i = 1; i <= 3; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body, u = admin) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tk(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  let n = 0;
  const jug = () => { n++; return { nombre: `Jug${n}`, dni: String(56000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `gr${n}-${s}@test.local`, categoria: 8, genero: 'femenino' }; };
  const franja = [{ fecha: null, desde: '09:00', hasta: '18:00' }];
  try {
    const liga = (await call('POST', '/ligas', { nombre: 'Liga GR' })).data;
    const t = (await call('POST', '/torneos', { nombre: 'Resultado grilla', liga_id: liga.id, categorias: [8], generos: ['femenino'], tipo: 'unico', formato: 'relampago_rr', fecha_inicio: '2027-08-14', fecha_fin: '2027-08-14', cupo_parejas: 40, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0 })).data;
    ids.push(t.id);
    await call('PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    await call('PUT', `/torneos/${t.id}/estado`, { estado: 'inscripcion' });
    for (let i = 0; i < 8; i++) await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: 8, genero: 'femenino', jugadores: [jug(), jug()], horarios_preferidos: franja, pagado: true });
    await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: '8:femenino' });

    const grilla = async () => (await call('GET', `/torneos/${t.id}/grilla`)).data;
    const todos = (g) => g.ordenes.flatMap(o => o.celdas.map(c => c.partido)).filter(Boolean);
    const enCurso = (g) => todos(g).filter(p => p.estado === 'en_curso');
    const db = async () => JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: t.id }, attributes: ['id', 'estado', 'iniciado_at', 'pareja1_id', 'pareja2_id'], order: [['id', 'ASC']], raw: true }));
    const res = (avanzar, sets = [[4, 2]]) => ({ sets, ...(avanzar && { avanzar_siguiente: true }) });

    await call('POST', `/torneos/${t.id}/iniciar`);
    let g = await grilla();
    const ec0 = enCurso(g);
    ok(ec0.length === 3, `torneo iniciado: un partido EN CURSO por cancha (${ec0.length})`);
    const p1 = ec0[0];
    ok(p1.ronda === 'zona' && p1.zona && p1.orden_zona && p1.pareja1 && p1.pareja2, 'P1: la grilla trae lo que necesita el modal de resultado existente (ronda, zona, P, parejas)');

    // P6: error al guardar → nada cambia
    const antes6 = await db();
    const e6 = await call('PUT', `/torneos/${t.id}/partidos/${p1.id}/resultado`, res(true, [[9, 9]]));
    ok(e6.status === 400, `P6: resultado inválido → 400 ("${e6.data?.message}")`);
    ok(await db() === antes6 && (await m.TorneoResultado.count({ where: { partido_id: p1.id } })) === 0, 'P6: el partido sigue EN CURSO, sin resultado y sin activar otro (P5: cancelar tampoco llama al backend)');

    // P2 + P3: guardar → FINALIZADO y solo el PRÓXIMO de esa cancha pasa a EN CURSO
    const prox0 = g.proximos.map(x => x.partido?.id || null);
    const r2 = await call('PUT', `/torneos/${t.id}/partidos/${p1.id}/resultado`, res(true));
    ok(r2.status === 200, 'P2: resultado guardado');
    g = await grilla();
    const fin = todos(g).find(p => p.id === p1.id);
    ok(fin.estado === 'finalizado', 'P2: el partido pasó a FINALIZADO');
    const ec1 = enCurso(g);
    const nuevos = ec1.filter(p => !ec0.some(x => x.id === p.id));
    ok(nuevos.length === 1 && nuevos[0].field_id === p1.field_id && r2.data.avance?.iniciado === nuevos[0].id, `P3: un solo partido nuevo EN CURSO, en la cancha liberada (Partido ${nuevos[0]?.numero})`);
    const iCancha = g.canchas.findIndex(c => c.field_id === p1.field_id);
    ok(nuevos[0]?.id === prox0[iCancha], 'P3: es el que figuraba como PRÓXIMO de esa cancha (orden de la grilla)');
    ok(ec1.length === 3 && ec0.filter(x => x.id !== p1.id).every(x => ec1.some(y => y.id === x.id)), 'P3: los otros EN CURSO siguen igual; los demás PRÓXIMOS no se iniciaron');
    ok((await m.TorneoPartido.findByPk(nuevos[0].id)).iniciado_at !== null, 'P3: el inicio quedó guardado en la base');

    // Corregir un partido ya FINALIZADO no avanza nada
    const antesC = await db();
    const rc = await call('PUT', `/torneos/${t.id}/partidos/${p1.id}/resultado`, res(true, [[4, 1]]));
    ok(rc.status === 200 && !rc.data.avance && JSON.stringify(JSON.parse(await db()).map(p => p.iniciado_at)) === JSON.stringify(JSON.parse(antesC).map(p => p.iniciado_at)), 'corregir un partido FINALIZADO no inicia otro (no se finaliza dos veces)');

    // Sin la opción (sección Partidos): comportamiento anterior, no arranca nada
    const sinFlag = enCurso(g).find(p => p.id !== nuevos[0].id);
    const rs = await call('PUT', `/torneos/${t.id}/partidos/${sinFlag.id}/resultado`, res(false));
    ok(rs.status === 200 && rs.data.avance === undefined && enCurso(await grilla()).length === 2, 'sin avanzar_siguiente (otras secciones): solo se guarda el resultado, como antes');
    await call('POST', `/torneos/${t.id}/grilla/canchas/${sinFlag.field_id}/siguiente`);   // se libera a mano como antes

    // P7: dos usuarios guardan a la vez el mismo partido EN CURSO
    g = await grilla();
    const p7 = enCurso(g)[0];
    const antes7 = enCurso(g).map(p => p.id);
    const [a, b] = await Promise.all([1, 2].map(() => call('PUT', `/torneos/${t.id}/partidos/${p7.id}/resultado`, res(true))));
    g = await grilla();
    const avances = [a, b].filter(x => x.data?.avance?.iniciado).length;
    ok([a, b].every(x => x.status === 200), 'P7: las dos llamadas responden sin error (la segunda es una corrección)');
    ok((await m.TorneoResultado.count({ where: { partido_id: p7.id } })) === 1, 'P7: un solo resultado guardado (sin duplicados)');
    ok(avances <= 1 && enCurso(g).filter(p => !antes7.includes(p.id)).length === avances && enCurso(g).length <= 3, `P7: a lo sumo un partido activado (${avances}); nunca más de uno por cancha`);

    // P4: finalizar todo hasta el último partido
    let vueltas = 0, ultimo = null, errores = 0;
    while (vueltas++ < 40) {
      g = await grilla();
      const ec = enCurso(g);
      if (!ec.length) {
        const pend = todos(g).filter(p => p.estado !== 'finalizado');
        if (!pend.length) break;
        for (const c of g.canchas) await call('POST', `/torneos/${t.id}/grilla/canchas/${c.field_id}/siguiente`);
        continue;
      }
      // La llave usa otra regla de sets que la zona: se prueba el marcador válido para cada fase
      let r;
      for (const sets of [[[4, 2]], [[6, 2], [6, 3]], [[6, 2]]]) { r = await call('PUT', `/torneos/${t.id}/partidos/${ec[0].id}/resultado`, res(true, sets)); if (r.status === 200) break; }
      if (r.status !== 200) errores++;
      ultimo = r;
    }
    g = await grilla();
    ok(errores === 0 && todos(g).every(p => p.estado === 'finalizado'), `P4: todos los partidos FINALIZADOS sin errores (${todos(g).length})`);
    ok(ultimo?.status === 200 && ultimo.data.avance && ultimo.data.avance.iniciado === null, 'P4: el último partido finaliza sin próximo (avance.iniciado = null), sin error');
    ok(enCurso(g).length === 0, 'P4: no queda nada EN CURSO');
  } catch (e) {
    console.error(e); fallas++;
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
