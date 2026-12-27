'use strict';
/**
 * controllers/torneoOrganizadoresController.js
 * Login de organizadores + CRUD (solo lo administra el club).
 */
const bcrypt = require('bcryptjs');
const { TorneoOrganizador, Complex, Collaborator, sequelize } = require('../models');
const { signOrganizador } = require('../middlewares/torneoAuth');

const USUARIO_RE = /^[a-z0-9._-]{4,80}$/;

// ── POST /api/torneos/organizador/login ───────────────────────
async function login(req, res) {
  try {
    const usuario = String(req.body?.usuario || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const org = await TorneoOrganizador.scope('withPassword').findOne({ where: { usuario } });
    if (!org || !org.activo || !(await bcrypt.compare(password, org.password))) {
      return res.status(401).json({ message: 'Usuario o contraseña incorrectos' });
    }
    const club = await Complex.findByPk(org.id_tenant, { attributes: ['id', 'nombre', 'ciudad'] });
    res.json({
      token: signOrganizador(org),
      organizador: { id: org.id, nombre: org.nombre, usuario: org.usuario, id_tenant: org.id_tenant },
      club,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

// ── GET /api/torneos/club/:complexId/organizador/me ───────────
async function me(req, res) {
  if (!req.organizador) return res.status(400).json({ message: 'No es una sesión de organizador' });
  const club = await Complex.findByPk(req.clubId, { attributes: ['id', 'nombre', 'ciudad'] });
  res.json({ organizador: req.organizador, club });
}

// ── Complejos que el administrador puede asignar ──────────────
/**
 * Relación existente: torneo_organizadores.id_tenant (un organizador pertenece a UN complejo; `usuario` es único
 * → no hay asociaciones duplicadas). Ámbito según el rol, igual que requireComplexAccess:
 *  - general_admin: todos los complejos activos.
 *  - complex_admin: los complejos activos de los que es dueño.
 *  - collaborator (con permiso Torneos): los complejos donde es colaborador activo con ese permiso.
 * Los organizadores no gestionan organizadores (requireClubAdmin).
 */
async function complejosAsignables(user) {
  const attrs = ['id', 'nombre', 'ciudad'];
  if (!user) return [];
  if (user.rol === 'general_admin') return Complex.findAll({ where: { activo: true }, attributes: attrs, order: [['nombre', 'ASC']], raw: true });
  if (user.rol === 'complex_admin') return Complex.findAll({ where: { owner_id: user.id, activo: true }, attributes: attrs, order: [['nombre', 'ASC']], raw: true });
  if (user.rol === 'collaborator') {
    const cols = await Collaborator.findAll({ where: { user_id: user.id, activo: true }, attributes: ['complex_id', 'permisos'], raw: true });
    const ids = cols.filter(c => { const p = typeof c.permisos === 'string' ? JSON.parse(c.permisos || '{}') : (c.permisos || {}); return p.torneos; }).map(c => c.complex_id);
    return ids.length ? Complex.findAll({ where: { id: ids, activo: true }, attributes: attrs, order: [['nombre', 'ASC']], raw: true }) : [];
  }
  return [];
}

/** Valida el complejo pedido: debe existir y estar dentro del ámbito del administrador. */
async function complejoAutorizado(req, valor) {
  const id = valor === undefined || valor === null || valor === '' ? req.clubId : Number(valor);
  if (!Number.isInteger(id) || id <= 0) throw Object.assign(new Error('Complejo deportivo inválido.'), { status: 400 });
  const lista = await complejosAsignables(req.user);
  if (lista.some(c => c.id === id)) return id;
  const existe = await Complex.count({ where: { id } });
  throw Object.assign(new Error(existe ? 'No tenés autorización para asignar ese complejo.' : 'El complejo seleccionado no existe.'), { status: existe ? 403 : 404 });
}

const conComplejo = async (rows) => {
  const clubs = await Complex.findAll({ where: { id: [...new Set(rows.map(r => r.id_tenant))] }, attributes: ['id', 'nombre', 'ciudad'], raw: true });
  return rows.map(r => ({ ...r.toJSON(), complejo: clubs.find(c => c.id === r.id_tenant) || null }));
};

/** GET /organizadores/complejos — complejos asignables (selector "Complejo deportivo"). */
async function complejos(req, res) {
  try { res.json({ complejos: await complejosAsignables(req.user), actual: req.clubId }); } catch (err) { res.status(500).json({ message: err.message }); }
}

// ── CRUD (/api/torneos/club/:complexId/organizadores) ─────────
/** Sin parámetros: los del club (comportamiento previo). ?todos=1: los de todos los complejos que gestiona; ?complejo_id= filtra. */
async function list(req, res) {
  try {
    let ids = [req.clubId];
    if (req.query.todos === '1' || req.query.complejo_id) {
      const permitidos = (await complejosAsignables(req.user)).map(c => c.id);
      ids = req.query.complejo_id ? permitidos.filter(id => id === Number(req.query.complejo_id)) : permitidos;
    }
    const rows = ids.length ? await TorneoOrganizador.findAll({ where: { id_tenant: ids }, order: [['nombre', 'ASC']] }) : [];
    res.json(await conComplejo(rows));
  } catch (err) { res.status(500).json({ message: err.message }); }
}

/** Organizador dentro del ámbito del administrador (su club o cualquier complejo que gestione). */
async function cargarGestionable(req) {
  const org = await TorneoOrganizador.findByPk(req.params.id);
  if (!org) return null;
  if (org.id_tenant === req.clubId) return org;
  return (await complejosAsignables(req.user)).some(c => c.id === org.id_tenant) ? org : null;
}

function validar(body, { parcial = false } = {}) {
  const out = {};
  if (body.usuario !== undefined || !parcial) {
    const u = String(body.usuario || '').trim().toLowerCase();
    if (!USUARIO_RE.test(u)) throw Object.assign(new Error('Usuario: 4 a 80 caracteres (letras, números, . _ -).'), { status: 400 });
    out.usuario = u;
  }
  if (body.password !== undefined && body.password !== '' || !parcial) {
    if (String(body.password || '').length < 6) throw Object.assign(new Error('La contraseña debe tener al menos 6 caracteres.'), { status: 400 });
    out.password = body.password;
  }
  if (body.nombre !== undefined) out.nombre = String(body.nombre).trim() || null;
  if (body.whatsapp !== undefined) out.whatsapp = String(body.whatsapp).replace(/\D/g, '') || null;
  if (body.activo !== undefined) out.activo = Boolean(body.activo);
  // Permisos granulares (reprogramar, editar plantel…); null = todos
  if (body.permisos !== undefined) out.permisos = body.permisos === null ? null : require('../services/torneos/torneoPermisos').normalizar(body.permisos);
  return out;
}

async function create(req, res) {
  try {
    const data = validar(req.body);
    const idTenant = await complejoAutorizado(req, req.body?.complejo_id);   // nunca se confía en el frontend
    data.password = await bcrypt.hash(data.password, 10);
    // Alta + asociación en una sola transacción: si algo falla no queda un usuario a medias
    const org = await sequelize.transaction(async (t) => {
      if (await TorneoOrganizador.count({ where: { usuario: data.usuario }, transaction: t, lock: t.LOCK.UPDATE })) throw Object.assign(new Error('Ese usuario ya existe.'), { status: 409 });
      return TorneoOrganizador.create({ ...data, id_tenant: idTenant }, { transaction: t });
    });
    res.status(201).json((await conComplejo([await TorneoOrganizador.findByPk(org.id)]))[0]);
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') return res.status(409).json({ message: 'Ese usuario ya existe.' });
    res.status(err.status || 500).json({ message: err.message });
  }
}

async function update(req, res) {
  try {
    const org = await cargarGestionable(req);
    if (!org) return res.status(404).json({ message: 'Organizador no encontrado' });
    const data = validar(req.body, { parcial: true });
    // Cambio de complejo: solo hacia un complejo autorizado. Los torneos que creó conservan su creador (no se tocan).
    if (req.body?.complejo_id !== undefined && Number(req.body.complejo_id) !== org.id_tenant) data.id_tenant = await complejoAutorizado(req, req.body.complejo_id);
    if (data.password) data.password = await bcrypt.hash(data.password, 10);
    await org.update(data);
    res.json((await conComplejo([await TorneoOrganizador.findByPk(org.id)]))[0]);
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') return res.status(409).json({ message: 'Ese usuario ya existe.' });
    res.status(err.status || 500).json({ message: err.message });
  }
}

async function remove(req, res) {
  const org = await cargarGestionable(req);
  if (!org) return res.status(404).json({ message: 'Organizador no encontrado' });
  await org.destroy();
  res.json({ ok: true });
}

module.exports = { login, me, list, create, update, remove, complejos, complejosAsignables };
