/**
 * tests/torneos-dni-provisional.e2e.js — Inscripción de parejas sin DNI: identificador provisional (club TEMPORAL).
 *
 *   npm run test:torneos:dni-provisional
 *
 * Ambos DNI · uno vacío (jugador 1 o 2) · ambos vacíos · números distintos y en el rango reservado · detección de
 * números ocupados · inscripciones simultáneas (índice único + savepoint) · persistencia y consulta posterior ·
 * misma persona en otro torneo conserva su identificador · reemplazo por el DNI real desde el plantel ·
 * una inscripción que falla no deja jugadores ni parejas a medias · el provisional no habilita el portal.
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
process.env.TORNEO_PUSH_JOBS = '0';

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };

(async () => {
  const jwt = require('jsonwebtoken');
  const crypto = require('crypto');
  const app = require('../src/app');
  const m = require('../src/models');
  const prov = require('../src/services/torneos/dniProvisional');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/torneos`;
  const s = Date.now();
  const sfx = String(s % 100000).padStart(5, '0');
  const admin = await m.User.create({ nombre: 'Ana', apellido: 'Admin', email: `dp-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
  const club = await m.Complex.create({ nombre: `DP TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true });
  const c1 = await m.Field.create({ complex_id: club.id, nombre: 'Pádel 1', deporte: 'padel', activa: true });
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body) => {
    const r = await fetch(`${base}/club/${club.id}${path}`, { method, headers: { Authorization: `Bearer ${tk(admin)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const dni = (n) => String(52000000 + (s % 10000) * 10 + n);
  const tel = (n) => `549381${sfx}${String(n).padStart(2, '0')}`;
  const jug = (n, extra = {}) => ({ nombre: `Jugador${n} Sindni${sfx}`, dni: dni(n), whatsapp: tel(n), email: `dp${n}-${s}@test.local`, categoria: 6, genero: 'masculino', ...extra });
  const sinDni = (n) => jug(n, { dni: '' });
  const franja = [{ fecha: null, desde: '08:00', hasta: '23:59' }];
  const torneos = [];
  const randomIntOriginal = crypto.randomInt;
  try {
    const liga = (await call('POST', '/ligas', { nombre: 'Liga DNI' })).data;
    const crearTorneo = async (nombre) => {
      const t = (await call('POST', '/torneos', { nombre, liga_id: liga.id, categorias: [6], genero: 'masculino', tipo: 'unico', fecha_inicio: '2027-02-15', fecha_fin: '2027-02-16', cupo_parejas: 40, parejas_por_zona: 3, duracion_partido: 60, descanso_minimo: 0 })).data;
      torneos.push(t.id);
      await call('PUT', `/torneos/${t.id}/canchas`, { canchas: [{ field_id: c1.id, disponibilidad_horaria: franja }] });
      await call('PUT', `/torneos/${t.id}/estado`, { estado: 'inscripcion' });
      return t;
    };
    const t = await crearTorneo('Copa sin DNI');
    const alta = (a, b, torneoId = t.id) => call('POST', `/torneos/${torneoId}/parejas`, { jugadores: [a, b], horarios_preferidos: franja, pagado: true });
    const dnis = (r) => (r.data?.jugadores || []).map(j => j.dni);

    // 1) Ambos DNI: igual que antes
    const r1 = await alta(jug(1), jug(2));
    ok(r1.status === 201 && dnis(r1).sort().join() === [dni(1), dni(2)].sort().join(), `ambos DNI: se guardan exactamente los ingresados (${r1.status} ${r1.data?.message || ''})`);

    // 2) Jugador 1 con DNI, jugador 2 vacío
    const r2 = await alta(jug(3), sinDni(4));
    const j4 = r2.data?.jugadores?.find(j => j.nombre === sinDni(4).nombre);
    ok(r2.status === 201 && r2.data.jugadores.some(j => j.dni === dni(3)) && prov.esProvisional(j4?.dni), `jugador 2 sin DNI → ID provisional ${j4?.dni} (${r2.status} ${r2.data?.message || ''})`);

    // 3) Jugador 1 vacío, jugador 2 con DNI
    const r3 = await alta(sinDni(5), jug(6));
    const j5 = r3.data?.jugadores?.find(j => j.nombre === sinDni(5).nombre);
    ok(r3.status === 201 && r3.data.jugadores.some(j => j.dni === dni(6)) && prov.esProvisional(j5?.dni), 'jugador 1 sin DNI → ID provisional; el DNI del 2 se conserva');

    // 4) Ambos vacíos: dos identificadores distintos
    const r4 = await alta(sinDni(7), sinDni(8));
    const [a, b] = dnis(r4);
    ok(r4.status === 201 && prov.esProvisional(a) && prov.esProvisional(b) && a !== b, `ambos sin DNI → dos IDs distintos (${a}, ${b})`);
    ok([a, b, j4?.dni, j5?.dni].every(d => Number(d) >= prov.RANGO.MIN && Number(d) <= prov.RANGO.MAX && d.length === 9), 'los IDs están en el rango reservado (9 dígitos, empiezan con 9)');

    // Persistencia: torneo_jugadores y padel_jugadores coinciden (mismo registro del club)
    const tj = await m.TorneoJugador.findOne({ where: { dni: a } });
    const pj = await m.PadelJugador.findOne({ where: { id_tenant: club.id, dni: a } });
    ok(tj && pj && tj.jugador_id === pj.id && pj.nombre === sinDni(7).nombre, 'persistido en torneo_jugadores y en el registro del club, vinculados');
    const aud = (await call('GET', `/torneos/${t.id}/inscripciones/auditoria`)).data;
    ok(aud.some(x => x.accion === 'inscripcion_creada' && JSON.stringify(x.detalle || {}).includes('dni_provisional')), 'la auditoría marca el ID como provisional');

    // Consulta posterior: la búsqueda lo encuentra con su ID; en otro torneo se reutiliza (no se genera otro)
    const sug = (await call('GET', `/torneos/${t.id}/jugadores/buscar?q=Jugador7`)).data || [];
    ok(sug.some(x => x.dni === a), 'la búsqueda de jugadores devuelve el ID provisional guardado');
    const t2 = await crearTorneo('Copa sin DNI 2');
    const r5 = await alta(sinDni(7), jug(9), t2.id);
    ok(r5.status === 201 && dnis(r5).includes(a), `la misma persona en otro torneo conserva su ID (${dnis(r5).join(', ')})`);
    ok(await m.PadelJugador.count({ where: { id_tenant: club.id, nombre: sinDni(7).nombre } }) === 1, 'no se duplica el registro del club');

    // Detección de números ocupados: el generador descarta los que ya existen
    const ocupado = a;
    const libre = '912345678';
    const secuencia = [Number(ocupado), Number(ocupado), Number(libre)];
    crypto.randomInt = (min, max) => secuencia.length ? secuencia.shift() : randomIntOriginal(min, max);
    await m.PadelJugador.destroy({ where: { dni: libre } }).catch(() => {});
    const regLibre = await m.sequelize.transaction(tx => prov.registrarJugadorProvisional(club.id, { nombre: 'Detecta Ocupado' }, tx));
    ok(regLibre.dni === libre, `un número ya asignado se descarta y se genera otro (${ocupado} ocupado → ${regLibre.dni})`);

    // Inscripciones simultáneas: dos transacciones reciben el MISMO número; el índice único deja una sola
    const choque = '987654321';
    await m.PadelJugador.destroy({ where: { dni: choque } }).catch(() => {});
    const porLlamada = [];
    crypto.randomInt = (min, max) => { porLlamada.push(1); return porLlamada.length <= 2 ? Number(choque) : randomIntOriginal(min, max); };
    const [x1, x2] = await Promise.all([1, 2].map(n => m.sequelize.transaction(async (tx) => {
      const r = await prov.registrarJugadorProvisional(club.id, { nombre: `Simultaneo ${n}` }, tx);
      await new Promise(res => setTimeout(res, 150));   // mantiene abierta la transacción para forzar el choque
      return r.dni;
    })));
    crypto.randomInt = randomIntOriginal;
    ok(x1 !== x2 && [x1, x2].includes(choque), `concurrencia: mismo número sorteado, IDs finales distintos (${x1}, ${x2})`);

    // Muchas inscripciones en paralelo por la API, todas sin DNI
    const paralelas = await Promise.all([20, 22, 24, 26, 28].map(n => alta(sinDni(n), sinDni(n + 1))));
    const todos = paralelas.flatMap(dnis);
    ok(paralelas.every(r => r.status === 201) && todos.length === 10 && new Set(todos).size === 10, `5 inscripciones simultáneas sin DNI → 10 IDs únicos (${paralelas.map(r => r.status).join(',')})`);

    // Atomicidad: falla después de generar el ID del jugador 1 → no queda nada a medias
    const parejasAntes = await m.TorneoPareja.count({ where: { torneo_id: t.id } });
    const nombreHuerfano = `Huerfano Sindni${sfx}`;
    const rf = await alta(jug(40, { dni: '', nombre: nombreHuerfano }), jug(41, { nombre: `X${'y'.repeat(160)}` }));
    ok(rf.status >= 400, `inscripción inválida rechazada (${rf.status})`);
    ok(await m.PadelJugador.count({ where: { nombre: nombreHuerfano } }) === 0 && await m.TorneoPareja.count({ where: { torneo_id: t.id } }) === parejasAntes,
      'un error durante la inscripción no deja jugadores ni parejas parcialmente registrados');

    // Reemplazo por el DNI real desde el plantel (misma persona: conserva su registro del club)
    const pareja4 = r2.data.id;
    const reemplazo = await call('PUT', `/torneos/${t.id}/parejas/${pareja4}/jugadores/${j4.id}`, { dni: dni(50) });
    const pjDespues = await m.PadelJugador.findByPk(j4.jugador_id);
    ok(reemplazo.status === 200 && pjDespues?.dni === dni(50), `editar: el ID provisional se reemplaza por el DNI real en el mismo registro (${reemplazo.status} ${reemplazo.data?.message || ''})`);
    const tjDespues = await m.TorneoJugador.findByPk(j4.id);
    ok(tjDespues.dni === dni(50) && tjDespues.jugador_id === j4.jugador_id, 'el jugador del torneo queda con el DNI real y el mismo vínculo');
    const dup = await call('PUT', `/torneos/${t.id}/parejas/${r3.data.id}/jugadores/${j5.id}`, { dni: dni(3) });
    ok(dup.status === 409, `reemplazar por un DNI ya inscripto en el torneo → 409 (${dup.data?.message || ''})`);
    const vacio = await call('PUT', `/torneos/${t.id}/parejas/${r3.data.id}/jugadores/${j5.id}`, { dni: '', observaciones: 'sin cambios de DNI' });
    ok(vacio.status === 200 && (await m.TorneoJugador.findByPk(j5.id)).dni === j5.dni, 'editar con DNI vacío conserva el ID existente (no genera otro)');

    // Plantel: alta de un jugador sin DNI en una pareja incompleta
    const sola = await m.TorneoPareja.create({ torneo_id: t.id, categoria_id: 6, genero: 'masculino', estado_pago: 'pendiente', horarios_preferidos: franja, monto: 0 });
    const altaPl = await call('POST', `/torneos/${t.id}/parejas/${sola.id}/jugadores`, sinDni(60));
    ok(altaPl.status === 201 || altaPl.status === 200, `plantel: alta sin DNI aceptada (${altaPl.status} ${altaPl.data?.message || ''})`);
    ok(prov.esProvisional((await m.TorneoJugador.findOne({ where: { pareja_id: sola.id } }))?.dni), 'plantel: el jugador recibe un ID provisional');

    // El ID provisional no habilita el primer ingreso al portal del jugador
    const portal = await require('../src/services/playerPortalService').login(b, b, { headers: {}, ip: '127.0.0.1' }).then(() => 200, e => e.status || 500);
    ok(portal === 401, `portal: no se puede entrar con un ID provisional (${portal})`);
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    crypto.randomInt = randomIntOriginal;
    const svc = require('../src/services/torneos/torneoService');
    for (const id of torneos) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PadelJugador.destroy({ where: { id_tenant: club.id } });
    await m.TorneoLiga.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    await m.TimeSlot.destroy({ where: { field_id: [c1.id] } });
    await m.Field.destroy({ where: { id: [c1.id] } });
    await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [club.id] }).catch(() => {});
    await admin.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
