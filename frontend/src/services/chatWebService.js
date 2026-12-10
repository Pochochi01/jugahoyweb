import api from './api';

/**
 * "Sacar turnos por WhatsApp Web": chat de turnos con el mismo motor del chatbot de WhatsApp.
 * Backend: routes/chatWeb.js · services/chat/webChatService.js
 */
const baseURL = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : '/api';

export const chatWebService = {
  /** Abre o retoma la conversación con el complejo (nueva = empezar otra). */
  iniciar: (complexId, { nueva = false } = {}) => api.post('/chat-web/sesiones', { complex_id: Number(complexId), nueva }),
  sesiones: () => api.get('/chat-web/sesiones'),
  historial: (id) => api.get(`/chat-web/sesiones/${id}`),
  /** { texto } o { opcion_id } */
  enviar: (id, body) => api.post(`/chat-web/sesiones/${id}/mensajes`, body),
  cerrar: (id) => api.post(`/chat-web/sesiones/${id}/cerrar`),
  /**
   * Eventos en vivo (mensajes, "escribiendo…", leído). EventSource no manda cabeceras:
   * el token va por query (igual que Jugahoy Pay). Devuelve la función para cerrar.
   */
  escuchar(id, onEvento) {
    const es = new EventSource(`${baseURL}/chat-web/sesiones/${id}/eventos?access_token=${encodeURIComponent(localStorage.getItem('token') || '')}`);
    es.onmessage = (e) => { try { onEvento(JSON.parse(e.data)); } catch { /* evento inválido */ } };
    return () => es.close();
  },
};
