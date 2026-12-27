'use strict';
/**
 * Reglas de clasificación a la llave (services/torneos/clasificacion.js).
 *  - torneos.clasificacion JSON NULL: { modo, extra?, desempates? }.
 *    NULL = comportamiento anterior (clasifican los `clasifican_por_zona` primeros de cada zona): los torneos
 *    existentes no cambian. Solo agrega una columna; no toca datos.
 * Rollback: down() quita la columna (los torneos vuelven a la clasificación tradicional).
 */
module.exports = {
  async up(qi, S) {
    const cols = await qi.describeTable('torneos');
    if (!cols.clasificacion) await qi.addColumn('torneos', 'clasificacion', { type: S.JSON, allowNull: true });
  },
  async down(qi) {
    await qi.removeColumn('torneos', 'clasificacion').catch(() => {});
  },
};
