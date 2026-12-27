/**
 * tests/torneos-zona4-cruces.e2e.js — Cruces de la segunda ronda por zona (zonas de 4, relámpago).
 *
 *   npm run test:torneos:zona4-cruces
 *
 * Club TEMPORAL (se borra al final). Pruebas 1–8 y 10: cruces por defecto, personalizados (referencias dinámicas),
 * duplicados, corrección de resultados, bloqueo con la segunda ronda iniciada, zonas independientes, permisos,
 * clasificación y llave consistentes.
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
  const mkU = (n, rol) => m.User.create({ nombre: n, apellido: 'Z4', email: `z4c-${n}-${s}@test.local`, password: 'x', rol, activo: true });
  const admin = await mkU('Admin', 'complex_admin');
  const colab = await mkU('Colab', 'collaborator');
  const colab2 = await mkU('Colab2', 'collaborator');
  const sinPerm = await mkU('SinPerm', 'collaborator');
  const usuarios = [admin, colab, colab2, sinPerm];
  const club = await m.Complex.create({ nombre: `Z4C TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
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
  const jug = () => { n++; return { nombre: `Jugador${n} Zcuatro`, dni: String(47000000 + (s % 10000) * 100 + n), whatsapp: `54938160${String(n).padStart(5, '0')}`, categoria: 5, genero: 'masculino' }; };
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
    liga = (await call('POST', '/ligas', { nombre: 'Liga Z4C' })).data;
    const R = (z) => [...z.zona4.cruces.p3, ...z.zona4.cruces.p4].join(',');
    const body = (z, cruces, extra = {}) => ({ modo: z.zona4.modo, partido1: z.zona4.partido1, partido2: z.zona4.partido2, cruces, ...extra });
    const resultado = (t, p, sets) => call('PUT', `/torneos/${t.id}/partidos/${p.id}/resultado`, { sets });

    // ── 1: por defecto = comportamiento anterior ──
    const t1 = await crear('Z4C Defecto', 8);
    let fx = await fixture(t1);
    const [zA, zB] = fx.zonas;
    ok(zA.zona4.cruces.modo === 'defecto' && R(zA) === 'G1,P2,G2,P1', '1: sin configuración → cruces por defecto (cruce APA: G1 vs P2 · G2 vs P1)');
    const d1 = await enf(t1, zA, body(zA, { modo: 'defecto' }, { aplicar: true }));
    const linksA = (await m.TorneoPartido.findAll({ where: { zona_id: zA.zona_id }, order: [['orden', 'ASC']] })).map(p => [p.siguiente_partido_id, p.siguiente_slot, p.perdedor_partido_id, p.perdedor_slot].join()).join('|');
    ok(d1.status === 200 && !d1.data.cruces.cambian, '1: guardar "por defecto" no cambia ningún enlace');
    await resultado(t1, P(zA, 1), [[4, 1]]); await resultado(t1, P(zA, 2), [[4, 1]]);
    let z = (await fixture(t1)).zonas.find(x => x.zona_id === zA.zona_id);
    ok(par(P(z, 3)).join() === [P(zA, 1).pareja1.id, P(zA, 2).pareja2.id].join() && par(P(z, 4)).join() === [P(zA, 2).pareja1.id, P(zA, 1).pareja2.id].join(), '1: participantes como antes (G1 vs P2 · G2 vs P1)');

    // ── 2: G1 vs G2 · P1 vs P2 (Zona B) ──
    const c2 = { modo: 'personalizado', p3: ['G1', 'G2'], p4: ['P1', 'P2'] };
    const pv2 = await enf(t1, zB, body(zB, c2));
    ok(pv2.status === 200 && pv2.data.vista_previa && pv2.data.cruces.texto === 'P3: Ganador P1 vs Ganador P2 · P4: Perdedor P1 vs Perdedor P2', '2: vista previa de los cruces');
    const ap2 = await enf(t1, zB, body(zB, c2, { aplicar: true }));
    const zB2 = (await fixture(t1)).zonas.find(x => x.zona_id === zB.zona_id);
    ok(ap2.status === 200 && zB2.zona4.cruces.modo === 'personalizado' && R(zB2) === 'G1,G2,P1,P2', '2: cruces guardados y visibles al volver a editar');
    ok(!P(zB2, 3).pareja1?.id && !P(zB2, 4).pareja1?.id, '2: P3 / P4 sin parejas fijas (referencias)');
    await resultado(t1, P(zB2, 1), [[4, 2]]); await resultado(t1, P(zB2, 2), [[2, 4]]);
    z = (await fixture(t1)).zonas.find(x => x.zona_id === zB.zona_id);
    const [a1, b1] = par(P(zB2, 1)), [a2, b2] = par(P(zB2, 2));
    ok(par(P(z, 3)).join() === [a1, b2].join() && par(P(z, 4)).join() === [b1, a2].join(), '2: P3 = Ganador P1 vs Ganador P2 · P4 = Perdedor P1 vs Perdedor P2');

    // ── 7: zonas independientes ──
    ok(R((await fixture(t1)).zonas.find(x => x.zona_id === zA.zona_id)) === 'G1,P2,G2,P1', '7: la Zona A conserva los cruces por defecto');
    ok((await m.TorneoPartido.findAll({ where: { zona_id: zA.zona_id }, order: [['orden', 'ASC']] })).map(p => [p.siguiente_partido_id, p.siguiente_slot, p.perdedor_partido_id, p.perdedor_slot].join()).join('|') === linksA, '7: los enlaces de la Zona A no cambiaron');

    // ── 3 / 5: G1 vs P2 · G2 vs P1 elegido a mano, con P1 ya jugado (antes de la 2ª ronda) ──
    const t3 = await crear('Z4C Personal', 8);
    fx = await fixture(t3);
    const [y, w] = fx.zonas;
    await resultado(t3, P(y, 1), [[4, 0]]);   // P1 jugado: los partidos iniciales quedan fijos, los cruces no
    let yy = (await fixture(t3)).zonas.find(x => x.zona_id === y.zona_id);
    ok(yy.zona4.editable === false && yy.zona4.editable_cruces === true, '3: con P1 jugado, iniciales fijos pero cruces editables');
    const c3 = { modo: 'personalizado', p3: ['G1', 'P1'], p4: ['G2', 'P2'] };
    const pv3 = await enf(t3, yy, body(yy, c3));
    ok(pv3.status === 200 && pv3.data.advertencias.some(a => /revancha/.test(a)), '3: revancha (G1 vs P1) permitida con aviso deportivo');
    const ap3 = await enf(t3, yy, body(yy, c3, { aplicar: true }));
    yy = (await fixture(t3)).zonas.find(x => x.zona_id === y.zona_id);
    const [g, l] = par(P(y, 1));
    ok(ap3.status === 200 && par(P(yy, 3)).join() === [g, l].join() && !P(yy, 4).pareja1?.id, '3: P3 se recalcula con el resultado ya cargado (Ganador P1 vs Perdedor P1)');
    const c3b = { modo: 'personalizado', p3: ['G1', 'P2'], p4: ['G2', 'P1'] };
    await enf(t3, yy, body(yy, c3b, { aplicar: true }));
    yy = (await fixture(t3)).zonas.find(x => x.zona_id === y.zona_id);
    ok(par(P(yy, 3)).join() === [g, null].join() && par(P(yy, 4)).join() === [null, l].join(), '3: al cambiar los cruces, el ganador y el perdedor de P1 se reubican solos');
    await resultado(t3, P(y, 2), [[1, 4]]);
    yy = (await fixture(t3)).zonas.find(x => x.zona_id === y.zona_id);
    const [c, d] = par(P(y, 2));
    ok(par(P(yy, 3)).join() === [g, c].join() && par(P(yy, 4)).join() === [d, l].join(), '3: P3 = Ganador P1 vs Perdedor P2 · P4 = Ganador P2 vs Perdedor P1');
    // 5: corregir el resultado de P2 antes de que empiece la 2ª ronda
    const r5 = await resultado(t3, P(y, 2), [[4, 1]]);
    yy = (await fixture(t3)).zonas.find(x => x.zona_id === y.zona_id);
    ok(r5.status === 200 && par(P(yy, 3)).join() === [g, d].join() && par(P(yy, 4)).join() === [c, l].join(), '5: corregir P2 actualiza los participantes de P3 y P4');

    // ── 4: referencias duplicadas / inválidas ──
    const v1 = await enf(t3, w, body(w, { modo: 'personalizado', p3: ['G1', 'G1'], p4: ['P1', 'P2'] }));
    const v2 = await enf(t3, w, body(w, { modo: 'personalizado', p3: ['G1', 'G2'], p4: ['G2', 'P2'] }));
    const v3 = await enf(t3, w, body(w, { modo: 'personalizado', p3: ['G1', 'X9'], p4: ['P1', 'P2'] }));
    const v4 = await enf(t3, w, body(w, { modo: 'personalizado', p3: ['G1'], p4: ['P1', 'P2'] }));
    const v5 = await enf(t3, w, body(w, { modo: 'otro' }));
    ok([v1, v2, v3, v4, v5].every(r => r.status === 400), `4: duplicada / repetida entre partidos / inválida / incompleta / tipo → 400 (${[v1, v2, v3, v4, v5].map(r => r.status)})`);
    ok(R((await fixture(t3)).zonas.find(x => x.zona_id === w.zona_id)) === 'G1,P2,G2,P1', '4: nada guardado (sin configuraciones parciales)');

    // ── 6: segunda ronda iniciada / jugada → bloqueado ──
    await m.TorneoPartido.update({ iniciado_at: new Date() }, { where: { id: P(yy, 3).id } });
    const b6 = await enf(t3, yy, body(yy, { modo: 'personalizado', p3: ['G1', 'G2'], p4: ['P1', 'P2'], aplicar: true }));
    ok(b6.status === 409 && b6.data.codigo === 'CRUCES_BLOQUEADOS', '6: con P3 en curso → no se cambian los cruces');
    const b6b = await resultado(t3, P(y, 2), [[1, 4]]);
    ok(b6b.status === 409 && /comenzó/.test(b6b.data.message), '6: tampoco se corrige P2 (cambiaría participantes de un partido en curso)');
    yy = (await fixture(t3)).zonas.find(x => x.zona_id === y.zona_id);
    ok(par(P(yy, 3)).join() === [g, d].join() && R(yy) === 'G1,P2,G2,P1', '6: participantes y cruces intactos');

    // ── 8: permisos ──
    const t8 = await crear('Z4C Colab', 4, {}, colab);
    const z8 = (await fixture(t8, colab)).zonas[0];
    const c8 = { modo: 'personalizado', p3: ['G1', 'G2'], p4: ['P1', 'P2'] };
    ok((await enf(t8, z8, body(z8, c8, { aplicar: true }), colab)).status === 200, '8: colaborador autorizado (creador) configura cruces');
    const e9 = [await enf(t8, z8, body(z8, { modo: 'defecto' }, { aplicar: true }), colab2), await enf(t8, z8, body(z8, { modo: 'defecto' }, { aplicar: true }), sinPerm)];
    ok(e9.every(r => r.status === 403) && (await m.TorneoZona.findByPk(z8.zona_id)).enfrentamientos?.cruces?.modo === 'personalizado', '8: colaborador no creador / sin permiso → 403, sin cambios');
    ok((await enf(t1, zA, body(zA, { modo: 'defecto' }), admin)).status === 200, '8: el administrador del complejo puede editar');
    // Cambio de segunda ronda del torneo: no pisa zonas con cruces personalizados
    const u8 = await call('PUT', `/torneos/${t8.id}`, { zona4_segunda_ronda: 'cruzada' }, colab);
    ok(u8.status === 200 && R((await fixture(t8, colab)).zonas[0]) === 'G1,G2,P1,P2', '7: cambiar la segunda ronda del torneo no pisa los cruces personalizados de una zona');

    // ── 10: clasificación y llave consistentes ──
    const t10 = await crear('Z4C Llave', 8);
    fx = await fixture(t10);
    await enf(t10, fx.zonas[0], body(fx.zonas[0], { modo: 'personalizado', p3: ['G1', 'P1'], p4: ['G2', 'P2'] }, { aplicar: true }));
    await enf(t10, fx.zonas[1], body(fx.zonas[1], { modo: 'personalizado', p3: ['G1', 'G2'], p4: ['P1', 'P2'] }, { aplicar: true }));
    for (let v = 0; v < 6; v++) {
      const f = await fixture(t10);
      const pend = f.zonas.flatMap(x => x.partidos).filter(p => !p.resultado && p.pareja1?.id && p.pareja2?.id);
      if (!pend.length) break;
      for (const p of pend) await resultado(t10, p, [[4, p.id % 3]]);
    }
    const f10 = await fixture(t10);
    ok(f10.zonas.every(x => x.completa && x.tabla.length === 4 && x.tabla.every(r => r.pj === 2)), '10: todas las parejas jugaron 2 partidos y las zonas quedaron completas');
    ok(f10.zonas.every(x => x.tabla.map(r => r.posicion).join() === '1,2,3,4' && new Set(x.tabla.map(r => r.pareja_id)).size === 4), '10: posiciones 1–4 sin duplicados en cada zona');
    const ids10 = f10.llave.flatMap(r => r.partidos).flatMap(p => [p.pareja1?.id, p.pareja2?.id]).filter(Boolean);
    const esperados = f10.zonas.flatMap(x => x.tabla.filter(r => r.posicion <= 2).map(r => r.pareja_id));
    ok(f10.llave.length > 0 && esperados.every(id => ids10.includes(id)) && new Set(ids10).size === ids10.length, '10: la llave se armó con los 1° y 2° de cada zona, sin parejas repetidas');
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
