'use strict';
/**
 * services/playerInscripcionService.js — Inscripción por enlace compartido y "MIS TORNEOS".
 *
 * Identidad única del jugador: player_access (Portal de Jugador, por DNI). No se crea otro sistema
 * de usuarios: el registro nuevo, la cuenta "invitada" del compañero y el ingreso con Google
 * terminan siempre en una fila de player_access.
 *
 * Credencial inicial: usuario = DNI y contraseña = DNI, solo como credencial TEMPORAL
 * (bcrypt, must_change_password = true → el portal obliga a cambiarla en el primer ingreso).
 * Nunca se devuelve una contraseña ni se pone el DNI en URLs.
 *
 * Inscripción: SIEMPRE por pareja (el jugador autenticado + un compañero distinto). Reutiliza
 * torneoService.inscribirPareja: transacción con lock del torneo (cupo y concurrencia), divisiones
 * abiertas, duplicados por DNI/email/teléfono, categoría y género. Una vez confirmada, el jugador
 * no puede cambiar de compañero: solo el administrador desde "Editar plantel" (auditado).
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { Op } = require('sequelize');
const m = require('../models');
const portal = require('./playerPortalService');
const torneoSvc = require('./torneos/torneoService');
const inscr = require('./torneos/inscripcionesService');
const dv = require('./torneos/divisiones');

const { PlayerAccess, PadelJugador, TorneoJugador, Torneo, TorneoCategoria, Complex, User } = m;
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const DNI_RE = /^\d{7,9}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GENEROS = ['masculino', 'femenino'];
const CAMPOS_PERFIL = ['nombre', 'email', 'telefono', 'genero', 'categoria'];

// ── Normalización / validación de datos personales ───────────
function normalizar(body = {}) {
  const out = {};
  if (body.nombre !== undefined) out.nombre = String(body.nombre || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (body.email !== undefined) out.email = inscr.emailLimpio(body.email) || null;
  if (body.telefono !== undefined || body.whatsapp !== undefined) out.telefono = inscr.soloDigitos(body.telefono ?? body.whatsapp) || null;
  if (body.genero !== undefined) out.genero = body.genero || null;
  if (body.categoria !== undefined) out.categoria = body.categoria ? Number.parseInt(body.categoria, 10) : null;
  return out;
}
function validarPerfil(p, quien = 'Tus datos') {
  if (p.nombre !== undefined && p.nombre !== null && p.nombre.length < 3) throw httpError(400, `${quien}: nombre y apellido requeridos.`);
  if (p.email && !EMAIL_RE.test(p.email)) throw httpError(400, `${quien}: email inválido.`);
  if (p.telefono && !/^\d{10,15}$/.test(p.telefono)) throw httpError(400, `${quien}: teléfono inválido (con código de país, ej. 549381...).`);
  if (p.genero && !GENEROS.includes(p.genero)) throw httpError(400, `${quien}: género inválido.`);
  if (p.categoria != null && !(p.categoria >= 1 && p.categoria <= 8)) throw httpError(400, `${quien}: categoría inválida (1ª a 8ª).`);
  return p;
}
const exigirDni = (v, quien = 'DNI') => {
  const dni = portal.limpiarDni(v);
  if (!DNI_RE.test(dni)) throw httpError(400, `${quien} inválido (7 a 9 dígitos, sin puntos).`);
  return dni;
};

/** Datos conocidos de un DNI: cuenta del portal → ficha más reciente en cualquier club → última inscripción. */
async function datosDe(dni) {
  const [acceso, ficha, ultima] = await Promise.all([
    PlayerAccess.findOne({ where: { dni } }),
    PadelJugador.findOne({ where: { dni }, order: [['updated_at', 'DESC']], raw: true }),
    TorneoJugador.findOne({ where: { dni }, order: [['id', 'DESC']], raw: true }),
  ]);
  const pick = (...v) => v.find(x => x !== undefined && x !== null && x !== '') ?? null;
  return {
    acceso,
    nombre: pick(acceso?.nombre, ficha?.nombre, ultima?.nombre),
    email: pick(acceso?.email, ficha?.email, ultima?.email),
    telefono: pick(acceso?.telefono, ficha?.whatsapp, ultima?.whatsapp),
    genero: pick(acceso?.genero, ficha?.genero, ultima?.genero),
    categoria: pick(acceso?.categoria, ficha?.categoria_actual, ultima?.categoria),
  };
}

/** Crea la cuenta del portal con credencial temporal = DNI (hash) y cambio obligatorio. */
async function crearAcceso(dni, perfil, origen, extra = {}) {
  try {
    return await PlayerAccess.create({
      dni, password_hash: await bcrypt.hash(extra.clave ?? dni, 10), must_change_password: extra.must_change_password ?? true,
      origen, user_id: extra.user_id ?? null,
      ...Object.fromEntries(CAMPOS_PERFIL.map(k => [k, perfil[k] ?? null])),
    });
  } catch (e) {
    if (e.name === 'SequelizeUniqueConstraintError') throw httpError(409, 'Ese DNI ya tiene una cuenta. Ingresá con tu DNI y contraseña.', { codigo: 'DNI_REGISTRADO' });
    throw e;
  }
}

// ── Perfil ────────────────────────────────────────────────────
async function perfil(acceso) {
  const d = await datosDe(acceso.dni);
  const p = { dni: acceso.dni, nombre: d.nombre, email: d.email, telefono: d.telefono, genero: d.genero, categoria: d.categoria };
  return { ...p, google: Boolean(acceso.user_id), must_change_password: acceso.must_change_password, completo: Boolean(p.nombre && p.email && p.telefono && p.genero && p.categoria) };
}

async function actualizarPerfil(acceso, body, req) {
  const cambios = validarPerfil(normalizar(Object.fromEntries(CAMPOS_PERFIL.concat('whatsapp').filter(k => body?.[k] !== undefined).map(k => [k, body[k]]))));
  if (Object.keys(cambios).length) await acceso.update(cambios);
  portal.log(req, 'perfil_update', { status: 200 });
  return perfil(acceso);
}

// ── Registro (usuario = DNI, credencial inicial = DNI) ───────
async function registrar(body = {}, req) {
  const dni = exigirDni(body.dni);
  const p = validarPerfil(normalizar(body));
  if (!p.nombre) throw httpError(400, 'Ingresá tu nombre y apellido.');
  if (!p.genero) throw httpError(400, 'Indicá tu género.');
  if (!p.categoria) throw httpError(400, 'Indicá tu categoría.');
  if (await PlayerAccess.count({ where: { dni } })) throw httpError(409, 'Ese DNI ya tiene una cuenta. Ingresá con tu DNI y contraseña.', { codigo: 'DNI_REGISTRADO' });
  const acceso = await crearAcceso(dni, p, 'registro');
  await portal.reconstruirIndice(dni);
  portal.log(req, 'registro', { dni, status: 201 });
  return acceso;
}

// ── Ingreso con Google (cuenta de la app vinculada a un DNI) ──
/**
 * @param {number} userId  usuario de la app autenticado por Google (token de /api/auth/google)
 * @param {{dni?, password?, nombre?, genero?, categoria?, telefono?}} body
 *   - Ya vinculado → sesión directa.
 *   - DNI con cuenta → exige su contraseña (no se puede tomar un DNI ajeno) y vincula.
 *   - DNI sin cuenta → crea la cuenta vinculada (sin credencial DNI: entra con Google).
 */
async function ingresarConUsuario(userId, body = {}, req) {
  const user = await User.findOne({ where: { id: userId, activo: true } });
  if (!user) throw httpError(401, 'Sesión de Google no válida.');
  const vinculado = await PlayerAccess.findOne({ where: { user_id: user.id } });
  if (vinculado) {
    if (!vinculado.activo) throw httpError(403, 'Tu acceso está deshabilitado. Consultá con el club.');
    portal.log(req, 'login_google', { dni: vinculado.dni, status: 200 });
    return vinculado;
  }
  if (!body.dni) throw httpError(428, 'Indicá tu DNI para vincular tu cuenta de Google.', { codigo: 'REQUIERE_DNI' });
  const dni = exigirDni(body.dni);
  const existente = await PlayerAccess.findOne({ where: { dni } });
  if (existente) {
    if (existente.user_id && existente.user_id !== user.id) throw httpError(409, 'Ese DNI ya está vinculado a otra cuenta.');
    if (!body.password) throw httpError(428, 'Ese DNI ya tiene cuenta: ingresá su contraseña para vincularla con Google.', { codigo: 'REQUIERE_CLAVE' });
    const acceso = await portal.login(dni, body.password, req);   // mismos bloqueos por intentos
    await acceso.update({ user_id: user.id, email: acceso.email || user.email });
    return acceso;
  }
  const p = validarPerfil(normalizar({ nombre: body.nombre || `${user.nombre} ${user.apellido}`.trim(), email: user.email, telefono: body.telefono || user.telefono || undefined, genero: body.genero, categoria: body.categoria }));
  if (!p.genero || !p.categoria) throw httpError(428, 'Completá tu género y categoría para crear tu perfil de jugador.', { codigo: 'REQUIERE_PERFIL' });
  // Sin credencial DNI utilizable: clave aleatoria (entra con Google o recupera por email)
  const acceso = await crearAcceso(dni, p, 'google', { clave: crypto.randomBytes(24).toString('hex'), must_change_password: false, user_id: user.id });
  await portal.reconstruirIndice(dni);
  portal.log(req, 'registro_google', { dni, status: 201 });
  return acceso;
}

// ── Compañero ────────────────────────────────────────────────
/** Búsqueda por DNI exacto (sin listados): solo nombre, categoría y género. Nunca email / teléfono. */
async function buscarCompanero(acceso, dniRaw) {
  const dni = exigirDni(dniRaw, 'DNI del compañero');
  if (dni === acceso.dni) throw httpError(400, 'Tu compañero tiene que ser otro jugador.');
  const d = await datosDe(dni);
  const encontrado = Boolean(d.acceso || d.nombre);
  return {
    dni, encontrado, tiene_cuenta: Boolean(d.acceso),
    nombre: d.nombre, categoria: d.categoria, genero: d.genero,
    faltan: encontrado ? ['email', 'telefono', 'categoria'].filter(k => !d[k]) : ['nombre', 'email', 'telefono', 'categoria', 'genero'],
  };
}

// ── Inscripción ──────────────────────────────────────────────
async function torneoInscribible(id) {
  if (!/^\d{1,10}$/.test(String(id))) throw httpError(404, 'Torneo no encontrado');
  const t = await Torneo.findOne({ where: { id, estado: { [Op.notIn]: ['borrador'] }, deporte: 'padel' } });
  if (!t) throw httpError(404, 'Torneo no encontrado');
  return t;
}

/**
 * POST /api/player/torneos/:id/inscripcion
 * body { categoria_id, genero, horarios_preferidos, yo?: {datos faltantes}, companero: { dni, nombre?, email?, telefono?, categoria?, genero? } }
 */
async function inscribirme(acceso, torneoId, body = {}, req) {
  const torneo = await torneoInscribible(torneoId);
  // Jugador 1 = el autenticado (identificado por su sesión, nunca por el body)
  const yoCambios = validarPerfil(normalizar(body.yo || {}), 'Tus datos');
  delete yoCambios.nombre;   // el nombre propio sale del perfil; se corrige en "Mi perfil"
  if (Object.keys(yoCambios).length) await acceso.update(yoCambios);
  const yo = await datosDe(acceso.dni);
  if (body.yo?.nombre && !yo.nombre) { const n = validarPerfil(normalizar({ nombre: body.yo.nombre }), 'Tus datos').nombre; await acceso.update({ nombre: n }); yo.nombre = n; }

  const c = body.companero || {};
  const dniComp = exigirDni(c.dni, 'DNI del compañero');
  if (dniComp === acceso.dni) throw httpError(400, 'Tu compañero tiene que ser otro jugador: no podés inscribirte dos veces.');
  const conocido = await datosDe(dniComp);
  const aporte = validarPerfil(normalizar(c), 'Compañero');
  // Lo ya registrado manda (el compañero no puede ser "renombrado" por quien lo invita); el aporte completa lo que falte
  const comp = Object.fromEntries(CAMPOS_PERFIL.map(k => [k, conocido[k] ?? aporte[k] ?? null]));

  const div = body.genero ? { categoria_id: Number(body.categoria_id), genero: body.genero } : { categoria_id: body.categoria_id };
  const tc = await TorneoCategoria.findOne({ where: { torneo_id: torneo.id, categoria_id: Number(div.categoria_id) || 0, ...(div.genero && { genero: div.genero }) } });
  const generoDiv = tc?.genero || div.genero || torneo.genero;
  const generoDe = (g, i) => (generoDiv === 'mixto' ? g : (g || generoDiv));
  const jugadores = [
    { nombre: yo.nombre, dni: acceso.dni, email: yo.email, whatsapp: yo.telefono, categoria: yo.categoria, genero: generoDe(yo.genero, 0) },
    { nombre: comp.nombre, dni: dniComp, email: comp.email, whatsapp: comp.telefono, categoria: comp.categoria, genero: generoDe(comp.genero, 1) },
  ];
  if (!jugadores[0].nombre) throw httpError(400, 'Completá tu nombre y apellido en tu perfil.', { campo: 'yo.nombre' });
  if (!jugadores[0].categoria) throw httpError(400, 'Indicá tu categoría.', { campo: 'yo.categoria' });
  if (!jugadores[1].nombre) throw httpError(400, 'Indicá nombre y apellido de tu compañero.', { campo: 'companero.nombre' });
  if (!jugadores[1].categoria) throw httpError(400, 'Indicá la categoría de tu compañero.', { campo: 'companero.categoria' });

  const pareja = await torneoSvc.inscribirPareja(torneo, { categoria_id: div.categoria_id, genero: div.genero, jugadores, horarios_preferidos: body.horarios_preferidos }, {
    userId: acceso.user_id || null,
    usuario: { nombre: `Jugador ${yo.nombre} (portal)`.slice(0, 100) },
  });

  // Compañero sin cuenta → se le crea con credencial temporal = su DNI (cambio obligatorio al ingresar)
  let companeroCuenta = false;
  if (!conocido.acceso) {
    try { await crearAcceso(dniComp, comp, 'invitado'); companeroCuenta = true; } catch (e) { if (e.codigo !== 'DNI_REGISTRADO') console.error('[inscripcion-jugador] cuenta compañero:', e.message); }
  }
  await Promise.all([portal.reconstruirIndice(acceso.dni), portal.reconstruirIndice(dniComp)]).catch(() => {});
  await PlayerAccess.update({ indice_actualizado: null }, { where: { dni: [acceso.dni, dniComp] } }).catch(() => {});
  portal.log(req, 'inscripcion', { recurso: 'torneo', recurso_id: torneo.id, status: 201 });
  return {
    pareja_id: pareja.id, estado_pago: pareja.estado_pago, monto: Number(torneo.precio_inscripcion),
    requiere_pago: pareja.estado_pago !== 'pagado', division: dv.nombreDe({ categoria_id: pareja.categoria_id, genero: pareja.genero }),
    companero: { nombre: comp.nombre, cuenta_creada: companeroCuenta },
  };
}

/** Estado de la inscripción para el enlace compartido (público): abierta / cerrada y divisiones abiertas. */
async function estadoEnlace(torneoId) {
  const t = await torneoInscribible(torneoId);
  const cats = await TorneoCategoria.findAll({ where: { torneo_id: t.id }, raw: true });
  const abiertas = cats.filter(c => c.estado === 'pendiente' && !c.inscripciones_cerradas);
  const ocupados = await m.TorneoPareja.count({ where: { torneo_id: t.id, estado_pago: ['pendiente', 'pagado'] } });
  const cupos = Math.max(0, t.cupo_parejas - ocupados);
  const abierta = t.estado === 'inscripcion' && abiertas.length > 0 && cupos > 0;
  return {
    torneo_id: t.id, abierta, cupos_libres: cupos,
    motivo: abierta ? null : (t.estado !== 'inscripcion' || !abiertas.length ? 'La inscripción de este torneo está cerrada.' : 'No quedan cupos disponibles.'),
    divisiones: abiertas.map(c => ({ clave: dv.claveDe(c), categoria_id: c.categoria_id, genero: c.genero, nombre: dv.nombreDe(c) })),
  };
}

// ── MIS TORNEOS: explorar torneos públicos de todos los complejos ──
async function explorar(acceso, q = {}) {
  const v = await portal.visibles(acceso);
  const limit = Math.min(48, Math.max(1, Number(q.limit) || 12));
  const page = Math.max(1, Number(q.page) || 1);
  const where = { estado: { [Op.notIn]: ['borrador'] }, deporte: 'padel' };
  if (q.club_id && /^\d+$/.test(String(q.club_id))) where.id_tenant = Number(q.club_id);
  const ESTADOS = ['inscripcion', 'zonas', 'llaves', 'finalizado', 'cancelado'];
  if (q.estado === 'activos') where.estado = ['inscripcion', 'zonas', 'llaves'];
  else if (ESTADOS.includes(q.estado)) where.estado = q.estado;
  if (q.q) where.nombre = { [Op.like]: `%${String(q.q).trim().slice(0, 60).replace(/[\\%_]/g, '\\$&')}%` };
  const ids = [];
  if (q.participacion === 'mios') ids.push([...v.jugados]);
  if (q.categoria && /^[1-8]$/.test(String(q.categoria))) {
    ids.push((await TorneoCategoria.findAll({ where: { categoria_id: Number(q.categoria) }, attributes: ['torneo_id'], raw: true })).map(r => r.torneo_id));
  }
  if (ids.length) {
    const inter = ids.reduce((a, b) => a.filter(x => b.includes(x)));
    if (!inter.length) return { items: [], total: 0, page, limit, clubes: await clubesConTorneos() };
    where.id = inter;
  }
  const { rows, count } = await Torneo.findAndCountAll({ where, order: [['fecha_inicio', 'DESC'], ['id', 'DESC']], limit, offset: (page - 1) * limit });
  const items = await portal.serialTorneos(rows, v);
  const abiertas = new Set((await TorneoCategoria.findAll({ where: { torneo_id: rows.map(t => t.id), estado: 'pendiente' }, attributes: ['torneo_id', 'inscripciones_cerradas'], raw: true }))
    .filter(r => !r.inscripciones_cerradas).map(r => r.torneo_id));
  return {
    items: items.map(t => ({ ...t, inscripcion_abierta: t.estado === 'inscripcion' && abiertas.has(t.id) })),
    total: count, page, limit, clubes: await clubesConTorneos(),
  };
}
async function clubesConTorneos() {
  const ids = (await Torneo.findAll({ where: { estado: { [Op.notIn]: ['borrador'] }, deporte: 'padel' }, attributes: ['id_tenant'], group: ['id_tenant'], raw: true })).map(r => r.id_tenant);
  return ids.length ? Complex.findAll({ where: { id: ids }, attributes: ['id', 'nombre', 'ciudad'], order: [['nombre', 'ASC']], raw: true }) : [];
}

module.exports = { registrar, perfil, actualizarPerfil, ingresarConUsuario, buscarCompanero, inscribirme, estadoEnlace, explorar, datosDe };
