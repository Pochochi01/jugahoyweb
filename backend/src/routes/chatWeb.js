'use strict';
/**
 * routes/chatWeb.js — "Sacar turnos por WhatsApp Web" (chat de turnos dentro de la aplicación).
 * Identidad (todas las rutas, solo sobre SUS conversaciones):
 *   · cabecera X-Chat-Token (o ?chat_token= en el SSE): token del botón "Abrir chat" de la opción 5
 *     del chatbot de WhatsApp → número de WhatsApp de esa conversación + complejo (sin login);
 *   · o usuario autenticado (Authorization: Bearer, o ?access_token= en el SSE).
 *
 *   POST /api/chat-web/sesiones                { complex_id, nueva? }  abre o retoma (arranca en "¿Qué día querés jugar?")
 *   GET  /api/chat-web/sesiones                mis conversaciones
 *   GET  /api/chat-web/sesiones/:id            historial + estado (retomar)
 *   POST /api/chat-web/sesiones/:id/mensajes   { texto } | { opcion_id }
 *   POST /api/chat-web/sesiones/:id/cerrar
 *   GET  /api/chat-web/sesiones/:id/eventos    SSE (mensajes, "escribiendo…", leído); token por ?access_token=
 *   GET  /api/chat-web/turnos?complex_id=      "Ver mis turnos": próximos turnos del número en el complejo
 *
 * Seguridad: JWT en cabecera Authorization (no cookies → sin superficie CSRF; el SSE usa el token por
 * query como Jugahoy Pay), propiedad de la sesión verificada en cada llamada, opción tocada validada
 * contra lo ofrecido por el bot, límite de mensajes por usuario y textos saneados.
 */
const express = require('express');
const { authenticate } = require('../middlewares/auth');
const svc = require('../services/chat/webChatService');

const router = express.Router();
const tokenDeQuery = (req, _res, next) => { if (!req.headers.authorization && req.query.access_token) req.headers.authorization = `Bearer ${req.query.access_token}`; next(); };
const h = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (err) {
    if (!err.status) console.error('[chat-web]', err);
    res.status(err.status || 500).json({ message: err.status ? err.message : 'Error interno del chat.' });
  }
};

/** req.ident: { telefono, complexId } (token de WhatsApp) o { user } (login). */
function identificar(req, res, next) {
  const chatToken = req.headers['x-chat-token'] || req.query.chat_token;
  if (chatToken) {
    const t = svc.leerToken(chatToken);
    if (!t) return res.status(401).json({ message: 'El acceso al chat venció. Volvé a elegir la opción 5 en WhatsApp.', codigo: 'CHAT_TOKEN' });
    req.ident = t;
    return next();
  }
  return tokenDeQuery(req, res, () => authenticate(req, res, () => { req.ident = { user: req.user }; next(); }));
}

router.use(identificar);
router.post('/sesiones', h(req => svc.iniciar(req.ident, req.body?.complex_id, { nueva: req.body?.nueva === true })));
router.get('/sesiones', h(req => svc.sesiones(req.ident)));
router.get('/sesiones/:id', h(req => svc.historial(req.ident, req.params.id)));
router.post('/sesiones/:id/mensajes', h(req => svc.enviar(req.ident, req.params.id, req.body || {})));
router.post('/sesiones/:id/cerrar', h(req => svc.cerrar(req.ident, req.params.id)));
// "4. Ver mis turnos": turnos del número de WhatsApp (token) en el complejo del token
router.get('/turnos', h(req => svc.misTurnos(req.ident, req.query.complex_id)));

router.get('/sesiones/:id/eventos', async (req, res) => {
  let desuscribir = null;
  try {
    desuscribir = await svc.suscribir(req.ident, req.params.id, (data) => res.write(`data: ${JSON.stringify(data)}\n\n`));
  } catch (err) {
    return res.status(err.status || 500).json({ message: err.message });
  }
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders?.();
  res.write(': ok\n\n');
  const latido = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(latido); desuscribir?.(); });
});

module.exports = router;
