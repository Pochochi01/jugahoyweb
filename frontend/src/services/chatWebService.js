/**
 * "Sacar turnos por WhatsApp Web": chat de turnos con el mismo motor del chatbot de WhatsApp.
 * Backend: routes/chatWeb.js · services/chat/webChatService.js
 *
 * Identidad:
 *  - acceso desde la opción 5 del chatbot de WhatsApp: token del botón "Abrir chat" (número de
 *    WhatsApp de la conversación + complejo) → cabecera X-Chat-Token, sin login;
 *  - si no hay token, el usuario logueado (Authorization: Bearer).
 * Se usa fetch (no el cliente axios) para que un acceso vencido muestre un aviso en el chat en lugar
 * de mandar al login.
 */
const baseURL = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : '/api';
const CLAVE = (complexId) => `chatWebToken:${complexId}`;

/** Token del botón de WhatsApp para el complejo (persistente: retomar al volver a abrir). */
export const tokenChat = {
  get: (complexId) => { try { return localStorage.getItem(CLAVE(complexId)); } catch { return null; } },
  set: (complexId, t) => { try { localStorage.setItem(CLAVE(complexId), t); } catch { /* modo privado */ } },
  borrar: (complexId) => { try { localStorage.removeItem(CLAVE(complexId)); } catch { /* modo privado */ } },
};

async function req(method, path, { body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['X-Chat-Token'] = token;
  else if (localStorage.getItem('token')) headers.Authorization = `Bearer ${localStorage.getItem('token')}`;
  const r = await fetch(`${baseURL}/chat-web${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw { ...(data || {}), message: data?.message || 'No se pudo conectar con el chat.', status: r.status };
  return data;
}

export const chatWebService = {
  /** Abre o retoma la conversación con el complejo (nueva = empezar otra). */
  iniciar: (complexId, { nueva = false, token } = {}) => req('POST', '/sesiones', { body: { complex_id: Number(complexId), nueva }, token }),
  sesiones: ({ token } = {}) => req('GET', '/sesiones', { token }),
  historial: (id, { token } = {}) => req('GET', `/sesiones/${id}`, { token }),
  /** { texto } o { opcion_id } */
  enviar: (id, body, { token } = {}) => req('POST', `/sesiones/${id}/mensajes`, { body, token }),
  cerrar: (id, { token } = {}) => req('POST', `/sesiones/${id}/cerrar`, { token }),
  /** "Ver mis turnos": próximos turnos del número en el complejo. */
  misTurnos: (complexId, { token } = {}) => req('GET', `/turnos?complex_id=${encodeURIComponent(complexId)}`, { token }),
  /** Eventos en vivo (EventSource no manda cabeceras: credencial por query). Devuelve la función para cerrar. */
  escuchar(id, onEvento, { token } = {}) {
    const cred = token ? `chat_token=${encodeURIComponent(token)}` : `access_token=${encodeURIComponent(localStorage.getItem('token') || '')}`;
    const es = new EventSource(`${baseURL}/chat-web/sesiones/${id}/eventos?${cred}`);
    es.onmessage = (e) => { try { onEvento(JSON.parse(e.data)); } catch { /* evento inválido */ } };
    return () => es.close();
  },
};
