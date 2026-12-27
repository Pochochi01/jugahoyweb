import axios from 'axios';
import { telefonoTorneo } from './telefonoEntidadService';
import api from './api';

// ── Cliente del organizador ───────────────────────────────────
// Token propio (localStorage 'org_token'), separado del de usuarios: un 401
// lleva al login de organizador, no al de la plataforma.
const baseURL = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : '/api';
export const orgApi = axios.create({ baseURL, headers: { 'Content-Type': 'application/json' } });
orgApi.interceptors.request.use((config) => {
  const token = localStorage.getItem('org_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});
orgApi.interceptors.response.use(
  (res) => res.data,
  (err) => {
    if (err.response?.status === 401 && !err.config?.url?.includes('/login')) {
      localStorage.removeItem('org_token');
      window.location.href = '/organizador/login';
    }
    return Promise.reject(err.response?.data || err);
  },
);

/** URL absoluta de un archivo subido al backend (/uploads/...). */
export const uploadUrl = (p) => (!p ? null : /^https?:/.test(p) ? p : `${import.meta.env.VITE_API_URL || ''}${p}`);

/**
 * Operaciones del panel de torneos para un club.
 * @param {import('axios').AxiosInstance} client  `api` (admin/colaborador) u `orgApi` (organizador)
 * @param {number} cid  complexId
 */
export function torneosStaff(client, cid) {
  const b = `/torneos/club/${cid}`;
  const t = (tid) => `${b}/torneos/${tid}`;
  return {
    // Teléfono propio del torneo (QR Baileys) → telefonoApi
    telefono: (tid) => telefonoTorneo(client, cid, tid),
    // Organizadores (solo admin del club)
    listOrganizadores:  (params)    => client.get(`${b}/organizadores`, { params }),
    complejosOrganizador: ()        => client.get(`${b}/organizadores/complejos`),
    createOrganizador:  (d)         => client.post(`${b}/organizadores`, d),
    updateOrganizador:  (id, d)     => client.put(`${b}/organizadores/${id}`, d),
    deleteOrganizador:  (id)        => client.delete(`${b}/organizadores/${id}`),
    validarTicket:      (codigo)    => client.post(`${b}/tickets/validar`, { codigo }),

    // Ranking anual (temporada + categoría + género)
    // Ranking anual por liga + categoría + año (+ género del circuito)
    ranking_list:   (params)    => client.get(`${b}/ranking`, { params }),
    ranking_upsert: (d)         => client.put(`${b}/ranking`, d),
    ranking_delete: (id)        => client.delete(`${b}/ranking/${id}`),
    ranking_ajuste: (d)         => client.post(`${b}/ranking/ajustes`, d),
    ranking_historial: (params) => client.get(`${b}/ranking/ajustes`, { params }),
    // Ranking anual configurable: temporadas, puntos por instancia y recálculo (Admin General)
    ranking_temporadas:   ()        => client.get(`${b}/ranking/temporadas`),
    ranking_crearTemporada: (d)     => client.post(`${b}/ranking/temporadas`, d),
    ranking_actualizarTemporada: (id, d) => client.put(`${b}/ranking/temporadas/${id}`, d),
    ranking_config:       (temporada) => client.get(`${b}/ranking/configuracion`, { params: { temporada } }),
    ranking_guardarConfig: (temporada, categoriaId, puntos) => client.put(`${b}/ranking/configuracion/${temporada}/${categoriaId}`, { puntos }),
    ranking_recalcular:   (d)       => client.post(`${b}/ranking/recalcular`, d),
    ranking_estadoRecalculo: (id)   => client.get(`${b}/ranking/recalcular/${id}`),
    // Ligas, categorías y jugadores del club
    ligas:         (params)    => client.get(`${b}/ligas`, { params }),
    createLiga:    (d)         => client.post(`${b}/ligas`, d),
    updateLiga:    (id, d)     => client.put(`${b}/ligas/${id}`, d),
    deleteLiga:    (id)        => client.delete(`${b}/ligas/${id}`),
    categorias:    ()          => client.get(`${b}/categorias`),
    jugadores:     (params)    => client.get(`${b}/jugadores`, { params }),

    // Torneos
    list:          ()          => client.get(`${b}/torneos`),
    get:           (tid)       => client.get(t(tid)),
    create:        (d)         => client.post(`${b}/torneos`, d),
    update:        (tid, d)    => client.put(t(tid), d),
    remove:        (tid)       => client.delete(t(tid)),
    setEstado:     (tid, estado) => client.put(`${t(tid)}/estado`, { estado }),
    // Propiedad: solo el creador modifica (backend). Reabrir un finalizado y asignar creador a torneos sin dueño
    reabrir:            (tid)       => client.post(`${t(tid)}/reabrir`),
    candidatosCreador:  (tid)       => client.get(`${t(tid)}/creador/candidatos`),
    asignarCreador:     (tid, d)    => client.put(`${t(tid)}/creador`, d),   // { tipo: 'usuario' | 'organizador', id }
    subirImagen:   (tid, file) => {
      const fd = new FormData(); fd.append('imagen', file);
      return client.post(`${t(tid)}/imagen`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
    },

    // Canchas y horarios
    getCanchas:    (tid)       => client.get(`${t(tid)}/canchas`),
    setCanchas:    (tid, canchas) => client.put(`${t(tid)}/canchas`, { canchas }),
    getSlots:      (tid)       => client.get(`${t(tid)}/slots`),

    // Inscripciones y pagos
    listParejas:   (tid, params) => client.get(`${t(tid)}/parejas`, { params }),
    createPareja:  (tid, d)    => client.post(`${t(tid)}/parejas`, d),
    updatePareja:  (tid, pid, d) => client.put(`${t(tid)}/parejas/${pid}`, d),
    setPago:       (tid, pid, d) => client.put(`${t(tid)}/parejas/${pid}/pago`, d),
    // Inscripciones inteligentes: sugerencias, estado (bloqueo tras zonas), reapertura y auditoría
    buscarJugadores:       (tid, q) => client.get(`${t(tid)}/jugadores/buscar`, { params: { q } }),
    estadoInscripciones:   (tid)    => client.get(`${t(tid)}/inscripciones/estado`),
    reabrirInscripciones:  (tid, d) => client.post(`${t(tid)}/inscripciones/reabrir`, d),
    auditoriaInscripciones:(tid, params) => client.get(`${t(tid)}/inscripciones/auditoria`, { params }),

    // Fixture y resultados
    previewZonas:  (tid, d)    => client.post(`${t(tid)}/zonas/preview`, d),   // siembra en serpiente, sin guardar
    generarZonas:  (tid, d)    => client.post(`${t(tid)}/zonas/generar`, d),
    intercambiarParejasZona: (tid, d) => client.post(`${t(tid)}/zonas/intercambiar-parejas`, d),   // { pareja_a, pareja_b }
    trasladarParejaZona: (tid, d) => client.post(`${t(tid)}/zonas/trasladar-pareja`, d),           // { pareja_id, zona_origen_id, zona_destino_id, aplicar }
    generarLlave:  (tid, d)    => client.post(`${t(tid)}/llave/generar`, d),
    reorganizarLlave: (tid, d) => client.post(`${t(tid)}/llave/reorganizar`, d),   // "Editar llave": { version, partidos }
    // Zonas de 4: armado clásico / personalizado ({ modo, partido1, partido2, aplicar })
    enfrentamientosZona: (tid, zonaId, d) => client.put(`${t(tid)}/zonas/${zonaId}/enfrentamientos`, d),
    // Duración de los partidos antes del inicio ({ duracion_partido, aplicar }: vista previa / reprograma)
    cambiarDuracion: (tid, d) => client.post(`${t(tid)}/duracion`, d),
    // Zona Única: sorteo manual del administrador (orden de las parejas empatadas)
    desempate:     (tid, zonaId, orden) => client.put(`${t(tid)}/zonas/${zonaId}/desempate`, { orden }),
    borrarLlave:   (tid, cat)  => client.delete(`${t(tid)}/categorias/${encodeURIComponent(cat)}/llave`),   // solo Administrador General
    // Plantillas de llaves (solo Administrador General)
    plantillas:          ()        => client.get(`${b}/bracket-templates`),
    probarPlantilla:     (d)       => client.post(`${b}/bracket-templates/probar`, d),
    crearPlantilla:      (d)       => client.post(`${b}/bracket-templates`, d),
    actualizarPlantilla: (id, d)   => client.put(`${b}/bracket-templates/${id}`, d),
    activarPlantilla:    (id, act) => client.put(`${b}/bracket-templates/${id}/activa`, { active: act }),
    inicioLlave:   (tid, cat, d) => client.put(`${t(tid)}/categorias/${encodeURIComponent(cat)}/llave-inicio`, d),   // { fecha, hora } (vacíos = sin inicio fijo)
    // Fijar día / hora / cancha de un partido de la llave de referencia ({ estado: 'pendiente' } = automático)
    programarPrevista: (tid, cat, clave, d) => client.put(`${t(tid)}/categorias/${encodeURIComponent(cat)}/llave-prevista/${clave}`, d),
    fixture:       (tid, categoria_id) => client.get(`${t(tid)}/fixture`, { params: categoria_id ? { categoria_id } : {} }),
    ranking:       (tid, categoria_id) => client.get(`${t(tid)}/ranking`, { params: categoria_id ? { categoria_id } : {} }),
    // Puntaje manual de un jugador en las posiciones (solo admin del club) + historial
    setPuntaje:    (tid, jugadorId, d) => client.put(`${t(tid)}/jugadores/${jugadorId}/puntaje`, d),
    historialPuntajes: (tid, params) => client.get(`${t(tid)}/puntajes/historial`, { params }),
    reprogramar:   (tid, pid, d) => client.put(`${t(tid)}/partidos/${pid}/programacion`, d),
    historialPartido: (tid, pid) => client.get(`${t(tid)}/partidos/${pid}/historial`),
    // Permisos granulares del usuario actual (reprogramar, editar plantel…)
    permisos:      ()          => client.get(`${b}/torneos-permisos`),
    // Grilla de partidos (orden de juego general): ver, intercambiar con 2 toques, iniciar torneo y avanzar por cancha
    grilla:            (tid, o = {})  => client.get(`${t(tid)}/grilla${o.todas ? '?todas=1' : ''}`),
    grillaIntercambiar:(tid, d)       => client.post(`${t(tid)}/grilla/intercambiar`, d),
    grillaMover:       (tid, d)       => client.post(`${t(tid)}/grilla/mover`, d),        // a un slot vacío
    grillaOptimizar:   (tid, aplicar) => client.post(`${t(tid)}/grilla/optimizar`, { aplicar }),   // aplicar=false: vista previa
    iniciarTorneo:     (tid)          => client.post(`${t(tid)}/iniciar`),
    desiniciarTorneo:  (tid, d)       => client.post(`${t(tid)}/desiniciar`, d),   // volver a "Sin iniciar" ({ aplicar })
    iniciarSiguiente:  (tid, fieldId) => client.post(`${t(tid)}/grilla/canchas/${fieldId}/siguiente`),
    // Editar plantel de una inscripción (pareja)
    plantel:          (tid, pid)         => client.get(`${t(tid)}/parejas/${pid}/jugadores`),
    plantelAgregar:   (tid, pid, d)      => client.post(`${t(tid)}/parejas/${pid}/jugadores`, d),
    plantelModificar: (tid, pid, jid, d) => client.put(`${t(tid)}/parejas/${pid}/jugadores/${jid}`, d),
    plantelEliminar:  (tid, pid, jid)    => client.delete(`${t(tid)}/parejas/${pid}/jugadores/${jid}`),
    plantelHistorial: (tid, pid)         => client.get(`${t(tid)}/parejas/${pid}/jugadores/historial`),
    partidos:      (tid, params) => client.get(`${t(tid)}/partidos`, { params }),
    setResultado:  (tid, pid, d) => client.put(`${t(tid)}/partidos/${pid}/resultado`, d),
    borrarResultado: (tid, pid) => client.delete(`${t(tid)}/partidos/${pid}/resultado`),

    // Comunicación
    canal:         (tid)       => client.get(`${t(tid)}/comunicacion/canal`),
    difundir:      (tid, d)    => client.post(`${t(tid)}/comunicacion/mensaje`, d),
    proximos:      (tid)       => client.post(`${t(tid)}/comunicacion/proximos-partidos`, {}),
    // Notificaciones push (Administración > Notificaciones)
    notificaciones:   (params)  => client.get(`${b}/notificaciones`, { params }),
    notifMetricas:    (params)  => client.get(`${b}/notificaciones/metricas`, { params }),
    notifReenviar:    (id)      => client.post(`${b}/notificaciones/${id}/reenviar`, {}),
  };
}

export const organizadorAuth = {
  login: (usuario, password) => orgApi.post('/torneos/organizador/login', { usuario, password }),
  me:    (cid)               => orgApi.get(`/torneos/club/${cid}/organizador/me`),
};

// ── Público ───────────────────────────────────────────────────
export const torneosPublic = {
  list:       (complexId) => api.get(complexId ? `/torneos/public/club/${complexId}` : '/torneos/public'),
  get:        (tid)       => api.get(`/torneos/public/${tid}`),
  fixture:    (tid, categoria_id) => api.get(`/torneos/public/${tid}/fixture`, { params: categoria_id ? { categoria_id } : {} }),
  grilla:     (tid)       => api.get(`/torneos/public/${tid}/grilla`),
  ranking:    (tid, categoria_id) => api.get(`/torneos/public/${tid}/ranking`, { params: categoria_id ? { categoria_id } : {} }),
  miPareja:   (tid, dni)  => api.get(`/torneos/public/${tid}/mi-pareja`, { params: { dni } }),
  // La inscripción pública exige cuenta de jugador: ver jugador.inscribirme (playerPortalService)
  estadoInscripcion: (tid) => api.get(`/torneos/public/${tid}/inscripcion`),
  pagar:      (parejaId)  => api.post(`/torneos/public/parejas/${parejaId}/pagar`),
  syncPago:   (params)    => api.get('/torneos/public/pagos/sync', { params }),
  ticket:     (codigo)    => api.get(`/torneos/public/tickets/${codigo}`),
};
