/**
 * tests/torneos-visibilidad.e2e.js — Categorías con menos de 3 inscripciones ocultas tras el cierre.
 *   npm run test:torneos:visibilidad
 *
 * 4ta: 4 parejas · 5ta: 3 · 6ta: 2 (+1 cancelada) · 7ma: 1 · 8va: 0. Abiertas: se ven todas. Al cerrar
 * (armar zonas): solo 4ta y 5ta en lo público; el panel las recibe todas marcadas. Reabrir → todas.
 * Nada se borra. Relámpago con nombre personalizado (SUMA 15). Otros torneos no se afectan.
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
  const admin = await m.User.create({ nombre: 'Vera', apellido: 'Visible', email: `vi-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `VI TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const canchas = [];
  for (let i = 1; i <= 2; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tk(admin)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const pub = async (path) => { const r = await fetch(`${base}/public${path}`); return { status: r.status, data: await r.json().catch(() => null) }; };
  const ids = [];
  let n = 0;
  const jug = (categoria) => { n++; return { nombre: `Jug${n}`, dni: String(57000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `vi${n}-${s}@test.local`, categoria, genero: 'masculino' }; };
  const franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }];
  let liga;
  const crear = async (extra) => {
    const r = await call('POST', '/torneos', { nombre: 'Visibilidad', liga_id: liga.id, categorias: [4, 5, 6, 7, 8], generos: ['masculino'], tipo: 'unico', fecha_inicio: '2027-03-06', fecha_fin: '2027-03-07', cupo_parejas: 60, parejas_por_zona: 3, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0, ...extra });
    if (r.data?.id) ids.push(r.data.id);
    await call('PUT', `/torneos/${r.data.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    await call('PUT', `/torneos/${r.data.id}/estado`, { estado: 'inscripcion' });
    return r.data;
  };
  const inscribir = async (t, cat, k) => {
    const out = [];
    for (let i = 0; i < k; i++) {
      const r = await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: cat, genero: 'masculino', jugadores: [jug(cat), jug(cat)], horarios_preferidos: franja, pagado: true });
      if (r.status !== 201) console.log('inscripción', cat, r.status, r.data?.message);
      out.push(r.data);
    }
    return out;
  };
  const visibles = (cats) => cats.map(c => c.categoria_id).sort().join(',');
  const ocultasDe = (cats) => cats.filter(c => c.oculta).map(c => c.categoria_id).sort().join(',');
  try {
    liga = (await call('POST', '/ligas', { nombre: 'Liga Visibilidad' })).data;
    const t = await crear({});
    await inscribir(t, 4, 4); await inscribir(t, 5, 3); const p6 = await inscribir(t, 6, 3); await inscribir(t, 7, 1);
    // 6ta: una cancelada → quedan 2 válidas
    await m.TorneoPareja.update({ estado_pago: 'cancelado' }, { where: { id: p6[2].id } });
    const totalParejas = await m.TorneoPareja.count({ where: { torneo_id: t.id } });

    // P1: abiertas → todas visibles
    const a = (await call('GET', `/torneos/${t.id}`)).data;
    ok(a.categorias.length === 5 && ocultasDe(a.categorias) === '', 'P1: inscripciones abiertas → se ven las 5 categorías (ninguna oculta)');
    ok((await pub(`/${t.id}`)).data.categorias.length === 5, 'P1: la vista pública también muestra las 5');
    const cnt = Object.fromEntries(a.categorias.map(c => [c.categoria_id, c.inscriptas]));
    ok(cnt[4] === 4 && cnt[5] === 3 && cnt[6] === 2 && cnt[7] === 1 && cnt[8] === 0, `P9: conteo por PAREJAS válidas (cancelada no cuenta): ${JSON.stringify(cnt)}`);

    // Cierre: armar zonas de 4ta (el torneo pasa a "zonas")
    const z = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: '4:masculino' });
    ok(z.status === 200, `cierre de inscripciones al armar zonas de 4ta (${z.status} ${z.data?.message || ''})`);
    const pubDet = (await pub(`/${t.id}`)).data;
    ok(!pubDet.categorias.some(c => c.categoria_id === 8), 'P2: 8va (0 inscriptas) ya no se muestra');
    ok(!pubDet.categorias.some(c => c.categoria_id === 7), 'P3: 7ma (1 inscripta) ya no se muestra');
    ok(!pubDet.categorias.some(c => c.categoria_id === 6), 'P4: 6ta (2 válidas + 1 cancelada) ya no se muestra');
    ok(pubDet.categorias.some(c => c.categoria_id === 5), 'P5: 5ta (exactamente 3) sigue visible');
    ok(pubDet.categorias.some(c => c.categoria_id === 4), 'P6: 4ta (4) sigue visible');
    const lista = (await pub(`/club/${club.id}`)).data;
    ok(visibles(lista.find(x => x.id === t.id).categorias) === '4,5', 'listado público de torneos: solo 4ta y 5ta');
    const pubFx = (await pub(`/${t.id}/fixture`)).data;
    ok(visibles(pubFx.categorias) === '4,5' && visibles(pubFx.torneo.categorias) === '4,5', 'fixture público: selector solo con 4ta y 5ta');
    const pubFx8 = (await pub(`/${t.id}/fixture?categoria_id=8:masculino`)).data;
    ok(pubFx8.categoria_id !== 8, 'pedir directamente una categoría oculta en lo público no la muestra');
    // Panel: recibe todas, marcadas
    const adm = (await call('GET', `/torneos/${t.id}`)).data;
    ok(adm.categorias.length === 5 && ocultasDe(adm.categorias) === '6,7,8', 'panel: recibe las 5 con oculta=true en 6ta, 7ma y 8va (para "Mostrar categorías con menos de 3")');
    const admFx = (await call('GET', `/torneos/${t.id}/fixture?categoria_id=6:masculino`)).data;
    ok(admFx.categoria_id === 6, 'panel: la categoría oculta sigue accesible para gestionar inscripciones');

    // P8: nada borrado
    ok((await m.TorneoPareja.count({ where: { torneo_id: t.id } })) === totalParejas && (await m.TorneoCategoria.count({ where: { torneo_id: t.id } })) === 5, 'P8: no se eliminó ninguna inscripción ni categoría');

    // Actividad: una categoría con partido iniciado no se oculta aunque tenga < 3
    const pz = await m.TorneoPartido.create({ torneo_id: t.id, categoria_id: 7, genero: 'masculino', ronda: 'zona', orden: 99, estado: 'pendiente', iniciado_at: new Date() });
    ok(!(await call('GET', `/torneos/${t.id}`)).data.categorias.find(c => c.categoria_id === 7).oculta, 'con un partido en curso, 7ma no se oculta (integridad)');
    await pz.destroy();

    // P7: reabrir → todas
    const re = await call('POST', `/torneos/${t.id}/inscripciones/reabrir`, { categoria_id: '4:masculino', motivo: 'Prueba de reapertura' });
    ok(re.status === 200, `reabrir inscripciones (${re.status} ${re.data?.message || ''})`);
    ok((await pub(`/${t.id}`)).data.categorias.length === 5, 'P7: al reabrir se vuelven a mostrar las 5 categorías');
    // Inscribir 1 más en 6ta y volver a cerrar (rearmar zonas de 4ta) → 6ta ahora visible
    await inscribir(t, 6, 1);
    const z2 = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: '4:masculino' });
    const r2 = (await pub(`/${t.id}`)).data;
    ok(z2.status === 200 && visibles(r2.categorias) === '4,5,6', `al cerrar de nuevo se recalcula: 6ta llegó a 3 y se muestra → ${visibles(r2.categorias)}`);

    // P11: fixture y resultados intactos
    const fx4 = (await call('GET', `/torneos/${t.id}/fixture?categoria_id=4:masculino`)).data;
    const p0 = fx4.zonas.flatMap(zz => zz.partidos).find(p => p.pareja1?.id && p.pareja2?.id);
    await call('PUT', `/torneos/${t.id}/partidos/${p0.id}/resultado`, { sets: [[6, 2], [6, 3]] });
    const antes = JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: t.id }, order: [['id', 'ASC']], raw: true }));
    await call('GET', `/torneos/${t.id}`); await pub(`/${t.id}/fixture`); await call('GET', `/torneos/${t.id}/grilla`);
    ok(JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: t.id }, order: [['id', 'ASC']], raw: true })) === antes, 'P11: consultar las vistas no modifica partidos ni resultados');
    const gr = (await call('GET', `/torneos/${t.id}/grilla`)).data;
    ok(gr.ordenes.flatMap(o => o.celdas.map(c => c.partido)).filter(Boolean).every(p => p.division_clave === '4:masculino'), 'grilla: solo partidos de categorías visibles');

    // P10: relámpago con nombre personalizado
    const R = await crear({ nombre: 'Relámpago', formato: 'relampago_rr', categorias: [7, 8], parejas_por_zona: 4, nombres_categorias: { 8: 'SUMA 15' } });
    await inscribir(R, 8, 2); await inscribir(R, 7, 4);
    const zr = await call('POST', `/torneos/${R.id}/zonas/generar`, { notificar: false, categoria_id: '7:masculino' });
    const rAdm = (await call('GET', `/torneos/${R.id}`)).data;
    const suma = rAdm.categorias.find(c => c.categoria_id === 8);
    ok(zr.status === 200 && suma.oculta && suma.categoria_nombre === 'SUMA 15' && suma.categoria_original === '8va', 'P10: "SUMA 15" (8va, 2 parejas) se oculta tras el cierre; conserva nombre personalizado y original');
    ok(visibles((await pub(`/${R.id}`)).data.categorias) === '7', 'P10: público del relámpago solo con 7ma');

    // P13: otro torneo abierto no se afecta
    const O = await crear({ nombre: 'Otro abierto' });
    ok(ocultasDe((await call('GET', `/torneos/${O.id}`)).data.categorias) === '' && (await pub(`/${O.id}`)).data.categorias.length === 5, 'P13: otro torneo (inscripciones abiertas) muestra todas sus categorías');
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
