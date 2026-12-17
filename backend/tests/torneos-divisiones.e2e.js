/**
 * tests/torneos-divisiones.e2e.js — Torneos con varios géneros: divisiones = categoría × género.
 *   npm run test:torneos:divisiones
 *
 * Casos: 1 solo Masculino · 2 Masculino + Femenino (sin Mixto) · 3 los tres · 4 categorías habilitadas ·
 * 5 edición de géneros · 6 deshabilitar con inscripciones (409, no borra nada) · 7 torneo de un solo género
 * (cliente viejo) · 8 petición directa con división no habilitada. Además: género de los jugadores según la
 * división, listado y filtros por división, zonas / partidos / llave separados por división, multi-tenant.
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
  const admin = await m.User.create({ nombre: 'Dora', apellido: 'Division', email: `dv-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `DV TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const otro = await m.User.create({ nombre: 'Otro', apellido: 'Club', email: `dv2-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club2 = await m.Complex.create({ nombre: `DV2 TEST ${s}`, direccion: 'x', owner_id: otro.id, activo: true });
  const canchas = [];
  const canchaClub2 = await m.Field.create({ complex_id: club2.id, nombre: 'Pádel X', deporte: 'padel', activa: true });   // el otro club también juega pádel
  for (let i = 1; i <= 2; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body, u = admin, clubId = club.id) => {
    const r = await fetch(`${base}/club/${clubId}${path}`, { method, headers: { Authorization: `Bearer ${tk(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  let n = 0;
  const jug = (genero, categoria = 5) => { n++; return { nombre: `Jug${n} ${genero}`, dni: String(54000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `dv${n}-${s}@test.local`, categoria, genero }; };
  const franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }];
  let liga;
  const crear = async (extra) => {
    const r = await call('POST', '/torneos', { nombre: 'Copa JugaHoy', liga_id: liga.id, categorias: [4, 5], tipo: 'unico', fecha_inicio: '2026-12-26', fecha_fin: '2026-12-27', cupo_parejas: 40, parejas_por_zona: 3, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0, ...extra });
    if (r.data?.id) ids.push(r.data.id);
    return r;
  };
  const inscribir = (t, categoria_id, genero, a, b) => call('POST', `/torneos/${t.id}/parejas`, { categoria_id, genero, jugadores: [a, b], horarios_preferidos: franja, pagado: true });
  try {
    liga = (await call('POST', '/ligas', { nombre: 'Liga Divisiones' })).data;

    ok((await crear({ generos: [] })).status === 400, 'sin ningún género → 400');
    ok((await crear({ generos: ['masculino', 'otro'] })).status === 400, 'género inexistente → 400');

    // ── Caso 3: los tres géneros → 6 divisiones (4ta y 5ta × M/F/X) ──
    const r3 = await crear({ generos: ['masculino', 'femenino', 'mixto'] });
    const t = r3.data;
    ok(r3.status === 201 && t.generos.join() === 'masculino,femenino,mixto' && t.categorias.length === 6, `torneo con 3 géneros → ${t.categorias.map(c => c.nombre).join(', ')}`);
    ok(t.categorias.every(c => /^\d:(masculino|femenino|mixto)$/.test(c.clave)), 'cada división con su clave ("5:femenino")');
    await call('PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    const rm = await inscribir(t, 5, 'masculino', jug('masculino'), jug('masculino'));
    const rf = await inscribir(t, 5, 'femenino', jug('femenino'), jug('femenino'));
    const rx = await inscribir(t, 5, 'mixto', jug('masculino'), jug('femenino'));
    ok([rm, rf, rx].every(r => r.status === 201) && rm.data.genero === 'masculino' && rf.data.genero === 'femenino' && rx.data.genero === 'mixto', 'inscripciones en 5ta Masculino, Femenino y Mixto (la pareja guarda su división)');
    // Género de los jugadores según la división (dato de cada jugador)
    ok((await inscribir(t, 5, 'femenino', jug('femenino'), jug('masculino'))).status === 400, '5ta Femenino con un jugador masculino → 400');
    ok((await inscribir(t, 5, 'mixto', jug('femenino'), jug('femenino'))).status === 400, '5ta Mixto con dos mujeres → 400');
    // Caso 4 / 8: categoría o combinación no habilitada por petición directa
    const c6 = await inscribir(t, 6, 'masculino', jug('masculino', 6), jug('masculino', 6));
    ok(c6.status === 400 && /no juega la categoría 6ta/.test(c6.data.message), `categoría no habilitada → 400 ("${c6.data.message}")`);
    ok((await inscribir(t, 5, 'trans', jug('masculino'), jug('masculino'))).status === 400, 'género inválido → 400');
    const sinGen = await inscribir(t, 5, undefined, jug('masculino'), jug('masculino'));
    ok(sinGen.status === 400 && /Indicá el género de 5ta/.test(sinGen.data.message), `categoría con varias divisiones sin género → 400 ("${sinGen.data.message}")`);

    // ── Listado y filtros por división ──
    const todas = (await call('GET', `/torneos/${t.id}/parejas`)).data.parejas;
    const fem = (await call('GET', `/torneos/${t.id}/parejas?categoria_id=5:femenino`)).data.parejas;
    const soloMixto = (await call('GET', `/torneos/${t.id}/parejas?genero=mixto`)).data.parejas;
    ok(todas.length === 3 && fem.length === 1 && fem[0].genero === 'femenino' && soloMixto.length === 1 && soloMixto[0].genero === 'mixto', 'listado con filtro por división (categoría + género) y por género');

    // ── Zonas, partidos y llave separados por división ──
    for (let i = 0; i < 3; i++) await inscribir(t, 5, 'masculino', jug('masculino'), jug('masculino'));
    for (let i = 0; i < 3; i++) await inscribir(t, 5, 'femenino', jug('femenino'), jug('femenino'));
    const zm = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: '5:masculino' });
    const zf = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: '5:femenino' });
    ok(zm.status === 200 && zf.status === 200 && zm.data.genero === 'masculino' && zf.data.genero === 'femenino', 'zonas armadas por división');
    const fxM = (await call('GET', `/torneos/${t.id}/fixture?categoria_id=5:masculino`)).data;
    const fxF = (await call('GET', `/torneos/${t.id}/fixture?categoria_id=5:femenino`)).data;
    const parejasDe = (fx) => new Set(fx.zonas.flatMap(z => z.tabla.map(r => r.pareja_id)));
    const pm = parejasDe(fxM), pf = parejasDe(fxF);
    const generoDe = new Map((await m.TorneoPareja.findAll({ where: { torneo_id: t.id }, raw: true })).map(p => [p.id, p.genero]));
    ok(pm.size === 4 && pf.size === 4 && [...pm].every(id => generoDe.get(id) === 'masculino') && [...pf].every(id => generoDe.get(id) === 'femenino'), 'cada división con sus propias parejas (no se mezclan)');
    const partidosM = fxM.zonas.flatMap(z => z.partidos);
    ok(partidosM.length > 0 && partidosM.every(p => pm.has(p.pareja1?.id) || !p.pareja1?.id), 'partidos de 5ta Masculino solo entre parejas masculinas');
    ok(fxM.division === '5:masculino' && fxM.categorias.find(c => c.clave === '5:masculino').estado === 'zonas' && fxM.categorias.find(c => c.clave === '5:mixto').estado === 'pendiente', 'estado por división (masculino en zonas, mixto pendiente)');
    // Jugar 5ta Masculino entera → su llave, sin tocar 5ta Femenino
    for (const p of partidosM) {
      const fresh = (await call('GET', `/torneos/${t.id}/fixture?categoria_id=5:masculino`)).data.zonas.flatMap(z => z.partidos).find(x => x.id === p.id);
      if (fresh.pareja1?.id && fresh.pareja2?.id && !fresh.resultado) await call('PUT', `/torneos/${t.id}/partidos/${p.id}/resultado`, { sets: [[6, 2], [6, 3]] });
    }
    let fxM2 = (await call('GET', `/torneos/${t.id}/fixture?categoria_id=5:masculino`)).data;
    for (let vuelta = 0; vuelta < 3 && fxM2.zonas.some(z => z.partidos.some(p => !p.resultado && p.pareja1?.id && p.pareja2?.id)); vuelta++) {
      for (const p of fxM2.zonas.flatMap(z => z.partidos)) if (!p.resultado && p.pareja1?.id && p.pareja2?.id) await call('PUT', `/torneos/${t.id}/partidos/${p.id}/resultado`, { sets: [[6, 2], [6, 3]] });
      fxM2 = (await call('GET', `/torneos/${t.id}/fixture?categoria_id=5:masculino`)).data;
    }
    const fxF2 = (await call('GET', `/torneos/${t.id}/fixture?categoria_id=5:femenino`)).data;
    ok(fxM2.llave.length > 0 && fxM2.llave.flatMap(r => r.partidos).every(p => [p.pareja1?.id, p.pareja2?.id].filter(Boolean).every(id => pm.has(id))), 'llave de 5ta Masculino armada solo con parejas masculinas');
    ok(fxF2.llave.length === 0 && fxF2.categorias.find(c => c.clave === '5:femenino').estado === 'zonas', '5ta Femenino sigue en zonas, sin llave (independiente)');
    ok((await m.TorneoPartido.count({ where: { torneo_id: t.id, categoria_id: 5, genero: 'femenino', ronda: { [m.Sequelize?.Op?.ne || require('sequelize').Op.ne]: 'zona' } } })) === 0, 'ningún partido de llave en 5ta Femenino');
    // Inscripciones cerradas por división
    ok((await inscribir(t, 5, 'masculino', jug('masculino'), jug('masculino'))).status === 409, '5ta Masculino con zonas → inscripciones cerradas');
    ok((await inscribir(t, 4, 'masculino', jug('masculino', 4), jug('masculino', 4))).status === 201, '4ta Masculino sigue abierta (otra división)');

    // ── Caso 5 / 6: editar géneros ──
    const conPar = await call('PUT', `/torneos/${t.id}`, { generos: ['masculino', 'femenino'] });
    ok(conPar.status === 409 && /5ta Mixto tiene 1 pareja/.test(conPar.data.message) && (await m.TorneoPareja.count({ where: { torneo_id: t.id, genero: 'mixto' } })) === 1,
      `deshabilitar Mixto con inscripciones → 409 y no se borra nada ("${conPar.data.message?.slice(0, 70)}…")`);
    await m.TorneoPareja.update({ estado_pago: 'cancelado' }, { where: { torneo_id: t.id, genero: 'mixto' } });
    ok((await call('PUT', `/torneos/${t.id}`, { generos: ['masculino', 'femenino'] })).status === 409, 'aunque esté cancelada, la inscripción queda registrada: sigue pidiendo resolverla');

    // ── Caso 1 y 2 ──
    const t1 = (await crear({ nombre: 'Solo masc', generos: ['masculino'] })).data;
    ok(t1.categorias.length === 2 && t1.categorias.every(c => c.genero === 'masculino'), 'caso 1: solo Masculino → 4ta y 5ta Masculino');
    ok((await inscribir(t1, 5, 'femenino', jug('femenino'), jug('femenino'))).status === 400, 'caso 1: inscripción femenina → 400');
    ok((await inscribir(t1, 5, undefined, jug('masculino'), jug('masculino'))).status === 201, 'caso 1: con una sola división por categoría no hace falta indicar el género');
    const t2 = (await crear({ nombre: 'M y F', generos: ['masculino', 'femenino'] })).data;
    ok((await inscribir(t2, 4, 'mixto', jug('masculino', 4), jug('femenino', 4))).status === 400 && (await inscribir(t2, 4, 'femenino', jug('femenino', 4), jug('femenino', 4))).status === 201, 'caso 2: Masculino y Femenino sí, Mixto no');
    // Caso 5: agregar un género a un torneo existente (sin inscripciones que afectar)
    const ed = await call('PUT', `/torneos/${t2.id}`, { generos: ['masculino', 'femenino', 'mixto'] });
    ok(ed.status === 200 && ed.data.categorias.length === 6 && ed.data.generos.includes('mixto'), 'caso 5: edición agrega Mixto → 6 divisiones');
    const quita = await call('PUT', `/torneos/${t2.id}`, { generos: ['femenino', 'mixto'] });
    ok(quita.status === 200 && quita.data.categorias.every(c => c.genero !== 'masculino') && quita.data.genero !== 'masculino', 'caso 5: quitar Masculino (sin parejas) → se quitan sus divisiones y cambia el género principal');

    // ── Caso 7: cliente viejo con un solo `genero` ──
    const tv = (await crear({ nombre: 'Viejo', genero: 'femenino', generos: undefined })).data;
    ok(tv.generos.join() === 'femenino' && tv.genero === 'femenino' && tv.categorias.every(c => c.genero === 'femenino'), 'caso 7: torneo con un solo género (formato anterior) funciona igual');
    ok((await inscribir(tv, 5, undefined, jug('femenino'), jug('femenino'))).status === 201, 'caso 7: inscripción sin indicar género (como antes)');

    // ── Multi-tenant ──
    const ajeno = await call('GET', `/torneos/${t.id}/parejas`, null, otro, club2.id);
    ok(ajeno.status === 404, `otro complejo no ve las inscripciones del torneo → ${ajeno.status} (${ajeno.data?.message})`);
    ok((await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: 5, genero: 'masculino', jugadores: [jug('masculino'), jug('masculino')], horarios_preferidos: franja }, otro, club2.id)).status === 404, 'otro complejo no puede inscribir en el torneo → 404');
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PadelJugador.destroy({ where: { id_tenant: club.id } });
    await m.TorneoLiga.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } });
    await m.Field.destroy({ where: { id: [...canchas.map(c => c.id), canchaClub2.id] } });
    await m.sequelize.query('DELETE FROM complexes WHERE id IN (?, ?)', { replacements: [club.id, club2.id] }).catch(() => {});
    await admin.destroy().catch(() => {}); await otro.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
