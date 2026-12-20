/**
 * tests/torneos-grilla-proximos.e2e.js — "Ver próximos partidos" de la Grilla: SOLO estado 'proximo'.
 * Usa la MISMA función del frontend (frontend/src/utils/grillaProximos.js) sobre la grilla real del backend.
 *   npm run test:torneos:grilla:proximos
 *
 * Torneo de 3 días (ayer, hoy, mañana) para tener próximos con fecha pasada y pendientes con fecha futura.
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
process.env.TORNEO_PUSH_JOBS = '0';
const path = require('path');
const { pathToFileURL } = require('url');

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };
const dia = (d) => { const x = new Date(); x.setDate(x.getDate() + d); return x.toISOString().slice(0, 10); };
const HOY = dia(0);

(async () => {
  const { proximosDe } = await import(pathToFileURL(path.join(__dirname, '../../frontend/src/utils/grillaProximos.js')).href);
  const jwt = require('jsonwebtoken');
  const app = require('../src/app');
  const m = require('../src/models');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/torneos`;
  const s = Date.now();
  const sfx = String(s % 100000).padStart(5, '0');
  const admins = [], clubes = [], canchas = [], ids = [];
  for (const k of [0, 1]) {
    const a = await m.User.create({ nombre: 'Pepa', apellido: `Próximos${k}`, email: `gp${k}-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
    const c = await m.Complex.create({ nombre: `GP TEST ${k} ${s}`, direccion: 'x', owner_id: a.id, activo: true });
    admins.push(a); clubes.push(c);
    for (let i = 1; i <= 2; i++) canchas.push(await m.Field.create({ complex_id: c.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  }
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (k, method, p, body) => {
    const r = await fetch(`${base}/club/${clubes[k].id}${p}`, { method, headers: { Authorization: `Bearer ${tk(admins[k])}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  let n = 0;
  const jug = (cat) => { n++; return { nombre: `Jug${n}`, dni: String(59000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `gp${n}-${s}@test.local`, categoria: cat, genero: 'femenino' }; };
  const franja = [{ fecha: null, desde: '09:00', hasta: '11:00' }];
  const crear = async (k, nombre, divisiones) => {
    const liga = (await call(k, 'POST', '/ligas', { nombre: `Liga ${nombre}` })).data;
    const r = await call(k, 'POST', '/torneos', { nombre, liga_id: liga.id, categorias: divisiones.map(d => d[0]), generos: ['femenino'], tipo: 'unico', formato: 'relampago_rr', fecha_inicio: dia(-1), fecha_fin: dia(1), cupo_parejas: 60, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0 });
    if (r.status >= 300) throw new Error(`crear torneo: ${r.data?.message}`);
    const t = r.data;
    ids.push(t.id);
    const mias = canchas.filter(c => c.complex_id === clubes[k].id);
    await call(k, 'PUT', `/torneos/${t.id}/canchas`, { canchas: mias.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    await call(k, 'PUT', `/torneos/${t.id}/estado`, { estado: 'inscripcion' });
    for (const [cat, cant] of divisiones) {
      for (let i = 0; i < cant; i++) await call(k, 'POST', `/torneos/${t.id}/parejas`, { categoria_id: cat, genero: 'femenino', jugadores: [jug(cat), jug(cat)], horarios_preferidos: franja, pagado: true });
      await call(k, 'POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: `${cat}:femenino` });
    }
    return t;
  };
  const todos = (g) => g.ordenes.flatMap(o => o.celdas.map(c => c.partido)).filter(Boolean);

  try {
    const t = await crear(0, 'Próximos A', [[8, 8], [7, 4]]);
    const tOtro = await crear(1, 'Próximos otro club', [[8, 4]]);
    const grilla = async (k = 0, tid = t.id) => (await call(k, 'GET', `/torneos/${tid}/grilla`)).data;

    // P5: torneo sin iniciar → no hay próximos (mensaje "No hay próximos partidos disponibles")
    let g = await grilla();
    ok(todos(g).length === 18 && proximosDe(g).length === 0, 'P5: torneo sin iniciar (18 partidos programados, ninguno PRÓXIMO) → lista vacía');
    ok(todos(g).some(p => p.fecha > HOY && p.estado !== 'proximo'), 'P6: hay partidos con fecha futura que no son PRÓXIMOS…');

    await call(0, 'POST', `/torneos/${t.id}/iniciar`);
    await call(1, 'POST', `/torneos/${tOtro.id}/iniciar`);
    g = await grilla();
    const estados = todos(g).reduce((a, p) => ({ ...a, [p.estado]: (a[p.estado] || 0) + 1 }), {});
    ok(estados.en_curso === 2 && estados.proximo === 2 && estados.pendiente === 14, `situación: ${JSON.stringify(estados)}`);

    // Finalizo un EN CURSO sin avanzar, para tener también FINALIZADOS
    const ec0 = todos(g).filter(p => p.estado === 'en_curso');
    await call(0, 'PUT', `/torneos/${t.id}/partidos/${ec0[0].id}/resultado`, { sets: [[4, 2]] });
    g = await grilla();
    const est2 = new Set(todos(g).map(p => p.estado));
    const lista = proximosDe(g);
    // P1
    ok(['en_curso', 'finalizado', 'pendiente', 'proximo'].every(e => est2.has(e)), 'P1: la grilla tiene partidos EN CURSO, FINALIZADO, PENDIENTE y PRÓXIMO');
    ok(lista.length === todos(g).filter(p => p.estado === 'proximo').length && lista.length >= 1 && lista.every(p => p.estado === 'proximo'), `P1: "Ver próximos" muestra SOLO los ${lista.length} PRÓXIMOS (ningún otro estado)`);
    const orden = todos(g).filter(p => p.estado === 'proximo').map(p => p.id).join();
    ok(lista.map(p => p.id).join() === orden, 'P1: respeta el orden de la grilla (fecha, hora, cancha)');
    // P6 / P7
    ok(lista.every(p => p.fecha <= HOY) && todos(g).filter(p => p.fecha > HOY).every(p => !lista.some(x => x.id === p.id)), 'P6: los partidos de mañana (fecha futura, PENDIENTES) no aparecen');
    const pasado = lista.find(p => p.fecha < HOY);
    ok(pasado, `P7: un PRÓXIMO con fecha de ayer (${pasado?.fecha}) aparece igual: el filtro es por estado, no por fecha`);

    // P2 + P3: el PRÓXIMO de la cancha 2 pasa a EN CURSO (al terminar el en curso) → sale; el siguiente pasa a PRÓXIMO → entra
    const ec = todos(g).find(p => p.estado === 'en_curso');
    const A = lista.find(p => p.field_id === ec.field_id);
    const r = await call(0, 'PUT', `/torneos/${t.id}/partidos/${ec.id}/resultado`, { sets: [[4, 1]], avanzar_siguiente: true });
    g = await grilla();
    const lista2 = proximosDe(g);
    ok(r.data?.avance?.iniciado === A.id && todos(g).find(p => p.id === A.id).estado === 'en_curso', `P2: el Partido ${A.numero} pasó de PRÓXIMO a EN CURSO…`);
    ok(!lista2.some(p => p.id === A.id), 'P2: …y ya no aparece en "Ver próximos"');
    const nuevo = lista2.find(p => p.field_id === ec.field_id);
    ok(nuevo && !lista.some(p => p.id === nuevo.id) && lista2.every(p => p.estado === 'proximo'), `P3: el Partido ${nuevo?.numero} (antes PENDIENTE) pasó a PRÓXIMO y aparece`);

    // P4: filtro por categoría dentro de la vista
    const divs = [...new Set(todos(g).map(p => p.division_clave))];
    for (const d of divs) {
      const l = proximosDe(g, d);
      ok(l.every(p => p.division_clave === d && p.estado === 'proximo') && l.length === todos(g).filter(p => p.division_clave === d && p.estado === 'proximo').length, `P4: categoría ${d}: ${l.length} próximo(s), todos de esa categoría y PRÓXIMOS`);
    }
    ok(divs.reduce((a, d) => a + proximosDe(g, d).length, 0) === lista2.length, 'P4: la suma por categorías coincide con "Todas las categorías"');

    // P9: otro torneo / otro club
    const gOtro = await grilla(1, tOtro.id);
    const idsOtro = new Set(todos(gOtro).map(p => p.id));
    ok(proximosDe(gOtro).length > 0 && lista2.every(p => !idsOtro.has(p.id)), 'P9: los próximos del torneo de otro club no aparecen en este torneo');
    const cruzado = await call(1, 'GET', `/torneos/${t.id}/grilla`);
    ok([403, 404].includes(cruzado.status), `P9: el admin de otro club no puede leer esta grilla (${cruzado.status})`);

    // P8: sin el filtro, la grilla completa sigue igual (todos los estados)
    ok(todos(g).length === 18 && new Set(todos(g).map(p => p.estado)).size === 4, 'P8: la vista completa conserva los 18 partidos con todos sus estados');
  } catch (err) {
    console.error(err); ok(false, `excepción: ${err.message}`);
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    for (const c of clubes) {
      await m.PadelJugador.destroy({ where: { id_tenant: c.id } });
      await m.TorneoLiga.destroy({ where: { id_tenant: c.id } }).catch(() => {});
    }
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } });
    await m.Field.destroy({ where: { id: canchas.map(c => c.id) } });
    for (const c of clubes) await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [c.id] }).catch(() => {});
    for (const a of admins) await a.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
