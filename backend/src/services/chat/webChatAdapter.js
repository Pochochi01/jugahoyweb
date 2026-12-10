'use strict';
/**
 * services/chat/webChatAdapter.js — Adaptador del chatbot para el canal "WhatsApp Web" interno
 * (chat dentro de la aplicación). Tercer proveedor junto a Meta y Baileys:
 *
 *   procesarMensaje (motor único, chatbotController) → wa.sendMessage(payload, creds)
 *        ├─ Meta     → Cloud API
 *        ├─ Baileys  → WhatsApp Web del club (menú numerado)
 *        └─ web      → este adaptador: guarda el mensaje en chat_web_mensajes y lo emite (SSE)
 *
 * El motor arma los mensajes con el formato de Meta; acá se convierten a un contenido
 * estructurado para dibujar burbujas, listas y botones. No hay lógica de negocio.
 */
const { EventEmitter } = require('events');

const bus = new EventEmitter();
bus.setMaxListeners(0);

/** Paso de la conversación según los ids de las opciones que se muestran. */
const PASOS = [['menu_', 'menu'], ['day_', 'dia'], ['dep_', 'deporte'], ['grp_', 'franja'], ['dur_', 'duracion'],
  ['hr_', 'hora'], ['slot_', 'cancha'], ['wla_', 'lista_espera'], ['wl_', 'franja'], ['confirm_', 'confirmar'], ['pago_', 'pago'], ['wlmas_', 'lista_espera']];
const pasoDe = (ids) => {
  for (const id of ids) {
    const p = PASOS.find(([pref]) => String(id).startsWith(pref));
    if (p) return p[1];
  }
  return null;
};

const limpiar = (s, max = 4096) => String(s ?? '').slice(0, max);
const urlSegura = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);

/**
 * Payload estilo Meta → { tipo, contenido }.
 *   texto   { texto }
 *   lista   { encabezado, texto, pie, boton, secciones: [{ titulo, opciones: [{ id, titulo, descripcion }] }] }
 *   botones { encabezado, texto, pie, opciones: [{ id, titulo }] }
 *   link    { encabezado, texto, pie, link: { texto, url } }
 *   imagen  { url, texto }
 */
function normalizar(payload = {}) {
  if (payload.type === 'text') return { tipo: 'texto', contenido: { texto: limpiar(payload.text?.body) } };
  if (payload.type === 'image') return { tipo: 'imagen', contenido: { url: urlSegura(payload.image?.link), texto: limpiar(payload.image?.caption) } };
  if (payload.type === 'template') {
    const params = payload.template?.components?.flatMap(c => c.parameters || []).map(p => p.text).filter(Boolean) || [];
    return { tipo: 'texto', contenido: { texto: limpiar(params.join('\n')) } };
  }
  const it = payload.interactive || {};
  const base = { encabezado: limpiar(it.header?.text, 120) || null, texto: limpiar(it.body?.text), pie: limpiar(it.footer?.text, 120) || null };
  if (it.type === 'list') {
    return {
      tipo: 'lista',
      contenido: {
        ...base, boton: limpiar(it.action?.button, 40) || 'Ver opciones',
        secciones: (it.action?.sections || []).map(sec => ({
          titulo: limpiar(sec.title, 60) || null,
          opciones: (sec.rows || []).map(r => ({ id: String(r.id), titulo: limpiar(r.title, 80), descripcion: limpiar(r.description, 120) || null })),
        })),
      },
    };
  }
  if (it.type === 'button') {
    return { tipo: 'botones', contenido: { ...base, opciones: (it.action?.buttons || []).map(b => ({ id: String(b.reply?.id), titulo: limpiar(b.reply?.title, 40) })) } };
  }
  if (it.type === 'cta_url') {
    const p = it.action?.parameters || {};
    return { tipo: 'link', contenido: { ...base, link: { texto: limpiar(p.display_text, 40) || 'Abrir', url: urlSegura(p.url) } } };
  }
  return { tipo: 'texto', contenido: { texto: limpiar(it.body?.text || '') } };
}

/** Ids de opción que ofrece un contenido (validación de respuestas). */
function opcionesDe(tipo, contenido) {
  if (tipo === 'lista') return contenido.secciones.flatMap(s => s.opciones.map(o => ({ ...o, kind: 'list_reply' })));
  if (tipo === 'botones') return contenido.opciones.map(o => ({ ...o, kind: 'button_reply' }));
  return [];
}

/**
 * Envía (guarda + emite) un mensaje del bot a la sesión web.
 * @param {object} payload  formato Meta
 * @param {{ provider:'web', sesionId:number }} creds
 */
async function send(payload, creds) {
  const { ChatWebMensaje, ChatWebSesion } = require('../../models');
  const { tipo, contenido } = normalizar(payload);
  const m = await ChatWebMensaje.create({ sesion_id: creds.sesionId, direccion: 'salida', tipo, contenido, estado: 'entregado' });
  const paso = pasoDe(opcionesDe(tipo, contenido).map(o => o.id));
  await ChatWebSesion.update({ ultima_interaccion: new Date(), ...(paso && { paso }) }, { where: { id: creds.sesionId } });
  bus.emit(`sesion:${creds.sesionId}`, { evento: 'mensaje', mensaje: serializar(m) });
  return { ok: true, id: m.id };
}

const serializar = (m) => ({ id: m.id, direccion: m.direccion, tipo: m.tipo, contenido: m.contenido, estado: m.estado, fecha: m.created_at || m.createdAt });

module.exports = { send, normalizar, opcionesDe, pasoDe, serializar, bus };
