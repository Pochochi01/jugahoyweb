'use strict';
/**
 * services/chat/webChatService.js — "Sacar turnos por WhatsApp Web": chat de turnos dentro de la
 * aplicación, con el MISMO motor del chatbot de WhatsApp (chatbotController.procesarMensaje).
 *
 * Este servicio solo hace de canal:
 *   - sesión por usuario + complejo (retomable), historial y estado de lectura;
 *   - teléfono: el del perfil del usuario autenticado, normalizado al formato del `from` de WhatsApp
 *     (549 + área + número). Si no tiene, se pide al inicio y se guarda en el perfil (como el
 *     vínculo de cuenta del chatbot). Nunca lo manda el navegador en cada mensaje;
 *   - convierte cada acción del usuario al mensaje que el motor espera (texto o respuesta de
 *     lista / botón) y valida que la opción tocada haya sido ofrecida en ESTA sesión;
 *   - persiste el estado "esperando nombre del titular" del motor para retomar tras un reinicio.
 * Las respuestas del bot salen por wa.sendMessage → webChatAdapter (guarda + emite por SSE).
 * Las reservas, disponibilidad, bloqueos, precios, pagos y avisos son los del chatbot: sin cambios.
 */
const { Op } = require('sequelize');
const m = require('../../models');
const adapter = require('./webChatAdapter');
const { isValidWaContacto } = require('../../utils/waPhone');

const httpError = (status, message, extra) => Object.assign(new Error(message), { status }, extra);
const motor = () => require('../../controllers/chatbotController');

// ── Teléfono ──────────────────────────────────────────────────
/**
 * Teléfono → formato del `from` de WhatsApp (solo dígitos, 549 + área sin 0 + número sin 15).
 * Acepta +54 9 381 512-3456, 54 381 5123456, 0381 15 5123456, 381 5123456… Devuelve null si no es válido
 * (misma regla que el WhatsApp de contacto de las canchas: utils/waPhone).
 */
function telefonoWhatsapp(tel) {
  let d = String(tel ?? '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('549')) d = d.slice(3);
  else if (d.startsWith('54')) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  // "15" después del código de área (2 a 4 dígitos): 381 15 5123456 → 381 5123456
  if (d.length === 12) {
    for (const area of [2, 3, 4]) if (d.slice(area, area + 2) === '15') { d = d.slice(0, area) + d.slice(area + 2); break; }
  }
  const full = `549${d}`;
  return d.length === 10 && isValidWaContacto(`+${full}`) ? full : null;
}

// ── Límite de mensajes por usuario (sin dependencias) ─────────
const ventanas = new Map();   // user_id → [timestamps]
function limitar(userId, max = 40, ventanaMs = 60000) {
  const ahora = Date.now();
  const lista = (ventanas.get(userId) || []).filter(t => ahora - t < ventanaMs);
  if (lista.length >= max) throw httpError(429, 'Estás enviando mensajes muy rápido. Esperá unos segundos.');
  lista.push(ahora);
  ventanas.set(userId, lista);
}

// ── Cola por sesión: un mensaje a la vez (doble toque, varias pestañas) ──
const colas = new Map();
function enCola(sesionId, fn) {
  const previa = colas.get(sesionId) || Promise.resolve();
  const actual = previa.catch(() => {}).then(fn);
  // La cola guarda una promesa que nunca rechaza (el error lo recibe quien llamó)
  const cola = actual.catch(() => {}).finally(() => { if (colas.get(sesionId) === cola) colas.delete(sesionId); });
  colas.set(sesionId, cola);
  return actual;
}

const ctxDe = (sesion) => ({
  clubId: sesion.complex_id,
  creds: { provider: 'web', sesionId: sesion.id, clubId: sesion.complex_id },
  origen: `web sesion=${sesion.id} user=${sesion.user_id}`,
  canal: 'web',
});
const emitir = (sesionId, data) => adapter.bus.emit(`sesion:${sesionId}`, data);
const botTexto = (sesion, body) => adapter.send({ to: sesion.telefono || '', type: 'text', text: { body } }, ctxDe(sesion).creds);

const PEDIR_TELEFONO = '📱 Para sacar turnos necesitamos tu número de WhatsApp (es el que va a figurar en la reserva).\n\n' +
  'Escribilo con código de área, por ejemplo: *381 512-3456* o *+54 9 381 512-3456*.';

// ── Sesiones ──────────────────────────────────────────────────
async function complejo(complexId) {
  const c = await m.Complex.findOne({ where: { id: Number(complexId), activo: true }, attributes: ['id', 'nombre', 'logo_url', 'ciudad'] });
  if (!c) throw httpError(404, 'Complejo no encontrado.');
  return c;
}

/** Sesión del usuario (404 si no existe o es de otro usuario: no se revela cuál). */
async function propia(user, sesionId) {
  const s = await m.ChatWebSesion.findOne({ where: { id: Number(sesionId), user_id: user.id } });
  if (!s) throw httpError(404, 'Conversación no encontrada.');
  return s;
}

async function vista(sesion, { limite = 300 } = {}) {
  const [c, mensajes] = await Promise.all([
    complejo(sesion.complex_id).catch(() => null),
    m.ChatWebMensaje.findAll({ where: { sesion_id: sesion.id }, order: [['id', 'DESC']], limit: limite }),
  ]);
  return {
    sesion: { id: sesion.id, estado: sesion.estado, paso: sesion.paso, telefono: sesion.telefono, ultima_interaccion: sesion.ultima_interaccion, creada: sesion.created_at || sesion.createdAt },
    complejo: c ? { id: c.id, nombre: c.nombre, logo_url: c.logo_url, ciudad: c.ciudad } : null,
    mensajes: mensajes.reverse().map(adapter.serializar),
  };
}

/**
 * Abre (o retoma) la conversación del usuario con el chatbot del complejo y arranca el flujo
 * de turnos en "¿Qué día querés jugar?" (igual que la opción "Turnos por WhatsApp").
 * @param {{ nueva?: boolean }} opts  nueva = cerrar la conversación abierta y empezar otra
 */
async function iniciar(user, complexId, { nueva = false } = {}) {
  const c = await complejo(complexId);
  const abierta = await m.ChatWebSesion.findOne({
    where: { user_id: user.id, complex_id: c.id, estado: { [Op.ne]: 'cerrada' } }, order: [['id', 'DESC']],
  });
  if (abierta && !nueva) return vista(abierta);
  if (abierta) await m.ChatWebSesion.update({ estado: 'cerrada', pendiente: null }, { where: { user_id: user.id, complex_id: c.id, estado: { [Op.ne]: 'cerrada' } } });

  const perfil = await m.User.findByPk(user.id, { attributes: ['id', 'telefono'] });
  const telefono = telefonoWhatsapp(perfil?.telefono);
  const sesion = await m.ChatWebSesion.create({ user_id: user.id, complex_id: c.id, telefono, estado: telefono ? 'activa' : 'esperando_telefono', paso: telefono ? 'dia' : 'telefono' });
  await enCola(sesion.id, async () => {
    if (telefono) {
      motor()._pendiente.set(telefono, null);
      await motor()._sendDaysMenu(ctxDe(sesion), telefono);   // mismo inicio que "3. Turnos por WhatsApp"
    } else {
      await botTexto(sesion, `👋 ¡Hola! Bienvenido al chat de turnos de *${c.nombre}*.\n\n${PEDIR_TELEFONO}`);
    }
  });
  return vista(await sesion.reload());
}

/**
 * Mensaje del usuario: { texto } o { opcion_id } (opción tocada en una lista o botón).
 * El teléfono, el usuario y el complejo salen de la sesión del servidor, nunca del body.
 */
async function enviar(user, sesionId, body = {}) {
  limitar(user.id);
  const sesion = await propia(user, sesionId);
  if (sesion.estado === 'cerrada') throw httpError(409, 'Esta conversación está cerrada. Iniciá una nueva.');
  const opcionId = body.opcion_id != null ? String(body.opcion_id).slice(0, 200) : null;
  // Texto: sin caracteres de control, espacios normalizados, hasta 500 caracteres
  const texto = body.texto != null ? String(body.texto).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  if (!opcionId && !texto) throw httpError(400, 'Escribí un mensaje o elegí una opción.');

  return enCola(sesion.id, async () => {
    await sesion.reload();
    // Opción tocada: debe haber sido ofrecida por el bot en esta conversación (anti manipulación)
    let opcion = null;
    if (opcionId) {
      const recientes = await m.ChatWebMensaje.findAll({ where: { sesion_id: sesion.id, direccion: 'salida', tipo: ['lista', 'botones'] }, order: [['id', 'DESC']], limit: 40 });
      for (const r of recientes) {
        opcion = adapter.opcionesDe(r.tipo, r.contenido).find(o => o.id === opcionId);
        if (opcion) break;
      }
      if (!opcion) throw httpError(400, 'Esa opción ya no está disponible. Elegí una de las opciones del último mensaje.');
    }

    const entrada = await m.ChatWebMensaje.create({
      sesion_id: sesion.id, direccion: 'entrada', tipo: 'texto',
      contenido: opcion ? { texto: opcion.titulo, opcion_id: opcion.id } : { texto }, estado: 'enviado',
    });
    emitir(sesion.id, { evento: 'mensaje', mensaje: adapter.serializar(entrada) });
    emitir(sesion.id, { evento: 'escribiendo', valor: true });
    try {
      // Paso previo: el teléfono del perfil (si no había)
      if (sesion.estado === 'esperando_telefono') {
        const tel = opcion ? null : telefonoWhatsapp(texto);
        if (!tel) { await botTexto(sesion, `⚠️ Ese número no es válido.\n\n${PEDIR_TELEFONO}`); return; }
        await sesion.update({ telefono: tel, estado: 'activa', paso: 'dia' });
        // Se guarda en el perfil solo si no tenía (igual que el vínculo de cuenta del chatbot)
        await m.User.update({ telefono: tel }, { where: { id: user.id, [Op.or]: [{ telefono: null }, { telefono: '' }] } });
        await botTexto(sesion, '✅ ¡Listo! Guardamos tu número.');
        await motor()._sendDaysMenu(ctxDe(sesion), tel);
        return;
      }

      const from = sesion.telefono;
      // Estado del motor ("esperando el nombre del titular"): se recupera si el servidor se reinició
      if (!motor()._pendiente.get(from) && sesion.pendiente) motor()._pendiente.set(from, sesion.pendiente);
      const msg = opcion
        ? { from, type: 'interactive', interactive: { type: opcion.kind, [opcion.kind]: { id: opcion.id, title: opcion.titulo } } }
        : { from, type: 'text', text: { body: texto } };
      await motor().procesarMensaje(ctxDe(sesion), msg);

      const pend = motor()._pendiente.get(from);
      await m.ChatWebSesion.update({
        pendiente: pend ? { slotRaw: pend.slotRaw, ...(pend.name && { name: pend.name }) } : null,
        ...(pend && !pend.name && { paso: 'nombre' }),
        ultima_interaccion: new Date(),
      }, { where: { id: sesion.id } });
    } finally {
      await entrada.update({ estado: 'leido' });
      emitir(sesion.id, { evento: 'estado', id: entrada.id, estado: 'leido' });
      emitir(sesion.id, { evento: 'escribiendo', valor: false });
    }
  }).then(async () => vista(await m.ChatWebSesion.findByPk(sesion.id)));
}

async function cerrar(user, sesionId) {
  const s = await propia(user, sesionId);
  if (s.telefono && s.estado !== 'cerrada') motor()._pendiente.set(s.telefono, null);
  await s.update({ estado: 'cerrada', pendiente: null });
  emitir(s.id, { evento: 'cerrada' });
  return { ok: true };
}

async function historial(user, sesionId) { return vista(await propia(user, sesionId)); }

/** Conversaciones del usuario (más recientes primero). */
async function sesiones(user) {
  const lista = await m.ChatWebSesion.findAll({ where: { user_id: user.id }, order: [['ultima_interaccion', 'DESC']], limit: 50 });
  const comps = await m.Complex.findAll({ where: { id: [...new Set(lista.map(s => s.complex_id))] }, attributes: ['id', 'nombre', 'logo_url'] });
  return lista.map(s => ({ id: s.id, estado: s.estado, paso: s.paso, ultima_interaccion: s.ultima_interaccion, complejo: comps.find(c => c.id === s.complex_id) || null }));
}

/** Suscripción a los eventos de una sesión propia (SSE). */
async function suscribir(user, sesionId, fn) {
  const s = await propia(user, sesionId);
  const canal = `sesion:${s.id}`;
  adapter.bus.on(canal, fn);
  return () => adapter.bus.off(canal, fn);
}

module.exports = { telefonoWhatsapp, iniciar, enviar, cerrar, historial, sesiones, suscribir };
