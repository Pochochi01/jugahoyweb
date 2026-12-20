/**
 * "Ver próximos partidos" de la Grilla: SOLO los partidos cuyo estado de grilla es 'proximo'.
 * 'proximo' es el valor oficial que calcula el backend (grillaService): el primer partido sin terminar ni
 * iniciar de cada cancha, con el torneo iniciado. En la base no hay un estado "próximo" (torneo_partidos.estado
 * es pendiente / programado / jugado / walkover), por eso nunca se deduce de la fecha ni de la falta de resultado.
 * Orden = el de la grilla (fecha, hora, cancha). `division` = division_clave ("8:femenino") o '' para todas.
 */
export const ESTADO_PROXIMO = 'proximo';

export const proximosDe = (g, division = '') => (g?.ordenes || [])
  .flatMap(o => o.celdas.map(c => c.partido))
  .filter(p => p && p.estado === ESTADO_PROXIMO && (!division || p.division_clave === division));
