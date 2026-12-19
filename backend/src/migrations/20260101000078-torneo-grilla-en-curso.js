'use strict';
/**
 * Grilla de partidos: inicio del torneo y partidos EN CURSO.
 *  - torneos.iniciado_at / iniciado_por: el torneo se inició (acción "Iniciar torneo"; idempotente).
 *  - torneo_partidos.iniciado_at: el partido está EN CURSO (desde que se inició hasta que tiene resultado).
 * El orden de juego y la cancha NO se duplican: son los de siempre (fecha + hora + field_id).
 * FINALIZADO = estado jugado / walkover (existente). PRÓXIMO se calcula (no se guarda).
 * Rollback: down() quita las columnas (los resultados y la programación no se tocan).
 */
module.exports = {
  async up(qi, S) {
    const t = await qi.describeTable('torneos');
    if (!t.iniciado_at) await qi.addColumn('torneos', 'iniciado_at', { type: S.DATE, allowNull: true });
    if (!t.iniciado_por) await qi.addColumn('torneos', 'iniciado_por', { type: S.STRING(150), allowNull: true });
    const p = await qi.describeTable('torneo_partidos');
    if (!p.iniciado_at) await qi.addColumn('torneo_partidos', 'iniciado_at', { type: S.DATE, allowNull: true });
    const idx = (await qi.showIndex('torneo_partidos')).map(i => i.name);
    if (!idx.includes('idx_torneo_partidos_grilla')) await qi.addIndex('torneo_partidos', ['torneo_id', 'field_id', 'fecha', 'hora'], { name: 'idx_torneo_partidos_grilla' });
  },
  async down(qi) {
    await qi.removeIndex('torneo_partidos', 'idx_torneo_partidos_grilla').catch(() => {});
    await qi.removeColumn('torneo_partidos', 'iniciado_at').catch(() => {});
    await qi.removeColumn('torneos', 'iniciado_por').catch(() => {});
    await qi.removeColumn('torneos', 'iniciado_at').catch(() => {});
  },
};
