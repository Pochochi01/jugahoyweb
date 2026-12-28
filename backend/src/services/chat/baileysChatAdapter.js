'use strict';
/**
 * services/chat/baileysChatAdapter.js — Adaptador del chatbot para Baileys (WhatsApp Web).
 *
 * El chatbot arma sus mensajes con el formato de la Cloud API de Meta (texto,
 * listas, botones, links). WhatsApp Web no muestra listas/botones interactivos,
 * así que este adaptador los convierte en un MENÚ NUMERADO de texto y recuerda
 * qué número corresponde a cada opción (por club + teléfono). Cuando la persona
 * responde con ese número, `entrante()` lo traduce de vuelta a la respuesta
 * interactiva que el chatbot espera. Así el mismo flujo (turnos por WhatsApp,
 * turnos por la web, etc.) funciona igual con ambos proveedores.
 */
const baileys = require('../baileysService');

const OPCIONES_TTL_MS = 30 * 60 * 1000;
const opciones = new Map();   // `${clubId}:${tel}` → { items: [{id,title,kind}], t }
const jids = new Map();
const tipos = new Map();      // `${clubId}:${tel}` → Map(id → kind) de los botones/listas enviados (TTL de opciones)       // `${clubId}:${tel}` → jid real (puede ser @lid)

const digitos = (t) => String(t || '').replace(/\D/g, '');
const clave = (clubId, tel) => `${clubId}:${digitos(tel)}`;

/** Convierte un payload estilo Meta en texto plano + opciones numeradas. */
function renderizar(payload) {
  if (payload.type === 'text') return { texto: payload.text?.body || '', items: [] };
  if (payload.type === 'image') return { texto: payload.image?.caption || '', imagen: payload.image?.link, items: [] };
  if (payload.type === 'template') {
    const params = payload.template?.components?.flatMap(c => c.parameters || []).map(p => p.text).filter(Boolean) || [];
    return { texto: params.join('\n'), items: [] };
  }
  const it = payload.interactive || {};
  const partes = [];
  if (it.header?.text) partes.push(`*${it.header.text}*`);
  if (it.body?.text) partes.push(it.body.text);
  const items = [];
  if (it.type === 'list') {
    for (const sec of it.action?.sections || []) {
      if (sec.title && (it.action.sections.length > 1)) partes.push(`\n_${sec.title}_`);
      for (const r of sec.rows || []) items.push({ id: r.id, title: r.title, desc: r.description, kind: 'list_reply' });
    }
  } else if (it.type === 'button') {
    for (const b of it.action?.buttons || []) items.push({ id: b.reply?.id, title: b.reply?.title, kind: 'button_reply' });
  } else if (it.type === 'cta_url') {
    const p = it.action?.parameters || {};
    partes.push(`${p.display_text ? `${p.display_text}: ` : ''}${p.url || ''}`);
  }
  if (items.length) {
    partes.push('');
    items.forEach((o, i) => partes.push(`*${i + 1}.* ${o.title.replace(/^\d+\.\s*/, '')}${o.desc ? ` — _${o.desc}_` : ''}`));
    partes.push('\n_Respondé con el número de la opción · *0* para volver al menú principal._');
  }
  if (it.footer?.text) partes.push(`\n${it.footer.text}`);
  return { texto: partes.join('\n').trim(), items };
}

/**
 * Envía un payload del chatbot por la sesión de Baileys del club.
 * @param {object} payload  formato Meta ({ to, type, text|interactive|image|template })
 * @param {{clubId:number}} creds
 */
/** Botones interactivos de WhatsApp (nativeFlow): solo con WHATSAPP_BAILEYS_BOTONES=1 (ver baileysService). */
const botonesHabilitados = () => ['1', 'true', 'si', 'sí', 'on'].includes(String(process.env.WHATSAPP_BAILEYS_BOTONES || '').toLowerCase());

/**
 * Payload interactivo estilo Meta → mensaje nativeFlow (mismos ids que con Meta: menu_turnos, dur_…, confirm_…).
 *  - list    → botón "single_select" que despliega la lista
 *  - button  → hasta 3 botones "quick_reply"
 *  - cta_url → botón "cta_url" que abre EXACTAMENTE la misma URL
 */
function aNativeFlow(payload) {
  const it = payload.interactive || {};
  const base = { header: it.header?.text, body: it.body?.text || ' ', footer: it.footer?.text };
  if (it.type === 'list') {
    const sections = (it.action?.sections || []).map(sec => ({
      title: sec.title || 'Opciones',
      rows: (sec.rows || []).map(r => ({ id: r.id, title: String(r.title).slice(0, 24), description: String(r.description || '').slice(0, 72) })),
    }));
    return { ...base, botones: [{ name: 'single_select', params: { title: it.action?.button || 'Ver opciones', sections } }] };
  }
  if (it.type === 'button') {
    return { ...base, botones: (it.action?.buttons || []).slice(0, 3).map(b => ({ name: 'quick_reply', params: { display_text: b.reply?.title, id: b.reply?.id } })) };
  }
  if (it.type === 'cta_url') {
    const p = it.action?.parameters || {};
    return { ...base, botones: [{ name: 'cta_url', params: { display_text: p.display_text || 'Abrir', url: p.url, merchant_url: p.url } }] };
  }
  return null;
}

async function send(payload, creds) {
  const { clubId } = creds;
  const tel = digitos(payload.to);
  const { texto, imagen, items } = renderizar(payload);
  const k = clave(clubId, tel);
  // Las opciones numeradas se guardan SIEMPRE: aunque se manden botones, responder "2" sigue funcionando
  if (items.length) {
    opciones.set(k, { items, t: Date.now() });
    // Tipo de cada ID enviado: un botón de un mensaje anterior sigue llegando con su tipo correcto
    const prev = tipos.get(k);
    const mapa = prev && Date.now() - prev.t < OPCIONES_TTL_MS ? prev.m : new Map();
    for (const o of items) mapa.set(o.id, o.kind);
    if (mapa.size > 200) mapa.delete(mapa.keys().next().value);
    tipos.set(k, { m: mapa, t: Date.now() });
  }
  const jid = jids.get(k);
  if (botonesHabilitados() && payload.type === 'interactive') {
    const nf = aNativeFlow(payload);
    if (nf?.botones?.length) {
      try {
        const r = await baileys.enviarInteractivo(clubId, jid || tel, nf);
        console.log(`[WhatsApp][baileys] → interactivo (${payload.interactive.type}) a ****${tel.slice(-4)} · complejo ${clubId}`);
        return { ok: true, via: 'baileys', interactivo: true, id: r?.key?.id };
      } catch (err) {
        // Respaldo: el mismo contenido como menú numerado (el flujo de reserva no se interrumpe)
        console.warn(`[WhatsApp][baileys] botones no disponibles (${err.message}) → menú numerado · complejo ${clubId}`);
      }
    }
  }
  const r = imagen
    ? await baileys.enviarImagen(clubId, jid || tel, imagen, texto)
    : await baileys.enviarTexto(clubId, jid || tel, texto);
  console.log(`[WhatsApp][baileys] → enviado a ****${tel.slice(-4)} · complejo ${clubId}`);
  return { ok: true, via: 'baileys', id: r?.key?.id };
}

/** ID de la opción elegida en un mensaje de respuesta interactiva (nativeFlow, botones o lista). */
function idRespuesta(c) {
  const nf = c.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (nf) { try { const p = JSON.parse(nf); return p.id || p.selectedRowId || null; } catch { return null; } }
  return c.buttonsResponseMessage?.selectedButtonId || c.listResponseMessage?.singleSelectReply?.selectedRowId
    || c.templateButtonReplyMessage?.selectedId || null;
}

/**
 * Normaliza un mensaje entrante de Baileys al formato de Meta que entiende el
 * chatbot. Si el texto es el número de una opción del último menú enviado, se
 * devuelve como respuesta interactiva (list_reply / button_reply).
 * @returns {object|null} msg estilo Meta, o null si no es un mensaje de texto útil
 */
function entrante(clubId, m) {
  if (!m?.message || m.key?.fromMe) return null;
  const jid = m.key.remoteJid || '';
  if (jid.endsWith('@g.us') || jid === 'status@broadcast') return null;   // grupos / estados
  // Número real (en chats con @lid, Baileys lo informa aparte)
  const tel = digitos((m.key.senderPn || m.key.participantPn || jid).split('@')[0].split(':')[0]);
  const k = clave(clubId, tel);
  jids.set(k, jid);
  const c = m.message.ephemeralMessage?.message || m.message;
  // Respuesta a un botón / lista interactiva: se usa el ID interno (no el texto visible)
  const idBoton = idRespuesta(c);
  if (idBoton) {
    const op = opciones.get(k);
    const o = op?.items.find(x => x.id === idBoton);
    const kind = o?.kind || tipos.get(k)?.m.get(idBoton) || (/^(confirm_|pago_|discard_|wlmas_|wlsalir$)/.test(idBoton) ? 'button_reply' : 'list_reply');
    return { from: tel, id: m.key.id, type: 'interactive', interactive: { type: kind, [kind]: { id: idBoton, title: o?.title || '' } } };
  }
  const texto = (c.conversation || c.extendedTextMessage?.text || c.imageMessage?.caption || '').trim();
  if (!texto) return null;
  // "0" → menú principal (atajo del menú numerado)
  if (texto === '0') return { from: tel, id: m.key.id, type: 'text', text: { body: 'hola' } };

  const op = opciones.get(k);
  const n = /^\d{1,2}$/.test(texto) ? Number(texto) : null;
  if (op && n && Date.now() - op.t < OPCIONES_TTL_MS && op.items[n - 1]) {
    const o = op.items[n - 1];
    return { from: tel, id: m.key.id, type: 'interactive', interactive: { type: o.kind, [o.kind]: { id: o.id, title: o.title } } };
  }
  return { from: tel, id: m.key.id, type: 'text', text: { body: texto } };
}

module.exports = { send, entrante, renderizar, aNativeFlow, idRespuesta };
