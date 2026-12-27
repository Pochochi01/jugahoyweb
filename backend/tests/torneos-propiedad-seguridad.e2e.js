/**
 * tests/torneos-propiedad-seguridad.e2e.js — Propiedad de torneos: accesos directos por API y manipulación de ids.
 *   npm run test:torneos:propiedad:seguridad
 *
 * Complementa torneos-propiedad.e2e.js. Usuarios A y B (colaboradores con módulo Torneos) del mismo complejo,
 * un usuario de OTRO complejo y el Administrador General:
 *  - ids de recursos del torneo de B usados bajo la ruta del torneo propio de A (parejas, partidos, zonas, plantel)
 *  - cambiar el creador mandándolo en el body · eliminar el torneo ajeno
 *  - validar tickets y reenviar notificaciones de un torneo ajeno (escrituras a nivel club)
 *  - aislamiento entre complejos · el Administrador General conserva sus permisos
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
  const mk = (nombre, rol) => m.User.create({ nombre, apellido: 'Seg', email: `seg-${nombre}-${s}@test.local`, password: 'x', rol, activo: true });
  const duenio = await mk('Duenio', 'complex_admin'), duenio2 = await mk('Duenio2', 'complex_admin');
  const general = await mk('General', 'general_admin');
  const A = await mk('Ana', 'collaborator'), B = await mk('Beto', 'collaborator');
  const club = await m.Complex.create({ nombre: `SEG TEST ${s}`, direccion: 'x', owner_id: duenio.id, activo: true });
  const otroClub = await m.Complex.create({ nombre: `SEG OTRO ${s}`, direccion: 'x', owner_id: duenio2.id, activo: true });
  const cancha = await m.Field.create({ complex_id: club.id, nombre: 'Pádel 1', deporte: 'padel', activa: true });
  const cancha2 = await m.Field.create({ complex_id: otroClub.id, nombre: 'Pádel 1', deporte: 'padel', activa: true });
  for (const u of [A, B]) await m.Collaborator.create({ complex_id: club.id, user_id: u.id, nombre: u.nombre, activo: true, permisos: { torneos: true } });
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (u, method, p, body, clubId = club.id) => {
    const r = await fetch(`${base}/club/${clubId}${p}`, { method, headers: { Authorization: `Bearer ${tk(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const ids = [];
  const franja = [{ fecha: null, desde: '09:00', hasta: '18:00' }];
  const crear = async (u, nombre) => {
    const liga = (await call(duenio, 'POST', '/ligas', { nombre: `Liga ${nombre}` })).data;
    const r = await call(u, 'POST', '/torneos', { nombre, liga_id: liga.id, categorias: [6], genero: 'masculino', tipo: 'unico', fecha_inicio: '2027-11-10', fecha_fin: '2027-11-11', cupo_parejas: 12, parejas_por_zona: 3, duracion_partido: 60, descanso_minimo: 0 });
    if (r.data?.id) ids.push(r.data.id);
    return r;
  };
  try {
    const rA = await crear(A, 'Torneo A'), rB = await crear(B, 'Torneo B');
    ok(rA.status === 201 && rB.status === 201, 'A y B crean sus torneos');
    const tA = rA.data, tB = rB.data;
    ok(tA.creador?.id === A.id && tB.creador?.id === B.id, 'el creador sale del usuario autenticado');

    // El creador NO se puede fijar ni cambiar desde el body
    const rC = await crear(A, 'Torneo con creador falso');
    const conBody = await call(A, 'POST', '/torneos', { nombre: 'Intento', liga_id: tA.liga_id, categorias: [6], genero: 'masculino', tipo: 'unico', fecha_inicio: '2027-11-10', fecha_fin: '2027-11-11', cupo_parejas: 12, parejas_por_zona: 3, duracion_partido: 60, descanso_minimo: 0, creado_por_tipo: 'usuario', creado_por_id: B.id, creado_por_nombre: 'Beto' });
    if (conBody.data?.id) ids.push(conBody.data.id);
    ok(conBody.status === 201 && conBody.data.creador?.id === A.id, 'crear mandando creado_por_* de otro usuario → el creador sigue siendo quien crea');
    await call(A, 'PUT', `/torneos/${rC.data.id}`, { nombre: 'Torneo con creador falso', creado_por_id: B.id, creado_por_tipo: 'usuario' });
    const recargado = await m.Torneo.findByPk(rC.data.id);
    ok(recargado.creado_por_id === A.id, 'editar mandando creado_por_id no cambia el dueño');

    // Datos del torneo de B: pareja, partido, zona, jugador y ticket
    const pB = await m.TorneoPareja.create({ torneo_id: tB.id, categoria_id: 6, genero: 'masculino', estado_pago: 'pendiente', horarios_preferidos: franja, monto: 0 });
    const jB = await m.TorneoJugador.create({ pareja_id: pB.id, nombre: 'Jugador De Beto', dni: String(63000000 + (s % 100000)), categoria: 6, genero: 'masculino' });
    const zB = await m.TorneoZona.create({ torneo_id: tB.id, nombre: 'A', categoria_id: 6, genero: 'masculino' });
    const mB = await m.TorneoPartido.create({ torneo_id: tB.id, ronda: 'zona', categoria_id: 6, genero: 'masculino', zona_id: zB.id, pareja1_id: pB.id });
    const ticketB = await m.TorneoTicket.create({ jugador_id: jB.id, torneo_id: tB.id, codigo_qr: `SEG-${s}` });
    const fotoB = JSON.stringify(await Promise.all([pB, jB, mB, ticketB].map(x => x.reload().then(r => r.toJSON()))));

    // A usa SU torneo en la URL con ids del torneo de B → nunca toca datos de B
    const pruebas = [
      ['PUT', `/torneos/${tA.id}/parejas/${pB.id}`, { horarios_preferidos: franja }],
      ['PUT', `/torneos/${tA.id}/parejas/${pB.id}/pago`, { estado_pago: 'pagado' }],
      ['PUT', `/torneos/${tA.id}/parejas/${pB.id}/jugadores/${jB.id}`, { nombre: 'Robado' }],
      ['DELETE', `/torneos/${tA.id}/parejas/${pB.id}/jugadores/${jB.id}`],
      ['PUT', `/torneos/${tA.id}/partidos/${mB.id}/resultado`, { sets: [[6, 0], [6, 0]] }],
      ['DELETE', `/torneos/${tA.id}/partidos/${mB.id}/resultado`],
      ['PUT', `/torneos/${tA.id}/partidos/${mB.id}/programacion`, { fecha: '2027-11-10', hora: '10:00' }],
      ['PUT', `/torneos/${tA.id}/zonas/${zB.id}/desempate`, { orden: [pB.id] }],
      ['POST', `/torneos/${tA.id}/grilla/intercambiar`, { partido_a: mB.id, partido_b: mB.id, ids: [mB.id] }],
    ];
    const res = [];
    for (const [met, ruta, body] of pruebas) res.push((await call(A, met, ruta, body)).status);
    ok(res.every(st => st >= 400), `manipular ids de B bajo la ruta del torneo de A → rechazado (${res.join(',')})`);
    const fotoDespues = JSON.stringify(await Promise.all([pB, jB, mB, ticketB].map(x => x.reload().then(r => r.toJSON()))));
    ok(fotoDespues === fotoB, 'los datos del torneo de B quedaron intactos');

    // Escrituras directas sobre el torneo ajeno
    ok((await call(A, 'DELETE', `/torneos/${tB.id}`)).status === 403, 'A no puede eliminar el torneo de B (403)');
    ok((await call(B, 'DELETE', `/torneos/${tA.id}`)).status === 403, 'B no puede eliminar el torneo de A (403)');
    ok((await call(B, 'PUT', `/torneos/${tA.id}`, { nombre: 'Hackeado' })).status === 403, 'B no puede editar el torneo de A (403)');
    ok((await m.Torneo.findByPk(tA.id)).nombre === 'Torneo A', 'el torneo de A no cambió');

    // Escrituras a nivel club sobre recursos de un torneo ajeno
    const tkA = await call(A, 'POST', '/tickets/validar', { codigo: ticketB.codigo_qr });
    ok(tkA.status === 403 && !(await ticketB.reload()).usado_at, `A no puede validar el ticket de un torneo de B (${tkA.status})`);
    const tkB = await call(B, 'POST', '/tickets/validar', { codigo: ticketB.codigo_qr });
    ok(tkB.status === 200 && (await ticketB.reload()).usado_at, 'B sí valida el ticket de su torneo');
    const notif = await m.NotificationLog.create({ dni: jB.dni, nombre: jB.nombre, id_tenant: club.id, titulo: 'Prueba', mensaje: 'x', tipo: 'test', torneo_id: tB.id, estado: 'omitido', dedupe_key: `seg-${s}` });
    const reA = await call(A, 'POST', `/notificaciones/${notif.id}/reenviar`);
    ok(reA.status === 403, `A no puede reenviar notificaciones del torneo de B (${reA.status})`);
    const reB = await call(B, 'POST', `/notificaciones/${notif.id}/reenviar`);
    ok(reB.status === 201, `B sí reenvía las de su torneo (${reB.status})`);

    // Consulta: ambos ven ambos torneos sin errores
    for (const [u, quien] of [[A, 'A'], [B, 'B']]) {
      const lista = (await call(u, 'GET', '/torneos')).data?.torneos || [];
      const vistas = await Promise.all([tA.id, tB.id].flatMap(id => ['', '/parejas', '/partidos', '/fixture'].map(p => call(u, 'GET', `/torneos/${id}${p}`).then(r => r.status))));
      ok([tA.id, tB.id].every(id => lista.some(t => t.id === id)) && vistas.every(st => st === 200), `${quien} ve y consulta los dos torneos (${vistas.join(',')})`);
    }

    // Aislamiento entre complejos: el dueño de otro complejo no ve ni toca este
    const ajeno = await call(duenio2, 'GET', `/torneos/${tA.id}`);
    const ajenoEnSuClub = await call(duenio2, 'GET', `/torneos/${tA.id}`, null, otroClub.id);
    const ajenoBorra = await call(duenio2, 'DELETE', `/torneos/${tA.id}`, null, otroClub.id);
    ok(ajeno.status >= 400 && ajenoEnSuClub.status === 404 && ajenoBorra.status === 404, `otro complejo: sin acceso al torneo (${ajeno.status}, ${ajenoEnSuClub.status}, ${ajenoBorra.status})`);
    ok(!((await call(duenio2, 'GET', '/torneos', null, otroClub.id)).data?.torneos || []).some(t => t.id === tA.id), 'otro complejo: no lo ve en su listado');

    // El Administrador General conserva sus permisos
    ok((await call(general, 'PUT', `/torneos/${tB.id}`, { nombre: 'Torneo B (soporte)' })).status === 200, 'el Administrador General sigue pudiendo modificar cualquier torneo');
  } catch (err) {
    console.error(err); ok(false, `excepción: ${err.message}`);
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    await m.NotificationLog.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PadelJugador.destroy({ where: { id_tenant: club.id } });
    await m.TorneoLiga.destroy({ where: { id_tenant: club.id } }).catch(() => {});
    await m.Collaborator.destroy({ where: { complex_id: club.id } });
    await m.TimeSlot.destroy({ where: { field_id: [cancha.id, cancha2.id] } }).catch(() => {});
    await m.Field.destroy({ where: { id: [cancha.id, cancha2.id] } }).catch(() => {});
    await m.sequelize.query('DELETE FROM complexes WHERE id IN (?)', { replacements: [[club.id, otroClub.id]] }).catch(() => {});
    for (const u of [duenio, duenio2, general, A, B]) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
