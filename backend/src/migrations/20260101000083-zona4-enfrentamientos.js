'use strict';
/**
 * Zonas de 4: enfrentamientos configurables.
 *  - torneos.zona4_segunda_ronda ENUM('cruzada','ganadores') default 'cruzada':
 *      cruzada   = comportamiento actual (APA): P3 = Ganador P1 vs Perdedor P2 · P4 = Ganador P2 vs Perdedor P1
 *      ganadores = P3 = Ganador P1 vs Ganador P2 · P4 = Perdedor P1 vs Perdedor P2
 *  - torneo_zonas.enfrentamientos JSON NULL: armado de los partidos iniciales de la zona
 *      { modo: 'clasico'|'personalizado', partido1: [id, id], partido2: [id, id], usuario, fecha }. NULL = clásico (1v3 · 2v4).
 * Solo agrega columnas con valores por defecto que reproducen el funcionamiento actual; no toca datos.
 * Rollback: down() quita ambas columnas.
 */
module.exports = {
  async up(qi, S) {
    const t = await qi.describeTable('torneos');
    if (!t.zona4_segunda_ronda) await qi.addColumn('torneos', 'zona4_segunda_ronda', { type: S.ENUM('cruzada', 'ganadores'), allowNull: false, defaultValue: 'cruzada' });
    const z = await qi.describeTable('torneo_zonas');
    if (!z.enfrentamientos) await qi.addColumn('torneo_zonas', 'enfrentamientos', { type: S.JSON, allowNull: true });
  },
  async down(qi) {
    await qi.removeColumn('torneo_zonas', 'enfrentamientos').catch(() => {});
    await qi.removeColumn('torneos', 'zona4_segunda_ronda').catch(() => {});
  },
};
