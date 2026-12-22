/**
 * tests/torneos-traslado-pareja.e2e.js — Trasladar UNA pareja a otra zona (sin reemplazo):
 * Zona A (4) → Zona B (3) queda 3 / 4, con los partidos de las dos zonas regenerados y programados.
 *   npm run test:torneos:traslado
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
  const zi = require('../src/services/torneos/zonasIntercambio');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/torneos`;
  const s = Date.now();
  const sfx = String(s % 100000).padStart(5, '0');
  const admin = await m.User.create({ nombre: 'Tita', apellido: 'Traslado', email: `tp-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `TP TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const canchas = [];
  for (let i = 1; i <= 3; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body, auth = true) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { ...(auth && { Authorization: `Bearer ${tk(admin)}` }), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  let n = 0;
  const jug = (cat, gen) => { n++; return { nombre: `Jug${n}`, dni: String(58000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `tp${n}-${s}@test.local`, categoria: cat, genero: gen }; };
  const franja = [{ fecha: null, desde: '09:00', hasta: '22:00' }];
  const crear = async (nombre, extra, divisiones) => {
    const liga = (await call('POST', '/ligas', { nombre: `Liga ${nombre}` })).data;
    const cats = [...new Set(divisiones.map(d => d[0]))];
    const t = (await call('POST', '/torneos', { nombre, liga_id: liga.id, categorias: cats, generos: ['femenino'], tipo: 'unico', fecha_inicio: '2027-10-09', fecha_fin: '2027-10-10', cupo_parejas: 60, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0, ...extra })).data;
    ids.push(t.id);
    await call('PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    await call('PUT', `/torneos/${t.id}/estado`, { estado: 'inscripcion' });
    for (const [cat, cant] of divisiones) {
      for (let i = 0; i < cant; i++) await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: cat, genero: 'femenino', jugadores: [jug(cat, 'femenino'), jug(cat, 'femenino')], horarios_preferidos: franja, pagado: true });
      await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: `${cat}:femenino` });
    }
    return t;
  };
  const estado = async (tid, cat = 8) => {
    const zonas = await m.TorneoZona.findAll({ where: { torneo_id: tid, categoria_id: cat }, order: [['nombre', 'ASC']] });
    const out = [];
    for (const z of zonas) {
      const parejas = await m.TorneoPareja.findAll({ where: { zona_id: z.id }, order: [['numero_zona', 'ASC']], raw: true });
      const partidos = await m.TorneoPartido.findAll({ where: { zona_id: z.id }, raw: true });
      const tabla = await m.TorneoTablaPosicion.findAll({ where: { zona_id: z.id }, raw: true });
      out.push({ z, parejas, partidos, tabla });
    }
    return out;
  };
  const snapshot = async (tid) => JSON.stringify(await Promise.all([
    m.TorneoPareja.findAll({ where: { torneo_id: tid }, attributes: ['id', 'zona_id', 'numero_zona'], order: [['id', 'ASC']], raw: true }),
    m.TorneoPartido.findAll({ where: { torneo_id: tid }, attributes: ['id', 'zona_id', 'pareja1_id', 'pareja2_id', 'fecha', 'hora', 'field_id'], order: [['id', 'ASC']], raw: true }),
    m.TorneoZona.findAll({ where: { torneo_id: tid }, attributes: ['id', 'pareja_sorteada_id'], order: [['id', 'ASC']], raw: true }),
    m.TorneoZonaHistorial.count({ where: { torneo_id: tid } }),
  ]));
  // Invariantes del fixture de una zona
  const coherente = (e) => e.every(({ z, parejas, partidos, tabla }) => {
    const set = new Set(parejas.map(p => p.id));
    const definidos = partidos.filter(p => p.pareja1_id && p.pareja2_id);
    const claves = definidos.map(p => [p.pareja1_id, p.pareja2_id].sort((x, y) => x - y).join('-'));
    return definidos.every(p => set.has(p.pareja1_id) && set.has(p.pareja2_id) && p.pareja1_id !== p.pareja2_id)
      && new Set(claves).size === claves.length
      && partidos.every(p => p.zona_id === z.id)
      && tabla.length === parejas.length && tabla.every(r => set.has(r.pareja_id))
      && parejas.map(p => p.numero_zona).join() === parejas.map((_, i) => i + 1).join();
  });

  try {
    // ── Relámpago todos contra todos: 7 parejas → Zona A (4) y Zona B (3) ──
    const t = await crear('Traslado RR', { formato: 'relampago_rr', parejas_por_zona: 4 }, [[8, 7], [7, 4]]);
    let e = await estado(t.id);
    const grande = e.find(x => x.parejas.length === 4), chica = e.find(x => x.parejas.length === 3);
    ok(e.length === 2 && grande && chica && grande.partidos.length === 6 && chica.partidos.length === 3, `situación inicial: ${grande?.z.nombre} 4 parejas / 6 partidos · ${chica?.z.nombre} 3 parejas / 3 partidos`);
    const X = grande.parejas[3];
    const otraDiv = await m.TorneoZona.findOne({ where: { torneo_id: t.id, categoria_id: 7 } });
    const otraDivAntes = JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: t.id, categoria_id: 7 }, order: [['id', 'ASC']], raw: true }));

    // Vista previa: muestra las consecuencias y NO guarda nada
    const antes = await snapshot(t.id);
    const pv = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: X.id, zona_origen_id: grande.z.id, zona_destino_id: chica.z.id });
    const v = pv.data?.traslado;
    ok(pv.status === 200 && pv.data.vista_previa && v.origen.parejas_despues === 3 && v.destino.parejas_despues === 4, 'vista previa: Zona A quedará con 3 y Zona B con 4');
    ok(v.origen.partidos_despues === 3 && v.destino.partidos_despues === 6 && v.partidos_reemplazados === 9 && v.horarios_liberados === 9, `vista previa: partidos 6+3 → 3+6, informa los ${v.horarios_liberados} horarios que se reprograman`);
    ok(await snapshot(t.id) === antes, 'vista previa: la base quedó exactamente igual');

    // P1: traslado 4 → 3
    const r = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: X.id, zona_origen_id: grande.z.id, zona_destino_id: chica.z.id, aplicar: true });
    ok(r.status === 200 && !r.data.vista_previa, `P1: traslado confirmado (${r.data?.traslado?.pareja?.nombre}: ${r.data?.traslado?.origen?.nombre} → ${r.data?.traslado?.destino?.nombre})`);
    // P10: se relee todo de la base (equivale a recargar la página)
    e = await estado(t.id);
    const A = e.find(x => x.z.id === grande.z.id), B = e.find(x => x.z.id === chica.z.id);
    ok(A.parejas.length === 3 && B.parejas.length === 4, 'P1/P10: Zona A 3 parejas, Zona B 4 parejas (persistido)');
    ok(B.parejas.some(p => p.id === X.id) && !A.parejas.some(p => p.id === X.id) && (await m.TorneoPareja.count({ where: { id: X.id } })) === 1, 'P2: la pareja aparece solo en la zona destino (una sola fila, una sola zona)');
    ok(A.partidos.length === 3 && B.partidos.length === 6, 'P3/P6: todos contra todos → Zona de 3 = 3 partidos, Zona de 4 = 6 partidos');
    ok(coherente(e), 'P3/P4: sin duplicados, sin parejas contra sí mismas, partidos en su zona, tabla = composición, numeración 1..n');
    ok(B.partidos.filter(p => p.pareja1_id === X.id || p.pareja2_id === X.id).length === 3 && A.partidos.every(p => p.pareja1_id !== X.id && p.pareja2_id !== X.id), 'P4: la pareja juega 3 partidos en su nueva zona y ninguno en la anterior');
    ok([...A.partidos, ...B.partidos].every(p => p.fecha && p.hora && p.field_id && p.estado === 'programado'), 'P4: los partidos nuevos quedaron programados (fecha, hora y cancha)');
    const todos = await m.TorneoPartido.findAll({ where: { torneo_id: t.id, fecha: { [require('sequelize').Op.ne]: null } }, raw: true });
    const choques = todos.filter((p, i) => todos.some((q, j) => j < i && q.field_id === p.field_id && q.fecha === p.fecha && q.hora === p.hora));
    ok(choques.length === 0, 'P4: ningún partido comparte cancha y horario con otro (incluye la otra división)');
    ok(JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: t.id, categoria_id: 7 }, order: [['id', 'ASC']], raw: true })) === otraDivAntes && otraDiv, 'las otras divisiones no se tocaron');
    const h = await m.TorneoZonaHistorial.findOne({ where: { torneo_id: t.id, metodo: 'traslado_pareja' } });
    ok(h && h.reparto.partidos_reemplazados.length === 9, 'auditoría: el historial guarda los 9 partidos reemplazados con sus horarios');
    const orphans = await m.TimeSlot.count({ where: { torneo_partido_id: (await m.TorneoPartido.findAll({ where: { torneo_id: t.id }, attributes: ['id'], raw: true })).map(p => p.id).concat([-1]) } });
    ok(orphans === 0 && (await m.sequelize.query('SELECT COUNT(*) c FROM time_slots ts LEFT JOIN torneo_partidos p ON p.id = ts.torneo_partido_id WHERE ts.torneo_partido_id IS NOT NULL AND p.id IS NULL', { type: 'SELECT' }))[0].c == 0, 'agenda: el torneo no ocupa turnos de reservas y no quedan registros huérfanos');

    // Zona de 3 → zona de 4: la modalidad admite zonas de 3, 4 y 5 → 4 / 3 ok... pero la de 3 no puede bajar a 2
    const chicaAhora = A;   // 3 parejas
    const r2 = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: chicaAhora.parejas[0].id, zona_destino_id: B.z.id, aplicar: true });
    ok(r2.status === 409 && r2.data.codigo === 'ZONA_CHICA', `zona de 3 no puede quedar con 2 parejas → rechazado ("${r2.data?.message}")`);
    // De la zona de 4 a la de 3 otra vez (vuelve a 3 / 4) para seguir
    const r3 = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: X.id, zona_destino_id: A.z.id, aplicar: true });
    ok(r3.status === 200 && r3.data.traslado.origen.parejas_despues === 3 && r3.data.traslado.destino.parejas_despues === 4, 'zona de 3 recibe de la de 4 en sentido contrario (vuelve a 4 / 3)');

    // P7: otra división, otro torneo, zona inexistente, misma zona
    const p7a = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: X.id, zona_destino_id: otraDiv.id, aplicar: true });
    ok(p7a.status === 400 && p7a.data.codigo === 'OTRA_DIVISION', 'P7: zona de otra categoría → rechazado');
    const t2 = await crear('Traslado otro', { formato: 'relampago_rr', parejas_por_zona: 4 }, [[8, 7]]);
    const zonaOtroTorneo = await m.TorneoZona.findOne({ where: { torneo_id: t2.id } });
    const p7b = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: X.id, zona_destino_id: zonaOtroTorneo.id, aplicar: true });
    ok(p7b.status === 404 && p7b.data.codigo === 'ZONA_INEXISTENTE', 'P7: zona de otro torneo → rechazado (no existe en este torneo)');
    const parejaOtro = await m.TorneoPareja.findOne({ where: { torneo_id: t2.id } });
    const p7c = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: parejaOtro.id, zona_destino_id: B.z.id, aplicar: true });
    ok(p7c.status === 404, 'P7: pareja de otro torneo → rechazado');
    const p7d = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: X.id, zona_destino_id: A.z.id, aplicar: true });
    ok(p7d.status === 400 && p7d.data.codigo === 'MISMA_ZONA', 'P7: la pareja ya está en esa zona → rechazado (sin duplicar)');
    const p7e = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: X.id, zona_origen_id: B.z.id, zona_destino_id: B.z.id, aplicar: true });
    ok(p7e.status === 409 || p7e.status === 400, 'P7: origen desactualizado (la pareja no está en esa zona) → rechazado');

    // Seguridad: sin sesión → 401
    const anon = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: X.id, zona_destino_id: B.z.id, aplicar: true }, false);
    ok(anon.status === 401, 'seguridad: sin sesión → 401');

    // P8: falla dentro de la transacción → todo revertido
    e = await estado(t.id);
    const g4 = e.find(x => x.parejas.length === 4), g3 = e.find(x => x.parejas.length === 3);
    const antes8 = await snapshot(t.id);
    zi.hooks.antesDeConfirmar = async () => { throw new Error('falla simulada de la base'); };
    const p8 = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: g4.parejas[0].id, zona_destino_id: g3.z.id, aplicar: true });
    zi.hooks.antesDeConfirmar = null;
    ok(p8.status === 500, 'P8: la falla simulada devuelve error');
    ok(await snapshot(t.id) === antes8, 'P8: la transacción revirtió todo (parejas, partidos, zonas, historial)');

    // P6: el intercambio original sigue funcionando (y conserva cantidades)
    const ix = await call('POST', `/torneos/${t.id}/zonas/intercambiar-parejas`, { pareja_a: g4.parejas[0].id, pareja_b: g3.parejas[0].id });
    e = await estado(t.id);
    ok(ix.status === 200 && e.find(x => x.z.id === g4.z.id).parejas.length === 4 && e.find(x => x.z.id === g3.z.id).parejas.length === 3 && e.find(x => x.z.id === g3.z.id).parejas.some(p => p.id === g4.parejas[0].id), 'P6: intercambiar dos parejas sigue funcionando (4 / 3 se mantienen)');

    // P5: con un resultado cargado → bloqueado y nada cambia
    const pj = (await m.TorneoPartido.findOne({ where: { zona_id: g3.z.id } }));
    const rr = await call('PUT', `/torneos/${t.id}/partidos/${pj.id}/resultado`, { sets: [[4, 2]] });
    const antes5 = await snapshot(t.id);
    const p5 = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: g4.parejas[1].id, zona_destino_id: g3.z.id, aplicar: true });
    ok(rr.status === 200 && p5.status === 409 && p5.data.codigo === 'CON_RESULTADOS', `P5: con resultados cargados → bloqueado ("${p5.data?.message?.slice(0, 60)}…")`);
    const p5b = await call('POST', `/torneos/${t.id}/zonas/trasladar-pareja`, { pareja_id: g4.parejas[1].id, zona_destino_id: g3.z.id });
    ok(p5b.status === 409 && await snapshot(t.id) === antes5 && (await m.TorneoResultado.count({ where: { partido_id: pj.id } })) === 1, 'P5: la vista previa también avisa; el resultado y las zonas quedaron intactos');

    // ── Torneo tradicional (parejas por zona 3): 7 parejas → 4 + 3; la zona de 4 usa 1v3 / 2v4 / G1vP2 / G2vP1 ──
    const tt = await crear('Traslado tradicional', { parejas_por_zona: 3 }, [[8, 7]]);
    e = await estado(tt.id);
    const tg = e.find(x => x.parejas.length === 4), tch = e.find(x => x.parejas.length === 3);
    ok(tg && tch && tg.partidos.length === 4 && tch.partidos.length === 3, 'tradicional: zona de 4 = 4 partidos (APA), zona de 3 = 3 partidos');
    const rt = await call('POST', `/torneos/${tt.id}/zonas/trasladar-pareja`, { pareja_id: tg.parejas[3].id, zona_destino_id: tch.z.id, aplicar: true });
    e = await estado(tt.id);
    const nA = e.find(x => x.z.id === tg.z.id), nB = e.find(x => x.z.id === tch.z.id);
    ok(rt.status === 200 && nA.parejas.length === 3 && nB.parejas.length === 4, 'tradicional: 4 → 3 queda 3 / 4');
    ok(nA.partidos.length === 3 && nB.partidos.length === 4 && nB.partidos.filter(p => p.siguiente_partido_id || p.perdedor_partido_id).length === 2 && nB.partidos.filter(p => !p.pareja1_id && !p.pareja2_id).length === 2,
      'tradicional: la nueva zona de 4 tiene el formato APA (2 partidos definidos que alimentan a G1vP2 / G2vP1); la de 3, todos contra todos');
  } catch (err) {
    console.error(err); ok(false, `excepción: ${err.message}`);
  } finally {
    zi.hooks.antesDeConfirmar = null;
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
