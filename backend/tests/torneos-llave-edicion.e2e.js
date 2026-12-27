/**
 * tests/torneos-llave-edicion.e2e.js — "Editar llave": reorganizar parejas de la primera ronda.
 *
 *   npm run test:torneos:llave-edicion
 *
 * Club TEMPORAL (se borra al final). Casos 1–9 del requerimiento + BYE, concurrencia, permisos e integridad.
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
  const mkU = (n, rol) => m.User.create({ nombre: n, apellido: 'Z4', email: `llv-${n}-${s}@test.local`, password: 'x', rol, activo: true });
  const admin = await mkU('Admin', 'complex_admin');
  const colab = await mkU('Colab', 'collaborator');
  const colab2 = await mkU('Colab2', 'collaborator');
  const sinPerm = await mkU('SinPerm', 'collaborator');
  const usuarios = [admin, colab, colab2, sinPerm];
  const club = await m.Complex.create({ nombre: `LLV TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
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
  const jug = () => { n++; return { nombre: `Jugador${n} Zcuatro`, dni: String(47000000 + (s % 10000) * 100 + n), whatsapp: `54938150${String(n).padStart(5, '0')}`, categoria: 5, genero: 'masculino' }; };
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
    liga = (await call('POST', '/ligas', { nombre: 'Liga LLV' })).data;
    const CAT = '5:masculino';
    const generar = async (t, u = admin) => { const r = await call('POST', `/torneos/${t.id}/llave/generar`, { forzar: true, categoria_id: CAT }, u); if (r.status !== 200) throw new Error(`llave: ${r.status} ${JSON.stringify(r.data)}`); };
    const fxc = async (t, u = admin) => (await call('GET', `/torneos/${t.id}/fixture?categoria_id=${encodeURIComponent(CAT)}`, null, u)).data;
    const reorg = (t, body, u = admin) => call('POST', `/torneos/${t.id}/llave/reorganizar`, body, u);
    const ronda = (f, r) => f.llave.find(x => x.ronda === r).partidos;
    const dist = (ps) => ps.map(p => par(p).join('v')).join(' | ');
    const llaveDB = (tid) => m.sequelize.query("SELECT id, ronda, orden, pareja1_id, pareja2_id, es_bye, siguiente_partido_id, siguiente_slot, field_id, fecha, hora, estado FROM torneo_partidos WHERE torneo_id = ? AND ronda <> 'zona' ORDER BY id", { replacements: [tid], type: 'SELECT' });
    const sinParejas = (filas) => JSON.stringify(filas.map(({ pareja1_id, pareja2_id, ...r }) => r));
    const zonasDB = (tid) => m.sequelize.query("SELECT id, zona_id, pareja1_id, pareja2_id, estado FROM torneo_partidos WHERE torneo_id = ? AND ronda = 'zona' ORDER BY id", { replacements: [tid], type: 'SELECT' }).then(JSON.stringify);

    // ── CASO 1: llave de 8 (cuartos): B ↔ G entre partidos distintos ──
    const t1 = await crear('LLV Ocho', 16);
    const zonas1 = await zonasDB(t1.id);
    await generar(t1);
    let f1 = await fxc(t1);
    const q = ronda(f1, 'cuartos');
    ok(q.length === 4 && f1.llave_edicion?.ronda === 'cuartos' && f1.llave_edicion.editable, '1: llave de 8 → primera ronda editable = cuartos');
    const antesDB = await llaveDB(t1.id);
    const [A, B] = par(q[0]), [G, H] = par(q[3]);
    const r1 = await reorg(t1, { version: f1.llave_edicion.version, partidos: [{ id: q[0].id, pareja1_id: A, pareja2_id: G }, { id: q[3].id, pareja1_id: B, pareja2_id: H }] });
    f1 = await fxc(t1);
    const q1 = ronda(f1, 'cuartos');
    ok(r1.status === 200 && par(q1[0]).join() === [A, G].join() && par(q1[3]).join() === [B, H].join(), '1: P1 = A vs G, P4 = B vs H');
    ok(dist(q1.slice(1, 3)) === dist(q.slice(1, 3)), '1: los demás partidos conservan sus parejas');
    const despuesDB = await llaveDB(t1.id);
    ok(sinParejas(despuesDB) === sinParejas(antesDB), '1: mismos partidos (ids), enlaces, horarios y canchas: no se crean ni borran partidos');
    ok(JSON.stringify(despuesDB.filter(p => p.ronda !== 'cuartos')) === JSON.stringify(antesDB.filter(p => p.ronda !== 'cuartos')), '1: semifinales y final sin tocar');
    ok(await zonasDB(t1.id) === zonas1, '1: partidos de zona intactos');
    const todas = q1.flatMap(par).filter(Boolean);
    ok(new Set(todas).size === 8 && todas.length === 8, '1: 8 parejas, ninguna duplicada ni perdida');
    const hist = await m.TorneoZonaHistorial.findOne({ where: { torneo_id: t1.id, metodo: 'reorganizacion_llave' } });
    ok(hist && hist.usuario === 'Admin Z4' && hist.reparto.cambios.length === 2, '1: auditado (usuario, antes / después)');

    // ── CASO 4: cuartos ↔ semifinal → bloqueado ──
    const sf = ronda(f1, 'semifinal')[0];
    const r4 = await reorg(t1, { version: f1.llave_edicion.version, partidos: [{ id: sf.id, pareja1_id: A, pareja2_id: null }] });
    ok(r4.status === 400 && r4.data.codigo === 'OTRA_RONDA', '4: no se puede editar la semifinal (ni mezclarla con cuartos)');
    // Integridad: duplicados / agregar parejas / mover el BYE
    const rd = await reorg(t1, { version: f1.llave_edicion.version, partidos: [{ id: q1[0].id, pareja1_id: A, pareja2_id: A }] });
    ok(rd.status === 400 && rd.data.codigo === 'DUPLICADA', 'integridad: pareja duplicada → rechazado');
    const ajena = (await m.TorneoPareja.findOne({ where: { torneo_id: t1.id, id: { [require('sequelize').Op.notIn]: todas } } }))?.id;
    const ra = await reorg(t1, { version: f1.llave_edicion.version, partidos: [{ id: q1[0].id, pareja1_id: A, pareja2_id: ajena }] });
    ok(ra.status === 400 && ra.data.codigo === 'PAREJAS_DISTINTAS', 'integridad: meter una pareja no clasificada → rechazado');

    // ── Concurrencia: versión vieja → conflicto, sin cambios ──
    const viejo = f1.llave_edicion.version;
    const rOk = await reorg(t1, { version: viejo, partidos: [{ id: q1[1].id, pareja1_id: par(q1[2])[0], pareja2_id: par(q1[1])[1] }, { id: q1[2].id, pareja1_id: par(q1[1])[0], pareja2_id: par(q1[2])[1] }] });
    const antesConf = await llaveDB(t1.id);
    const rConf = await reorg(t1, { version: viejo, partidos: [{ id: q1[0].id, pareja1_id: par(q1[0])[1], pareja2_id: par(q1[0])[0] }] });
    ok(rOk.status === 200 && rConf.status === 409 && rConf.data.codigo === 'CONFLICTO' && JSON.stringify(await llaveDB(t1.id)) === JSON.stringify(antesConf), '9-seg: otro administrador guardó antes → 409 conflicto, no se sobrescribe');

    // ── CASO 7 / 8: varios intercambios, guardar, persisten al recargar ──
    f1 = await fxc(t1);
    const qa = ronda(f1, 'cuartos');
    const nueva = [[par(qa[3])[1], par(qa[2])[0]], [par(qa[1])[0], par(qa[0])[0]], [par(qa[0])[1], par(qa[3])[0]], [par(qa[1])[1], par(qa[2])[1]]];
    const r7 = await reorg(t1, { version: f1.llave_edicion.version, partidos: qa.map((p, i) => ({ id: p.id, pareja1_id: nueva[i][0], pareja2_id: nueva[i][1] })) });
    const f8 = await fxc(t1);
    ok(r7.status === 200 && r7.data.reorganizacion.partidos_actualizados === 4, '7: varios intercambios guardados juntos');
    ok(dist(ronda(f8, 'cuartos')) === nueva.map(x => x.join('v')).join(' | '), '8: al volver a cargar (nueva consulta) la distribución se mantiene');
    const pub = (await fetch(`${base}/public/${t1.id}/fixture?categoria_id=${encodeURIComponent(CAT)}`).then(r => r.json()));
    ok(dist(pub.llave.find(x => x.ronda === 'cuartos').partidos) === dist(ronda(f8, 'cuartos')) && pub.llave_edicion === undefined, 'pública: muestra la distribución nueva (sin datos de edición)');
    ok(sinParejas(await llaveDB(t1.id)) === sinParejas(antesDB), '7: estructura intacta después de todo');

    // ── CASO 9: el ganador avanza al lugar correcto ──
    const g = ronda(f8, 'cuartos')[0];
    const res9 = await call('PUT', `/torneos/${t1.id}/partidos/${g.id}/resultado`, { sets: [[4, 1]] });
    const f9 = await fxc(t1);
    const s9 = f9.llave.flatMap(r => r.partidos).find(p => p.id === g.siguiente_partido_id);
    ok(res9.status === 200 && s9[`pareja${g.siguiente_slot}`]?.id === nueva[0][0], '9: el ganador del cuarto reorganizado avanza a su semifinal');

    // ── CASO 5: partido con resultado → bloqueado ──
    const q9 = ronda(f9, 'cuartos');
    ok(f9.llave_edicion.bloqueados[g.id] && !f9.llave_edicion.bloqueados[q9[1].id], '5: el panel marca bloqueado el partido con resultado (los demás siguen editables)');
    const r5 = await reorg(t1, { version: f9.llave_edicion.version, partidos: [{ id: q9[0].id, pareja1_id: par(q9[1])[0], pareja2_id: par(q9[0])[1] }, { id: q9[1].id, pareja1_id: par(q9[0])[0], pareja2_id: par(q9[1])[1] }] });
    ok(r5.status === 409 && r5.data.codigo === 'BLOQUEADO', '5: intercambiar una pareja de un partido con resultado → 409');
    ok(await m.TorneoResultado.count({ where: { partido_id: g.id } }) === 1, '5: el resultado sigue intacto');
    // Partido en curso → bloqueado
    await m.TorneoPartido.update({ iniciado_at: new Date() }, { where: { id: q9[1].id } });
    const f5b = await fxc(t1);
    const r5b = await reorg(t1, { version: f5b.llave_edicion.version, partidos: [{ id: q9[1].id, pareja1_id: par(q9[2])[0], pareja2_id: par(q9[1])[1] }, { id: q9[2].id, pareja1_id: par(q9[1])[0], pareja2_id: par(q9[2])[1] }] });
    ok(r5b.status === 409 && r5b.data.codigo === 'BLOQUEADO', '5: partido en curso → bloqueado');
    const r5c = await reorg(t1, { version: f5b.llave_edicion.version, partidos: [{ id: q9[2].id, pareja1_id: par(q9[3])[0], pareja2_id: par(q9[2])[1] }, { id: q9[3].id, pareja1_id: par(q9[2])[0], pareja2_id: par(q9[3])[1] }] });
    ok(r5c.status === 200, '5: los partidos libres de la misma ronda se siguen pudiendo reorganizar');

    // ── CASO 2: llave de 4 → semifinales ──
    const t2 = await crear('LLV Cuatro', 8);
    await generar(t2);
    const f2 = await fxc(t2);
    const s2 = ronda(f2, 'semifinal');
    const [a2, b2] = par(s2[0]), [c2, d2] = par(s2[1]);
    const r2 = await reorg(t2, { version: f2.llave_edicion.version, partidos: [{ id: s2[0].id, pareja1_id: a2, pareja2_id: c2 }, { id: s2[1].id, pareja1_id: b2, pareja2_id: d2 }] });
    const s2b = ronda(await fxc(t2), 'semifinal');
    ok(f2.llave_edicion.ronda === 'semifinal' && r2.status === 200 && par(s2b[0]).join() === [a2, c2].join() && par(s2b[1]).join() === [b2, d2].join(), '2: llave de 4 → intercambio en semifinales');
    const fin2 = ronda(await fxc(t2), 'final')[0];
    const r2f = await reorg(t2, { version: (await fxc(t2)).llave_edicion.version, partidos: [{ id: fin2.id, pareja1_id: a2, pareja2_id: null }] });
    ok(r2f.status === 400 && r2f.data.codigo === 'OTRA_RONDA', '2: la final no se edita si la llave arranca en semis');

    // ── CASO 3: llave de 2 → final antes de empezar ──
    const t3 = await crear('LLV Dos', 4);
    await generar(t3);
    const f3 = await fxc(t3);
    const fin = ronda(f3, 'final')[0];
    const r3 = await reorg(t3, { version: f3.llave_edicion.version, partidos: [{ id: fin.id, pareja1_id: par(fin)[1], pareja2_id: par(fin)[0] }] });
    ok(f3.llave_edicion.ronda === 'final' && r3.status === 200 && par(ronda(await fxc(t3), 'final')[0]).join() === [...par(fin)].reverse().join(), '3: llave de 2 → se intercambian las posiciones de la final');
    await m.TorneoPartido.update({ iniciado_at: new Date() }, { where: { id: fin.id } });
    const f3b = await fxc(t3);
    const r3b = await reorg(t3, { version: f3b.llave_edicion.version, partidos: [{ id: fin.id, pareja1_id: par(fin)[0], pareja2_id: par(fin)[1] }] });
    ok(f3b.llave_edicion.editable === false && r3b.status === 409, '3: con la final comenzada ya no se puede');

    // ── BYE: 12 parejas → 6 clasificados en cuartos con 2 BYE ──
    const tb = await crear('LLV Bye', 12);
    await generar(tb);
    const fb = await fxc(tb);
    const qb = ronda(fb, 'cuartos');
    const bye = qb.find(p => p.es_bye), real = qb.find(p => !p.es_bye);
    if (bye && real) {
      const quien = bye.pareja1 ? 1 : 2, X = par(bye)[quien - 1], [R1, R2] = par(real);
      const nb = [null, null]; nb[quien - 1] = R1;
      const rb = await reorg(tb, { version: fb.llave_edicion.version, partidos: [{ id: bye.id, pareja1_id: nb[0], pareja2_id: nb[1] }, { id: real.id, pareja1_id: X, pareja2_id: R2 }] });
      const fb2 = await fxc(tb);
      const sig = fb2.llave.flatMap(r => r.partidos).find(p => p.id === bye.siguiente_partido_id);
      ok(rb.status === 200 && sig[`pareja${bye.siguiente_slot}`]?.id === R1, 'BYE: la pareja que pasa directo se actualiza también en la ronda siguiente');
      ok(par(fb2.llave.flatMap(r => r.partidos).find(p => p.id === real.id)).join() === [X, R2].join(), 'BYE: la pareja que tenía el BYE juega el cuarto');
      const mueveBye = [...par(bye)].reverse();
      const rb2 = await reorg(tb, { version: fb2.llave_edicion.version, partidos: [{ id: bye.id, pareja1_id: mueveBye[0] === null ? null : R1, pareja2_id: mueveBye[1] === null ? null : R1 }] });
      ok(rb2.status === 400 && rb2.data.codigo === 'BYE', 'BYE: los lugares libres no se mueven');
    } else ok(false, `BYE: la llave de 6 debería tener BYE (${dist(qb)})`);

    // ── Permisos / aislamiento ──
    const t6 = await crear('LLV Colab', 8, {}, colab);
    await generar(t6, colab);
    const f6 = await fxc(t6, colab);
    const s6 = ronda(f6, 'semifinal');
    const body6 = { version: f6.llave_edicion.version, partidos: [{ id: s6[0].id, pareja1_id: par(s6[1])[0], pareja2_id: par(s6[0])[1] }, { id: s6[1].id, pareja1_id: par(s6[0])[0], pareja2_id: par(s6[1])[1] }] };
    const otroAdmin = await mkU('Ajeno', 'complex_admin'); usuarios.push(otroAdmin);
    const neg = [await reorg(t6, body6, colab2), await reorg(t6, body6, sinPerm), await reorg(t6, body6, otroAdmin)];
    ok(neg.every(r => r.status === 403) && dist(ronda(await fxc(t6, colab), 'semifinal')) === dist(s6), 'permisos: colaborador no creador, sin permiso y admin de otro complejo → 403, sin cambios');
    ok((await reorg(t6, body6, colab)).status === 200, 'permisos: el organizador autorizado (creador) puede editar la llave');
    const cruzado = await reorg(t6, { version: f6.llave_edicion.version, partidos: [{ id: q9[3].id, pareja1_id: 1, pareja2_id: 2 }] }, colab);
    ok(cruzado.status === 404, 'aislamiento: un partido de otro torneo no se puede tocar desde este');
    // Error dentro de la transacción → nada cambia (pareja inexistente en la llave)
    const antesErr = await llaveDB(t2.id);
    const fErr = await fxc(t2);
    const sE = ronda(fErr, 'semifinal');
    await reorg(t2, { version: fErr.llave_edicion.version, partidos: [{ id: sE[0].id, pareja1_id: par(sE[1])[0], pareja2_id: par(sE[0])[1] }] });
    ok(JSON.stringify(await llaveDB(t2.id)) === JSON.stringify(antesErr), 'transacción: un pedido inválido no deja cambios a medias');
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
