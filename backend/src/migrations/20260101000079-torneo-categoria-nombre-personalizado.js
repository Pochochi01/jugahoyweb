'use strict';
/**
 * Nombre visible de una categoría SOLO dentro de un torneo relámpago (ej. 8va → "SUMA 15").
 *  - torneo_categorias.nombre_personalizado (NULL = se muestra el nombre del catálogo).
 *  - El catálogo (padel_categorias) y categoria_id NO cambian: parejas, partidos, ranking y resultados
 *    siguen referenciando la categoría original. Es solo visual.
 * Rollback: down() quita la columna (los torneos vuelven a mostrar el nombre original).
 */
module.exports = {
  async up(qi, S) {
    const t = await qi.describeTable('torneo_categorias');
    if (!t.nombre_personalizado) await qi.addColumn('torneo_categorias', 'nombre_personalizado', { type: S.STRING(30), allowNull: true });
  },
  async down(qi) {
    await qi.removeColumn('torneo_categorias', 'nombre_personalizado').catch(() => {});
  },
};
