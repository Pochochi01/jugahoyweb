/**
 * tests/zona-unica.e2e.js — "Zona Única - Todos contra Todos" por la API real (club TEMPORAL).
 *   npm run test:zona-unica:e2e
 *
 * Caso 1: 4 parejas, carga "en sets": fixture todos contra todos, tabla (1 punto por set), final 1° vs 2°
 * con su propia regla y campeón. Caso 2: empate circular → la final espera el sorteo manual del
 * administrador. Caso 3/4: carga en sets vs detallada (2 sets con empate). Caso 5: súper tie-break.
 * Caso 6: final automática. Caso 8: otra modalidad en el mismo club sin cambios.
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
  const admin = await m.User.create({ nombre: 'Zoe', apellido: 'Única', email: `zu-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `ZU TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const canchas = [];
  for (let i = 1; i <= 2; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tk = jwt.sign({ id: admin.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  let n = 0;
  const jug = () => { n++; return { nombre: `Jugador${n} Unica`, dni: String(53000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `zu${n}-${s}@test.local`, categoria: 5, genero: 'masculino' }; };
  const franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }];
  let liga;
  const crear = async (cant, formato_partidos, extra = {}) => {
    const r = await call('POST', '/torneos', { nombre: `ZU ${cant}`, liga_id: liga.id, categorias: [5], genero: 'masculino', tipo: 'unico', formato: 'zona_unica', formato_partidos, fecha_inicio: '2026-12-20', fecha_fin: '2026-12-21', cupo_parejas: 16, parejas_por_zona: 3, clasifican_por_zona: 1, duracion_partido: 30, descanso_minimo: 0, ...extra });
    if (r.status !== 201) throw new Error(`crear: ${r.status} ${r.data?.message}`);
    ids.push(r.data.id);
    await call('PUT', `/torneos/${r.data.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    const parejas = [];
    for (let i = 0; i < cant; i++) parejas.push((await call('POST', `/torneos/${r.data.id}/parejas`, { jugadores: [jug(), jug()], horarios_preferidos: franja, pagado: true })).data);
    return { t: r.data, parejas };
  };
  const fixture = async (t) => (await call('GET', `/torneos/${t.id}/fixture`)).data;
  const put = (t, p, body) => call('PUT', `/torneos/${t.id}/partidos/${p.id}/resultado`, body);
  try {
    liga = (await call('POST', '/ligas', { nombre: 'Liga ZU' })).data;

    // ── Caso 1 + 3 + 6: 4 parejas, carga en sets, mejor de 3; final 2 sets + súper TB ──
    const { t: t1 } = await crear(4, { zonas: { tipo: 'mejor_de_3', games: 6, tiebreak: 7, sets_ui: 3 }, final: { tipo: 'dos_sets_super_tb', games: 6, tiebreak: 7, super_tiebreak: 10, sets_ui: 2 }, carga: 'sets' });
    ok(t1.formato === 'zona_unica' && t1.clasifican_por_zona === 2 && t1.formato_partidos.carga === 'sets' && t1.formato_partidos.zona_unica === true, 'torneo creado: clasifican 2 (1° y 2°), carga "en sets"');
    const prev = (await call('POST', `/torneos/${t1.id}/zonas/preview`, {})).data;
    ok(prev.cantidad_zonas === 1 && prev.zonas[0].parejas.length === 4 && prev.modalidad === 'Zona Única - Todos contra Todos', 'vista previa: una sola zona con las 4 parejas');
    ok((await call('POST', `/torneos/${t1.id}/zonas/generar`, { notificar: false })).status === 200, 'zona generada');
    let fx = await fixture(t1);
    const z = fx.zonas[0];
    const cruces = new Set(z.partidos.map(p => [p.pareja1.id, p.pareja2.id].sort().join('-')));
    ok(fx.zonas.length === 1 && z.partidos.length === 6 && cruces.size === 6 && z.partidos.every(p => !p.compensatorio), 'fixture: todas contra todas (6 partidos, sin repetir, todos puntúan)');
    ok(z.tabla_sets === true && z.clasifican === 2, 'la zona informa tabla por sets y 2 clasificados');
    ok((await put(t1, z.partidos[0], { sets: [[6, 4], [6, 3]] })).status === 400, 'caso 3: con carga "en sets" no se acepta el detalle → 400');
    ok((await put(t1, z.partidos[0], { marcador_sets: [3, 0] })).status === 400, 'marcador imposible (3-0 a mejor de 3) → 400');
    // Ranking buscado: A gana todo 2-0, B gana a C y D 2-1, C gana a D 2-1
    const [A, B, C, D] = [...z.tabla].sort((x, y) => x.numero_zona - y.numero_zona).map(r => r.pareja_id);
    const fuerza = { [A]: 4, [B]: 3, [C]: 2, [D]: 1 };
    for (const p of z.partidos) {
      const gana1 = fuerza[p.pareja1.id] > fuerza[p.pareja2.id];
      const ganador = gana1 ? p.pareja1.id : p.pareja2.id;
      const m2 = ganador === A ? [2, 0] : [2, 1];
      const r = await put(t1, p, { marcador_sets: gana1 ? m2 : [...m2].reverse() });
      if (r.status !== 200) throw new Error(`resultado ${r.status} ${r.data?.message}`);
    }
    fx = await fixture(t1);
    const tabla = fx.zonas[0].tabla;
    const fila = (id) => tabla.find(r => r.pareja_id === id);
    console.log('   Tabla:', tabla.map(r => `${r.posicion}° #${r.numero_zona} PJ${r.pj} PG${r.pg} PP${r.pp} SF${r.sf} SC${r.sc} DS${r.dif_sets} Pts${r.puntos}`).join(' | '));
    ok(tabla.map(r => r.pareja_id).join() === [A, B, C, D].join() && fila(A).puntos === 6 && fila(B).puntos === 4 && fila(C).puntos === 3 && fila(D).puntos === 2,
      'tabla: puntos = sets ganados (6, 4, 3, 2) y orden A, B, C, D');
    ok(fila(A).sf === 6 && fila(A).sc === 0 && fila(A).dif_sets === 6 && fila(B).sf === 4 && fila(B).sc === 4, 'sets a favor / en contra / diferencia');
    const final = fx.llave.find(r => r.ronda === 'final')?.partidos?.[0];
    ok(fx.llave.length === 1 && final && [final.pareja1?.id, final.pareja2?.id].sort().join() === [A, B].sort().join(), 'caso 6: final automática 1° vs 2° al cargar el último partido');
    ok((await put(t1, final, { marcador_sets: [1, 1] })).status === 400, 'la final no admite empate (1-1)');
    const rf = await put(t1, final, { marcador_sets: final.pareja1.id === A ? [2, 1] : [1, 2] });
    fx = await fixture(t1);
    ok(rf.status === 200 && fx.campeon === A, 'final cargada (2-1 en sets): campeón el 1°');
    ok((await m.TorneoCategoria.findOne({ where: { torneo_id: t1.id } })).estado === 'finalizado', 'torneo (categoría) finalizado');

    // ── Caso 2 + 4: 3 parejas, carga detallada a 2 sets (con empate); empate circular → sorteo ──
    const { t: t2 } = await crear(3, { zonas: { tipo: 'dos_sets', games: 4, tiebreak: 7, sets_ui: 2 }, final: { tipo: 'un_set', games: 6, tiebreak: 7, sets_ui: 1 }, carga: 'detalle' });
    await call('POST', `/torneos/${t2.id}/zonas/generar`, { notificar: false });
    let f2 = await fixture(t2);
    const ps = f2.zonas[0].partidos;
    ok(ps.length === 3, '3 parejas → 3 partidos');
    ok((await put(t2, ps[0], { marcador_sets: [1, 1] })).status === 400, 'caso 4: con carga detallada no se acepta solo el marcador → 400');
    ok((await put(t2, ps[0], { sets: [[4, 2]] })).status === 400, '2 sets fijos: un solo set → 400');
    // Circular: X le gana a Y, Y a Z, Z a X (todas 2-0) → todas 2 puntos, dif. 0, 2 sets
    const [X, Y, Z] = [...new Set(ps.flatMap(p => [p.pareja1.id, p.pareja2.id]))];
    const leGanaA = { [X]: Y, [Y]: Z, [Z]: X };
    const rs = [];
    for (const p of ps) {
      const gana1 = leGanaA[p.pareja1.id] === p.pareja2.id;
      rs.push(await put(t2, p, { sets: gana1 ? [[4, 1], [4, 2]] : [[1, 4], [2, 4]] }));
    }
    const [r1, r2, r3] = rs;
    f2 = await fixture(t2);
    const t2tabla = f2.zonas[0].tabla;
    console.log('   Tabla:', t2tabla.map(r => `${r.posicion}° #${r.numero_zona} Pts${r.puntos} DS${r.dif_sets} SF${r.sf} empate=${r.empate_grupo}`).join(' | '));
    const circular = t2tabla.every(r => r.puntos === 2 && r.dif_sets === 0);
    ok([r1, r2, r3].every(r => r.status === 200) && (circular ? t2tabla.every(r => r.empate_grupo === 1) : true), `caso 2: ${circular ? 'empate circular en todos los criterios → marcado para sorteo' : 'sin empate total'}`);
    if (circular) {
      ok(!f2.llave.length, 'con el empate en el 2° puesto la final NO se arma sola');
      const g = await call('POST', `/torneos/${t2.id}/llave/generar`, { notificar: false });
      ok(g.status === 409 && g.data.codigo === 'EMPATE_SORTEO', `generar la final a mano → 409 (${g.data?.message})`);
      const orden = [t2tabla[2].pareja_id, t2tabla[0].pareja_id, t2tabla[1].pareja_id];
      const d = await call('PUT', `/torneos/${t2.id}/zonas/${f2.zonas[0].zona_id}/desempate`, { orden });
      f2 = await fixture(t2);
      const fin2 = f2.llave.find(r => r.ronda === 'final')?.partidos?.[0];
      ok(d.status === 200 && f2.zonas[0].tabla.map(r => r.pareja_id).join() === orden.join() && f2.zonas[0].tabla.every(r => !r.empate_grupo), 'sorteo manual: la tabla queda en el orden decidido');
      ok(fin2 && [fin2.pareja1.id, fin2.pareja2.id].sort().join() === orden.slice(0, 2).sort().join(), 'y la final se arma con los 2 primeros del sorteo');
    }
    // Empate de partido (1-1) en la fase regular
    const { t: t3 } = await crear(3, { zonas: { tipo: 'dos_sets', games: 4, tiebreak: 7 }, final: { tipo: 'un_set', games: 6, tiebreak: 7 } });
    await call('POST', `/torneos/${t3.id}/zonas/generar`, { notificar: false });
    const p3a = (await fixture(t3)).zonas[0].partidos[0];
    const emp = await put(t3, p3a, { sets: [[4, 2], [1, 4]] });
    const f3 = await fixture(t3);
    const fa = f3.zonas[0].tabla.find(r => r.pareja_id === p3a.pareja1.id);
    ok(emp.status === 200 && f3.zonas[0].partidos[0].resultado.ganador_id == null && fa.pj === 1 && fa.pe === 1 && fa.puntos === 1, 'empate 1-1: PJ 1, empate, 1 punto para cada una');

    // ── Caso 5: súper tie-break como partido ──
    const { t: t4 } = await crear(3, { zonas: { tipo: 'super_tb', super_tiebreak: 10, sets_ui: 1 }, final: { tipo: 'dos_sets_super_tb', games: 6, tiebreak: 7, super_tiebreak: 10 } });
    await call('POST', `/torneos/${t4.id}/zonas/generar`, { notificar: false });
    const p4 = (await fixture(t4)).zonas[0].partidos[0];
    ok((await put(t4, p4, { sets: [[10, 9]] })).status === 400, 'súper TB 10-9 (sin 2 de diferencia) → 400');
    ok((await put(t4, p4, { sets: [[12, 10]] })).status === 200, 'caso 5: súper tie-break 12-10 válido');
    const f4 = (await fixture(t4)).zonas[0].tabla.find(r => r.pareja_id === p4.pareja1.id);
    ok(f4.puntos === 1 && f4.sf === 1 && f4.gf === 0, 'el súper TB vale 1 set (1 punto) y no suma games');

    // ── Caso 8: otra modalidad en el mismo club, sin cambios ──
    const tr = (await call('POST', '/torneos', { nombre: 'Tradicional ZU', liga_id: liga.id, categorias: [5], genero: 'masculino', tipo: 'unico', fecha_inicio: '2026-12-20', fecha_fin: '2026-12-21', cupo_parejas: 8 })).data;
    ids.push(tr.id);
    ok(tr.formato === 'tradicional' && tr.formato_partidos == null && tr.clasifican_por_zona !== undefined, 'torneo tradicional: sin configuración de Zona Única');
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
