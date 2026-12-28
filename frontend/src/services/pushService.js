import api from './api';

/**
 * Web Push: clave pública VAPID, suscripciones, preferencias del usuario y configuración por complejo.
 */
export const pushService = {
  getVapidKey:  ()             => api.get('/notifications/vapid-public-key'),
  subscribe:    (subscription) => api.post('/notifications/subscribe', { subscription }),
  unsubscribe:  (endpoint)     => api.post('/notifications/unsubscribe', { endpoint }),
  // Preferencias del usuario: { push, recordatorios, cancelaciones, lista_espera }
  getPreferencias: ()          => api.get('/notifications/preferencias'),
  setPreferencias: (data)      => api.put('/notifications/preferencias', data),
  // Configuración del complejo (anticipación de recordatorios, cancelaciones, lista de espera)
  getConfigComplejo: (complexId)       => api.get(`/settings/${complexId}/notificaciones-push`),
  setConfigComplejo: (complexId, data) => api.put(`/settings/${complexId}/notificaciones-push`, data),
};
