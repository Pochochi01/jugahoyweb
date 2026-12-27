'use strict';
/**
 * routes/player.js — Portal de Jugador, 100% SOLO LECTURA (montado en /api/player).
 *
 * Credenciales (únicas escrituras, y solo sobre player_access):
 *   POST /auth/login             { dni, password }  → token (clave inicial = DNI)
 *   POST /auth/change-password   { actual, nueva }  (obligatorio tras el primer ingreso)
 *   POST /auth/forgot            { dni }            → email con enlace de recuperación
 *   POST /auth/reset             { token, nueva }
 *   GET  /push/vapid-public-key · POST /push/subscribe { proveedor:'fcm', fcm_token | subscription, installed }
 *   POST /push/unsubscribe { endpoint | fcm_token } · GET|POST /push/preferences
 *
 * Inscripción por enlace compartido (services/playerInscripcionService.js):
 *   POST /auth/register          { dni, nombre, email?, telefono?, genero, categoria } → cuenta con credencial temporal = DNI
 *   POST /auth/google            { app_token, dni?, password?, genero?, categoria? } → vincula la cuenta Google (users) a un DNI
 *   GET|POST /perfil             datos del jugador (POST: completar / corregir los propios)
 *   GET  /companero?dni=         compañero por DNI exacto (solo nombre / categoría / género)
 *   POST /torneos/:id/inscripcion  inscribe la PAREJA (jugador autenticado + compañero)
 *   GET  /explorar?club_id&estado&categoria&q&participacion=mios&page  torneos públicos de todos los complejos
 *
 * Lectura (ROLE_PLAYER; 403 si no participa en el torneo ni en su liga):
 *   GET /me · /dashboard · /tournaments?page&limit&liga_id&estado&todos=1
 *   GET /tournament/:id[?categoria_id] · /standings · /groups · /brackets · /matches?mios=1
 *   GET /league/:id · /league/:id/history?page&limit&temporada
 */
const router = require('express').Router();
const jwt = require('jsonwebtoken');
const svc = require('../services/playerPortalService');
const { authJugador, claveAlDia, puedeVer, signJugador, ROLE_PLAYER, PERMISOS_JUGADOR } = require('../middlewares/playerAuth');

// Escrituras permitidas: solo credenciales y suscripción push del propio dispositivo (tablas del portal)
const AUTH = new Set(['/auth/register', '/auth/google', '/perfil', '/auth/login', '/auth/change-password', '/auth/forgot', '/auth/reset', '/push/subscribe', '/push/unsubscribe', '/push/preferences', '/push/test']);

// Candado de solo lectura: fuera de las credenciales, cualquier método que no sea GET → 405
router.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (req.method === 'POST' && (AUTH.has(req.path) || /^\/torneos\/\d{1,10}\/inscripcion$/.test(req.path))) return next();
  let dni = null;   // para la auditoría: DNI del token si es válido (no se exige sesión para bloquear)
  try { const p = jwt.verify(String(req.headers.authorization || '').replace(/^Bearer /, ''), process.env.JWT_SECRET); if (p.tipo === 'jugador') dni = p.dni; } catch { /* sin token válido */ }
  svc.log(req, 'write_blocked', { dni, recurso: `${req.method} ${req.path}`.slice(0, 60), status: 405 });
  return res.status(405).json({ message: 'El Portal de Jugador es de solo lectura.' });
});

const send = (req, res, err, recurso) => {
  const status = err.status || 500;
  if (status === 403) svc.log(req, 'denied', { recurso, recurso_id: req.params.id, status });
  if (status === 500) console.error('[player]', err);
  res.status(status).json({ message: status === 500 ? 'Error interno' : err.message });
};
const sesion = (acceso) => ({ token: signJugador(acceso), rol: ROLE_PLAYER, permisos: PERMISOS_JUGADOR, must_change_password: acceso.must_change_password });

const insc = require('../services/playerInscripcionService');
const { rateLimit } = require('../middlewares/rateLimit');
const limiteRegistro = rateLimit({ clave: 'jug-registro', max: 10, ventanaMs: 60 * 60 * 1000 });
const limiteLogin = rateLimit({ clave: 'jug-login', max: 30, ventanaMs: 15 * 60 * 1000 });
const limiteBusqueda = rateLimit({ clave: 'jug-companero', max: 30, ventanaMs: 10 * 60 * 1000 });
const limiteInscripcion = rateLimit({ clave: 'jug-inscripcion', max: 20, ventanaMs: 10 * 60 * 1000 });

router.post('/auth/register', limiteRegistro, async (req, res) => {
  try { res.status(201).json(sesion(await insc.registrar(req.body, req))); } catch (e) { sendCodigo(req, res, e, 'register'); }
});
router.post('/auth/google', limiteLogin, async (req, res) => {
  let payload;
  try { payload = jwt.verify(String(req.body?.app_token || ''), process.env.JWT_SECRET); } catch { return res.status(401).json({ message: 'Sesión de Google vencida. Volvé a ingresar.' }); }
  if (!payload?.id || payload.tipo) return res.status(401).json({ message: 'Sesión de Google no válida.' });
  try { res.json(sesion(await insc.ingresarConUsuario(payload.id, req.body || {}, req))); } catch (e) { sendCodigo(req, res, e, 'google'); }
});
router.get('/perfil', authJugador, async (req, res) => {
  try { res.json(await insc.perfil(req.playerAccess)); } catch (e) { send(req, res, e, 'perfil'); }
});
router.post('/perfil', authJugador, claveAlDia, async (req, res) => {
  try { res.json(await insc.actualizarPerfil(req.playerAccess, req.body || {}, req)); } catch (e) { send(req, res, e, 'perfil'); }
});
router.get('/companero', authJugador, claveAlDia, limiteBusqueda, async (req, res) => {
  try { res.json(await insc.buscarCompanero(req.playerAccess, req.query.dni)); } catch (e) { send(req, res, e, 'companero'); }
});
router.post('/torneos/:id/inscripcion', authJugador, claveAlDia, limiteInscripcion, async (req, res) => {
  try { res.status(201).json(await insc.inscribirme(req.playerAccess, req.params.id, req.body || {}, req)); } catch (e) { sendCodigo(req, res, e, 'inscripcion'); }
});
// Errores con datos extra (código, conflictos de duplicados, campo a corregir)
function sendCodigo(req, res, e, recurso) {
  if (!e.status || e.status === 500) return send(req, res, e, recurso);
  res.status(e.status).json({ message: e.message, ...(e.codigo && { codigo: e.codigo }), ...(e.conflictos && { conflictos: e.conflictos }), ...(e.campo && { campo: e.campo }) });
}

router.post('/auth/login', limiteLogin, async (req, res) => {
  try { res.json(sesion(await svc.login(req.body?.dni, req.body?.password, req))); } catch (e) { send(req, res, e, 'login'); }
});
router.post('/auth/forgot', async (req, res) => {
  try { await svc.solicitarRecuperacion(req.body?.dni, req); res.json({ message: 'Si el DNI tiene un email registrado, te enviamos un enlace para recuperar el acceso.' }); } catch (e) { send(req, res, e, 'forgot'); }
});
router.post('/auth/reset', async (req, res) => {
  try { await svc.restablecer(req.body?.token, req.body?.nueva, req); res.json({ message: 'Contraseña actualizada. Ya podés ingresar.' }); } catch (e) { send(req, res, e, 'reset'); }
});
router.post('/auth/change-password', authJugador, async (req, res) => {
  try { await svc.cambiarClave(req.playerAccess, req.body?.actual, req.body?.nueva, req); res.json(sesion(req.playerAccess)); } catch (e) { send(req, res, e, 'change-password'); }
});
// Notificaciones push del dispositivo (no modifican datos de torneos)
const notif = require('../services/notifications/NotificationService');
router.get('/push/vapid-public-key', (req, res) => res.json({ key: require('../services/notification.service').getVapidPublicKey() }));
router.post('/push/subscribe', authJugador, async (req, res) => {   // alta / renovación de token (FCM o Web Push)
  try { await notif.registrarDispositivo(req.jugadorDni, req.body || {}, req.headers['user-agent']); svc.log(req, 'push_subscribe', { status: 201 }); res.status(201).json({ ok: true }); } catch (e) { send(req, res, e, 'push'); }
});
router.post('/push/unsubscribe', authJugador, async (req, res) => {
  try { await notif.quitarDispositivo(req.jugadorDni, req.body || {}); res.json({ ok: true }); } catch (e) { send(req, res, e, 'push'); }
});
router.get('/push/estado', authJugador, async (req, res) => {   // diagnóstico: dispositivos + últimas notificaciones
  try { res.json(await notif.estadoJugador(req.jugadorDni)); } catch (e) { send(req, res, e, 'push'); }
});
router.post('/push/test', authJugador, async (req, res) => {    // notificación de prueba a sí mismo
  try { svc.log(req, 'push_test', { status: 200 }); res.json(await notif.prueba(req.jugadorDni)); } catch (e) { send(req, res, e, 'push'); }
});
router.get('/push/preferences', authJugador, async (req, res) => {
  try { res.json(await notif.preferencias(req.jugadorDni)); } catch (e) { send(req, res, e, 'push'); }
});
router.post('/push/preferences', authJugador, async (req, res) => {
  try { const r = await notif.guardarPreferencias(req.jugadorDni, req.body || {}); svc.log(req, 'push_preferences', { status: 200 }); res.json(r); } catch (e) { send(req, res, e, 'push'); }
});
router.get('/me', authJugador, (req, res) => res.json({ dni: req.jugadorDni, rol: ROLE_PLAYER, permisos: PERMISOS_JUGADOR, must_change_password: req.playerAccess.must_change_password }));

// Lecturas: auditadas, con permiso explícito
const ver = (permiso, recurso, fn) => [authJugador, claveAlDia, puedeVer(permiso), async (req, res) => {
  try {
    const data = await fn(req);
    svc.log(req, 'view', { recurso, recurso_id: req.params.id, status: 200 });
    res.json(data);
  } catch (e) { send(req, res, e, recurso); }
}];

router.get('/dashboard',                    ...ver('CAN_VIEW_OWN_TOURNAMENTS', 'dashboard', r => svc.dashboard(r.playerAccess)));
router.get('/tournaments',                  ...ver('CAN_VIEW_OWN_TOURNAMENTS', 'tournaments', r => svc.torneos(r.playerAccess, r.query)));
router.get('/tournament/:id',               ...ver('CAN_VIEW_OWN_TOURNAMENTS', 'tournament', r => svc.torneo(r.playerAccess, r.params.id, r.query)));
router.get('/tournament/:id/standings',     ...ver('CAN_VIEW_STANDINGS', 'standings', r => svc.standings(r.playerAccess, r.params.id, r.query)));
router.get('/tournament/:id/groups',        ...ver('CAN_VIEW_STANDINGS', 'groups', r => svc.groups(r.playerAccess, r.params.id, r.query)));
router.get('/tournament/:id/brackets',      ...ver('CAN_VIEW_BRACKETS', 'brackets', r => svc.brackets(r.playerAccess, r.params.id, r.query)));
router.get('/tournament/:id/matches',       ...ver('CAN_VIEW_MATCHES', 'matches', r => svc.matches(r.playerAccess, r.params.id, r.query)));
router.get('/explorar',                     ...ver('CAN_VIEW_OWN_TOURNAMENTS', 'explorar', r => insc.explorar(r.playerAccess, r.query)));
router.get('/league/:id',                   ...ver('CAN_VIEW_OWN_LEAGUES', 'league', r => svc.liga(r.playerAccess, r.params.id)));
router.get('/league/:id/history',           ...ver('CAN_VIEW_OWN_LEAGUES', 'league-history', r => svc.ligaHistorial(r.playerAccess, r.params.id, r.query)));

module.exports = router;
