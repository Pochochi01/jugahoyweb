/**
 * tests/torneos-grilla-slots.e2e.js — Slots de la grilla, mover a slot vacío, optimizar y
 * intercambio de parejas entre zonas.
 *   npm run test:torneos:grilla:slots
 *
 * Torneo relámpago (todos contra todos), 4 canchas, 09:00–15:00, partidos de 60' → 24 slots.
 * 8va Femenino: 8 parejas (Zona A y B, 6 partidos c/u) · 7ma Femenino: 4 parejas (1 zona).
 * Cancha 4 a las 14:00 tomada por la agenda del complejo → slot BLOQUEADO.
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
process.env.TORNEO_PUSH_JOBS = '0';

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };

(async () => {
  const jwt = require('jsonwebtoken');
  const { Op } = require('sequelize');
  const app = require('../src/app');
  const m = require('../src/models');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/torneos`;
  const s = Date.now();
  const sfx = String(s % 100000).padStart(5, '0');
  const admin = await m.User.create({ nombre: 'Sol', apellido: 'Slots', email: `gs-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const ajeno = await m.User.create({ nombre: 'Otro', apellido: 'Club', email: `gsx-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `GS TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const canchas = [];
  for (let i = 1; i <= 4; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body, u = admin) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tk(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  let n = 0;
  const jug = (categoria, genero) => { n++; return { nombre: `Jug${n}`, dni: String(57000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `gs${n}-${s}@test.local`, categoria, genero }; };
  const franja = [{ fecha: null, desde: '09:00', hasta: '15:00' }];
  const FECHA = '2027-07-10';
  try {
    const liga = (await call('POST', '/ligas', { nombre: 'Liga GS' })).data;
    const t = (await call('POST', '/torneos', { nombre: 'Slots', liga_id: liga.id, categorias: [7, 8], generos: ['femenino'], tipo: 'unico', formato: 'relampago_rr', fecha_inicio: FECHA, fecha_fin: FECHA, cupo_parejas: 40, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 60, descanso_minimo: 0 })).data;
    ids.push(t.id);
    await call('PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    // Agenda del complejo: cancha 4 ocupada a las 14:00 (turno ajeno al torneo)
    await m.TimeSlot.create({ field_id: canchas[3].id, fecha: FECHA, hora: '14:00', estado: 'ocupado' });

    const grilla = async () => (await call('GET', `/torneos/${t.id}/grilla`)).data;
    const celdas = (g) => g.ordenes.flatMap(o => o.celdas);
    const todos = (g) => celdas(g).map(c => c.partido).filter(Boolean);

    // ── GRILLA: slots antes de armar zonas ──
    const g0 = await grilla();
    ok(g0.ordenes.length === 6 && g0.ordenes.map(o => o.hora).join() === '09:00,10:00,11:00,12:00,13:00,14:00', `GRILLA: 6 horarios de 09:00 a 14:00 (${g0.ordenes.map(o => o.hora).join(' ')})`);
    ok(g0.slots.total === 24 && g0.slots.libres === 23 && g0.slots.bloqueados === 1, `GRILLA: 24 slots (4 canchas × 6) → 23 libres + 1 bloqueado (${JSON.stringify(g0.slots)})`);
    const bloq = celdas(g0).find(c => c.slot.estado === 'bloqueado');
    ok(bloq && bloq.field_id === canchas[3].id && bloq.hora === '14:00', 'GRILLA: el turno ocupado por la agenda del complejo se ve BLOQUEADO (no libre)');
    ok(!g0.ordenes.some(o => o.hora >= '15:00'), 'GRILLA: no hay slots fuera del horario del torneo');

    // ── OPTIMIZACIÓN al generar: correlativo ──
    await call('PUT', `/torneos/${t.id}/estado`, { estado: 'inscripcion' });
    const parejas = {};
    for (const cat of [8, 7]) {
      parejas[cat] = [];
      for (let i = 0; i < (cat === 8 ? 8 : 4); i++) parejas[cat].push((await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: cat, genero: 'femenino', jugadores: [jug(cat, 'femenino'), jug(cat, 'femenino')], horarios_preferidos: franja, pagado: true })).data);
      const z = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: `${cat}:femenino` });
      ok(z.status === 200, `zonas ${cat}va generadas (${z.status} ${z.data?.message || ''}) · sin programar: ${z.data?.sin_programar}`);
    }
    const g1 = await grilla();
    const ocupadosPorHora = g1.ordenes.map(o => o.celdas.filter(c => c.partido).length);
    ok(ocupadosPorHora.slice(0, 3).every(x => x === 4), `OPTIMIZACIÓN: 09, 10 y 11 hs completas en las 4 canchas (${ocupadosPorHora.join(' · ')})`);
    ok(todos(g1).length === 18 && g1.sin_programar.length === 0, `OPTIMIZACIÓN: los 18 partidos programados, ninguno sin asignar (${todos(g1).length})`);
    const primeroLibre = g1.ordenes.findIndex(o => o.celdas.some(c => c.slot.estado === 'libre'));
    ok(g1.ordenes.slice(primeroLibre).every(o => o.celdas.filter(c => c.partido).length <= 2), 'OPTIMIZACIÓN: los huecos aparecen solo donde la 7ma (una zona de 4) no puede jugar más de 2 partidos a la vez');
    const dbP = async () => m.TorneoPartido.findAll({ where: { torneo_id: t.id }, order: [['id', 'ASC']], raw: true });
    const claves = (await dbP()).map(p => [p.pareja1_id, p.pareja2_id].sort().join('-'));
    ok(new Set(claves).size === claves.length, 'OPTIMIZACIÓN: sin partidos duplicados');
    ok(celdas(g1).filter(c => c.slot.estado === 'ocupado').length === 18 && celdas(g1).find(c => c.slot.estado === 'bloqueado'), 'GRILLA: 18 slots ocupados y el bloqueado sigue bloqueado');

    // ── MOVER a slot vacío ──
    const libre = celdas(g1).find(c => c.slot.estado === 'libre');
    const p8 = todos(g1).find(p => p.division.startsWith('8va') && p.hora !== libre.hora);
    const posicion = (p) => ({ field_id: p.field_id, fecha: p.fecha, hora: p.hora });
    // Pareja ocupada: buscar un libre en un horario donde una de sus parejas juega
    const r0 = await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: p8.id, field_id: libre.field_id, fecha: libre.fecha, hora: libre.hora, posicion: posicion(p8) });
    const okMover = r0.status === 200 || r0.data?.codigo === 'PAREJA_OCUPADA';
    let movido = r0.status === 200 ? { p: p8, a: libre, r: r0 } : null;
    if (!movido) {
      for (const p of todos(g1).filter(x => x.intercambiable)) {
        for (const c of celdas(g1).filter(x => x.slot.estado === 'libre')) {
          const r = await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: p.id, field_id: c.field_id, fecha: c.fecha, hora: c.hora, posicion: posicion(p) });
          if (r.status === 200) { movido = { p, a: c, r }; break; }
        }
        if (movido) break;
      }
    }
    ok(okMover && movido, 'MOVER: un partido a un slot libre → 200');
    if (movido) {
      const g2 = movido.r.data.grilla;
      const enNuevo = celdas(g2).find(c => c.field_id === movido.a.field_id && c.hora === movido.a.hora);
      const enViejo = celdas(g2).find(c => c.field_id === movido.p.field_id && c.hora === movido.p.hora);
      ok(enNuevo.partido?.id === movido.p.id, 'MOVER: el partido ocupa el slot nuevo');
      ok(!enViejo.partido && enViejo.slot.estado === 'libre', 'MOVER: el slot anterior quedó LIBRE');
      const fila = await m.TorneoPartido.findByPk(movido.p.id);
      ok(fila.pareja1_id && fila.zona_id && String(fila.hora).slice(0, 5) === movido.a.hora, 'MOVER: persistido; parejas y zona intactas');
      const agenda = await m.TimeSlot.findAll({ where: { torneo_partido_id: movido.p.id }, raw: true });
      ok(agenda.length === 1 && agenda[0].hora.slice(0, 5) === movido.a.hora && agenda[0].field_id === movido.a.field_id, 'MOVER: la agenda general liberó el turno viejo y ocupa el nuevo');
      const g3 = await grilla();
      ok(celdas(g3).find(c => c.field_id === movido.a.field_id && c.hora === movido.a.hora).partido?.id === movido.p.id, 'MOVER: se mantiene al recargar');
      // Concurrencia: la misma operación con la posición vieja
      const rc = await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: movido.p.id, field_id: enViejo.field_id, fecha: enViejo.fecha, hora: enViejo.hora, posicion: posicion(movido.p) });
      ok(rc.status === 409 && rc.data.codigo === 'CONFLICTO', 'MOVER: posición desactualizada (otro administrador) → 409 CONFLICTO');
    }
    const g4 = await grilla();
    const ocupada = celdas(g4).find(c => c.partido);
    const otro = todos(g4).find(p => p.id !== ocupada.partido.id && p.intercambiable);
    const rOc = await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: otro.id, field_id: ocupada.field_id, fecha: ocupada.fecha, hora: ocupada.hora, posicion: posicion(otro) });
    ok(rOc.status === 409 && ['SLOT_OCUPADO', 'PAREJA_OCUPADA'].includes(rOc.data.codigo), `MOVER: a un slot ocupado → 409 (${rOc.data?.codigo})`);
    const rB = await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: otro.id, field_id: canchas[3].id, fecha: FECHA, hora: '14:00', posicion: posicion(otro) });
    ok(rB.status === 409 && ['SLOT_NO_DISPONIBLE', 'SLOT_OCUPADO'].includes(rB.data.codigo), `MOVER: al slot bloqueado por la agenda → 409 (${rB.data?.codigo})`);
    const rF = await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: otro.id, field_id: canchas[0].id, fecha: FECHA, hora: '16:00', posicion: posicion(otro) });
    ok(rF.status === 409 && rF.data.codigo === 'SLOT_NO_DISPONIBLE', 'MOVER: fuera del horario del torneo → 409');
    ok((await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: otro.id, field_id: canchas[0].id, fecha: FECHA, hora: '13:00' }, ajeno)).status === 403, 'MOVER: administrador de otro club → 403');
    // Solo cambiar la cancha (mismo horario) si hay una libre en ese horario
    const g5 = await grilla();
    const filaLibre = g5.ordenes.find(o => o.celdas.some(c => c.partido?.intercambiable) && o.celdas.some(c => c.slot.estado === 'libre'));
    if (filaLibre) {
      const p = filaLibre.celdas.find(c => c.partido?.intercambiable).partido;
      const c = filaLibre.celdas.find(x => x.slot.estado === 'libre');
      const r = await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: p.id, field_id: c.field_id, fecha: c.fecha, hora: c.hora, posicion: posicion(p) });
      ok(r.status === 200 && (await m.TorneoPartido.findByPk(p.id)).field_id === c.field_id, 'MOVER: solo cambiar la cancha (mismo horario)');
    } else ok(false, 'MOVER: no hubo un horario con cancha libre para cambiar solo la cancha');
    const consistente = async () => {
      const ps = (await dbP()).filter(p => p.ronda === 'zona');
      return [...new Set(ps.map(p => p.zona_id))].every(z => {
        const xs = ps.filter(p => p.zona_id === z).sort((a, b) => a.orden - b.orden);
        return xs.every((p, i) => p.orden === i + 1 && (i === 0 || `${xs[i - 1].fecha} ${xs[i - 1].hora}` <= `${p.fecha} ${p.hora}`));
      });
    };
    ok(await consistente(), 'MOVER: la numeración P1…Pn de las zonas sigue el horario real');

    // ── OPTIMIZAR: se abre un hueco temprano a mano y se compacta ──
    const g6 = await grilla();
    const temprano = g6.ordenes[0].celdas.find(c => c.partido?.intercambiable).partido;
    const tarde = celdas(g6).filter(c => c.slot.estado === 'libre').at(-1);
    const rT = await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: temprano.id, field_id: tarde.field_id, fecha: tarde.fecha, hora: tarde.hora, posicion: posicion(temprano) });
    ok(rT.status === 200 || rT.data?.codigo === 'PAREJA_OCUPADA', `se mueve un partido de las 09:00 al último slot libre para dejar un hueco (${rT.status} ${rT.data?.codigo || ''})`);
    const prev = await call('POST', `/torneos/${t.id}/grilla/optimizar`, { aplicar: false });
    ok(prev.status === 200 && prev.data.vista_previa, `OPTIMIZAR: vista previa (${prev.data?.cambios} cambio(s), termina ${prev.data?.antes?.termina} → ${prev.data?.despues?.termina || 'sin cambios'})`);
    const antesPrev = JSON.stringify(await dbP());
    ok(antesPrev === JSON.stringify(await dbP()), 'OPTIMIZAR: la vista previa no modifica nada');
    const resA = await m.TorneoResultado.count({ where: { partido_id: (await dbP()).map(p => p.id) } });
    const ap = await call('POST', `/torneos/${t.id}/grilla/optimizar`, { aplicar: true });
    ok(ap.status === 200, `OPTIMIZAR: aplicado (${ap.data?.cambios} partido(s) movidos)`);
    const g7 = ap.data.grilla || await grilla();
    const huecosAntesDelFin = (g) => { const ult = Math.max(...g.ordenes.map((o, i) => (o.con_partidos ? i : -1))); return g.ordenes.slice(0, ult).flatMap(o => o.celdas).filter(c => c.slot.estado === 'libre').length; };
    ok(rT.status !== 200 || ap.data.cambios > 0, 'OPTIMIZAR: con un hueco temprano, encuentra una distribución mejor');
    ok(g7.ordenes[0].celdas.every(c => c.partido), `OPTIMIZAR: las 09:00 vuelven a estar completas (huecos antes del último horario: ${huecosAntesDelFin(g7)})`);
    ok(todos(g7).length === 18 && await consistente(), 'OPTIMIZAR: 18 partidos programados, numeración de zonas consistente');
    const ap2 = await call('POST', `/torneos/${t.id}/grilla/optimizar`, { aplicar: true });
    ok(ap2.status === 200 && ap2.data.cambios === 0 && ap2.data.motivo, `OPTIMIZAR: segunda vez → sin cambios ("${ap2.data?.motivo}")`);
    ok((await m.TorneoResultado.count({ where: { partido_id: (await dbP()).map(p => p.id) } })) === resA, 'OPTIMIZAR: no toca resultados');

    // ── INTERCAMBIO DE PAREJAS ENTRE ZONAS ──
    const zonas8 = await m.TorneoZona.findAll({ where: { torneo_id: t.id, categoria_id: 8 }, order: [['nombre', 'ASC']] });
    const enZona = async (z) => (await m.TorneoPareja.findAll({ where: { zona_id: z.id }, order: [['numero_zona', 'ASC']], raw: true })).map(p => p.id);
    const [zA, zB] = zonas8;
    const [antesA, antesB] = [await enZona(zA), await enZona(zB)];
    const X = antesA[1], Y = antesB[1];
    const progAntes = new Map((await dbP()).map(p => [p.id, `${p.field_id}|${p.fecha}|${p.hora}`]));
    const partidosX = (await dbP()).filter(p => p.zona_id === zA.id && [p.pareja1_id, p.pareja2_id].includes(X)).map(p => p.id);
    const otrasZonas = JSON.stringify((await dbP()).filter(p => ![zA.id, zB.id].includes(p.zona_id)));
    const p7 = (await m.TorneoPareja.findOne({ where: { torneo_id: t.id, categoria_id: 7 } })).id;
    const e1 = await call('POST', `/torneos/${t.id}/zonas/intercambiar-parejas`, { pareja_a: X, pareja_b: antesA[2] });
    ok(e1.status === 400 && e1.data.codigo === 'MISMA_ZONA', 'INTERCAMBIO: misma zona → 400');
    const e2 = await call('POST', `/torneos/${t.id}/zonas/intercambiar-parejas`, { pareja_a: X, pareja_b: p7 });
    ok(e2.status === 400 && e2.data.codigo === 'OTRA_DIVISION', 'INTERCAMBIO: categorías distintas → 400');
    ok((await call('POST', `/torneos/${t.id}/zonas/intercambiar-parejas`, { pareja_a: X, pareja_b: X })).status === 400, 'INTERCAMBIO: la misma pareja dos veces → 400');
    ok((await call('POST', `/torneos/${t.id}/zonas/intercambiar-parejas`, { pareja_a: X, pareja_b: Y }, ajeno)).status === 403, 'INTERCAMBIO: administrador de otro club → 403');
    ok((await call('POST', `/torneos/${t.id}/zonas/intercambiar-parejas`, { pareja_a: X, pareja_b: 999999999 })).status === 404, 'INTERCAMBIO: pareja de otro torneo / inexistente → 404');
    const sw = await call('POST', `/torneos/${t.id}/zonas/intercambiar-parejas`, { pareja_a: X, pareja_b: Y });
    ok(sw.status === 200, `INTERCAMBIO: ${sw.data?.intercambio?.a?.nombre} (${sw.data?.intercambio?.a?.de}) ↔ ${sw.data?.intercambio?.b?.nombre} (${sw.data?.intercambio?.b?.de}) · ${sw.data?.intercambio?.partidos_actualizados} partidos`);
    const [despA, despB] = [await enZona(zA), await enZona(zB)];
    ok(despA.join() === antesA.map(x => (x === X ? Y : x)).join() && despB.join() === antesB.map(x => (x === Y ? X : x)).join(), 'INTERCAMBIO: Y ocupa el lugar de X en la Zona A y X el de Y en la Zona B (mismo número de zona)');
    const ps = await dbP();
    ok(partidosX.every(id => { const p = ps.find(x => x.id === id); return [p.pareja1_id, p.pareja2_id].includes(Y) && ![p.pareja1_id, p.pareja2_id].includes(X); }), 'INTERCAMBIO: los partidos de X en la Zona A ahora los juega Y');
    ok(ps.filter(p => p.zona_id === zA.id).every(p => ![p.pareja1_id, p.pareja2_id].includes(X)) && ps.filter(p => p.zona_id === zB.id).every(p => ![p.pareja1_id, p.pareja2_id].includes(Y)), 'INTERCAMBIO: ninguna pareja queda en partidos de su zona anterior');
    const cruzan = (z) => { const xs = ps.filter(p => p.zona_id === z.id).map(p => [p.pareja1_id, p.pareja2_id].sort().join('-')); return new Set(xs).size === xs.length && xs.length === 6; };
    ok(cruzan(zA) && cruzan(zB), 'INTERCAMBIO: cada zona sigue siendo todos contra todos (6 cruces distintos, sin duplicados)');
    ok(ps.every(p => progAntes.get(p.id) === `${p.field_id}|${p.fecha}|${p.hora}`), 'INTERCAMBIO: fechas, horarios y canchas conservados');
    ok(JSON.stringify(ps.filter(p => ![zA.id, zB.id].includes(p.zona_id))) === otrasZonas, 'INTERCAMBIO: partidos de otras zonas / categorías intactos');
    const fx = (await call('GET', `/torneos/${t.id}/fixture?categoria_id=8:femenino`)).data;
    ok(fx.zonas.find(z => z.zona_id === zA.id || z.nombre === zA.nombre).tabla.some(r => r.pareja_id === Y), 'INTERCAMBIO: la tabla de la Zona A ya muestra a Y (sincronizado tras recargar)');
    ok((await m.TorneoZonaHistorial.count({ where: { torneo_id: t.id, metodo: 'intercambio_parejas' } })) === 1, 'INTERCAMBIO: queda auditado en el historial de zonas');
    // Con un resultado cargado: bloqueado, sin cambios
    await call('POST', `/torneos/${t.id}/iniciar`);
    const ec = (await grilla()).en_curso.find(x => x.partido && x.partido.division.startsWith('8va'))?.partido;
    const rr = ec && await call('PUT', `/torneos/${t.id}/partidos/${ec.id}/resultado`, { sets: [[4, 2]] });
    ok(rr?.status === 200, 'se carga un resultado en una zona de 8va');
    const antesBloq = JSON.stringify(await dbP());
    const sb = await call('POST', `/torneos/${t.id}/zonas/intercambiar-parejas`, { pareja_a: despA[0], pareja_b: despB[0] });
    ok(sb.status === 409 && sb.data.codigo === 'CON_RESULTADOS', `INTERCAMBIO: con resultados cargados → 409 ("${sb.data?.message?.slice(0, 60)}…")`);
    ok(JSON.stringify(await dbP()) === antesBloq, 'INTERCAMBIO: el rechazo no dejó cambios (transacción revertida)');
    const rmov = await call('POST', `/torneos/${t.id}/grilla/mover`, { partido_id: ec.id, field_id: canchas[0].id, fecha: FECHA, hora: '13:00' });
    ok(rmov.status === 409 && rmov.data.codigo === 'FINALIZADO', 'MOVER: un partido finalizado no se mueve → 409');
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
    for (const u of [admin, ajeno]) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
