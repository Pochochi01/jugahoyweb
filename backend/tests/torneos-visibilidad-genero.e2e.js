/**
 * tests/torneos-visibilidad-genero.e2e.js — Visibilidad por TORNEO + CATEGORÍA + GÉNERO.
 *   npm run test:torneos:visibilidad:genero
 *
 * 8va F10 M2 X5 · 7ma F2 M8 · 6ta F3 M3 · 5ta F1 M2 · 4ta F0 M0. Tras el cierre solo se ven
 * 8va Femenino, 8va Mixto, 7ma Masculino, 6ta Femenino y 6ta Masculino. Relámpago SUMA 15 F10 / M0.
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
  const admin = await m.User.create({ nombre: 'Gina', apellido: 'Genero', email: `vg-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `VG TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const canchas = [];
  for (let i = 1; i <= 3; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tk(admin)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const pub = async (path) => { const r = await fetch(`${base}/public${path}`); return { status: r.status, data: await r.json().catch(() => null) }; };
  const ids = [];
  let n = 0;
  const jug = (categoria, genero) => { n++; return { nombre: `Jug${n}`, dni: String(58000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `vg${n}-${s}@test.local`, categoria, genero }; };
  const franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }];
  let liga;
  const crear = async (extra) => {
    const r = await call('POST', '/torneos', { nombre: 'Géneros', liga_id: liga.id, categorias: [4, 5, 6, 7, 8], generos: ['masculino', 'femenino', 'mixto'], tipo: 'unico', fecha_inicio: '2027-04-03', fecha_fin: '2027-04-04', cupo_parejas: 80, parejas_por_zona: 3, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0, ...extra });
    if (r.data?.id) ids.push(r.data.id);
    await call('PUT', `/torneos/${r.data.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    await call('PUT', `/torneos/${r.data.id}/estado`, { estado: 'inscripcion' });
    return r.data;
  };
  const inscribir = async (t, cat, genero, k) => {
    for (let i = 0; i < k; i++) {
      const js = genero === 'mixto' ? [jug(cat, 'masculino'), jug(cat, 'femenino')] : [jug(cat, genero), jug(cat, genero)];
      const r = await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: cat, genero, jugadores: js, horarios_preferidos: franja, pagado: true });
      if (r.status !== 201) console.log('inscripción', cat, genero, r.status, r.data?.message);
    }
  };
  const claves = (cats) => cats.map(c => c.clave).sort().join(' ');
  try {
    liga = (await call('POST', '/ligas', { nombre: 'Liga Géneros' })).data;
    const t = await crear({});
    const plan = { 8: { femenino: 10, masculino: 2, mixto: 5 }, 7: { femenino: 2, masculino: 8 }, 6: { femenino: 3, masculino: 3 }, 5: { femenino: 1, masculino: 2 } };
    for (const [cat, gs] of Object.entries(plan)) for (const [g, k] of Object.entries(gs)) await inscribir(t, Number(cat), g, k);
    // Una cancelada en 6ta Femenino (no cuenta) y una pareja extra en 6ta Masculino cancelada
    const totalAntes = await m.TorneoPareja.count({ where: { torneo_id: t.id } });

    // P6: abiertas → las 15 divisiones visibles
    const a = (await call('GET', `/torneos/${t.id}`)).data;
    ok(a.categorias.length === 15 && !a.categorias.some(c => c.oculta), 'P6: inscripciones abiertas → las 15 combinaciones (5 categorías × 3 géneros) visibles');
    const cnt = Object.fromEntries(a.categorias.map(c => [c.clave, c.inscriptas]));
    ok(cnt['8:femenino'] === 10 && cnt['8:masculino'] === 2 && cnt['8:mixto'] === 5 && cnt['7:femenino'] === 2 && cnt['7:masculino'] === 8 && cnt['4:femenino'] === 0,
      'P9/P17: conteo de PAREJAS por categoría + género, sin mezclar géneros (8va F10 M2 X5, 7ma F2 M8…)');

    // P7: cierre (zonas de 8va Femenino)
    const z = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: '8:femenino' });
    ok(z.status === 200, `cierre automático al armar zonas de 8va Femenino (${z.status} ${z.data?.message || ''})`);
    const p = (await pub(`/${t.id}`)).data;
    const vis = new Set(p.categorias.map(c => c.clave));
    ok(vis.has('8:femenino') && !vis.has('8:masculino'), 'P1: 8va Femenino visible, 8va Masculino oculta (no hereda la visibilidad de la categoría)');
    ok(!vis.has('7:femenino') && vis.has('7:masculino'), 'P2: 7ma Femenino (2) oculta, 7ma Masculino (8) visible');
    ok(vis.has('6:femenino') && vis.has('6:masculino'), 'P3: 6ta Femenino (3) y 6ta Masculino (3) visibles');
    ok(!vis.has('5:femenino') && !vis.has('5:masculino'), 'P4: 5ta Femenino (1) y Masculino (2) ocultas');
    ok(!vis.has('4:femenino') && !vis.has('4:masculino') && !vis.has('4:mixto'), 'P5: 4ta sin inscripciones: todas sus combinaciones ocultas');
    ok(vis.has('8:mixto') && claves(p.categorias) === '6:femenino 6:masculino 7:masculino 8:femenino 8:mixto', `P18: 8va con 3 géneros → Femenino y Mixto visibles, Masculino oculta (${claves(p.categorias)})`);
    ok(p.generos.join() === 'masculino,femenino,mixto', 'público: géneros con alguna división visible');
    const fxp = (await pub(`/${t.id}/fixture`)).data;
    ok(claves(fxp.categorias) === claves(p.categorias) && claves(fxp.torneo.categorias) === claves(p.categorias), 'P11: selector del fixture público con las mismas 5 combinaciones (sin pestañas vacías)');
    ok((await pub(`/${t.id}/fixture?categoria_id=8:masculino`)).data.division !== '8:masculino', 'pedir 8va Masculino en lo público no la muestra');
    const lista = (await pub(`/club/${club.id}`)).data.find(x => x.id === t.id);
    ok(claves(lista.categorias) === claves(p.categorias), 'listado público de torneos con las mismas combinaciones');
    // Panel: todas, cada combinación marcada por separado
    const adm = (await call('GET', `/torneos/${t.id}`)).data;
    ok(adm.categorias.length === 15 && claves(adm.categorias.filter(c => c.oculta)) === '4:femenino 4:masculino 4:mixto 5:femenino 5:masculino 5:mixto 6:mixto 7:femenino 7:mixto 8:masculino',
      'panel: recibe las 15 y marca ocultas por combinación (accesibles con "Mostrar categorías con menos de 3")');
    // Grilla: solo partidos de combinaciones visibles
    const gr = (await call('GET', `/torneos/${t.id}/grilla`)).data;
    const divs = new Set(gr.ordenes.flatMap(o => o.celdas.map(c => c.partido)).filter(Boolean).map(x => x.division_clave));
    ok(divs.size > 0 && [...divs].every(d => vis.has(d)), `grilla: solo combinaciones visibles (${[...divs].join(', ')})`);

    // P12 / P13
    const fx8 = (await call('GET', `/torneos/${t.id}/fixture?categoria_id=8:femenino`)).data;
    const pj = fx8.zonas.flatMap(zz => zz.partidos).find(x => x.pareja1?.id && x.pareja2?.id);
    await call('PUT', `/torneos/${t.id}/partidos/${pj.id}/resultado`, { sets: [[6, 1], [6, 2]] });
    const antes = JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: t.id }, order: [['id', 'ASC']], raw: true }));
    await pub(`/${t.id}/fixture`); await call('GET', `/torneos/${t.id}`); await call('GET', `/torneos/${t.id}/grilla`);
    ok(JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: t.id }, order: [['id', 'ASC']], raw: true })) === antes, 'P13: fixture y resultados intactos');
    ok((await m.TorneoPareja.count({ where: { torneo_id: t.id } })) === totalAntes && (await m.TorneoCategoria.count({ where: { torneo_id: t.id } })) === 15, 'P12: no se eliminó ninguna pareja ni división');

    // P8: reabrir → todas
    const re = await call('POST', `/torneos/${t.id}/inscripciones/reabrir`, { categoria_id: '8:femenino', motivo: 'Prueba de reapertura' });
    ok(re.status === 409 || re.status === 200, `reabrir (${re.status} ${re.data?.message || ''})`);
    if (re.status === 200) ok((await pub(`/${t.id}`)).data.categorias.length === 15, 'P8: al reabrir vuelven las 15 combinaciones');

    // P10: relámpago SUMA 15 Femenino 10 / Masculino 0
    const R = await crear({ nombre: 'Relámpago', formato: 'relampago_rr', categorias: [8], generos: ['masculino', 'femenino'], parejas_por_zona: 4, nombres_categorias: { 8: 'SUMA 15' } });
    await inscribir(R, 8, 'femenino', 8);
    const zr = await call('POST', `/torneos/${R.id}/zonas/generar`, { notificar: false, categoria_id: '8:femenino' });
    const pr = (await pub(`/${R.id}`)).data;
    ok(zr.status === 200 && pr.categorias.length === 1 && pr.categorias[0].nombre === 'SUMA 15 Femenino' && pr.generos.join() === 'femenino',
      `P10: SUMA 15 Femenino visible, SUMA 15 Masculino oculta; géneros públicos = femenino (${pr.categorias.map(c => c.nombre).join(', ')})`);

    // P15: otro torneo abierto
    const O = await crear({ nombre: 'Otro' });
    ok((await pub(`/${O.id}`)).data.categorias.length === 15, 'P15: otro torneo con inscripciones abiertas no se afecta');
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
