'use strict';
/**
 * services/baileysService.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Chatbot del COMPLEJO por Baileys (sesión de WhatsApp Web, sin Meta).
 * Una sesión por complejo, persistida en BAILEYS_AUTH_DIR/<clubId> (useMultiFileAuthState):
 * las credenciales se guardan apenas cambian → sobreviven a reinicios del backend / pm2.
 *
 * Reutiliza de las sesiones de entidades (whatsappEntidad/sesiones.js):
 *   - crearSocket(): pide a WhatsApp la versión VIGENTE de WhatsApp Web (fetchLatestBaileysVersion),
 *     navegador identificado y logger silencioso. Sin la versión vigente WhatsApp corta la conexión con
 *     405 "Connection Failure" ANTES de emitir el QR (causa del "no aparece el QR").
 *   - politica(): qué hacer según el motivo del corte (reconectar / volver a vincular / detener).
 *
 * Estados (panel): inicializando · esperando_qr · conectando · conectado · reconectando · desconectado ·
 * requiere_vinculacion · error.
 *
 * Reconexión: cortes recuperables → reintentos con espera creciente (2 s, 4 s, 8 s… hasta 5 min) usando la
 * sesión guardada, sin pedir QR. Sesión invalidada por WhatsApp (401/403/411/500) → se borran SOLO esas
 * credenciales inválidas y se pide nueva vinculación (la configuración del chatbot no se toca).
 * Un socket por complejo: cada reapertura invalida al anterior (generación) → sin listeners duplicados.
 *
 * Logs: "[Baileys] club 3 → CONECTADO · ****4567" (nunca QR, claves ni credenciales).
 *
 * ⚠️ Baileys no es una API oficial de WhatsApp: usarlo con volúmenes bajos y mensajes esperados.
 */
const path = require('path');
const fs   = require('fs');
const QRCode = require('qrcode');

const baileysLib = require('../utils/baileysLib');   // import() dinámico (Baileys es ESM)
const entSesiones = () => require('./whatsappEntidad/sesiones');

const AUTH_DIR = process.env.BAILEYS_AUTH_DIR || path.join(__dirname, '..', '..', 'baileys_auth');
const ESPERA_BASE_MS = Number(process.env.WA_RECONEXION_BASE_MS || 2000);
const ESPERA_MAX_MS = Number(process.env.WA_RECONEXION_MAX_MS || 5 * 60 * 1000);
const QR_VIGENCIA_MS = 60 * 1000;   // un QR de WhatsApp dura ~20–60 s; pasado esto no se muestra

const sesiones = new Map();   // clubId → sesión (ver nueva())
const TERMINALES = ['desconectado', 'requiere_vinculacion', 'error'];

// Inyectables para pruebas
let authFactory = null;   // (dir) => { state, saveCreds }

const dirDe = (id) => path.join(AUTH_DIR, String(id));
const digitos = (t) => String(t || '').replace(/\D/g, '');
const numeroDeJid = (j) => digitos(String(j || '').split(':')[0].split('@')[0]);
const log = (id, estado, detalle = '') => console.log(`[Baileys] club ${id} → ${estado}${detalle ? ` · ${detalle}` : ''}`);

function isAvailable() { return baileysLib.instalado(); }

/** ¿Hay una sesión ya vinculada (escaneada) guardada para el club? */
function credsRegistradas(id) {
  try { return Boolean(JSON.parse(fs.readFileSync(path.join(dirDe(id), 'creds.json'), 'utf8'))?.registered); } catch { return false; }
}
const borrarCredenciales = (id) => fs.rmSync(dirDe(id), { recursive: true, force: true });

async function abrirAuth(id) {
  if (authFactory) return authFactory(dirDe(id));
  const lib = await baileysLib.cargar();
  // Solo el usuario del proceso puede leer las credenciales (en Linux; en Windows se ignora el modo)
  fs.mkdirSync(dirDe(id), { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dirDe(id), 0o700); } catch { /* sin permisos para cambiarlo: se deja como está */ }
  return lib.useMultiFileAuthState(dirDe(id));
}

// Mensajes ya procesados (WhatsApp puede reenviar el mismo mensaje tras una reconexión)
const VISTOS_MAX = 500;
function yaVisto(s, msgId) {
  if (!msgId) return false;
  if (s.vistos.has(msgId)) return true;
  s.vistos.add(msgId);
  if (s.vistos.size > VISTOS_MAX) s.vistos.delete(s.vistos.values().next().value);
  return false;
}

function nueva(id) {
  return {
    id, estado: 'inicializando', sock: null, qr: null, qrDataUrl: null, qrDesde: null, numero: null, error: null,
    generacion: 0, intentos: 0, timer: null, proximoIntento: null, cerrando: false, registrada: false, vistos: new Set(),
  };
}

async function alMensaje(s, { messages, type }) {
  if (type !== 'notify') return;
  try {
    const integrations = require('./integrations.service');
    const creds = await integrations.getMetaCredentials(s.id);
    if (creds.provider !== 'baileys') return;   // el complejo usa Meta: no responder por acá
    const adapter = require('./chat/baileysChatAdapter');
    const { procesarMensaje } = require('../controllers/chatbotController');
    for (const m of messages) {
      if (yaVisto(s, m.key?.id)) continue;
      const msg = adapter.entrante(s.id, m);
      if (msg) await procesarMensaje({ clubId: s.id, creds, origen: 'baileys' }, msg);
    }
  } catch (err) { console.error(`[Baileys] club ${s.id} entrante:`, err.message); }
}

function programarReconexion(s, motivo) {
  s.intentos += 1;
  const base = Math.min(ESPERA_BASE_MS * 2 ** (s.intentos - 1), ESPERA_MAX_MS);
  const espera = base + Math.floor(Math.random() * base * 0.2);
  s.estado = 'reconectando';
  s.proximoIntento = new Date(Date.now() + espera);
  log(s.id, 'RECONECTANDO', `${motivo} · intento ${s.intentos} en ${Math.round(espera / 1000)} s`);
  clearTimeout(s.timer);
  s.timer = setTimeout(() => abrir(s).catch(e => { log(s.id, 'ERROR', e.message); programarReconexion(s, 'no se pudo abrir el socket'); }), espera);
  s.timer.unref?.();
}

function cerrarSocket(s) {
  clearTimeout(s.timer);
  s.generacion += 1;   // invalida los eventos del socket actual
  try { s.sock?.end?.(undefined); } catch { /* ya cerrado */ }
  s.sock = null;
}

/** Termina la sesión en memoria con un estado final (las credenciales válidas se conservan salvo `borrar`). */
function finalizar(s, estado, motivo, { borrar = false } = {}) {
  s.cerrando = true;
  cerrarSocket(s);
  if (borrar) borrarCredenciales(s.id);
  Object.assign(s, { estado, error: motivo, qr: null, qrDataUrl: null, qrDesde: null, proximoIntento: null });
  log(s.id, estado.toUpperCase(), motivo || '');
}

async function manejarCierre(s, err) {
  const code = err?.output?.statusCode;
  const { accion, motivo } = entSesiones().politica(code, s.registrada, err);
  if (accion === 'limpiar') return finalizar(s, 'requiere_vinculacion', motivo, { borrar: true });   // credenciales inválidas
  if (accion === 'detener') return finalizar(s, 'desconectado', motivo);                               // 440: abierta en otro proceso
  if (accion === 'qr_vencido') {
    // Nunca se vinculó: lo guardado es solo el intento de QR → se descarta
    const red = /conectar con WhatsApp/.test(motivo);
    return finalizar(s, red ? 'error' : 'requiere_vinculacion', motivo, { borrar: true });
  }
  if (accion === 'reconectar_ya') { log(s.id, 'RECONECTANDO', motivo); return abrir(s).catch(e => programarReconexion(s, e.message)); }
  return programarReconexion(s, motivo);
}

/** Abre (o reabre) el socket con la sesión guardada. Un único socket vivo por complejo. */
async function abrir(s) {
  if (s.cerrando) return;
  cerrarSocket(s);
  const gen = s.generacion;
  const { state, saveCreds } = await abrirAuth(s.id);
  s.registrada = Boolean(state?.creds?.registered);
  const sock = await entSesiones().crearSocket(state);
  if (s.cerrando || gen !== s.generacion) { try { sock.end?.(undefined); } catch { /* ignore */ } return; }
  s.sock = sock;
  const vigente = () => gen === s.generacion && sesiones.get(s.id) === s && !s.cerrando;
  sock.ev.on('creds.update', (...a) => { if (vigente()) Promise.resolve(saveCreds(...a)).catch(e => log(s.id, 'ERROR', `guardar credenciales: ${e.message}`)); });
  sock.ev.on('messages.upsert', (u) => { if (vigente()) alMensaje(s, u); });
  sock.ev.on('connection.update', async (u) => {
    if (!vigente()) return;   // eventos de un socket viejo
    try {
      if (u.qr) {
        s.qr = u.qr;
        s.qrDataUrl = await QRCode.toDataURL(u.qr, { margin: 1, width: 300 });
        if (s.estado !== 'esperando_qr') log(s.id, 'ESPERANDO QR', 'código generado');
        Object.assign(s, { estado: 'esperando_qr', qrDesde: Date.now(), error: null });
      }
      if (u.connection === 'connecting' && s.estado !== 'esperando_qr' && s.estado !== 'reconectando') s.estado = 'conectando';
      if (u.connection === 'open') {
        const reconexion = s.intentos > 0;
        s.registrada = true;
        Object.assign(s, { estado: 'conectado', numero: numeroDeJid(sock.user?.id), qr: null, qrDataUrl: null, qrDesde: null, error: null, intentos: 0, proximoIntento: null });
        log(s.id, 'CONECTADO', `${s.numero ? `****${s.numero.slice(-4)}` : ''}${reconexion ? ' (reconectado)' : ''}`);
      }
      if (u.connection === 'close') {
        const e = u.lastDisconnect?.error;
        log(s.id, 'DESCONEXIÓN', `código ${e?.output?.statusCode ?? '—'}${e?.message ? ` (${e.message})` : ''}`);
        await manejarCierre(s, e);
      }
    } catch (err) { log(s.id, 'ERROR', err.message); }
  });
}

/**
 * Abre (o reutiliza) la sesión del club. Con sesión vinculada reconecta sin QR; sin sesión genera un QR.
 * Nunca abre dos sockets para el mismo complejo.
 */
async function conectar(clubId) {
  const id = Number(clubId);
  const actual = sesiones.get(id);
  if (actual && !TERMINALES.includes(actual.estado)) {
    // Reconectando y el administrador pide "Reintentar": intentar ya, sin esperar el backoff
    if (actual.estado === 'reconectando') { clearTimeout(actual.timer); abrir(actual).catch(e => programarReconexion(actual, e.message)); }
    return actual;
  }
  if (!authFactory) await baileysLib.cargar();   // 501 claro si no está instalado / modo manual
  const s = nueva(id);
  sesiones.set(id, s);
  log(id, credsRegistradas(id) ? 'CONECTANDO' : 'INICIALIZANDO', credsRegistradas(id) ? 'sesión guardada' : 'nueva vinculación (QR)');
  try { await abrir(s); } catch (err) {
    console.error(`[Baileys] club ${id} → ERROR al iniciar:`, err.message);
    if (s.registrada || credsRegistradas(id)) programarReconexion(s, 'no se pudo abrir el socket');
    else Object.assign(s, { estado: 'error', error: 'No se pudo iniciar la conexión con WhatsApp. Reintentá en unos segundos.' });
  }
  return s;
}

/** Estado para el panel (sin datos sensibles: el QR solo mientras está vigente). */
async function estado(clubId) {
  if (!isAvailable()) return { disponible: false, estado: 'no_instalado', qr: null };
  const id = Number(clubId);
  let s = sesiones.get(id);
  // Proceso reiniciado con sesión vinculada → reabrir en segundo plano (sin QR)
  if (!s && credsRegistradas(id)) { conectar(id).catch(() => {}); s = sesiones.get(id); }
  if (!s) return { disponible: true, estado: 'desconectado', qr: null, vinculado: false, numero: null, error: null };
  const qrVigente = s.estado === 'esperando_qr' && s.qrDataUrl && Date.now() - (s.qrDesde || 0) < QR_VIGENCIA_MS;
  return {
    disponible: true,
    estado: s.estado === 'esperando_qr' && !qrVigente ? 'conectando' : s.estado,
    qr: qrVigente ? s.qrDataUrl : null,
    numero: s.numero || null,
    vinculado: s.estado === 'conectado' || s.registrada,
    error: s.error,
    reintentos: s.intentos,
    proximo_intento: s.estado === 'reconectando' ? s.proximoIntento : null,
  };
}

/** Desvinculación pedida por el administrador: cierra la sesión en WhatsApp y borra las credenciales del club. */
async function desconectar(clubId) {
  const id = Number(clubId);
  const s = sesiones.get(id);
  if (s) { s.cerrando = true; try { await s.sock?.logout(); } catch { /* ya cerrada */ } cerrarSocket(s); }
  sesiones.delete(id);
  borrarCredenciales(id);
  log(id, 'DESVINCULADO', 'por el administrador');
}

async function socketListo(clubId) {
  const id = Number(clubId);
  let s = sesiones.get(id);
  // Enviar no debe abrir una vinculación nueva (QR): solo reabre una sesión ya vinculada
  if ((!s || TERMINALES.includes(s.estado)) && credsRegistradas(id)) s = await conectar(id);
  if (s?.estado !== 'conectado' || !s.sock) {
    const e = new Error('La sesión de WhatsApp (Baileys) del club no está vinculada.');
    e.status = 409; e.code = 'BAILEYS_NOT_CONNECTED';
    throw e;
  }
  return s.sock;
}

// Acepta un número o un JID completo (p. ej. …@lid de chats nuevos)
const jid = (tel) => (String(tel).includes('@') ? String(tel) : `${String(tel).replace(/\D/g, '')}@s.whatsapp.net`);

async function enviarTexto(clubId, telefono, texto) {
  const sock = await socketListo(clubId);
  return sock.sendMessage(jid(telefono), { text: texto });
}

/** Imagen (Buffer o URL) con epígrafe. */
async function enviarImagen(clubId, telefono, imagen, caption = '') {
  const sock = await socketListo(clubId);
  const image = Buffer.isBuffer(imagen) ? imagen : { url: imagen };
  return sock.sendMessage(jid(telefono), { image, caption });
}

/**
 * Mensaje INTERACTIVO (botones / lista / botón de enlace) con el formato nativeFlow de WhatsApp.
 * Baileys 6.7.x ya no arma botones con sendMessage: se construye el proto y se envía con relayMessage.
 * ⚠️ WhatsApp no garantiza que todos los clientes lo muestren (depende de app, versión y tipo de cuenta) y el
 * envío "exitoso" no confirma que se vea: por eso es OPCIONAL (WHATSAPP_BAILEYS_BOTONES=1) y el adaptador
 * siempre acepta la respuesta por número.
 * @param {{header?:string, body:string, footer?:string, botones:Array<{name:string, params:object}>}} m
 */
async function enviarInteractivo(clubId, telefono, m) {
  const sock = await socketListo(clubId);
  const lib = await baileysLib.cargar();
  const { proto, generateWAMessageFromContent } = lib;
  const contenido = {
    viewOnceMessage: {
      message: {
        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
        interactiveMessage: proto.Message.InteractiveMessage.create({
          ...(m.header && { header: proto.Message.InteractiveMessage.Header.create({ title: m.header, hasMediaAttachment: false }) }),
          body: proto.Message.InteractiveMessage.Body.create({ text: m.body || ' ' }),
          ...(m.footer && { footer: proto.Message.InteractiveMessage.Footer.create({ text: m.footer }) }),
          nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
            buttons: m.botones.map(b => ({ name: b.name, buttonParamsJson: JSON.stringify(b.params) })),
          }),
        }),
      },
    },
  };
  const msg = generateWAMessageFromContent(jid(telefono), contenido, { userJid: sock.user?.id });
  await sock.relayMessage(msg.key.remoteJid, msg.message, { messageId: msg.key.id });
  return msg;
}

/** Vigilancia: socket caído sin evento de cierre, o reconexión perdida. */
function vigilar() {
  for (const s of sesiones.values()) {
    if (s.cerrando) continue;
    const ws = s.sock?.ws;
    if (s.estado === 'conectado' && ws && typeof ws.isOpen === 'boolean' && !ws.isOpen && !ws.isConnecting) {
      log(s.id, 'VIGILANCIA', 'socket caído sin aviso');
      programarReconexion(s, 'socket caído');
    } else if (s.estado === 'reconectando' && !s.timer) programarReconexion(s, 'reconexión perdida');
  }
}
let timerVigilancia = null;

/** Al arrancar: reabre las sesiones vinculadas de los clubes que usan Baileys (escalonadas). */
async function restaurarClubes() {
  if (!isAvailable()) return 0;
  if (!timerVigilancia) { timerVigilancia = setInterval(vigilar, 60000); timerVigilancia.unref?.(); }
  const { ClubIntegration } = require('../models');
  const filas = await ClubIntegration.findAll({ where: { wa_provider: 'baileys', activo: true }, attributes: ['club_id'] });
  let n = 0;
  for (const f of filas) {
    if (credsRegistradas(f.club_id)) {
      n++; const t = setTimeout(() => conectar(f.club_id).catch(err => console.error(`[Baileys] club ${f.club_id} restaurar:`, err.message)), n * 1500);
      t.unref?.();
    }
  }
  return n;
}

/** Apagado: cierra los sockets SIN cerrar sesión en WhatsApp (las credenciales quedan para el próximo arranque). */
function cerrarTodo() {
  for (const s of sesiones.values()) { s.cerrando = true; cerrarSocket(s); }
  const n = sesiones.size;
  sesiones.clear();
  return n;
}

module.exports = {
  restaurarClubes, isAvailable, conectar, estado, desconectar, enviarTexto, enviarImagen, enviarInteractivo, vigilar, cerrarTodo,
  // pruebas
  _sesiones: sesiones, _setAuthFactory: (f) => { authFactory = f; }, _dirDe: dirDe,
};
