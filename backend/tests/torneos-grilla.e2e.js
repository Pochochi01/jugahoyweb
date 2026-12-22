/**
 * tests/torneos-grilla.e2e.js — Grilla de partidos (orden de juego general), por la API real.
 *   npm run test:torneos:grilla
 *
 * Pruebas 1-4: 2, 4, 6 y 10 canchas · 5-8: intercambio entre divisiones / órdenes / canchas, persistido y
 * recargado · 9-11: iniciar torneo, próximos, avance independiente por cancha · 12-14: no se mueven
 * finalizados ni en curso, sí pendientes con el torneo iniciado · 17: no cambian resultados, divisiones ni
 * parejas · 18: partidos "a definir" (no se inician) · 19: dos administradores a la vez · 20: iniciar dos veces.
 * Permisos: colaborador sin "Iniciar el torneo y los partidos" → 403.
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
  const admin = await m.User.create({ nombre: 'Gala', apellido: 'Grilla', email: `gr-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const colabU = await m.User.create({ nombre: 'Colo', apellido: 'Grilla', email: `grc-${s}@test.local`, password: 'x', rol: 'collaborator', activo: true });
  const club = await m.Complex.create({ nombre: `GR TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  await m.Collaborator.create({ complex_id: club.id, user_id: colabU.id, activo: true, permisos: { torneos: true, 'tournament.play.manage': false } });
  const canchas = [];
  for (let i = 1; i <= 10; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `C${i}`, identificador: `C${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '15m' });
  const call = async (method, path, body, u = admin) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tk(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  let n = 0;
  const jug = (g, cat) => { n++; return { nombre: `J${n} ${g}`, dni: String(55000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(3, '0')}`.slice(0, 15), email: `gr${n}-${s}@test.local`, categoria: cat, genero: g }; };
  const franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }];
  let liga;
  /** Torneo con N canchas, divisiones 4ta/5ta × Masculino/Femenino, 4 parejas por división (zona de 4 APA). */
  // Cada torneo en su propio día: comparten las canchas del club y no deben pisarse en la agenda
  const dia = (k) => `2027-01-${String(10 + k).padStart(2, '0')}`;
  const armar = async (cantCanchas) => {
    const t = (await call('POST', '/torneos', { nombre: `Grilla ${cantCanchas}`, liga_id: liga.id, categorias: [4, 5], generos: ['masculino', 'femenino'], tipo: 'unico', fecha_inicio: dia(cantCanchas), fecha_fin: dia(cantCanchas), cupo_parejas: 40, parejas_por_zona: 3, clasifican_por_zona: 2, duracion_partido: 60, descanso_minimo: 0 })).data;
    ids.push(t.id);
    await call('PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.slice(0, cantCanchas).map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    for (const [cat, g] of [[4, 'masculino'], [4, 'femenino'], [5, 'masculino'], [5, 'femenino']]) {
      for (let i = 0; i < 4; i++) await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: cat, genero: g, jugadores: [jug(g, cat), jug(g, cat)], horarios_preferidos: franja, pagado: true });
      const z = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: `${cat}:${g}` });
      if (z.status !== 200) throw new Error(`zonas ${cat}:${g}: ${z.data?.message}`);
    }
    return t;
  };
  const grilla = async (t) => (await call('GET', `/torneos/${t.id}/grilla`)).data;
  const todos = (g) => g.ordenes.flatMap(o => o.celdas.map(c => c.partido).filter(Boolean));
  try {
    liga = (await call('POST', '/ligas', { nombre: 'Liga Grilla' })).data;

    // ── Pruebas 1-4: la cantidad de canchas sale del torneo ──
    let t6;
    for (const N of [2, 4, 6, 10]) {
      const t = await armar(N);
      const g = await grilla(t);
      const ps = todos(g);
      const nums = ps.map(p => p.numero).sort((a, b) => a - b);
      ok(g.canchas.length === N && g.ordenes.every(o => o.celdas.length === N) && ps.length === 16 && nums.join() === Array.from({ length: 16 }, (_, i) => i + 1).join(),
        `${N} canchas: grilla de ${g.ordenes.length} órdenes × ${N} canchas, 16 partidos numerados 1-16, todas las divisiones juntas`);
      ok(new Set(ps.map(p => p.division)).size === 4, `${N} canchas: partidos de las 4 divisiones (${[...new Set(ps.map(p => p.division))].join(', ')})`);
      if (N === 6) t6 = t;
    }
    const t = t6;
    let g = await grilla(t);

    // ── Prueba 18: partidos con parejas a definir ──
    const aDefinir = todos(g).filter(p => !p.habilitado);
    ok(aDefinir.length === 8 && aDefinir.every(p => !p.pareja1 && !p.pareja2), `partidos "a definir" identificados (${aDefinir.length}: G1vP2 / G2vP1 de cada zona)`);

    // ── Pruebas 5-8 y 17: intercambio entre divisiones, órdenes y canchas ──
    // Busca un intercambio válido entre divisiones, órdenes y canchas distintas (los inválidos responden 409 sin cambiar nada)
    const lista = todos(g).filter(p => p.intercambiable);
    let A, B, sw, antesDB, rechazados = 0;
    for (const a of lista) {
      for (const b of lista) {
        if (b.division === a.division || b.field_id === a.field_id || b.orden === a.orden) continue;
        antesDB = await m.TorneoPartido.findAll({ where: { id: [a.id, b.id] }, raw: true });
        const posiciones = Object.fromEntries([a, b].map(p => [p.id, { field_id: p.field_id, fecha: p.fecha, hora: p.hora }]));
        const r = await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: a.id, b: b.id, posiciones });
        if (r.status === 200) { A = a; B = b; sw = r; break; }
        rechazados++;
      }
      if (sw) break;
    }
    console.log(`   (intercambios rechazados por reglas antes del válido: ${rechazados})`);
    const a2 = todos(sw.data.grilla).find(p => p.id === A.id), b2 = todos(sw.data.grilla).find(p => p.id === B.id);
    ok(sw.status === 200 && a2.field_id === B.field_id && a2.hora === B.hora && a2.orden === B.orden && b2.field_id === A.field_id && b2.orden === A.orden,
      `intercambio ${A.division} (orden ${A.orden}, ${A.cancha}) ↔ ${B.division} (orden ${B.orden}, ${B.cancha}): se cruzan orden y cancha`);
    const despuesDB = await m.TorneoPartido.findAll({ where: { id: [A.id, B.id] }, raw: true });
    const igual = (k) => antesDB.every(x => despuesDB.find(y => y.id === x.id)[k] === x[k]);
    ok(['pareja1_id', 'pareja2_id', 'categoria_id', 'genero', 'zona_id', 'ronda', 'estado'].every(igual), 'parejas, división, zona, ronda y estado intactos (el P de la zona se renumera según el horario)');
    g = await grilla(t);   // "recargar la página"
    ok(todos(g).find(p => p.id === A.id).field_id === B.field_id && todos(g).find(p => p.id === B.id).field_id === A.field_id, 'recargando, el nuevo orden se mantiene (persistido)');
    ok((await m.TorneoReprogramacion.count({ where: { partido_id: [A.id, B.id], motivo: { [require('sequelize').Op.like]: 'Intercambio en la grilla%' } } })) === 2, 'auditoría: queda registrado como reprogramación (usuario y motivo)');
    ok((await m.TimeSlot.count({ where: { torneo_partido_id: [A.id, B.id] } })) === 0, 'torneos independientes: los partidos no ocupan la agenda de reservas del club');
    const cuenta = new Map();
    for (const p of todos(g)) cuenta.set(`${p.field_id}|${p.fecha}|${p.hora}`, (cuenta.get(`${p.field_id}|${p.fecha}|${p.hora}`) || 0) + 1);
    ok([...cuenta.values()].every(v => v === 1), 'sin posiciones duplicadas');
    // Dependencias: G1vP2 (a definir) no puede quedar antes que P1/P2 de su zona
    const dep = aDefinir.find(p => p.division === A.division) || aDefinir[0];
    const primero = todos(g).filter(p => p.habilitado && p.intercambiable).sort((x, y) => x.numero - y.numero)[0];
    const rd = await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: dep.id, b: primero.id });
    ok(rd.status === 409 && ['DEPENDENCIA', 'PAREJA_OCUPADA'].includes(rd.data.codigo), `respeta dependencias: no adelanta un cruce que espera resultados (${rd.data.codigo})`);

    // ── Prueba 19: dos administradores a la vez con la misma vista ──
    // Los dos ven la grilla actual y deshacen el mismo intercambio A↔B al mismo tiempo
    const ga = todos(g).find(p => p.id === A.id), gb = todos(g).find(p => p.id === B.id);
    const vista = Object.fromEntries([ga, gb].map(p => [p.id, { field_id: p.field_id, fecha: p.fecha, hora: p.hora }]));
    const [r1, r2] = await Promise.all([
      call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: A.id, b: B.id, posiciones: vista }),
      call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: B.id, b: A.id, posiciones: vista }),
    ]);
    const estados = [r1.status, r2.status].sort().join();
    ok(estados === '200,409' && [r1, r2].some(r => r.data?.codigo === 'CONFLICTO'), `dos intercambios simultáneos sobre el mismo partido: uno se aplica y el otro avisa (${estados})`);
    g = await grilla(t);
    const cuenta2 = new Map();
    for (const p of todos(g)) cuenta2.set(`${p.field_id}|${p.fecha}|${p.hora}`, (cuenta2.get(`${p.field_id}|${p.fecha}|${p.hora}`) || 0) + 1);
    ok([...cuenta2.values()].every(v => v === 1) && todos(g).length === 16, 'después de la concurrencia: sin duplicados ni partidos perdidos');

    // ── Permisos ──
    ok((await call('POST', `/torneos/${t.id}/iniciar`, null, colabU)).status === 403, 'colaborador sin permiso no puede iniciar el torneo → 403');

    // ── Pruebas 9 y 20: iniciar el torneo (dos veces y en paralelo) ──
    const [i1, i2] = await Promise.all([call('POST', `/torneos/${t.id}/iniciar`), call('POST', `/torneos/${t.id}/iniciar`)]);
    const i3 = await call('POST', `/torneos/${t.id}/iniciar`);
    g = i3.data.grilla;
    const enCurso = todos(g).filter(p => p.estado === 'en_curso');
    ok(i1.status === 200 && i2.status === 200 && [i1.data.ya_iniciado, i2.data.ya_iniciado].filter(Boolean).length === 1 && i3.data.ya_iniciado === true, 'iniciar dos veces (y en paralelo): una sola vez se inicia, las demás no cambian nada');
    ok(enCurso.length === 6 && new Set(enCurso.map(p => p.field_id)).size === enCurso.length && enCurso.every(p => p.habilitado), `EN CURSO: ${enCurso.length} partido(s), uno por cancha como máximo, todos con parejas definidas`);
    const parejasEnCurso = enCurso.flatMap(p => [p.pareja1, p.pareja2]);
    ok(new Set(parejasEnCurso).size === parejasEnCurso.length, 'ninguna pareja juega dos partidos en curso a la vez');
    ok(g.en_curso.length === 6 && g.proximos.length === 6, 'en curso y próximos por cada una de las 6 canchas');

    // ── Prueba 10: próximos (derivados, no cambian el estado) ──
    const prox = g.proximos.filter(x => x.partido).map(x => x.partido);
    ok(prox.length === 6 && prox.every(p => p.estado === 'proximo' && !p.iniciado_at), `PRÓXIMOS: ${prox.length} partido(s), uno por cancha, sin iniciarse`);
    ok((await m.TorneoPartido.count({ where: { torneo_id: t.id, iniciado_at: { [require('sequelize').Op.ne]: null } } })) === enCurso.length, 'ver los próximos no inicia ningún partido');

    // ── Pruebas 12 y 13: no se mueven en curso ni finalizados ──
    const ec = enCurso[0];
    const libre = todos(g).find(p => p.estado === 'pendiente' && p.habilitado);
    const rEc = await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: ec.id, b: libre.id });
    ok(rEc.status === 409 && rEc.data.codigo === 'EN_CURSO', 'intentar mover un partido EN CURSO → 409');
    await call('PUT', `/torneos/${t.id}/partidos/${ec.id}/resultado`, { sets: [[6, 2], [6, 3]] });
    g = await grilla(t);
    ok(todos(g).find(p => p.id === ec.id).estado === 'finalizado', 'al cargar el resultado el partido queda FINALIZADO');
    const rFin = await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: ec.id, b: libre.id });
    ok(rFin.status === 409 && rFin.data.codigo === 'FINALIZADO', 'intentar mover un partido FINALIZADO → 409');

    // ── Prueba 11: la cancha avanza sola, las demás siguen ──
    const cancha = ec.field_id;
    const otrasAntes = g.en_curso.filter(x => x.field_id !== cancha).map(x => x.partido?.id);
    ok(!g.en_curso.find(x => x.field_id === cancha).partido, 'su cancha queda libre (no arranca sola el siguiente)');
    const sig = await call('POST', `/torneos/${t.id}/grilla/canchas/${cancha}/siguiente`);
    if (sig.status === 200) {
      const g2 = sig.data.grilla;
      ok(g2.en_curso.find(x => x.field_id === cancha).partido?.id === sig.data.iniciado && g2.en_curso.filter(x => x.field_id !== cancha).map(x => x.partido?.id).join() === otrasAntes.join(),
        'INICIAR SIGUIENTE en esa cancha: arranca su próximo partido y las demás canchas siguen igual');
    } else ok(sig.status === 409 && sig.data.codigo === 'SIN_PARTIDOS', `sin partido habilitado para esa cancha: lo informa (${sig.data.message})`);
    const ocupada = g.en_curso.find(x => x.partido && x.field_id !== cancha);
    if (ocupada) ok((await call('POST', `/torneos/${t.id}/grilla/canchas/${ocupada.field_id}/siguiente`)).data.codigo === 'CANCHA_OCUPADA', 'no se inician dos partidos en la misma cancha');

    // ── Prueba 14: reorganizar pendientes con el torneo iniciado ──
    g = await grilla(t);
    const pend = todos(g).filter(p => p.intercambiable && p.habilitado && p.estado === 'pendiente');
    const prox1 = todos(g).find(p => p.estado === 'proximo' && p.habilitado);
    const conPend = pend.find(p => p.id !== prox1?.id && p.field_id !== prox1?.field_id);
    if (prox1 && conPend) {
      const rp = await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: prox1.id, b: conPend.id });
      ok(rp.status === 200 || ['PAREJA_OCUPADA', 'DEPENDENCIA'].includes(rp.data?.codigo), `con el torneo iniciado se reorganiza un PRÓXIMO con un pendiente (${rp.status} ${rp.data?.codigo || ''})`);
      if (rp.status === 200) ok(todos(rp.data.grilla).filter(p => p.estado === 'proximo').length >= 1, 'los próximos se recalculan con el nuevo orden');
    }
    // Resultados intactos
    ok((await m.TorneoResultado.count({ where: { partido_id: ec.id } })) === 1, 'el resultado cargado se conserva');
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PadelJugador.destroy({ where: { id_tenant: club.id } });
    await m.TorneoLiga.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    await m.Collaborator.destroy({ where: { complex_id: club.id } }).catch(() => {});
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } });
    await m.Field.destroy({ where: { id: canchas.map(c => c.id) } });
    await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [club.id] }).catch(() => {});
    await admin.destroy().catch(() => {}); await colabU.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
