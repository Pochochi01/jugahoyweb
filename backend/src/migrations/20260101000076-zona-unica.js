'use strict';
/**
 * Zona Única - Todos contra Todos.
 *  - torneos.formato: se agrega 'zona_unica' (la configuración vive en formato_partidos: fase regular,
 *    final y método de carga).
 *  - torneo_resultados.marcador_sets: [sets pareja 1, sets pareja 2] cuando el resultado se carga "en
 *    sets" (ej. 2-1, sin el detalle de cada set). NULL = resultado detallado (como hasta ahora).
 *  - torneo_zonas.desempate: sorteo manual del administrador { pareja_id: orden } (último criterio).
 *  - torneo_tabla_posiciones.empate_grupo: parejas empatadas en todos los criterios automáticos y sin
 *    sorteo (mismo número = mismo empate). NULL = sin empate pendiente.
 * Todo con valores por defecto neutros: los torneos y resultados existentes no cambian.
 * Rollback: down() quita las columnas y vuelve el ENUM (antes, pasar los zona_unica a otra modalidad).
 */
module.exports = {
  async up(qi, S) {
    await qi.changeColumn('torneos', 'formato', { type: S.ENUM('tradicional', 'relampago', 'relampago_rr', 'zona_unica'), allowNull: false, defaultValue: 'tradicional' });
    const res = await qi.describeTable('torneo_resultados');
    if (!res.marcador_sets) await qi.addColumn('torneo_resultados', 'marcador_sets', { type: S.JSON, allowNull: true });
    const z = await qi.describeTable('torneo_zonas');
    if (!z.desempate) await qi.addColumn('torneo_zonas', 'desempate', { type: S.JSON, allowNull: true });
    const tp = await qi.describeTable('torneo_tabla_posiciones');
    if (!tp.empate_grupo) await qi.addColumn('torneo_tabla_posiciones', 'empate_grupo', { type: S.TINYINT, allowNull: true });
  },
  async down(qi, S) {
    await qi.removeColumn('torneo_tabla_posiciones', 'empate_grupo').catch(() => {});
    await qi.removeColumn('torneo_zonas', 'desempate').catch(() => {});
    await qi.removeColumn('torneo_resultados', 'marcador_sets').catch(() => {});
    await qi.sequelize.query("UPDATE torneos SET formato = 'relampago' WHERE formato = 'zona_unica'");
    await qi.changeColumn('torneos', 'formato', { type: S.ENUM('tradicional', 'relampago', 'relampago_rr'), allowNull: false, defaultValue: 'tradicional' });
  },
};
