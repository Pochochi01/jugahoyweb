/**
 * tests/torneos-desiniciar.e2e.js — Volver un torneo INICIADO a "Sin iniciar" (Datos).
 *
 *   npm run test:torneos:desiniciar
 *
 * Club TEMPORAL (se borra al final). Pruebas 1–7: datos conservados, corrección de enfrentamientos, reinicio sin duplicados,
 * resultados protegidos, canchas y horarios, aislamiento entre torneos / complejos, permisos y auditoría.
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
  const mkU = (n, rol) => m.User.create({ nombre: n, apellido: 'Z4', email: `des-${n}-${s}@test.local`, password: 'x', rol, activo: true });
  const admin = await mkU('Admin', 'complex_admin');
  const colab = await mkU('Colab', 'collaborator');
  const colab2 = await mkU('Colab2', 'collaborator');
  const sinPerm = await mkU('SinPerm', 'collaborator');
  const usuarios = [admin, colab, colab2, sinPerm];
  const club = await m.Complex.create({ nombre: `DES TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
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
  const jug = () => { n++; return { nombre: `Jugador${n} Zcuatro`, dni: String(48000000 + (s % 10000) * 100 + n), whatsapp: `54938150${String(n).padStart(5, '0')}`, categoria: 5, genero: 'masculino' }; };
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
    liga = (await call('POST', '/ligas', { nombre: 'Liga DES' })).data;
    const foto = async (tid) => {
      const q = (sql) => m.sequelize.query(sql, { replacements: [tid], type: 'SELECT' });
      return JSON.stringify({
        torneo: (await q('SELECT nombre, descripcion, fecha_inicio, fecha_fin, formato, formato_partidos, duracion_partido, clasificacion, zona4_segunda_ronda, cupo_parejas FROM torneos WHERE id = ?'))[0],
        parejas: await q('SELECT id, zona_id, numero_zona, estado_pago FROM torneo_parejas WHERE torneo_id = ? ORDER BY id'),
        jugadores: await q('SELECT j.id, j.pareja_id, j.nombre FROM torneo_jugadores j JOIN torneo_parejas p ON p.id = j.pareja_id WHERE p.torneo_id = ? ORDER BY j.id'),
        zonas: await q('SELECT id, nombre, enfrentamientos FROM torneo_zonas WHERE torneo_id = ? ORDER BY id'),
        partidos: await q('SELECT id, ronda, orden, zona_id, pareja1_id, pareja2_id, field_id, fecha, hora, estado, siguiente_partido_id, siguiente_slot, perdedor_partido_id, perdedor_slot FROM torneo_partidos WHERE torneo_id = ? ORDER BY id'),
        resultados: await q('SELECT r.partido_id, r.sets, r.ganador_id FROM torneo_resultados r JOIN torneo_partidos p ON p.id = r.partido_id WHERE p.torneo_id = ? ORDER BY r.partido_id'),
        tablas: await q('SELECT zona_id, pareja_id, posicion, puntos FROM torneo_tabla_posiciones WHERE torneo_id = ? ORDER BY zona_id, posicion'),
        canchas: await q('SELECT field_id, disponibilidad_horaria FROM torneo_canchas WHERE torneo_id = ? ORDER BY field_id'),
      });
    };
    const des = (t, body, u = admin) => call('POST', `/torneos/${t.id}/desiniciar`, body, u);

    // ── 1: iniciado sin partidos disputados → Sin iniciar, todo conservado ──
    const t1 = await crear('DES Uno', 8);
    const otro = await crear('DES Otro', 4);   // mismo complejo, otro torneo
    const ini = await call('POST', `/torneos/${t1.id}/iniciar`);
    ok(ini.status === 200 && ini.data.iniciados.length === 2, `torneo iniciado (${ini.data.iniciados.length} partidos EN CURSO)`);
    await call('POST', `/torneos/${otro.id}/iniciar`);
    const antes1 = await foto(t1.id), antesOtro = await foto(otro.id);
    const otroIni = (await m.Torneo.findByPk(otro.id)).iniciado_at;
    const pv = await des(t1, {});
    ok(pv.status === 200 && pv.data.vista_previa && pv.data.en_curso.length === 2 && pv.data.jugados === 0, '1: vista previa: 2 partidos en curso vuelven a programados, sin resultados');
    ok((await m.Torneo.findByPk(t1.id)).iniciado_at !== null, '1: la vista previa no cambia nada');
    const ap = await des(t1, { aplicar: true });
    const tr1 = await m.Torneo.findByPk(t1.id);
    ok(ap.status === 200 && tr1.iniciado_at === null && tr1.iniciado_por === null, '1: estado → Sin iniciar');
    ok(await m.TorneoPartido.count({ where: { torneo_id: t1.id, iniciado_at: { [require('sequelize').Op.ne]: null } } }) === 0, '1: los partidos en curso sin resultado vuelven a programados');
    ok(await foto(t1.id) === antes1, '1: datos idénticos (torneo, parejas, jugadores, zonas, partidos, horarios, canchas, enlaces, resultados, tablas)');
    ok((await fixture(t1)).zonas.every(z => z.zona4?.editable), '1: el editor de enfrentamientos vuelve a estar habilitado');
    const ev = await m.TorneoInscripcionEvento.findOne({ where: { torneo_id: t1.id, accion: 'torneo_sin_iniciar' } });
    ok(ev && ev.usuario === 'Admin Z4' && ev.detalle.estado_anterior === 'iniciado' && ev.detalle.estado_nuevo === 'sin_iniciar' && ev.createdAt, '1: auditoría: usuario, estado anterior / nuevo, fecha y torneo');
    const rep = await des(t1, { aplicar: true });
    ok(rep.status === 200 && rep.data.ya_sin_iniciar, '1: repetir es inocuo (ya estaba sin iniciar)');

    // ── 6: otros torneos intactos ──
    ok(await foto(otro.id) === antesOtro && String((await m.Torneo.findByPk(otro.id)).iniciado_at) === String(otroIni), '6: otro torneo del complejo sin cambios (sigue iniciado)');

    // ── 2: corregir enfrentamientos con el editor existente ──
    const zA = (await fixture(t1)).zonas[0];
    const ids = zA.zona4.parejas;
    const e2 = await enf(t1, zA, { modo: 'personalizado', partido1: [ids[0], ids[1]], partido2: [ids[2], ids[3]], aplicar: true });
    const zA2 = (await fixture(t1)).zonas[0];
    ok(e2.status === 200 && par(P(zA2, 1)).join() === [ids[0], ids[1]].join(), '2: corrección guardada (P1 = 1 vs 2)');
    const e2b = await enf(t1, zA2, { modo: 'clasico', aplicar: true });
    const zA3 = (await fixture(t1)).zonas[0];
    ok(e2b.status === 200 && par(P(zA3, 1)).join() === [ids[0], ids[2]].join(), '2: y corregida de nuevo (P1 = 1 vs 3)');
    // ── 5: canchas y horarios conservados ──
    const hor = (tid) => m.sequelize.query('SELECT id, field_id, fecha, hora FROM torneo_partidos WHERE torneo_id = ? ORDER BY id', { replacements: [tid], type: 'SELECT' }).then(JSON.stringify);
    ok(await hor(t1.id) === JSON.stringify(JSON.parse(antes1).partidos.map(p => ({ id: p.id, field_id: p.field_id, fecha: p.fecha, hora: p.hora }))), '5: canchas y horarios intactos tras volver a Sin iniciar y corregir');

    // ── 3: volver a iniciar sin duplicados ──
    const nPart = await m.TorneoPartido.count({ where: { torneo_id: t1.id } }), nZon = await m.TorneoZona.count({ where: { torneo_id: t1.id } });
    const re = await call('POST', `/torneos/${t1.id}/iniciar`);
    const zA4 = (await fixture(t1)).zonas[0];
    ok(re.status === 200 && !re.data.ya_iniciado && (await m.Torneo.findByPk(t1.id)).iniciado_at, '3: el torneo se inicia nuevamente');
    ok(await m.TorneoPartido.count({ where: { torneo_id: t1.id } }) === nPart && await m.TorneoZona.count({ where: { torneo_id: t1.id } }) === nZon, '3: mismas zonas y partidos (sin duplicados ni regeneración)');
    ok(par(P(zA4, 1)).join() === [ids[0], ids[2]].join() && await hor(t1.id) === JSON.stringify(JSON.parse(antes1).partidos.map(p => ({ id: p.id, field_id: p.field_id, fecha: p.fecha, hora: p.hora }))), '3: se conservan los enfrentamientos corregidos y la programación');
    const re2 = await call('POST', `/torneos/${t1.id}/iniciar`);
    ok(re2.data.ya_iniciado === true, '3: iniciar de nuevo es idempotente');
    ok(await m.TorneoInscripcionEvento.count({ where: { torneo_id: t1.id, accion: 'torneo_iniciado' } }) === 2, '3: cada inicio queda auditado');

    // ── 4: con resultados → protegidos ──
    const f4 = await fixture(t1);
    const enCurso = f4.zonas.flatMap(z => z.partidos).find(p => p.id === re.data.iniciados[0]);
    await call('PUT', `/torneos/${t1.id}/partidos/${enCurso.id}/resultado`, { sets: [[4, 1]] });
    const antes4 = await foto(t1.id);
    const pv4 = await des(t1, {});
    ok(pv4.status === 200 && pv4.data.jugados === 1 && pv4.data.advertencias.some(a => /protegidos/.test(a)), '4: la vista previa advierte que hay resultados y que se protegen');
    const ap4 = await des(t1, { aplicar: true });
    ok(ap4.status === 200 && await foto(t1.id) === antes4, '4: vuelve a Sin iniciar conservando el resultado');
    const zJ = (await fixture(t1)).zonas.find(z => z.partidos.some(p => p.id === enCurso.id));
    const b4 = await enf(t1, zJ, { modo: 'personalizado', partido1: [zJ.zona4.parejas[0], zJ.zona4.parejas[3]], partido2: [zJ.zona4.parejas[1], zJ.zona4.parejas[2]], aplicar: true });
    ok(b4.status === 409 && zJ.zona4.editable === false, '4: la zona con resultado sigue bloqueada en el editor (el estado no saltea la validación)');
    ok((await m.TorneoPartido.findByPk(enCurso.id)).estado === 'jugado' && await m.TorneoResultado.count({ where: { partido_id: enCurso.id } }) === 1, '4: resultado intacto');
    const zLibre = (await fixture(t1)).zonas.find(z => z.zona_id !== zJ.zona_id);
    ok(zLibre.zona4.editable === true, '4: la zona sin partidos disputados sí se puede corregir');

    // ── 7: permisos ──
    const t7 = await crear('DES Colab', 4, {}, colab);
    await call('POST', `/torneos/${t7.id}/iniciar`, null, colab);
    const n7 = [await des(t7, { aplicar: true }, colab2), await des(t7, { aplicar: true }, sinPerm)];
    ok(n7.every(r => r.status === 403) && (await m.Torneo.findByPk(t7.id)).iniciado_at, '7: colaborador no creador / sin permiso → 403, sigue iniciado');
    const y7 = await des(t7, { aplicar: true }, colab);
    ok(y7.status === 200 && (await m.Torneo.findByPk(t7.id)).iniciado_at === null, '7: el colaborador autorizado (creador) puede volver a Sin iniciar');
    const ev7 = await m.TorneoInscripcionEvento.findOne({ where: { torneo_id: t7.id, accion: 'torneo_sin_iniciar' } });
    ok(ev7?.usuario === 'Colab Z4', '7: auditado con el colaborador');
    await call('POST', `/torneos/${t7.id}/iniciar`, null, colab);
    await colabs[0].update({ permisos: { torneos: true, 'tournament.play.manage': false } });
    ok((await des(t7, { aplicar: true }, colab)).status === 403, '7: sin el permiso "Iniciar el torneo y los partidos" → 403');
    // Torneo de otro complejo: inaccesible
    const otroAdmin = await mkU('Ajeno', 'complex_admin'); usuarios.push(otroAdmin);
    ok((await des(t1, { aplicar: true }, otroAdmin)).status === 403, '6/7: un administrador de otro complejo no puede tocarlo');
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
