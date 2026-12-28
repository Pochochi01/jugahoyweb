/**
 * tests/baileys-reconexion.test.js — Chatbot del complejo por Baileys: QR, estados, reconexión y sesiones.
 *
 *   npm run test:baileys:reconexion
 *
 * Usa un socket SIMULADO (no se conecta a WhatsApp ni toca sesiones reales): credenciales en una carpeta
 * temporal propia. Pruebas 1–6 del requerimiento a nivel servicio.
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
const os = require('os'), path = require('path'), fs = require('fs');
process.env.WHATSAPP_BAILEYS_CHATBOT = '1';
process.env.WA_RECONEXION_BASE_MS = '30';
process.env.BAILEYS_AUTH_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'baileys-test-'));
const { EventEmitter } = require('events');

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };
const espera = (ms) => new Promise(r => setTimeout(r, ms));
const hasta = async (fn, ms = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await espera(10); } return false; };

(async () => {
  const ent = require('../src/services/whatsappEntidad/sesiones');
  const svc = require('../src/services/baileysService');
  const sockets = [];
  // Socket simulado: emite eventos como Baileys
  ent.setSocketFactory(() => {
    const ev = new EventEmitter();
    const sock = { ev, user: null, ws: { isOpen: true, isConnecting: false }, ended: false, end() { this.ended = true; }, logout: async () => {}, sendMessage: async () => ({}) };
    sockets.push(sock);
    return sock;
  });
  // Credenciales en archivo (como useMultiFileAuthState): creds.json con registered
  svc._setAuthFactory(async (dir) => {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'creds.json');
    const creds = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { registered: false };
    return { state: { creds }, saveCreds: async () => fs.writeFileSync(f, JSON.stringify(creds)) };
  });
  const vincular = (id) => { fs.mkdirSync(svc._dirDe(id), { recursive: true }); fs.writeFileSync(path.join(svc._dirDe(id), 'creds.json'), JSON.stringify({ registered: true })); };
  const cerrar = (sock, code, message = 'x') => sock.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: Object.assign(new Error(message), { output: { statusCode: code } }) } });
  const abrir = (sock, numero = '5493811234567') => { sock.user = { id: `${numero}:3@s.whatsapp.net` }; sock.ev.emit('connection.update', { connection: 'open' }); };

  try {
    // ── 1: sin sesión → QR ──
    ok((await svc.estado(101)).estado === 'desconectado', '1: sin sesión vinculada → estado desconectado (el panel pide el QR)');
    await svc.conectar(101);
    sockets.at(-1).ev.emit('connection.update', { qr: 'QR-DE-PRUEBA' });
    const e1 = await (async () => { await hasta(async () => (await svc.estado(101)).qr); return svc.estado(101); })();
    ok(e1.estado === 'esperando_qr' && /^data:image\/png;base64,/.test(e1.qr), '1: se genera el QR y se muestra como imagen (estado "Esperando escaneo")');

    // ── 2: escanear → conectado (515 tras el escaneo → reconexión inmediata) ──
    vincular(101);
    cerrar(sockets.at(-1), 515, 'restart required');
    await hasta(() => sockets.length === 2);
    abrir(sockets.at(-1));
    const e2 = await svc.estado(101);
    ok(e2.estado === 'conectado' && e2.numero === '5493811234567' && e2.qr === null, '2: vinculado → "Conectado", número visible, sin QR');

    // ── 6: sin conexiones duplicadas ──
    const antes = sockets.length;
    await Promise.all([svc.conectar(101), svc.conectar(101), svc.conectar(101)]);
    ok(sockets.length === antes, '6: pedir conectar varias veces no abre sockets nuevos');

    // ── 4: corte temporal → reconecta solo con la sesión guardada ──
    const viejo = sockets.at(-1);
    cerrar(viejo, 428, 'Connection Closed');
    ok((await svc.estado(101)).estado === 'reconectando', '4: corte de conexión → "Reconectando"');
    await hasta(() => sockets.length === antes + 1, 3000);
    ok(sockets.length === antes + 1 && viejo.ended, '4: abre UN socket nuevo y cierra el anterior');
    cerrar(sockets.at(-1), 408, 'timed out');   // vuelve a fallar → espera creciente
    const e4 = await svc.estado(101);
    ok(e4.estado === 'reconectando' && e4.reintentos === 2 && fs.existsSync(path.join(svc._dirDe(101), 'creds.json')), '4: sigue reintentando (intento 2) y NO borra las credenciales');
    await hasta(() => sockets.length === antes + 2, 3000);
    abrir(sockets.at(-1));
    ok((await svc.estado(101)).estado === 'conectado' && (await svc.estado(101)).reintentos === 0, '4: al volver la conexión → "Conectado" sin escanear');
    // Eventos del socket viejo se ignoran (sin listeners duplicados)
    cerrar(viejo, 428);
    ok((await svc.estado(101)).estado === 'conectado', '6: un evento tardío del socket viejo no afecta a la sesión vigente');

    // Mensajes: el mismo mensaje reenviado tras reconectar no se procesa dos veces
    const integ = require('../src/services/integrations.service');
    const bot = require('../src/controllers/chatbotController');
    const procesados = [];
    const [gmc, pm] = [integ.getMetaCredentials, bot.procesarMensaje];
    integ.getMetaCredentials = async () => ({ provider: 'baileys', configured: true });
    bot.procesarMensaje = async (_ctx, msg) => { procesados.push(msg.id); };
    const msg = { key: { id: 'MSG1', remoteJid: '5493810000000@s.whatsapp.net', fromMe: false }, message: { conversation: 'hola' } };
    sockets.at(-1).ev.emit('messages.upsert', { type: 'notify', messages: [msg] });
    sockets.at(-1).ev.emit('messages.upsert', { type: 'notify', messages: [msg] });
    await espera(50);
    ok(procesados.length === 1, 'chatbot: el mismo mensaje no se responde dos veces');
    integ.getMetaCredentials = gmc; bot.procesarMensaje = pm;

    // ── 3: reinicio del backend → recupera la sesión sin QR ──
    svc.cerrarTodo();
    const nAntes = sockets.length;
    const e3 = await svc.estado(101);   // como al abrir el panel tras un pm2 restart
    await hasta(() => sockets.length === nAntes + 1);
    abrir(sockets.at(-1));
    const e3b = await svc.estado(101);
    ok(['conectando', 'inicializando'].includes(e3.estado) && e3b.estado === 'conectado' && !e3b.qr, '3: tras reiniciar, la sesión guardada se reabre sola y conecta sin pedir QR');

    // ── 5: credenciales inválidas / desvinculado desde el teléfono → nueva vinculación ──
    cerrar(sockets.at(-1), 401, 'logged out');
    const e5 = await svc.estado(101);
    ok(e5.estado === 'requiere_vinculacion' && /escanear/i.test(e5.error) && !fs.existsSync(svc._dirDe(101)), '5: sesión invalidada → "Requiere nueva vinculación" y no se reutilizan las credenciales inválidas');
    const n5 = sockets.length;
    await espera(150);
    ok(sockets.length === n5, '5: no intenta reconectar con credenciales inválidas');
    await svc.conectar(101);
    sockets.at(-1).ev.emit('connection.update', { qr: 'QR-2' });
    await hasta(async () => (await svc.estado(101)).qr);
    ok((await svc.estado(101)).estado === 'esperando_qr', '5: "Generar QR" vuelve a pedir la vinculación');

    // QR vencido sin escanear → no queda un QR viejo en pantalla
    cerrar(sockets.at(-1), 408, 'QR refs attempts ended');
    const eq = await svc.estado(101);
    ok(eq.estado === 'requiere_vinculacion' && eq.qr === null && /venci/i.test(eq.error), 'QR vencido → se oculta y se ofrece generar uno nuevo');

    // ── Aislamiento entre complejos ──
    vincular(202);
    await svc.conectar(202);
    abrir(sockets.at(-1), '5493819999999');
    ok((await svc.estado(202)).numero === '5493819999999' && (await svc.estado(101)).numero !== '5493819999999', 'aislamiento: cada complejo tiene su propia sesión y número');
    ok(svc._dirDe(202) !== svc._dirDe(101), 'aislamiento: credenciales en carpetas separadas por complejo');

    // 440: la sesión se abrió en otro proceso → se detiene sin borrar credenciales
    cerrar(sockets.at(-1), 440, 'replaced');
    const e440 = await svc.estado(202);
    ok(e440.estado === 'desconectado' && fs.existsSync(path.join(svc._dirDe(202), 'creds.json')) && e440.vinculado, '440: se detiene (no pelea con el otro proceso) y conserva la sesión para "Reintentar conexión"');

    // Desvincular a pedido del administrador
    await svc.desconectar(202);
    ok(!fs.existsSync(svc._dirDe(202)) && (await svc.estado(202)).estado === 'desconectado', 'desvincular: borra solo la sesión de ese complejo');
  } catch (e) {
    console.error(e); fallas++;
  } finally {
    svc.cerrarTodo();
    fs.rmSync(process.env.BAILEYS_AUTH_DIR, { recursive: true, force: true });
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    try { await require('../src/models').sequelize.close(); } catch { /* sin conexión abierta */ }
    process.exit(fallas ? 1 : 0);
  }
})();
