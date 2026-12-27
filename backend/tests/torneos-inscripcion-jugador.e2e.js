/**
 * tests/torneos-inscripcion-jugador.e2e.js — Inscripción por enlace compartido, cuentas de jugador
 * (credencial temporal = DNI), inscripción obligatoria por pareja, "Cambiar jugador" (solo admin,
 * auditado) y portal "MIS TORNEOS" multi-complejo de solo lectura.
 *   npm run test:torneos:inscripcion-jugador
 * Crea clubes, usuarios y jugadores temporales y los borra al final (no toca datos reales).
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
process.env.TORNEO_PUSH_JOBS = '0';

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };

(async () => {
  const jwt = require('jsonwebtoken');
  const bcrypt = require('bcryptjs');
  const app = require('../src/app');
  const m = require('../src/models');
  const { _reset } = require('../src/middlewares/rateLimit');
  const server = app.listen(0);
  const root = `http://127.0.0.1:${server.address().port}/api`;
  const s = Date.now();
  const sfx = String(s % 100000).padStart(5, '0');
  const dniN = (k) => String(70000000 + (s % 100000) * 10 + k);
  const DNIS = Array.from({ length: 10 }, (_, k) => dniN(k));
  const mkU = (nombre, rol) => m.User.create({ nombre, apellido: 'Insc', email: `insc-${nombre}-${s}@test.local`, password: 'x', rol, activo: true });
  const duenio = await mkU('Duenio', 'complex_admin');
  const duenio2 = await mkU('Duenio2', 'complex_admin');
  const googleU = await mkU('Google', 'player');
  const club = await m.Complex.create({ nombre: `INSC TEST ${s}`, direccion: 'x', owner_id: duenio.id, activo: true });
  const club2 = await m.Complex.create({ nombre: `INSC TEST B ${s}`, direccion: 'x', owner_id: duenio2.id, activo: true });
  const canchas = [];
  for (const c of [club, club2]) for (let i = 1; i <= 2; i++) canchas.push(await m.Field.create({ complex_id: c.id, nombre: `Cancha ${i}`, deporte: 'padel', activa: true }));
  const tk = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const req = async (method, url, body, token) => {
    const r = await fetch(`${root}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null), text: '' };
  };
  const admin = (u, cl, method, p, body) => req(method, `/torneos/club/${cl.id}${p}`, body, tk(u));
  const ids = [];
  let n = 0;
  const jug = (cat) => { n++; return { nombre: `Rel${n}`, dni: String(61000000 + (s % 1000) * 100 + n), whatsapp: `549381${sfx}${String(n).padStart(2, '0')}`, email: `insc${n}-${s}@test.local`, categoria: cat, genero: 'masculino' }; };
  const DIA = '2027-12-21';
  const franja = [{ fecha: null, desde: '09:00', hasta: '20:00' }];
  const crear = async (u, cl, nombre, extra = {}) => {
    const liga = (await admin(u, cl, 'POST', '/ligas', { nombre: `Liga ${nombre}` })).data;
    const r = await admin(u, cl, 'POST', '/torneos', { nombre, liga_id: liga.id, categorias: [7], generos: ['masculino'], tipo: 'unico', formato: 'relampago_rr', fecha_inicio: DIA, fecha_fin: DIA, cupo_parejas: 20, parejas_por_zona: 4, clasifican_por_zona: 2, duracion_partido: 30, descanso_minimo: 0, ...extra });
    if (r.status !== 201) throw new Error(`crear ${nombre}: ${r.status} ${r.data?.message}`);
    ids.push(r.data.id);
    await admin(u, cl, 'PUT', `/torneos/${r.data.id}/canchas`, { canchas: canchas.filter(c => c.complex_id === cl.id).map(c => ({ field_id: c.id, disponibilidad_horaria: franja })) });
    await admin(u, cl, 'PUT', `/torneos/${r.data.id}/estado`, { estado: 'inscripcion' });
    return r.data;
  };
  const P = (method, url, body, token) => req(method, `/player${url}`, body, token);
  const sesion = async (dni, pass) => (await P('POST', '/auth/login', { dni, password: pass })).data?.token;
  const inscribir = (token, t, companero, extra = {}) => P('POST', `/torneos/${t.id}/inscripcion`, { categoria_id: 7, genero: 'masculino', horarios_preferidos: franja, companero, ...extra }, token);

  try {
    const t1 = await crear(duenio, club, `Torneo Enlace ${sfx}`);
    const t2 = await crear(duenio2, club2, `Copa Otro Complejo ${sfx}`, { categorias: [5] });

    // ── P1: enlace compartido → estado público de la inscripción ──
    const e1 = await req('GET', `/torneos/public/${t1.id}/inscripcion`);
    ok(e1.status === 200 && e1.data.abierta && e1.data.divisiones.some(d => d.clave === '7:masculino'), 'P1: el enlace informa inscripción ABIERTA con sus divisiones');
    ok((await req('GET', '/torneos/public/abc/inscripcion')).status === 404 && (await req('GET', `/torneos/public/${t1.id}%20OR%201=1/inscripcion`)).status === 404, 'P1: id no numérico → 404');

    // ── P2: sin cuenta no hay inscripción (el formulario anónimo quedó retirado) ──
    const anon = await req('POST', `/torneos/public/${t1.id}/inscripciones`, { jugadores: [jug(7), jug(7)], horarios_preferidos: franja });
    ok(anon.status === 401 && anon.data?.codigo === 'REQUIERE_CUENTA_JUGADOR', 'P2: inscripción anónima → 401 REQUIERE_CUENTA_JUGADOR');
    ok((await inscribir(null, t1, { dni: DNIS[1] })).status === 401, 'P2: endpoint de jugador sin sesión → 401');
    ok(await m.TorneoPareja.count({ where: { torneo_id: t1.id } }) === 0, 'P2: no se creó ninguna pareja');

    // ── P3: registro con DNI (credencial temporal = DNI, hasheada) ──
    const reg = await P('POST', '/auth/register', { dni: DNIS[0], nombre: 'Lucas Registro', email: `lucas-${s}@test.local`, telefono: `549381${sfx}90`, genero: 'masculino', categoria: 7 });
    ok(reg.status === 201 && reg.data.token && reg.data.must_change_password === true, 'P3: registro → sesión con cambio de contraseña obligatorio');
    ok(!('password_hash' in reg.data) && !('password' in reg.data) && !/hash|password"/.test(JSON.stringify(jwt.decode(reg.data.token))), 'P3: la respuesta y el token no incluyen contraseñas ni hashes');
    const accA = await m.PlayerAccess.findOne({ where: { dni: DNIS[0] } });
    ok(accA && accA.password_hash !== DNIS[0] && await bcrypt.compare(DNIS[0], accA.password_hash) && accA.origen === 'registro', 'P3: la credencial inicial se guarda hasheada (bcrypt)');

    // ── P4: DNI duplicado ──
    const dup = await P('POST', '/auth/register', { dni: DNIS[0], nombre: 'Otro', genero: 'masculino', categoria: 7 });
    ok(dup.status === 409 && dup.data?.codigo === 'DNI_REGISTRADO', 'P4: registrar un DNI existente → 409');
    ok(await m.PlayerAccess.count({ where: { dni: DNIS[0] } }) === 1, 'P4: sin cuentas duplicadas por DNI');
    ok((await P('POST', '/auth/register', { dni: '12a', nombre: 'X Y', genero: 'masculino', categoria: 7 })).status === 400, 'P4: DNI inválido → 400');

    // ── P5: con la credencial temporal no puede inscribirse hasta cambiarla ──
    let tokA = await sesion(DNIS[0], DNIS[0]);
    const bloq = await inscribir(tokA, t1, { dni: DNIS[1] });
    ok(tokA && bloq.status === 403, 'P5: ingreso con DNI/DNI → debe cambiar la contraseña antes de inscribirse (403)');
    const cambio = await P('POST', '/auth/change-password', { actual: DNIS[0], nueva: 'clave-lucas-1' }, tokA);
    ok(cambio.status === 200 && cambio.data.must_change_password === false, 'P5: cambio a contraseña personal');
    ok(!(await sesion(DNIS[0], DNIS[0])) && (tokA = await sesion(DNIS[0], 'clave-lucas-1')), 'P5: el DNI deja de servir como contraseña; la nueva sí');

    // ── P6: búsqueda del compañero por DNI ──
    const self = await P('GET', `/companero?dni=${DNIS[0]}`, null, tokA);
    ok(self.status === 400, 'P6: buscarse a sí mismo como compañero → 400');
    const nuevo = await P('GET', `/companero?dni=${DNIS[1]}`, null, tokA);
    ok(nuevo.status === 200 && nuevo.data.encontrado === false && nuevo.data.faltan.includes('nombre'), 'P6: compañero no registrado → pide sus datos');
    const conocido = jug(7);   // jugador ya cargado en otro torneo del club (ficha del registro)
    await m.PadelJugador.create({ id_tenant: club.id, dni: DNIS[2], nombre: 'Mateo Conocido', email: `mateo-${s}@test.local`, whatsapp: conocido.whatsapp, genero: 'masculino', categoria_actual: 7 });
    const conoc = await P('GET', `/companero?dni=${DNIS[2]}`, null, tokA);
    ok(conoc.status === 200 && conoc.data.encontrado && conoc.data.nombre === 'Mateo Conocido' && !('email' in conoc.data) && !('telefono' in conoc.data), 'P6: compañero existente → solo nombre/categoría (sin email ni teléfono)');

    // ── P7: la pareja debe ser de 2 jugadores distintos ──
    ok((await inscribir(tokA, t1, { dni: DNIS[0] })).status === 400, 'P7: inscribirse consigo mismo → 400');
    ok((await inscribir(tokA, t1, {})).status === 400, 'P7: sin compañero → 400');
    const sinDatos = await inscribir(tokA, t1, { dni: DNIS[1] });
    ok(sinDatos.status === 400 && sinDatos.data?.campo === 'companero.nombre', 'P7: compañero nuevo sin datos → 400 indicando el campo');

    // ── P8: inscripción de la pareja (compañero nuevo → cuenta invitada con credencial temporal) ──
    const ins = await inscribir(tokA, t1, { dni: DNIS[1], nombre: 'Bruno Invitado', email: `bruno-${s}@test.local`, telefono: `549381${sfx}91`, categoria: 7, genero: 'masculino' });
    ok(ins.status === 201 && ins.data.pareja_id && ins.data.companero.cuenta_creada, 'P8: pareja inscripta (201) y cuenta creada al compañero');
    const pareja1 = await m.TorneoPareja.findByPk(ins.data.pareja_id, { include: [{ model: m.TorneoJugador, as: 'jugadores' }] });
    ok(pareja1.jugadores.length === 2 && pareja1.jugadores.map(j => j.dni).sort().join() === [DNIS[0], DNIS[1]].sort().join(), 'P8: exactamente 2 jugadores: el autenticado + el compañero');
    const accB = await m.PlayerAccess.findOne({ where: { dni: DNIS[1] } });
    ok(accB && accB.must_change_password && accB.origen === 'invitado' && await bcrypt.compare(DNIS[1], accB.password_hash), 'P8: el compañero entra con DNI/DNI temporal y debe cambiarla');
    const audit = await m.TorneoInscripcionEvento.findOne({ where: { torneo_id: t1.id, pareja_id: pareja1.id, accion: 'inscripcion_creada' } });
    ok(audit && /portal/.test(audit.usuario || ''), 'P8: la inscripción queda auditada (origen portal de jugador)');

    // ── P9: duplicados en el mismo torneo ──
    const otraVez = await inscribir(tokA, t1, { dni: DNIS[2] });
    ok(otraVez.status === 409, 'P9: el mismo jugador no puede inscribirse dos veces en el torneo (409)');
    await m.PlayerAccess.update({ must_change_password: false }, { where: { dni: DNIS[1] } });
    const tokB = await sesion(DNIS[1], DNIS[1]);
    const delCompa = await inscribir(tokB, t1, { dni: DNIS[2] });
    ok(delCompa.status === 409, 'P9: el compañero ya inscripto tampoco puede armar otra pareja (409)');

    // ── P10: concurrencia: dos inscripciones simultáneas con el mismo compañero → una sola ──
    const regC = await P('POST', '/auth/register', { dni: DNIS[3], nombre: 'Ciro Conc', email: `ciro-${s}@test.local`, telefono: `549381${sfx}93`, genero: 'masculino', categoria: 7 });
    const regD = await P('POST', '/auth/register', { dni: DNIS[4], nombre: 'Dario Conc', email: `dario-${s}@test.local`, telefono: `549381${sfx}94`, genero: 'masculino', categoria: 7 });
    await m.PlayerAccess.update({ must_change_password: false }, { where: { dni: [DNIS[3], DNIS[4]] } });
    const [rc, rd] = await Promise.all([inscribir(regC.data.token, t1, { dni: DNIS[2] }), inscribir(regD.data.token, t1, { dni: DNIS[2] })]);
    ok([rc.status, rd.status].sort().join() === '201,409', `P10: concurrentes con el mismo compañero → 201 + 409 (${rc.status}, ${rd.status})`);
    const conMateo = await m.TorneoJugador.count({ where: { dni: DNIS[2] }, include: [{ model: m.TorneoPareja, as: 'pareja', where: { torneo_id: t1.id } }] });
    ok(conMateo === 1, 'P10: el compañero quedó en una sola pareja');

    // ── P11: cupos ──
    const tCupo = await crear(duenio, club, `Torneo Cupo ${sfx}`, { cupo_parejas: 2 });
    await admin(duenio, club, 'POST', `/torneos/${tCupo.id}/parejas`, { categoria_id: 7, genero: 'masculino', jugadores: [jug(7), jug(7)], horarios_preferidos: franja, pagado: true });
    ok((await inscribir(tokA, tCupo, { dni: DNIS[2] })).status === 201, 'P11: primera pareja dentro del cupo');
    const lleno = await inscribir(regD.data.token, tCupo, { dni: DNIS[1] });
    ok(lleno.status === 409 && /cupo/i.test(lleno.data?.message || ''), 'P11: sin cupo → 409');
    const eLleno = await req('GET', `/torneos/public/${tCupo.id}/inscripcion`);
    ok(eLleno.data.abierta === false && /cupo/i.test(eLleno.data.motivo), 'P11: el enlace informa "sin cupos"');

    // ── P12: inscripción cerrada → rechaza; al reabrir el mismo enlace vuelve a funcionar ──
    await m.TorneoCategoria.update({ inscripciones_cerradas: true }, { where: { torneo_id: t1.id } });
    const eCerr = await req('GET', `/torneos/public/${t1.id}/inscripcion`);
    ok(eCerr.data.abierta === false, 'P12: enlace → inscripción CERRADA');
    const regE = await P('POST', '/auth/register', { dni: DNIS[5], nombre: 'Emi Cerrada', email: `emi-${s}@test.local`, telefono: `549381${sfx}95`, genero: 'masculino', categoria: 7 });
    await m.PlayerAccess.update({ must_change_password: false }, { where: { dni: DNIS[5] } });
    const cerr = await inscribir(regE.data.token, t1, { dni: DNIS[6], nombre: 'Fede Nuevo', email: `fede-${s}@test.local`, telefono: `549381${sfx}96`, categoria: 7 });
    ok(cerr.status === 409, 'P12: inscripción con la división cerrada → 409');
    ok((await admin(duenio, club, 'POST', `/torneos/${t1.id}/inscripciones/reabrir`, { categoria_id: '7:masculino', motivo: 'Reapertura de prueba' })).status === 200, 'P12: el administrador reabre la inscripción');
    const reab = await inscribir(regE.data.token, t1, { dni: DNIS[6], nombre: 'Fede Nuevo', email: `fede-${s}@test.local`, telefono: `549381${sfx}96`, categoria: 7 });
    ok(reab.status === 201 && (await req('GET', `/torneos/public/${t1.id}/inscripcion`)).data.abierta, 'P12: tras reabrir, el mismo enlace vuelve a inscribir');

    // ── P13: el jugador no puede cambiar de compañero (portal solo lectura + rutas de staff) ──
    const intentos = [
      await P('PUT', `/torneos/${t1.id}/inscripcion`, { companero: { dni: DNIS[7] } }, tokA),
      await P('DELETE', `/torneos/${t1.id}/inscripcion`, null, tokA),
      await P('POST', `/torneos/${t1.id}/inscripcion/cambiar`, {}, tokA),
    ];
    ok(intentos.every(r => r.status === 405), 'P13: modificar/eliminar la pareja desde el portal → 405 (solo lectura)');
    const jA = pareja1.jugadores.find(j => j.dni === DNIS[1]);
    const staff = await req('PUT', `/torneos/club/${club.id}/torneos/${t1.id}/parejas/${pareja1.id}/jugadores/${jA.id}`, { dni: DNIS[7], nombre: 'Intruso' }, tokA);
    ok([401, 403].includes(staff.status), 'P13: el token de jugador no sirve en las rutas del panel');
    ok((await m.TorneoJugador.findByPk(jA.id)).dni === DNIS[1], 'P13: la pareja quedó intacta');

    // ── P14: "Cambiar jugador" (solo admin autorizado, auditado) ──
    const camb = await admin(duenio, club, 'PUT', `/torneos/${t1.id}/parejas/${pareja1.id}/jugadores/${jA.id}`, { dni: DNIS[7], nombre: 'Gonzalo Reemplazo', whatsapp: `549381${sfx}97`, email: `gonza-${s}@test.local`, categoria: 7, genero: 'masculino' });
    ok(camb.status === 200, 'P14: el administrador cambia al jugador de la pareja');
    const reg14 = await m.TorneoJugadorCambio.findOne({ where: { torneo_id: t1.id, pareja_id: pareja1.id, jugador_id: jA.id }, order: [['id', 'DESC']] });
    ok(reg14 && reg14.datos_anteriores.dni === DNIS[1] && reg14.datos_nuevos.dni === DNIS[7] && reg14.usuario && (reg14.created_at || reg14.createdAt), 'P14: auditoría con admin, fecha, torneo, pareja, jugador anterior y nuevo');
    const ev14 = await m.TorneoInscripcionEvento.findOne({ where: { torneo_id: t1.id, pareja_id: pareja1.id, accion: 'inscripcion_modificada' }, order: [['id', 'DESC']] });
    ok(ev14 && ev14.categoria_id === 7 && ev14.detalle?.antes?.dni === DNIS[1] && ev14.detalle?.despues?.dni === DNIS[7], 'P14: evento de inscripción con categoría y antes/después');

    // ── P15: con zonas armadas el cambio se bloquea ──
    for (let i = 0; i < 2; i++) await admin(duenio, club, 'POST', `/torneos/${t1.id}/parejas`, { categoria_id: 7, genero: 'masculino', jugadores: [jug(7), jug(7)], horarios_preferidos: franja, pagado: true });
    const zon = await admin(duenio, club, 'POST', `/torneos/${t1.id}/zonas/generar`, { notificar: false, categoria_id: '7:masculino' });
    ok(zon.status === 200, 'P15: el administrador arma las zonas');
    const jB = (await m.TorneoJugador.findAll({ where: { pareja_id: pareja1.id } })).find(j => j.dni === DNIS[0]);
    const bloqZ = await admin(duenio, club, 'PUT', `/torneos/${t1.id}/parejas/${pareja1.id}/jugadores/${jB.id}`, { dni: DNIS[8], nombre: 'Tarde Reemplazo' });
    ok(bloqZ.status === 409, 'P15: con zonas armadas no se cambia al jugador (409)');
    const postZ = await inscribir(regC.data.token, t1, { dni: DNIS[9], nombre: 'Tardio X', email: `tardio-${s}@test.local`, telefono: `549381${sfx}99`, categoria: 7 });
    ok(postZ.status === 409, 'P15: con zonas armadas el enlace ya no inscribe');

    // ── P16: Google → vincular cuenta a un DNI ──
    const appTok = tk(googleU);
    const g0 = await P('POST', '/auth/google', { app_token: appTok });
    ok(g0.status === 428 && g0.data.codigo === 'REQUIERE_DNI', 'P16: Google sin DNI vinculado → pide DNI');
    const gAjeno = await P('POST', '/auth/google', { app_token: appTok, dni: DNIS[0] });
    ok(gAjeno.status === 428 && gAjeno.data.codigo === 'REQUIERE_CLAVE', 'P16: DNI con cuenta → exige su contraseña (no se toma un DNI ajeno)');
    ok((await P('POST', '/auth/google', { app_token: appTok, dni: DNIS[0], password: 'mala' })).status === 401, 'P16: contraseña incorrecta → 401');
    ok((await P('POST', '/auth/google', { app_token: 'x.y.z', dni: DNIS[8] })).status === 401, 'P16: token de Google inválido → 401');
    const gNuevo = await P('POST', '/auth/google', { app_token: appTok, dni: DNIS[8], genero: 'masculino', categoria: 6 });
    ok(gNuevo.status === 200 && gNuevo.data.token && !gNuevo.data.must_change_password, 'P16: DNI nuevo → cuenta de jugador vinculada a Google');
    const gOtra = await P('POST', '/auth/google', { app_token: appTok });
    ok(gOtra.status === 200 && jwt.decode(gOtra.data.token).dni === DNIS[8], 'P16: el siguiente ingreso con Google entra directo');

    // ── P17: MIS TORNEOS (participados) ──
    const mios = await P('GET', '/explorar?participacion=mios', null, tokA);
    ok(mios.status === 200 && mios.data.items.some(t => t.id === t1.id && t.participa) && mios.data.items.every(t => t.participa), 'P17: "Mis torneos" lista solo los torneos donde participa (con indicador)');
    const slot = mios.data.items.find(t => t.id === t1.id);
    ok(slot.nombre && slot.club?.nombre && slot.fecha_inicio && slot.estado && Array.isArray(slot.categorias), 'P17: cada slot trae nombre, complejo, fecha, estado y categorías');

    // ── P18: torneos de TODOS los complejos + filtros ──
    const todos = await P('GET', `/explorar?q=${encodeURIComponent(sfx)}&limit=48`, null, tokA);
    ok(todos.data.items.some(t => t.id === t2.id && !t.participa && t.inscripcion_abierta) && todos.data.items.some(t => t.id === t1.id), 'P18: ve torneos públicos de otros complejos (sin participar)');
    ok(todos.data.clubes.some(c => c.id === club2.id), 'P18: lista de complejos para filtrar');
    const fClub = await P('GET', `/explorar?club_id=${club2.id}&q=${sfx}`, null, tokA);
    ok(fClub.data.items.length && fClub.data.items.every(t => t.club.id === club2.id), 'P18: filtro por complejo');
    const fCat = await P('GET', `/explorar?categoria=5&q=${sfx}`, null, tokA);
    ok(fCat.data.items.some(t => t.id === t2.id) && !fCat.data.items.some(t => t.id === t1.id), 'P18: filtro por categoría');
    const fEst = await P('GET', `/explorar?estado=zonas&q=${sfx}`, null, tokA);
    ok(fEst.data.items.some(t => t.id === t1.id) && fEst.data.items.every(t => t.estado === 'zonas'), 'P18: filtro por estado');
    const fQ = await P('GET', `/explorar?q=${encodeURIComponent('Copa Otro Complejo ' + sfx)}`, null, tokA);
    ok(fQ.data.items.length === 1 && fQ.data.items[0].id === t2.id, 'P18: búsqueda por nombre');
    ok((await P('GET', `/explorar?q=${encodeURIComponent("%' OR 1=1 --")}`, null, tokA)).data.items.length === 0, 'P18: la búsqueda escapa comodines / inyección');

    // ── P19: solo lectura y detalle ──
    ok((await P('POST', '/explorar', {}, tokA)).status === 405, 'P19: escribir en /explorar → 405');
    const det = await P('GET', `/tournament/${t1.id}`, null, tokA);
    ok(det.status === 200, 'P19: detalle completo del torneo en que participa (zonas, llaves, partidos)');
    ok((await req('GET', `/torneos/public/${t2.id}`)).status === 200 && (await req('GET', `/torneos/public/${t2.id}/fixture`)).status === 200, 'P19: los demás torneos se consultan en su página pública de solo lectura');
    ok((await P('GET', '/explorar')).status === 401, 'P19: MIS TORNEOS exige sesión de jugador');

    // ── P20: límite de intentos (rate limiting) ──
    _reset();
    const rs = [];
    for (let i = 0; i < 11; i++) rs.push((await P('POST', '/auth/register', { dni: 'x' })).status);
    ok(rs.slice(0, 10).every(x => x === 400) && rs[10] === 429, 'P20: registro: el intento 11 en la ventana → 429');
    _reset();
    const rb = [];
    for (let i = 0; i < 31; i++) rb.push((await P('GET', `/companero?dni=${DNIS[2]}`, null, tokA)).status);
    ok(rb[30] === 429, 'P20: búsqueda de compañeros limitada (429)');
    _reset();
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    const svc = require('../src/services/torneos/torneoService');
    for (const id of ids) { const t = await m.Torneo.findByPk(id); if (t) await svc.eliminarTorneo(t).catch(e => console.error('limpieza', e.message)); }
    await m.PlayerTournamentIndex.destroy({ where: { dni: DNIS } }).catch(() => {});
    await m.PlayerAccessLog.destroy({ where: { dni: DNIS } }).catch(() => {});
    await m.PlayerAccess.destroy({ where: { dni: DNIS } }).catch(() => {});
    await m.PadelJugador.destroy({ where: { id_tenant: [club.id, club2.id] } });
    await m.TorneoLiga.destroy({ where: { id_tenant: [club.id, club2.id] } }).catch(() => {});
    await m.TimeSlot.destroy({ where: { field_id: canchas.map(c => c.id) } });
    await m.Field.destroy({ where: { id: canchas.map(c => c.id) } });
    await m.sequelize.query('DELETE FROM complexes WHERE id IN (?, ?)', { replacements: [club.id, club2.id] }).catch(() => {});
    for (const u of [duenio, duenio2, googleU]) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
