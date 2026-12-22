'use strict';
/**
 * services/torneos/torneoPropiedad.js — Permisos por PROPIEDAD del torneo.
 *
 * Regla: todos los usuarios con acceso al módulo Torneos del complejo VEN todos sus torneos, pero solo el
 * CREADOR los modifica. Excepción única: el Administrador General de la plataforma (soporte).
 *
 *  - El creador se guarda al crear (torneos.creado_por_tipo / creado_por_id / creado_por_nombre). Hay dos tablas
 *    de credenciales: users ('usuario') y torneo_organizadores ('organizador').
 *  - Torneos SIN creador (anteriores a la migración 080): nunca se les asigna dueño solos. Mientras tanto los
 *    modifica el dueño del complejo (complex_admin) o el Admin General, que pueden asignar el creador de forma
 *    explícita (asignarCreador) eligiendo un usuario / organizador del complejo.
 *  - Se aplica en el backend a TODA escritura sobre un torneo (loadTorneo → exigirModificacion) además de los
 *    permisos granulares que ya existían (no los reemplaza).
 *  - Torneo FINALIZADO: solo lectura para todos (también el creador) hasta que el creador lo reabra.
 */
const m = require('../../models');

const LECTURA = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Escrituras que siguen permitidas con el torneo finalizado (no cambian datos deportivos). */
const PERMITIDAS_FINALIZADO = [/\/reabrir$/, /\/comunicacion\//, /\/whatsapp(\/|$)/];

const httpError = (status, message, extra) => Object.assign(new Error(message), { status }, extra);

/** Quién hace la request: { tipo, id, nombre } (null si no hay credencial). */
function actorDe(req) {
  if (req.organizador) return { tipo: 'organizador', id: req.organizador.id, nombre: req.organizador.nombre || req.organizador.usuario };
  if (req.user) return { tipo: 'usuario', id: req.user.id, nombre: `${req.user.nombre || ''} ${req.user.apellido || ''}`.trim() || req.user.email };
  return null;
}

const esAdminGeneral = (req) => req.user?.rol === 'general_admin';
const tieneCreador = (t) => Boolean(t.creado_por_tipo && t.creado_por_id);

function esCreador(req, torneo) {
  const a = actorDe(req);
  return Boolean(a && tieneCreador(torneo) && torneo.creado_por_tipo === a.tipo && Number(torneo.creado_por_id) === Number(a.id));
}

/** ¿Puede modificar este torneo? (sin mirar el estado) */
function puedeModificar(req, torneo) {
  if (esAdminGeneral(req)) return true;
  if (tieneCreador(torneo)) return esCreador(req, torneo);
  // Sin creador identificado: solo el dueño del complejo hasta que se asigne uno de forma explícita
  return req.user?.rol === 'complex_admin';
}

/** Campos para el frontend (listado y detalle). */
function info(req, torneo) {
  const mio = esCreador(req, torneo);
  return {
    creador: tieneCreador(torneo) ? { tipo: torneo.creado_por_tipo, id: torneo.creado_por_id, nombre: torneo.creado_por_nombre } : null,
    es_mio: mio,
    puede_modificar: puedeModificar(req, torneo) && torneo.estado !== 'finalizado',
    puede_reabrir: torneo.estado === 'finalizado' && puedeModificar(req, torneo),
    puede_asignar_creador: !tieneCreador(torneo) && (esAdminGeneral(req) || req.user?.rol === 'complex_admin'),
  };
}

/**
 * Guard de escritura (lo llama loadTorneo para POST / PUT / PATCH / DELETE):
 *   403 NO_ES_CREADOR si no es el creador · 409 TORNEO_FINALIZADO si el torneo está finalizado.
 */
function exigirModificacion(req, torneo) {
  if (LECTURA.has(req.method)) return;
  const ruta = req.originalUrl.split('?')[0];
  if (/\/creador$/.test(ruta)) return;   // asignar creador: tiene su propio control (asignarCreador)
  if (!puedeModificar(req, torneo)) {
    const a = actorDe(req);
    console.warn(`[torneos][propiedad] DENEGADO · ${a ? `${a.tipo} ${a.id}` : 'anónimo'} · torneo ${torneo.id} (creador ${torneo.creado_por_tipo || '—'} ${torneo.creado_por_id || ''}) · ${req.method} ${ruta}`);
    throw httpError(403, tieneCreador(torneo)
      ? `Solo ${torneo.creado_por_nombre || 'el creador'} puede modificar este torneo. Podés consultarlo, pero no cambiarlo.`
      : 'Este torneo no tiene creador asignado: solo el administrador del complejo puede modificarlo (o asignarle un creador).', { codigo: 'NO_ES_CREADOR' });
  }
  if (torneo.estado === 'finalizado' && !PERMITIDAS_FINALIZADO.some(r => r.test(ruta))) {
    throw httpError(409, 'El torneo está FINALIZADO: sus datos quedan de solo lectura. Si hay que corregir algo, reabrilo primero.', { codigo: 'TORNEO_FINALIZADO' });
  }
}

/** Datos del creador para un torneo nuevo. */
function creadorNuevo(req) {
  const a = actorDe(req);
  return a ? { creado_por_tipo: a.tipo, creado_por_id: a.id, creado_por_nombre: a.nombre } : {};
}

/**
 * PUT /torneos/:id/creador { tipo, id } — asignación EXPLÍCITA para torneos sin creador.
 * Solo dueño del complejo / Admin General; el destino tiene que ser staff de ESE complejo.
 * Un torneo que ya tiene creador no se reasigna por acá (evita "robar" torneos).
 */
async function asignarCreador(req, torneo, body = {}) {
  if (!(esAdminGeneral(req) || req.user?.rol === 'complex_admin')) throw httpError(403, 'Solo el administrador del complejo puede asignar el creador.');
  if (tieneCreador(torneo) && !esAdminGeneral(req)) throw httpError(409, `El torneo ya tiene creador (${torneo.creado_por_nombre}).`, { codigo: 'YA_TIENE_CREADOR' });
  const tipo = body.tipo, id = Number(body.id);
  if (!['usuario', 'organizador'].includes(tipo) || !Number.isInteger(id)) throw httpError(400, 'Elegí el usuario u organizador.');
  let nombre;
  if (tipo === 'organizador') {
    const o = await m.TorneoOrganizador.findOne({ where: { id, id_tenant: torneo.id_tenant } });
    if (!o) throw httpError(404, 'Organizador no encontrado en este complejo.');
    nombre = o.nombre || o.usuario;
  } else {
    const staff = await candidatos(torneo);
    const u = staff.find(c => c.tipo === 'usuario' && c.id === id);
    if (!u) throw httpError(404, 'Usuario no encontrado entre el personal de este complejo.');
    nombre = u.nombre;
  }
  const antes = { tipo: torneo.creado_por_tipo, id: torneo.creado_por_id, nombre: torneo.creado_por_nombre };
  await torneo.update({ creado_por_tipo: tipo, creado_por_id: id, creado_por_nombre: nombre });
  const a = actorDe(req);
  console.log(`[torneos][propiedad] torneo ${torneo.id} · creador asignado: ${tipo} ${id} (${nombre}) · antes ${antes.tipo || '—'} ${antes.id || ''} · por ${a?.tipo} ${a?.id}`);
  return { ok: true, creador: { tipo, id, nombre } };
}

/** Personal del complejo elegible como creador: dueño, colaboradores con acceso y organizadores activos. */
async function candidatos(torneo) {
  const cx = await m.Complex.findByPk(torneo.id_tenant, { attributes: ['id', 'owner_id'] });
  const out = [];
  const nom = (u) => `${u.nombre || ''} ${u.apellido || ''}`.trim() || u.email;
  if (cx?.owner_id) {
    const u = await m.User.findByPk(cx.owner_id, { attributes: ['id', 'nombre', 'apellido', 'email', 'activo'] });
    if (u?.activo) out.push({ tipo: 'usuario', id: u.id, nombre: nom(u), rol: 'Administrador del complejo' });
  }
  const cols = await m.Collaborator.findAll({ where: { complex_id: torneo.id_tenant, activo: true }, attributes: ['user_id', 'permisos'], raw: true });
  const conTorneos = cols.filter(c => (typeof c.permisos === 'string' ? JSON.parse(c.permisos || '{}') : c.permisos || {}).torneos);
  const users = conTorneos.length ? await m.User.findAll({ where: { id: conTorneos.map(c => c.user_id), activo: true }, attributes: ['id', 'nombre', 'apellido', 'email'] }) : [];
  for (const u of users) if (!out.some(x => x.tipo === 'usuario' && x.id === u.id)) out.push({ tipo: 'usuario', id: u.id, nombre: nom(u), rol: 'Colaborador' });
  const orgs = await m.TorneoOrganizador.findAll({ where: { id_tenant: torneo.id_tenant, activo: true }, attributes: ['id', 'nombre', 'usuario'] });
  for (const o of orgs) out.push({ tipo: 'organizador', id: o.id, nombre: o.nombre || o.usuario, rol: 'Organizador' });
  return out;
}

module.exports = { actorDe, esCreador, puedeModificar, info, exigirModificacion, creadorNuevo, asignarCreador, candidatos };
