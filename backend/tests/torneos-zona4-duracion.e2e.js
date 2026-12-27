/**
 * tests/torneos-zona4-duracion.e2e.js — Enfrentamientos de zonas de 4 y duración de partidos (relámpago).
 *
 *   npm run test:torneos:zona4-duracion
 *
 * Club TEMPORAL (se borra al final). Escenarios 1–10 del requerimiento + compatibilidad (cruce APA por defecto,
 * zonas todos contra todos sin edición, segunda ronda configurable aplicada solo donde es seguro).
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
  const mkU = (n, rol) => m.User.create({ nombre: n, apellido: 'Z4', email: `z4-${n}-${s}@test.local`, password: 'x', rol, activo: true });
  const admin = await mkU('Admin', 'complex_admin');
  const colab = await mkU('Colab', 'collaborator');
  const colab2 = await mkU('Colab2', 'collaborator');
  const sinPerm = await mkU('SinPerm', 'collaborator');
  const usuarios = [admin, colab, colab2, sinPerm];
  const club = await m.Complex.create({ nombre: `Z4 TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const colabs = [
    await m.Collaborator.create({ complex_id: club.id, user_id: colab.id, nombre: 'Colab', activo: true, permisos: { torneos: true } }),
    await m.Collaborator.create({ complex_id: club.id, user_id: colab2.id, nombre: 'Colab2', activo: true, permisos: { torneos: true } }),
    await m.Collaborator.create({ complex_id: club.id, user_id: sinPerm.id, nombre: 'SinPerm', activo: true, permisos: { reservas: true } }),
  ];
  const canchas = [];
  for (let i = 1; i <= 2; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel Z4 ${i}`, deporte: 'padel', activa: true }));
  const tok = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '30m' });
  const call = async (method, path, body, u = admin) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tok(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const torneos = [];
  let n = 0;
  const jug = () => { n++; return { nombre: `Jugador${n} Zcuatro`, dni: String(46000000 + (s % 10000) * 100 + n), whatsapp: `54938170${String(n).padStart(5, '0')}`, categoria: 5, genero: 'masculino' }; };
  const formato = { zonas: { tipo: 'un_set', games: 4, tiebreak: 7 }, cuartos: { tipo: 'un_set', games: 4, tiebreak: 7 }, semifinal: { tipo: 'un_set', games: 4, tiebreak: 7 }, final: { tipo: 'un_set', games: 4, tiebreak: 7 } };
  let liga;
  const crear = async (nombre, parejas, extra = {}, u = admin, franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }]) => {
    const r = await call('POST', '/torneos', { nombre, liga_id: liga.id, categorias: [5], genero: 'masculino', tipo: 'unico', fecha_inicio: '2026-12-10', fecha_fin: '2026-12-10', cupo_parejas: 32, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 20, descanso_minimo: 0, formato: 'relampago', formato_partidos: formato, ...extra }, u);
    if (r.status !== 201) throw new Error(`crear ${nombre}: ${r.status} ${JSON.stringify(r.data)}`);
    const t = r.data; torneos.push(t.id);
    await call('PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) }, u);
    for (let i = 0; i < parejas; i++) await call('POST', `/torneos/${t.id}/parejas`, { jugadores: [jug(), jug()], horarios_preferidos: [{ fecha: null, desde: '08:00', hasta: '23:59' }], pagado: true }, u);
    const z = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false }, u);
    if (z.status !== 200) throw new Error(`zonas ${nombre}: ${z.status} ${JSON.stringify(z.data)}`);
    return t;
  };
  const fixture = async (t, u = admin) => (await call('GET', `/torneos/${t.id}/fixture`, null, u)).data;
  const P = (z, o) => z.partidos.find(p => p.orden === o);
  const par = (p) => [p.pareja1?.id ?? null, p.pareja2?.id ?? null];
  const enf = (t, z, body, u = admin) => call('PUT', `/torneos/${t.id}/zonas/${z.zona_id}/enfrentamientos`, body, u);
  try {
    liga = (await call('POST', '/ligas', { nombre: 'Liga Z4' })).data;

    // ── 1: armado clásico ──
    const t1 = await crear('Z4 Uno', 8, { zona4_segunda_ronda: 'ganadores' });
    let fx = await fixture(t1);
    const [zA, zB] = fx.zonas;
    const ids = zA.zona4.parejas;
    ok(fx.zonas.length === 2 && zA.zona4 && zB.zona4 && zA.zona4.modo === 'clasico', '1: 2 zonas de 4 con armado clásico por defecto');
    ok(par(P(zA, 1)).join() === [ids[0], ids[2]].join() && par(P(zA, 2)).join() === [ids[1], ids[3]].join(), '1: P1 = Pareja 1 vs Pareja 3 · P2 = Pareja 2 vs Pareja 4');
    ok(!P(zA, 3).pareja1?.id && !P(zA, 4).pareja1?.id && P(zA, 3).pareja1?.nombre === 'Ganador P1' && P(zA, 4).pareja1?.nombre === 'Perdedor P1', '1: P3 y P4 sin parejas fijas: "Ganador P1" / "Perdedor P1" como referencia');
    ok((await m.Torneo.findByPk(t1.id)).zona4_segunda_ronda === 'ganadores', '1: segunda ronda "ganadores" guardada');

    // ── 2 / 4: personalizado (vista previa + guardado) ──
    const horarioAntes = [P(zA, 1), P(zA, 2)].map(p => `${p.fecha} ${p.hora} ${p.field_id}`).join('|');
    const custom = { modo: 'personalizado', partido1: [ids[0], ids[3]], partido2: [ids[1], ids[2]] };
    const prev = await enf(t1, zA, custom);
    ok(prev.status === 200 && prev.data.vista_previa && prev.data.cambios.length === 2, '2: vista previa con los cambios, sin guardar');
    ok(par(P((await fixture(t1)).zonas[0], 1)).join() === [ids[0], ids[2]].join(), '2: la vista previa no modificó nada');
    const ap = await enf(t1, zA, { ...custom, aplicar: true });
    fx = await fixture(t1);
    const zA2 = fx.zonas.find(z => z.zona_id === zA.zona_id);
    ok(ap.status === 200 && par(P(zA2, 1)).join() === [ids[0], ids[3]].join() && par(P(zA2, 2)).join() === [ids[1], ids[2]].join(), '2: guardado P1 = 1 vs 4 · P2 = 2 vs 3');
    ok([P(zA2, 1), P(zA2, 2)].map(p => `${p.fecha} ${p.hora} ${p.field_id}`).join('|') === horarioAntes, '4: se conservan día, hora y cancha (no se borran ni recrean partidos)');
    ok(zA2.zona4.modo === 'personalizado' && (await m.TorneoZona.findByPk(zA.zona_id)).enfrentamientos?.modo === 'personalizado', '2: la configuración persiste (después de recargar)');
    ok([P(zA2, 1).id, P(zA2, 2).id].join() === [P(zA, 1).id, P(zA, 2).id].join(), '4: mismos partidos (mismos ids)');

    // Validaciones
    const v1 = await enf(t1, zA, { modo: 'personalizado', partido1: [ids[0], ids[0]], partido2: [ids[1], ids[2]] });
    const v2 = await enf(t1, zA, { modo: 'personalizado', partido1: [ids[0], ids[1]], partido2: [ids[1], ids[2]] });
    const v3 = await enf(t1, zA, { modo: 'personalizado', partido1: [ids[0], ids[1]], partido2: [ids[2], zB.zona4.parejas[0]] });
    const v4 = await enf(t1, zA, { modo: 'personalizado', partido1: [ids[0]], partido2: [ids[1], ids[2]] });
    const v5 = await enf(t1, zA, { modo: 'otro' });
    ok([v1, v2, v3, v4, v5].every(r => r.status === 400), `validación: misma pareja / repetida / de otra zona / incompleto / tipo inválido → 400 (${[v1, v2, v3, v4, v5].map(r => r.status)})`);

    // ── 10: zonas independientes ──
    ok(fx.zonas.find(z => z.zona_id === zB.zona_id).zona4.modo === 'clasico' && par(P(fx.zonas.find(z => z.zona_id === zB.zona_id), 1)).join() === par(P(zB, 1)).join(), '10: la Zona B conserva su armado clásico');

    // ── 3: ganadores vs ganadores / perdedores vs perdedores ──
    await call('PUT', `/torneos/${t1.id}/partidos/${P(zA2, 1).id}/resultado`, { sets: [[4, 1]] });
    let z3 = (await fixture(t1)).zonas.find(z => z.zona_id === zA.zona_id);
    ok(P(z3, 3).pareja1?.id && !P(z3, 3).pareja2?.id, '3: con un solo resultado P3 tiene al ganador de P1 y espera al de P2');
    await call('PUT', `/torneos/${t1.id}/partidos/${P(zA2, 2).id}/resultado`, { sets: [[1, 4]] });
    z3 = (await fixture(t1)).zonas.find(z => z.zona_id === zA.zona_id);
    const g1 = ids[0], p1 = ids[3], g2 = ids[2], p2 = ids[1];
    ok(par(P(z3, 3)).join() === [g1, g2].join(), '3: P3 = Ganador P1 vs Ganador P2');
    ok(par(P(z3, 4)).join() === [p1, p2].join(), '3: P4 = Perdedor P1 vs Perdedor P2');

    // ── 5: con resultados → bloqueado ──
    const b5 = await enf(t1, zA, { modo: 'clasico', aplicar: true });
    ok(b5.status === 409 && b5.data.codigo === 'ENFRENTAMIENTOS_BLOQUEADOS', '5: con resultados cargados → 409');
    z3 = (await fixture(t1)).zonas.find(z => z.zona_id === zA.zona_id);
    ok(P(z3, 1).resultado && par(P(z3, 1)).join() === [ids[0], ids[3]].join() && z3.zona4.editable === false, '5: resultados y parejas intactos; la zona figura como no editable');
    // Volver a clásico en la zona B (sin resultados): permitido
    const b4 = await enf(t1, zB, { modo: 'personalizado', partido1: [zB.zona4.parejas[0], zB.zona4.parejas[1]], partido2: [zB.zona4.parejas[2], zB.zona4.parejas[3]], aplicar: true });
    const b4b = await enf(t1, zB, { modo: 'clasico', aplicar: true });
    const zB3 = (await fixture(t1)).zonas.find(z => z.zona_id === zB.zona_id);
    ok(b4.status === 200 && b4b.status === 200 && zB3.zona4.modo === 'clasico' && par(P(zB3, 1)).join() === [zB.zona4.parejas[0], zB.zona4.parejas[2]].join(), '4: se puede volver al armado clásico antes de jugar');

    // ── Compatibilidad: cruce APA por defecto ──
    const tc = await crear('Z4 Compat', 4);
    ok((await m.Torneo.findByPk(tc.id)).zona4_segunda_ronda === 'cruzada', 'compatibilidad: segunda ronda por defecto = cruce APA (como antes)');
    let zc = (await fixture(tc)).zonas[0];
    await call('PUT', `/torneos/${tc.id}/partidos/${P(zc, 1).id}/resultado`, { sets: [[4, 1]] });
    await call('PUT', `/torneos/${tc.id}/partidos/${P(zc, 2).id}/resultado`, { sets: [[4, 1]] });
    zc = (await fixture(tc)).zonas[0];
    const c = zc.zona4.parejas;
    ok(par(P(zc, 3)).join() === [c[0], c[3]].join() && par(P(zc, 4)).join() === [c[1], c[2]].join(), 'compatibilidad: cruce APA G1 vs P2 · G2 vs P1 sin cambios');
    // Cambiar la segunda ronda: aplica a zonas sin resultados, conserva las jugadas
    const tg = await crear('Z4 Segunda', 8);
    const fg = await fixture(tg);
    await call('PUT', `/torneos/${tg.id}/partidos/${P(fg.zonas[0], 1).id}/resultado`, { sets: [[4, 0]] });
    const ug = await call('PUT', `/torneos/${tg.id}`, { zona4_segunda_ronda: 'ganadores' });
    ok(ug.status === 200 && /Segunda ronda actualizada en Zona B/.test(ug.data.aviso || '') && /Zona A/.test(ug.data.aviso || ''), `segunda ronda cambiada: Zona B actualizada, Zona A (con resultado) conserva su cruce (${ug.data.aviso})`);
    const pb = await m.TorneoPartido.findAll({ where: { zona_id: fg.zonas[1].zona_id }, order: [['orden', 'ASC']] });
    const pa = await m.TorneoPartido.findAll({ where: { zona_id: fg.zonas[0].zona_id }, order: [['orden', 'ASC']] });
    ok(pb[0].perdedor_partido_id === pb[3].id && pb[1].siguiente_partido_id === pb[2].id && pa[0].perdedor_partido_id === pa[3].id && pa[1].siguiente_partido_id === pa[3].id, 'enlaces: Zona B ganadores/perdedores · Zona A cruce APA intacto');
    ok((await call('PUT', `/torneos/${tg.id}`, { zona4_segunda_ronda: 'otra' })).status === 400, 'segunda ronda inválida → 400');
    // Todos contra todos: no tiene partidos iniciales
    const trr = await crear('Z4 RR', 8, { formato: 'relampago_rr' });
    const zrr = (await fixture(trr)).zonas[0];
    ok(!zrr.zona4 && (await enf(trr, zrr, { modo: 'clasico', aplicar: true })).status === 409, 'todos contra todos: sin editor de enfrentamientos (409)');

    // ── 6: duración 20 → 15 antes del inicio ──
    const t6 = await crear('Z4 Duracion', 8);
    const antes6 = (await m.TorneoPartido.findAll({ where: { torneo_id: t6.id }, order: [['id', 'ASC']] })).map(p => ({ id: p.id, f: p.field_id, h: String(p.hora).slice(0, 5) }));
    const pv = await call('POST', `/torneos/${t6.id}/duracion`, { duracion_partido: 15 });
    ok(pv.status === 200 && pv.data.vista_previa && pv.data.duracion_anterior === 20 && pv.data.conflictos.length === 0 && pv.data.cambios.length > 0, `6: vista previa 20 → 15 sin conflictos (${pv.data.cambios?.length} cambios)`);
    ok((await m.Torneo.findByPk(t6.id)).duracion_partido === 20, '6: la vista previa no guarda');
    const ap6 = await call('POST', `/torneos/${t6.id}/duracion`, { duracion_partido: 15, aplicar: true });
    const desp6 = await m.TorneoPartido.findAll({ where: { torneo_id: t6.id }, order: [['id', 'ASC']] });
    ok(ap6.status === 200 && (await m.Torneo.findByPk(t6.id)).duracion_partido === 15, '6: duración guardada (15 min)');
    ok(desp6.every((p, i) => p.field_id === antes6[i].f), '6: cada partido conserva su cancha');
    const toMin = (h) => { const [a, b] = String(h).slice(0, 5).split(':').map(Number); return a * 60 + b; };
    const solapa = desp6.filter(p => p.hora).some(p => desp6.some(q => q.id !== p.id && q.hora && q.field_id === p.field_id && toMin(q.hora) < toMin(p.hora) + 15 && toMin(p.hora) < toMin(q.hora) + 15));
    ok(!solapa, '6: sin superposiciones en las canchas');
    const porCancha = (lista, f) => lista.filter(p => p.f === f).sort((a, b) => toMin(a.h) - toMin(b.h)).map(p => p.id).join();
    ok(canchas.every(cn => porCancha(antes6, cn.id) === porCancha(desp6.map(p => ({ id: p.id, f: p.field_id, h: String(p.hora).slice(0, 5) })), cn.id)), '6: se mantiene la secuencia de partidos en cada cancha');
    const reps = await m.TorneoReprogramacion.count({ where: { torneo_id: t6.id } });
    ok(reps === ap6.data.cambios.length && reps > 0, '6: cada horario cambiado queda auditado');
    const gr = (await call('GET', `/torneos/${t6.id}/grilla`)).data;
    ok(gr.duracion_partido === 15, '6: la grilla refleja la nueva duración');
    ok((await call('POST', `/torneos/${t6.id}/duracion`, { duracion_partido: 0 })).status === 400 && (await call('POST', `/torneos/${t6.id}/duracion`, { duracion_partido: 5 })).status === 400, 'duración inválida (0, 5) → 400');
    ok((await call('PUT', `/torneos/${t6.id}`, { duracion_partido: 25 })).data?.codigo === 'USAR_CAMBIO_DURACION', 'con fixture armado, el formulario general deriva al cambio de duración');
    // Conflicto: franja corta (08:00–10:00) → alargar a 60 no entra
    const tk = await crear('Z4 Conflicto', 4, {}, admin, [{ fecha: null, desde: '08:00', hasta: '10:00' }]);
    const antesK = JSON.stringify((await m.TorneoPartido.findAll({ where: { torneo_id: tk.id }, order: [['id', 'ASC']] })).map(p => p.hora));
    const ck = await call('POST', `/torneos/${tk.id}/duracion`, { duracion_partido: 90, aplicar: true });
    ok(ck.status === 409 && ck.data.conflictos?.length > 0, `conflictos de programación informados y no guardados (${ck.data.conflictos?.length})`);
    ok((await m.Torneo.findByPk(tk.id)).duracion_partido === 20 && JSON.stringify((await m.TorneoPartido.findAll({ where: { torneo_id: tk.id }, order: [['id', 'ASC']] })).map(p => p.hora)) === antesK, 'con conflictos no cambia nada');

    // ── 7: después del inicio → bloqueado ──
    const i7 = await call('POST', `/torneos/${t6.id}/iniciar`);
    const b7 = await call('POST', `/torneos/${t6.id}/duracion`, { duracion_partido: 20, aplicar: true });
    ok(i7.status === 200 && b7.status === 409 && b7.data.codigo === 'TORNEO_INICIADO' && (await m.Torneo.findByPk(t6.id)).duracion_partido === 15, '7: torneo iniciado → no se cambia la duración');
    const b7b = await call('POST', `/torneos/${t1.id}/duracion`, { duracion_partido: 15 });
    ok(b7b.status === 409 && /resultados/.test(b7b.data.message), '7: con resultados cargados (sin "Iniciar") también se bloquea');

    // ── 8: colaborador autorizado ──
    const t8 = await crear('Z4 Colab', 4, {}, colab);
    const z8 = (await fixture(t8, colab)).zonas[0];
    const e8 = await enf(t8, z8, { modo: 'personalizado', partido1: [z8.zona4.parejas[0], z8.zona4.parejas[1]], partido2: [z8.zona4.parejas[2], z8.zona4.parejas[3]], aplicar: true }, colab);
    const d8 = await call('POST', `/torneos/${t8.id}/duracion`, { duracion_partido: 15, aplicar: true }, colab);
    ok(e8.status === 200 && d8.status === 200, '8: el colaborador autorizado edita enfrentamientos y duración');
    ok((await m.TorneoZona.findByPk(z8.zona_id)).enfrentamientos?.usuario === 'Colab Z4', '8: queda registrado quién lo modificó');

    // ── 9: sin permisos ──
    const e9 = await enf(t8, z8, { modo: 'clasico', aplicar: true }, colab2);
    const d9 = await call('POST', `/torneos/${t8.id}/duracion`, { duracion_partido: 20, aplicar: true }, colab2);
    const e9b = await enf(t8, z8, { modo: 'clasico', aplicar: true }, sinPerm);
    const d9b = await call('POST', `/torneos/${t8.id}/duracion`, { duracion_partido: 20, aplicar: true }, sinPerm);
    ok([e9, d9, e9b, d9b].every(r => r.status === 403), `9: colaborador no creador y usuario sin permiso → 403 (${[e9, d9, e9b, d9b].map(r => r.status)})`);
    ok((await m.Torneo.findByPk(t8.id)).duracion_partido === 15 && (await m.TorneoZona.findByPk(z8.zona_id)).enfrentamientos?.modo === 'personalizado', '9: nada cambió');
    // Permiso granular desactivado (reprogramar) → no cambia duración
    await colabs[0].update({ permisos: { torneos: true, 'tournament.match.reschedule': false } });
    ok((await call('POST', `/torneos/${t8.id}/duracion`, { duracion_partido: 20 }, colab)).status === 403, '9: colaborador sin el permiso "Reprogramar partidos" → 403 en duración');
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of torneos) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PadelJugador.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    await m.TorneoLiga.destroy({ where: { id_tenant: club.id } }).catch(e => console.error('limpieza liga', e.message));
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } }).catch(() => {});
    await m.Field.destroy({ where: { id: canchas.map(c => c.id) } });
    for (const c of colabs) await c.destroy().catch(() => {});
    await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [club.id] }).catch(e => console.error('limpieza club', e.message));
    for (const u of usuarios) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
