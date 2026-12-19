/**
 * tests/torneos-nombres-categoria.e2e.js — Nombre personalizado de categorías en torneos relámpago.
 *   npm run test:torneos:nombres
 *
 * 8va → "SUMA 15" solo en el torneo A; el B la ve como 8va; el C con "SUMA 16". El catálogo no cambia,
 * las parejas / partidos siguen con categoria_id 8. Validaciones, restaurar, otras modalidades, multi-tenant,
 * vista pública, fixture y grilla.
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
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/api/torneos`;
  const s = Date.now();
  const sfx = String(s % 100000).padStart(5, '0');
  const admin = await m.User.create({ nombre: 'Nora', apellido: 'Nombre', email: `nc-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `NC TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const otro = await m.User.create({ nombre: 'Otro', apellido: 'Club', email: `nc2-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club2 = await m.Complex.create({ nombre: `NC2 TEST ${s}`, direccion: 'x', owner_id: otro.id, activo: true });
  const sinMod = await m.User.create({ nombre: 'Sin', apellido: 'Modulo', email: `nc3-${s}@test.local`, password: 'x', rol: 'collaborator', activo: true });
  await m.Collaborator.create({ complex_id: club.id, user_id: sinMod.id, activo: true, permisos: { torneos: false } });
  const canchas = [];
  for (let i = 1; i <= 2; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const canchaClub2 = await m.Field.create({ complex_id: club2.id, nombre: 'Pádel X', deporte: 'padel', activa: true });
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body, u = admin, clubId = club.id) => {
    const r = await fetch(`${base}/club/${clubId}${path}`, { method, headers: { Authorization: `Bearer ${tk(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const pub = async (path) => { const r = await fetch(`${base}/public${path}`); return { status: r.status, data: await r.json().catch(() => null) }; };
  const ids = [];
  let n = 0;
  const jug = (categoria = 8) => { n++; return { nombre: `Jug${n}`, dni: String(56000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `nc${n}-${s}@test.local`, categoria, genero: 'masculino' }; };
  const franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }];
  let liga;
  const crear = async (extra) => {
    const r = await call('POST', '/torneos', { nombre: 'Relámpago', liga_id: liga.id, categorias: [7, 8], generos: ['masculino'], tipo: 'unico', formato: 'relampago_rr', fecha_inicio: '2027-02-06', fecha_fin: '2027-02-06', cupo_parejas: 40, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0, ...extra });
    if (r.data?.id) ids.push(r.data.id);
    return r;
  };
  const cat = (t, c) => t.categorias.find(x => x.categoria_id === c);
  try {
    liga = (await call('POST', '/ligas', { nombre: 'Liga Nombres' })).data;
    const catalogoAntes = JSON.stringify(await m.PadelCategoria.findAll({ raw: true, order: [['id', 'ASC']] }));

    // P1: torneo nuevo → nombres del catálogo
    const a0 = await crear({ nombre: 'Torneo A' });
    const A = a0.data;
    ok(a0.status === 201 && cat(A, 8).categoria_nombre === '8va' && cat(A, 8).nombre === '8va Masculino' && cat(A, 8).nombre_personalizado === null, 'P1: torneo relámpago nuevo muestra las categorías predeterminadas (8va)');

    // P2 / P3: 8va → SUMA 15 (con espacios de más)
    const a1 = await call('PUT', `/torneos/${A.id}`, { nombres_categorias: { 8: '  SUMA   15 ' } });
    ok(a1.status === 200 && cat(a1.data, 8).categoria_nombre === 'SUMA 15' && cat(a1.data, 8).nombre === 'SUMA 15 Masculino' && cat(a1.data, 8).categoria_original === '8va', 'P2/P3: 8va → "SUMA 15" (espacios recortados), conserva el nombre original');
    ok(cat(a1.data, 7).categoria_nombre === '7ma', 'la otra categoría (7ma) no cambia');
    // P4: recargar
    const aGet = (await call('GET', `/torneos/${A.id}`)).data;
    ok(cat(aGet, 8).categoria_nombre === 'SUMA 15', 'P4: al recargar el nombre personalizado se mantiene');
    // Crear directamente con nombre
    const c0 = await crear({ nombre: 'Torneo C', nombres_categorias: { 8: 'SUMA 16' } });
    ok(c0.status === 201 && cat(c0.data, 8).categoria_nombre === 'SUMA 16', 'al crear un torneo también se puede indicar el nombre (SUMA 16)');

    // P5: torneo B nuevo → 8va
    const B = (await crear({ nombre: 'Torneo B' })).data;
    ok(cat(B, 8).categoria_nombre === '8va' && cat(B, 8).nombre_personalizado === null, 'P5: el torneo B vuelve a mostrar 8va por defecto');
    // P6: nombres distintos
    const lista = (await call('GET', '/torneos')).data.torneos;
    const nom = (id) => cat(lista.find(t => t.id === id), 8).categoria_nombre;
    ok(nom(A.id) === 'SUMA 15' && nom(c0.data.id) === 'SUMA 16' && nom(B.id) === '8va', 'P6: A = SUMA 15, C = SUMA 16, B = 8va (independientes)');
    ok(JSON.stringify(await m.PadelCategoria.findAll({ raw: true, order: [['id', 'ASC']] })) === catalogoAntes, 'el catálogo general de categorías no cambió');

    // Validaciones
    const largo = await call('PUT', `/torneos/${A.id}`, { nombres_categorias: { 8: 'x'.repeat(31) } });
    ok(largo.status === 400, `más de 30 caracteres → 400 ("${largo.data?.message}")`);
    ok((await call('PUT', `/torneos/${A.id}`, { nombres_categorias: { 8: '<script>alert(1)</script>' } })).status === 400, 'contenido con < > → 400');
    ok((await call('PUT', `/torneos/${A.id}`, { nombres_categorias: { 8: 123 } })).status === 400, 'nombre que no es texto → 400');
    const ajena = await call('PUT', `/torneos/${A.id}`, { nombres_categorias: { 3: 'SUMA 9' } });
    ok(ajena.status === 400 && /no pertenece/.test(ajena.data?.message), `categoría que no es del torneo → 400 ("${ajena.data?.message}")`);
    ok(cat((await call('GET', `/torneos/${A.id}`)).data, 8).categoria_nombre === 'SUMA 15', 'los intentos inválidos no cambiaron el nombre');

    // P9: inscripciones y partidos siguen con la categoría 8
    await call('PUT', `/torneos/${A.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    for (let i = 0; i < 4; i++) {
      const r = await call('POST', `/torneos/${A.id}/parejas`, { categoria_id: 8, genero: 'masculino', jugadores: [jug(), jug()], horarios_preferidos: franja, pagado: true });
      if (r.status !== 201) console.log('inscripción', r.status, r.data?.message);
    }
    const z = await call('POST', `/torneos/${A.id}/zonas/generar`, { notificar: false, categoria_id: '8:masculino' });
    ok(z.status === 200, `zonas de SUMA 15 armadas (${z.status} ${z.data?.message || ''})`);
    const fx = (await call('GET', `/torneos/${A.id}/fixture?categoria_id=8:masculino`)).data;
    const partidos = fx.zonas.flatMap(zz => zz.partidos);
    ok(cat(fx, 8).categoria_nombre === 'SUMA 15' && partidos.length === 6, 'fixture: la división se muestra como SUMA 15 y tiene sus 6 partidos');
    const p0 = partidos[0];
    await call('PUT', `/torneos/${A.id}/partidos/${p0.id}/resultado`, { sets: [[6, 2]] });
    const pg = await m.TorneoPartido.findByPk(p0.id);

    // P7: SUMA 15 → SUMA 16 con fixture y resultados
    const a2 = await call('PUT', `/torneos/${A.id}`, { nombres_categorias: { 8: 'SUMA 16' } });
    ok(a2.status === 200 && cat(a2.data, 8).categoria_nombre === 'SUMA 16', 'P7: SUMA 15 → SUMA 16 con fixture armado');
    const parejas = await m.TorneoPareja.findAll({ where: { torneo_id: A.id }, raw: true });
    const pg2 = await m.TorneoPartido.findByPk(p0.id);
    ok(parejas.length === 4 && parejas.every(p => p.categoria_id === 8) && (await m.TorneoPartido.count({ where: { torneo_id: A.id, categoria_id: 8 } })) === 6, 'P9: parejas y partidos siguen vinculados a la categoría 8');
    ok(pg2.estado === pg.estado && JSON.stringify(pg2.resultado) === JSON.stringify(pg.resultado), 'P9: el resultado cargado no cambió');
    ok((await m.TorneoCategoria.count({ where: { torneo_id: A.id } })) === 2, 'no se creó ninguna división / categoría nueva');
    const gr = (await call('GET', `/torneos/${A.id}/grilla`)).data;
    const celdas = gr.ordenes.flatMap(o => o.celdas.map(c => c.partido)).filter(Boolean);
    ok(celdas.length > 0 && celdas.every(p => p.division === 'SUMA 16 Masculino' && p.division_clave === '8:masculino'), 'grilla de partidos muestra "SUMA 16 Masculino" (clave interna 8:masculino)');
    const pubFx = await pub(`/${A.id}/fixture?categoria_id=8:masculino`);
    ok(pubFx.status === 200 && cat(pubFx.data.torneo, 8).categoria_nombre === 'SUMA 16' && cat(pubFx.data, 8).nombre === 'SUMA 16 Masculino', 'vista pública del torneo con SUMA 16');

    // P8: restaurar
    const a3 = await call('PUT', `/torneos/${A.id}`, { nombres_categorias: { 8: '' } });
    ok(a3.status === 200 && cat(a3.data, 8).categoria_nombre === '8va' && cat(a3.data, 8).nombre_personalizado === null, 'P8: restaurar → vuelve a 8va');
    ok(cat((await call('GET', `/torneos/${c0.data.id}`)).data, 8).categoria_nombre === 'SUMA 16', 'restaurar en A no afecta a C');
    // Escribir el nombre original = sin personalizar
    const a4 = await call('PUT', `/torneos/${A.id}`, { nombres_categorias: { 8: '8VA' } });
    ok(cat(a4.data, 8).nombre_personalizado === null, 'escribir "8VA" equivale a no personalizar');

    // P10: otras modalidades
    const T = await crear({ nombre: 'Tradicional', formato: 'tradicional', parejas_por_zona: 3, nombres_categorias: { 8: 'SUMA 15' } });
    ok(T.status === 201 && cat(T.data, 8).categoria_nombre === '8va' && cat(T.data, 8).nombre_personalizado === null, 'P10: torneo tradicional ignora el nombre personalizado (muestra 8va)');
    const pasa = await call('PUT', `/torneos/${c0.data.id}`, { formato: 'tradicional', parejas_por_zona: 3 });
    ok(pasa.status === 200 && cat(pasa.data, 8).categoria_nombre === '8va', 'pasar un relámpago a tradicional vuelve a los nombres originales');

    // Seguridad / multi-tenant
    ok((await call('PUT', `/torneos/${A.id}`, { nombres_categorias: { 8: 'HACK' } }, otro, club2.id)).status === 404, 'otro complejo no puede renombrar → 404');
    ok((await call('PUT', `/torneos/${A.id}`, { nombres_categorias: { 8: 'HACK' } }, sinMod)).status === 403, 'colaborador sin el módulo torneos → 403');
    ok(cat((await call('GET', `/torneos/${A.id}`)).data, 8).nombre_personalizado === null, 'los intentos no autorizados no cambiaron nada');
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PadelJugador.destroy({ where: { id_tenant: club.id } });
    await m.TorneoLiga.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } });
    await m.Collaborator.destroy({ where: { complex_id: club.id } }).catch(() => {});
    await m.Field.destroy({ where: { id: [...canchas.map(c => c.id), canchaClub2.id] } });
    await m.sequelize.query('DELETE FROM complexes WHERE id IN (?, ?)', { replacements: [club.id, club2.id] }).catch(() => {});
    for (const u of [admin, otro, sinMod]) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
