'use strict';
/**
 * Auditoría del estado de juego del torneo en torneo_inscripcion_eventos (la misma tabla de eventos del torneo):
 * agrega 'torneo_iniciado' y 'torneo_sin_iniciar' al ENUM `accion`. Solo AMPLÍA la lista: los registros existentes
 * no cambian. Rollback: down() vuelve al ENUM anterior (antes borra solo los eventos de estos dos tipos).
 */
const ANTES = ['inscripcion_creada', 'inscripcion_modificada', 'inscripcion_eliminada', 'zonas_generadas', 'inscripciones_bloqueadas', 'inscripciones_reabiertas'];
module.exports = {
  async up(qi, S) {
    await qi.changeColumn('torneo_inscripcion_eventos', 'accion', { type: S.ENUM(...ANTES, 'torneo_iniciado', 'torneo_sin_iniciar'), allowNull: false });
  },
  async down(qi, S) {
    await qi.sequelize.query("DELETE FROM torneo_inscripcion_eventos WHERE accion IN ('torneo_iniciado', 'torneo_sin_iniciar')");
    await qi.changeColumn('torneo_inscripcion_eventos', 'accion', { type: S.ENUM(...ANTES), allowNull: false });
  },
};
