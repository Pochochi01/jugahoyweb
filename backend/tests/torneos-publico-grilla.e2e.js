/**
 * tests/torneos-publico-grilla.e2e.js — Página pública del torneo (enlace para WhatsApp):
 * lectura sin login, lista blanca de datos, escrituras bloqueadas y aislamiento entre torneos/clubes.
 *   npm run test:torneos:publico:grilla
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
  const admins = [], clubes = [], canchas = [], ids = [];
  for (const k of [1, 2]) {
    const a = await m.User.create({ nombre: 'Pía', apellido: `Pública${k}`, email: `pg${k}-${s}@test.local`, password: 'x', rol: 'complex_admin', activo: true });
    const c = await m.Complex.create({ nombre: `PG TEST ${k} ${s}`, direccion: 'x', owner_id: a.id, activo: true });
    admins.push(a); clubes.push(c);
    for (let i = 1; i <= 2; i++) canchas.push(await m.Field.create({ complex_id: c.id, nombre: `Pádel ${i}`, deporte: 'padel', activa: true }));
  }
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (k, method, path, body) => {
    const r = await fetch(`${base}/club/${clubes[k].id}${path}`, { method, headers: { Authorization: `Bearer ${tk(admins[k])}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  // Visitante: sin token (o con uno inválido, como un navegador con una sesión vencida)
  const anon = async (method, path, body, headers = {}) => {
    const r = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    const txt = await r.text();
    return { status: r.status, txt, data: (() => { try { return JSON.parse(txt); } catch { return null; } })() };
  };
  let n = 0;
  const jug = () => { n++; return { nombre: `Jug${n}`, dni: String(57000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `pg${n}-${s}@test.local`, categoria: 8, genero: 'femenino' }; };
  const franja = [{ fecha: null, desde: '09:00', hasta: '18:00' }];
  const crear = async (k, nombre, parejas) => {
    const liga = (await call(k, 'POST', '/ligas', { nombre: `Liga PG ${k}` })).data;
    const t = (await call(k, 'POST', '/torneos', { nombre, liga_id: liga.id, categorias: [8], generos: ['femenino'], tipo: 'unico', formato: 'relampago_rr', fecha_inicio: '2027-09-11', fecha_fin: '2027-09-11', cupo_parejas: 40, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0 })).data;
    ids.push(t.id);
    const mias = canchas.filter(c => c.complex_id === clubes[k].id);
    await call(k, 'PUT', `/torneos/${t.id}/canchas`, { canchas: mias.map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    if (!parejas) return t;
    await call(k, 'PUT', `/torneos/${t.id}/estado`, { estado: 'inscripcion' });
    for (let i = 0; i < parejas; i++) await call(k, 'POST', `/torneos/${t.id}/parejas`, { categoria_id: 8, genero: 'femenino', jugadores: [jug(), jug()], horarios_preferidos: franja, pagado: true });
    await call(k, 'POST', `/torneos/${t.id}/zonas/generar`, { notificar: false, categoria_id: '8:femenino' });
    return t;
  };
  const partidos = (g) => g.ordenes.flatMap(o => o.celdas.map(c => c.partido)).filter(Boolean);

  try {
    const tA = await crear(0, 'Torneo Público A', 4);
    const tB = await crear(1, 'Torneo Público B', 4);
    const tBorrador = await crear(0, 'Torneo Borrador', 0);
    await call(0, 'POST', `/torneos/${tA.id}/iniciar`);

    // P5 / P6 / P11: sin sesión, acceso directo y "recarga" (misma petición repetida)
    const d = await anon('GET', `/public/${tA.id}`);
    ok(d.status === 200 && d.data.nombre === 'Torneo Público A' && d.data.club?.nombre === clubes[0].nombre, 'P5: detalle del torneo sin login (nombre y complejo organizador)');
    const g1 = await anon('GET', `/public/${tA.id}/grilla`);
    ok(g1.status === 200 && partidos(g1.data).length === 6, `P5: grilla pública sin login (${partidos(g1.data || { ordenes: [] }).length} partidos)`);
    ok(partidos(g1.data).every(p => p.pareja1 && p.pareja2 && p.cancha && p.hora && p.division && p.estado), 'P5: cada partido trae parejas, cancha, horario, división y estado');
    ok(partidos(g1.data).some(p => p.estado === 'en_curso') && g1.data.en_curso.some(x => x.partido), 'P5: estado de los encuentros (EN CURSO) visible');
    const g1b = await anon('GET', `/public/${tA.id}/grilla`, null, { Authorization: 'Bearer token-vencido-o-invalido' });
    ok(g1b.status === 200 && g1b.txt === g1.txt, 'P11: con un token vencido/inválido en el navegador igual responde (sin 401 → sin redirección al login)');
    const fx = await anon('GET', `/public/${tA.id}/fixture`);
    ok(fx.status === 200, 'P5: fixture/llave públicos siguen funcionando');

    // Lista blanca: nada privado en la respuesta
    const dnis = (await m.TorneoJugador.findAll({ include: [{ model: m.TorneoPareja, as: 'pareja', where: { torneo_id: tA.id } }], attributes: ['dni', 'whatsapp', 'email'] }));
    const filtra = dnis.some(j => [j.dni, j.whatsapp, j.email].some(v => v && g1.txt.includes(v)));
    ok(!filtra, 'seguridad: la grilla pública no contiene DNI, WhatsApp ni e-mail de los jugadores');
    ok(!/iniciado_por|"slot"|bloqueado|libre"|habilitado|intercambiable|duracion_partido|"slots"/.test(g1.txt), 'seguridad: no expone usuarios, estados de turnos del complejo ni flags administrativos');
    ok(g1.data.ordenes.every(o => o.celdas.some(c => c.partido)), 'seguridad: solo horarios con partidos (los turnos vacíos revelarían reservas del complejo)');

    // P7: escrituras sin sesión → rechazadas, y nada cambia
    const p = partidos(g1.data).find(x => x.estado === 'en_curso');
    const antes = JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: tA.id }, order: [['id', 'ASC']], raw: true }));
    const intentos = [
      ['PUT', `/club/${clubes[0].id}/torneos/${tA.id}/partidos/${p.id}/resultado`, { sets: [[4, 0]] }],
      ['POST', `/club/${clubes[0].id}/torneos/${tA.id}/grilla/intercambiar`, { a: p.id, b: p.id }],
      ['POST', `/club/${clubes[0].id}/torneos/${tA.id}/grilla/mover`, { partido_id: p.id }],
      ['POST', `/club/${clubes[0].id}/torneos/${tA.id}/grilla/optimizar`, { aplicar: true }],
      ['POST', `/club/${clubes[0].id}/torneos/${tA.id}/grilla/canchas/${p.field_id}/siguiente`],
      ['PUT', `/club/${clubes[0].id}/torneos/${tA.id}/estado`, { estado: 'cancelado' }],
      ['PUT', `/club/${clubes[0].id}/torneos/${tA.id}`, { nombre: 'hackeado' }],
      ['DELETE', `/club/${clubes[0].id}/torneos/${tA.id}`],
      ['POST', `/club/${clubes[0].id}/torneos/${tA.id}/zonas/intercambiar-parejas`, {}],
      ['GET', `/club/${clubes[0].id}/torneos/${tA.id}/grilla`],
    ];
    const rs = [];
    for (const [mt, path, body] of intentos) rs.push((await anon(mt, path, body)).status);
    ok(rs.every(x => x === 401 || x === 403), `P7: endpoints administrativos sin sesión → 401/403 (${rs.join(',')})`);
    const rsInv = [];
    for (const [mt, path, body] of intentos.slice(0, 3)) rsInv.push((await anon(mt, path, body, { Authorization: 'Bearer basura' })).status);
    ok(rsInv.every(x => x === 401 || x === 403), `P7: con token inválido también → 401/403 (${rsInv.join(',')})`);
    const pubW = [];
    for (const mt of ['POST', 'PUT', 'PATCH', 'DELETE']) pubW.push((await anon(mt, `/public/${tA.id}/grilla`, { sets: [[4, 0]] })).status);
    ok(pubW.every(x => x === 404 || x === 405), `P7: la ruta pública de la grilla no acepta escrituras (${pubW.join(',')})`);
    ok(JSON.stringify(await m.TorneoPartido.findAll({ where: { torneo_id: tA.id }, order: [['id', 'ASC']], raw: true })) === antes
      && (await m.Torneo.findByPk(tA.id)).nombre === 'Torneo Público A', 'P7: tras los intentos, partidos y torneo quedaron intactos');

    // P8: un admin carga un resultado → aparece al recargar la página pública
    const rr = await call(0, 'PUT', `/torneos/${tA.id}/partidos/${p.id}/resultado`, { sets: [[4, 2]], avanzar_siguiente: true });
    ok(rr.status === 200, 'P8: resultado cargado por el administrador');
    const g2 = (await anon('GET', `/public/${tA.id}/grilla`)).data;
    const p2 = partidos(g2).find(x => x.id === p.id);
    ok(p2.estado === 'finalizado' && JSON.stringify(p2.resultado?.sets) === '[[4,2]]' && p2.resultado.ganador === 1, 'P8: la página pública muestra FINALIZADO con el resultado 4-2 y el ganador');
    ok(g2.totales.finalizados === 1, 'P8: el avance (partidos jugados) se actualiza');

    // P9: dos torneos, cada enlace muestra solo el suyo
    const gB = (await anon('GET', `/public/${tB.id}/grilla`)).data;
    const idsA = new Set(partidos(g2).map(x => x.id));
    ok(gB.torneo.nombre === 'Torneo Público B' && g2.torneo.nombre === 'Torneo Público A', 'P9: cada enlace muestra su propio torneo');
    ok(partidos(gB).every(x => !idsA.has(x.id)) && gB.canchas.every(c => canchas.find(f => f.id === c.field_id)?.complex_id === clubes[1].id), 'P9: sin partidos ni canchas del otro torneo/club');
    ok((await anon('GET', `/public/${tB.id}`)).data.club?.nombre === clubes[1].nombre, 'P9: el torneo B muestra su propio complejo');

    // P12 / punto 11: no disponibles → mensaje genérico, sin datos
    const nb = await anon('GET', `/public/${tBorrador.id}/grilla`);
    ok(nb.status === 404 && !nb.txt.includes('Borrador'), 'P12: torneo en borrador (no publicado) → 404 sin revelar datos');
    const nx = await anon('GET', '/public/999999999/grilla');
    ok(nx.status === 404, 'P12: identificador inexistente → 404');
    const inj = await anon('GET', `/public/${tA.id}%20OR%201=1/grilla`);
    ok(inj.status === 404 || inj.status === 400, `P12: identificador manipulado → rechazado (${inj.status})`);
    const cross = await anon('GET', `/club/${clubes[1].id}/torneos/${tA.id}/grilla`);
    ok(cross.status === 401 || cross.status === 403, 'P12: el id público no da acceso a rutas privadas (de ningún club)');
    const crossAdmin = await fetch(`${base}/club/${clubes[1].id}/torneos/${tA.id}/grilla`, { headers: { Authorization: `Bearer ${tk(admins[1])}` } });
    ok([403, 404].includes(crossAdmin.status), `multi-tenant: el admin del club B no ve la grilla privada del torneo del club A (${crossAdmin.status})`);
  } catch (e) {
    console.error(e); ok(false, `excepción: ${e.message}`);
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    for (const c of clubes) {
      await m.PadelJugador.destroy({ where: { id_tenant: c.id } });
      await m.TorneoLiga.destroy({ where: { id_tenant: c.id } }).catch(() => {});
    }
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } });
    await m.Field.destroy({ where: { id: canchas.map(c => c.id) } });
    for (const c of clubes) await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [c.id] }).catch(() => {});
    for (const a of admins) await a.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
