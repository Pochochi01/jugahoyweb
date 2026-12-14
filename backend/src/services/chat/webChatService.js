'use strict';
/**
 * services/chat/webChatService.js — "Sacar turnos por WhatsApp Web": chat de turnos dentro de la
 * aplicación, con el MISMO motor del chatbot de WhatsApp (chatbotController.procesarMensaje).
 *
 * Este servicio solo hace de canal:
 *   - sesión por usuario + complejo (retomable), historial y estado de lectura;
 *   - identidad (`ident`), dos formas de entrar:
 *       · desde la opción 5 del chatbot de WhatsApp: token firmado con el número de WhatsApp de esa
 *         conversación (`from`) y el complejo → sin login y sin pedir teléfono; ESE número es el
 *         identificador del cliente, igual que en el chatbot (la cuenta se vincula por los últimos
 *         10 dígitos, mismo criterio que cuentaPorTelefono);
 *       · desde la web con sesión iniciada: el teléfono del perfil, normalizado al formato del `from`
 *         (549 + área + número). Si no tiene, se pide al inicio y se guarda en el perfil;
 *     el navegador nunca manda el teléfono en los mensajes;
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

const jwt = require('jsonwebtoken');

const httpError = (status, message, extra) => Object.assign(new Error(message), { status }, extra);

// ── Acceso directo desde WhatsApp (opción 5) ──────────────────
const TOKEN_TTL = '12h';
/** Token del botón "Abrir chat": número de WhatsApp de la conversación + complejo, firmado y con vencimiento. */
function tokenAcceso(clubId, telefono) {
  return jwt.sign({ typ: 'chatweb', club: Number(clubId), tel: String(telefono).replace(/\D/g, '') }, process.env.JWT_SECRET, { expiresIn: TOKEN_TTL });
}
/** @returns {{ telefono: string, complexId: number } | null} */
function leerToken(token) {
  try {
    const p = jwt.verify(String(token || ''), process.env.JWT_SECRET);
    if (p?.typ !== 'chatweb' || !p.club || !/^\d{10,15}$/.test(String(p.tel || ''))) return null;
    return { telefono: String(p.tel), complexId: Number(p.club) };
  } catch { return null; }
}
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
const ventanas = new Map();   // clave (usuario o número de WhatsApp) → [timestamps]
function limitar(clave, max = 40, ventanaMs = 60000) {
  const ahora = Date.now();
  const lista = (ventanas.get(clave) || []).filter(t => ahora - t < ventanaMs);
  if (lista.length >= max) throw httpError(429, 'Estás enviando mensajes muy rápido. Esperá unos segundos.');
  lista.push(ahora);
  ventanas.set(clave, lista);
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

/**
 * Conversaciones de la identidad:
 *  - número de WhatsApp (token): las de ese número en ese complejo;
 *  - usuario: las suyas y las de su teléfono (p. ej. abiertas antes desde WhatsApp, sin cuenta).
 */
async function filtro(ident) {
  if (ident?.telefono) return { telefono: ident.telefono, complex_id: ident.complexId };
  if (!ident?.user?.id) throw httpError(401, 'Iniciá sesión para usar el chat.');
  const perfil = await m.User.findByPk(ident.user.id, { attributes: ['telefono'] });
  const tel = telefonoWhatsapp(perfil?.telefono);
  return { [Op.or]: [{ user_id: ident.user.id }, ...(tel ? [{ telefono: tel }] : [])] };
}
const claveLimite = (ident) => (ident?.telefono ? `t${ident.telefono}` : `u${ident?.user?.id}`);

/** Sesión propia (404 si no existe o es de otro: no se revela cuál). */
async function propia(ident, sesionId) {
  const s = await m.ChatWebSesion.findOne({ where: { id: Number(sesionId), ...(await filtro(ident)) } });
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
 * Abre (o retoma) la conversación con el chatbot del complejo y arranca el flujo de turnos en
 * "¿Qué día querés jugar?" (igual que "3. Turnos por WhatsApp"). Si hay una abierta, la retoma
 * con su historial y su paso.
 * @param {{ user?: {id}, telefono?: string, complexId?: number }} ident
 * @param {{ nueva?: boolean }} opts  nueva = cerrar la conversación abierta y empezar otra
 */
async function iniciar(ident, complexId, { nueva = false } = {}) {
  if (ident?.telefono && Number(complexId) !== ident.complexId) throw httpError(403, 'Este acceso es para el chat de otro complejo.');
  const c = await complejo(complexId);
  const propias = { complex_id: c.id, estado: { [Op.ne]: 'cerrada' }, ...(await filtro(ident)) };
  const abierta = await m.ChatWebSesion.findOne({ where: propias, order: [['id', 'DESC']] });
  if (abierta && !nueva) {
    if (ident.user && !abierta.user_id) await abierta.update({ user_id: ident.user.id });
    return vista(abierta);
  }
  if (abierta) await m.ChatWebSesion.update({ estado: 'cerrada', pendiente: null }, { where: propias });

  // Teléfono = identificador del cliente: el de la conversación de WhatsApp, o el del perfil
  let telefono = ident.telefono || null;
  if (!telefono) telefono = telefonoWhatsapp((await m.User.findByPk(ident.user.id, { attributes: ['telefono'] }))?.telefono);
  // Cuenta vinculada con el MISMO criterio del chatbot (últimos 10 dígitos del número)
  const userId = ident.user?.id || (telefono ? (await motor()._cuentaPorTelefono(telefono))?.id : null) || null;
  const sesion = await m.ChatWebSesion.create({ user_id: userId, complex_id: c.id, telefono, estado: telefono ? 'activa' : 'esperando_telefono', paso: telefono ? 'dia' : 'telefono' });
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
async function enviar(ident, sesionId, body = {}) {
  limitar(claveLimite(ident));
  const sesion = await propia(ident, sesionId);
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
      // Paso previo (solo usuario de la web sin teléfono en el perfil)
      if (sesion.estado === 'esperando_telefono') {
        const tel = opcion ? null : telefonoWhatsapp(texto);
        if (!tel) { await botTexto(sesion, `⚠️ Ese número no es válido.\n\n${PEDIR_TELEFONO}`); return; }
        await sesion.update({ telefono: tel, estado: 'activa', paso: 'dia' });
        // Se guarda en el perfil solo si no tenía (igual que el vínculo de cuenta del chatbot)
        if (sesion.user_id) await m.User.update({ telefono: tel }, { where: { id: sesion.user_id, [Op.or]: [{ telefono: null }, { telefono: '' }] } });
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

async function cerrar(ident, sesionId) {
  const s = await propia(ident, sesionId);
  if (s.telefono && s.estado !== 'cerrada') motor()._pendiente.set(s.telefono, null);
  await s.update({ estado: 'cerrada', pendiente: null });
  emitir(s.id, { evento: 'cerrada' });
  return { ok: true };
}

async function historial(ident, sesionId) { return vista(await propia(ident, sesionId)); }

/** Conversaciones de la identidad (más recientes primero). */
async function sesiones(ident) {
  const lista = await m.ChatWebSesion.findAll({ where: await filtro(ident), order: [['ultima_interaccion', 'DESC']], limit: 50 });
  const comps = await m.Complex.findAll({ where: { id: [...new Set(lista.map(s => s.complex_id))] }, attributes: ['id', 'nombre', 'logo_url'] });
  return lista.map(s => ({ id: s.id, estado: s.estado, paso: s.paso, ultima_interaccion: s.ultima_interaccion, complejo: comps.find(c => c.id === s.complex_id) || null }));
}

/** Suscripción a los eventos de una sesión propia (SSE). */
async function suscribir(ident, sesionId, fn) {
  const s = await propia(ident, sesionId);
  const canal = `sesion:${s.id}`;
  adapter.bus.on(canal, fn);
  return () => adapter.bus.off(canal, fn);
}

/**
 * "4. Ver mis turnos": próximos turnos del número en el complejo (misma consulta que el chatbot:
 * chatbotController.turnosProximos, aislada por complejo). Identidad = número de WhatsApp del token
 * (o el teléfono del perfil si entra logueado). No devuelve teléfonos ni ids de usuario.
 */
async function misTurnos(ident, complexId) {
  if (ident?.telefono && Number(complexId) !== ident.complexId) throw httpError(403, 'Este acceso es para los turnos de otro complejo.');
  const c = await complejo(complexId);
  let telefono = ident?.telefono || null;
  if (!telefono && ident?.user) telefono = telefonoWhatsapp((await m.User.findByPk(ident.user.id, { attributes: ['telefono'] }))?.telefono);
  if (!telefono) throw httpError(401, 'No pudimos identificar tu número. Abrí "Ver mis turnos" desde el WhatsApp del complejo.');
  const { nombreCancha, labelDeporte } = require('../../utils/canchas');
  const filas = await motor().turnosProximos(telefono, { complexId: c.id, limite: 50 });
  return {
    complejo: { id: c.id, nombre: c.nombre, logo_url: c.logo_url, ciudad: c.ciudad },
    telefono_final: telefono.slice(-4),   // solo los últimos 4 dígitos, para que la persona reconozca su número
    turnos: filas.map(b => ({
      codigo: b.id,   // el mismo "#ID" que usa el chatbot para "cancelar #ID"
      fecha: b.fecha, hora_inicio: String(b.hora_inicio).slice(0, 5), hora_fin: String(b.hora_fin).slice(0, 5), duracion: b.duracion,
      cancha: nombreCancha(b.field?.identificador, b.field?.nombre), deporte: labelDeporte(b.field?.deporte || 'otro'),
      estado: b.estado, titular: b.nombre_cliente, monto: Number(b.monto || 0), tipo_pago: b.tipo_pago,
    })),
  };
}

module.exports = { telefonoWhatsapp, tokenAcceso, leerToken, iniciar, enviar, cerrar, historial, sesiones, suscribir, misTurnos };
