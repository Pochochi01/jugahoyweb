/**
 * tests/torneos-grilla-orden-zona.e2e.js — Intercambio en la grilla con renumeración automática de zonas.
 *   npm run test:torneos:grilla:orden
 *
 * Torneo relámpago (todos contra todos) con 8va y 7ma Femenino, zonas de 4 (6 partidos por zona).
 * Antes: el intercambio se rechazaba con ORDEN_ZONA si alteraba P1, P2, P3… de la zona.
 * Ahora: se permite y el `orden` de las zonas afectadas se recalcula según la programación real.
 * Restricciones reales (finalizado, pareja ocupada, conflicto concurrente) siguen bloqueando.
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
  const admin = await m.User.create({ nombre: 'Gala', apellido: 'Grilla', email: `go-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const colabU = await m.User.create({ nombre: 'Colo', apellido: 'Go', email: `goc-${s}@test.local`, password: 'x', rol: 'collaborator', activo: true });
  const club = await m.Complex.create({ nombre: `GO TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const canchas = [];
  for (let i = 1; i <= 3; i++) canchas.push(await m.Field.create({ complex_id: club.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body, u = admin) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tk(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  let n = 0;
  const jug = (categoria, genero) => { n++; return { nombre: `Jug${n}`, dni: String(58000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `go${n}-${s}@test.local`, categoria, genero }; };
  const franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }];
  try {
    const liga = (await call('POST', '/ligas', { nombre: 'Liga GO' })).data;
    const t = (await call('POST', '/torneos', { nombre: 'Orden zona', liga_id: liga.id, categorias: [7, 8], generos: ['femenino'], tipo: 'unico', formato: 'relampago_rr', fecha_inicio: '2027-06-12', fecha_fin: '2027-06-12', cupo_parejas: 40, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0 })).data;
    ids.push(t.id);
    await call('PUT', `/torneos/${t.id}/canchas`, { canchas: canchas.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    await call('PUT', `/torneos/${t.id}/estado`, { estado: 'inscripcion' });
    for (const cat of [8, 7]) {
      for (let i = 0; i < 4; i++) await call('POST', `/torneos/${t.id}/parejas`, { categoria_id: cat, genero: 'femenino', jugadores: [jug(cat, 'femenino'), jug(cat, 'femenino')], horarios_preferidos: franja, pagado: true });
      const z = await call('POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: `${cat}:femenino` });
      if (z.status !== 200) console.log('zonas', cat, z.status, z.data?.message);
    }
    const iCancha = new Map(canchas.map((c, i) => [c.id, i]));
    const k = (p) => `${p.fecha} ${String(p.hora).slice(0, 5)} ${String(iCancha.get(p.field_id) ?? 99).padStart(2, '0')}`;
    const db = async () => m.TorneoPartido.findAll({ where: { torneo_id: t.id, es_bye: false }, order: [['id', 'ASC']], raw: true });
    // Invariante: en cada zona, orden = 1..n y coincide con el orden cronológico real (fecha, hora, cancha)
    const consistente = async () => {
      const ps = (await db()).filter(p => p.ronda === 'zona');
      const zonas = [...new Set(ps.map(p => p.zona_id))];
      return zonas.every(z => {
        const xs = ps.filter(p => p.zona_id === z).sort((a, b) => a.orden - b.orden);
        return xs.every((p, i) => p.orden === i + 1 && (i === 0 || k(xs[i - 1]) <= k(p)));
      });
    };
    const fijo = (rows) => JSON.stringify(rows.map(p => [p.id, p.pareja1_id, p.pareja2_id, p.zona_id, p.categoria_id, p.genero, p.ronda, p.siguiente_partido_id, p.perdedor_partido_id]));
    const estructura = fijo(await db());
    const parejasAntes = JSON.stringify(await m.TorneoPareja.findAll({ where: { torneo_id: t.id }, order: [['id', 'ASC']], raw: true }));
    ok(await consistente(), 'punto de partida: cada zona numerada P1…P6 según su horario');

    const grilla = async () => (await call('GET', `/torneos/${t.id}/grilla`)).data;
    const todos = (g) => g.ordenes.flatMap(o => o.celdas.map(c => c.partido)).filter(Boolean);
    const posiciones = (a, b) => Object.fromEntries([a, b].map(p => [p.id, { field_id: p.field_id, fecha: p.fecha, hora: p.hora }]));
    const filas = new Map((await db()).map(p => [p.id, p]));
    const color0 = new Map(todos(await grilla()).map(p => [p.id, p.division_color]));

    // Busca un par que cumpla `cond` y que el backend acepte (algunos chocan por pareja ocupada: restricción real)
    const intentar = async (cond, etiqueta) => {
      const g = await grilla();
      const ps = todos(g).filter(p => p.intercambiable);
      for (const a of ps) for (const b of ps) {
        if (a.id >= b.id || !cond(filas.get(a.id), filas.get(b.id), a, b)) continue;
        const r = await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: a.id, b: b.id, posiciones: posiciones(a, b) });
        if (r.status === 200) return { a, b, r };
        if (r.status !== 409 || !['PAREJA_OCUPADA', 'DEPENDENCIA'].includes(r.data?.codigo)) { console.log(etiqueta, r.status, r.data); return null; }
      }
      console.log('sin candidatos para', etiqueta); return null;
    };
    const despues = async (x) => new Map((await db()).map(p => [p.id, p])).get(x.id);

    // P1: misma zona, cambiando el orden P (antes daba ORDEN_ZONA)
    const p1 = await intentar((A, B) => A.zona_id === B.zona_id && Math.abs(A.orden - B.orden) >= 2 && `${A.fecha}${A.hora}` !== `${B.fecha}${B.hora}`, 'P1');
    ok(p1, 'P1: intercambio de dos partidos de la MISMA zona que altera P1…Pn → permitido (200)');
    if (p1) {
      const [na, nb] = [await despues(p1.a), await despues(p1.b)];
      ok(na.field_id === p1.b.field_id && String(na.hora).slice(0, 5) === String(p1.b.hora).slice(0, 5) && nb.field_id === p1.a.field_id, 'P1: cancha y horario intercambiados');
      ok(p1.r.data.intercambio.renumerados.length > 0, `P1: el backend informa la renumeración (${p1.r.data.intercambio.renumerados.map(x => `P${x.antes}→P${x.despues}`).join(', ')})`);
      ok(await consistente(), 'P1: la zona queda numerada según la nueva programación (el que se juega primero es P1)');
      const inst = todos(p1.r.data.grilla).find(x => x.id === na.id).instancia;
      ok(inst.endsWith(`P${na.orden}`), `P1: la grilla devuelta muestra el número nuevo (${inst})`);
    }

    // P2 + P3: distintas zonas y distintas divisiones
    const p2 = await intentar((A, B) => A.zona_id !== B.zona_id && A.categoria_id !== B.categoria_id && `${A.fecha}${A.hora}` !== `${B.fecha}${B.hora}`, 'P2');
    ok(p2, 'P2/P3: intercambio entre zonas de DISTINTAS categorías → permitido');
    if (p2) {
      const [na, nb] = [await despues(p2.a), await despues(p2.b)];
      ok(na.zona_id === filas.get(na.id).zona_id && nb.zona_id === filas.get(nb.id).zona_id && na.categoria_id === filas.get(na.id).categoria_id, 'P2/P3: cada partido conserva su zona y su categoría');
      ok(await consistente(), 'P2: se recalculó el orden de AMBAS zonas');
      const g = todos(p2.r.data.grilla);
      ok([na, nb].every(x => g.find(y => y.id === x.id).division_color === color0.get(x.id)), 'P3: cada partido conserva el color de su división');
    }

    // P4: distintas canchas · P5: distintos horarios
    const p4 = await intentar((A, B) => A.field_id !== B.field_id && `${A.fecha}${A.hora}` === `${B.fecha}${B.hora}`, 'P4');
    ok(p4, 'P4: mismo horario, distinta cancha → permitido');
    if (p4) ok((await despues(p4.a)).field_id === p4.b.field_id && (await despues(p4.b)).field_id === p4.a.field_id && await consistente(), 'P4: canchas intercambiadas y numeración consistente');
    const p5 = await intentar((A, B) => A.field_id === B.field_id && `${A.fecha}${A.hora}` !== `${B.fecha}${B.hora}`, 'P5');
    ok(p5, 'P5: misma cancha, distinto horario → permitido (con control de pareja ocupada)');
    if (p5) ok(await consistente(), 'P5: numeración consistente tras cambiar horarios');

    // P6: recargar = persistido y la grilla coincide con la base
    const g6 = await grilla();
    const rows = new Map((await db()).map(p => [p.id, p]));
    ok(todos(g6).every(p => p.instancia.endsWith(`P${rows.get(p.id).orden}`) && p.field_id === rows.get(p.id).field_id), 'P6: tras recargar, la grilla refleja lo guardado (cancha y P de cada partido)');

    // P7: restricciones reales
    const vivos = todos(g6);
    const [x1, x2] = vivos;
    const st = await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: x1.id, b: x2.id, posiciones: { [x1.id]: { field_id: x1.field_id, fecha: x1.fecha, hora: '23:59' }, [x2.id]: posiciones(x1, x2)[x2.id] } });
    ok(st.status === 409 && st.data.codigo === 'CONFLICTO', 'P7: posición desactualizada (otro administrador) → 409 CONFLICTO');
    // Pareja ocupada: mover un partido al horario de otro partido de la misma pareja
    let ocup = null;
    for (const a of vivos) for (const b of vivos) {
      if (ocup || a.id === b.id || `${a.fecha}${a.hora}` === `${b.fecha}${b.hora}`) continue;
      const A = rows.get(a.id);
      const choca = [...rows.values()].some(o => o.id !== a.id && o.id !== b.id && o.fecha === b.fecha && String(o.hora).slice(0, 5) === String(b.hora).slice(0, 5)
        && [o.pareja1_id, o.pareja2_id].some(pp => pp && [A.pareja1_id, A.pareja2_id].includes(pp)));
      if (choca) ocup = [a, b];
    }
    const antes7 = JSON.stringify(await db());
    if (ocup) {
      const r = await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: ocup[0].id, b: ocup[1].id, posiciones: posiciones(...ocup) });
      ok(r.status === 409 && r.data.codigo === 'PAREJA_OCUPADA', `P7: una pareja jugando dos partidos a la vez → 409 (${r.data?.codigo})`);
    } else ok(false, 'P7: no se encontró un caso de pareja ocupada');
    ok(JSON.stringify(await db()) === antes7, 'P7: el rechazo no dejó cambios parciales (transacción revertida)');
    ok((await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: x1.id, b: x2.id }, colabU)).status === 403, 'P7: usuario sin acceso al club → 403');

    // P10: resultado cargado + clasificación intactos al reorganizar
    await call('POST', `/torneos/${t.id}/iniciar`);
    const fin = (await grilla()).en_curso.find(x => x.partido).partido;
    const res = await call('PUT', `/torneos/${t.id}/partidos/${fin.id}/resultado`, { sets: [[4, 2]] });
    ok(res.status === 200, `P10: se carga un resultado (${res.status} ${res.data?.message || ''})`);
    const tabla = async () => JSON.stringify((await call('GET', `/torneos/${t.id}/fixture?categoria_id=${rows.get(fin.id).categoria_id}:femenino`)).data.zonas.map(z => z.tabla));
    const tablaAntes = await tabla();
    const resAntes = JSON.stringify(await m.TorneoResultado.findAll({ where: { partido_id: fin.id }, raw: true }));
    const otro = todos(await grilla()).find(p => p.intercambiable && p.id !== fin.id);
    const rf = await call('POST', `/torneos/${t.id}/grilla/intercambiar`, { a: fin.id, b: otro.id, posiciones: posiciones(todos(await grilla()).find(p => p.id === fin.id), otro) });
    ok(rf.status === 409 && rf.data.codigo === 'FINALIZADO', 'P7/P10: un partido finalizado no se mueve → 409 FINALIZADO');
    const p10 = await intentar((A, B) => A.zona_id === rows.get(fin.id).zona_id && B.zona_id === A.zona_id && A.id !== fin.id && B.id !== fin.id, 'P10');
    ok(p10, 'P10: se reorganiza la zona que ya tiene un resultado');
    ok(await tabla() === tablaAntes, 'P10: la tabla de posiciones de la zona no cambia');
    ok(JSON.stringify(await m.TorneoResultado.findAll({ where: { partido_id: fin.id }, raw: true })) === resAntes, 'P10: el resultado cargado no cambia');
    ok(await consistente(), 'P10: numeración consistente (incluye al partido finalizado)');

    // Integridad global
    ok(fijo(await db()) === estructura, 'mismos ids, parejas, zonas, categorías y vínculos: no se duplicó ni eliminó nada');
    ok(JSON.stringify(await m.TorneoPareja.findAll({ where: { torneo_id: t.id }, order: [['id', 'ASC']], raw: true })) === parejasAntes, 'parejas intactas');
    const audit = await m.TorneoReprogramacion.count({ where: { torneo_id: t.id, motivo: { [require('sequelize').Op.like]: 'Intercambio en la grilla%' } } });
    ok(audit >= 10, `cada intercambio queda auditado (${audit} registros)`);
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
    for (const u of [admin, colabU]) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
