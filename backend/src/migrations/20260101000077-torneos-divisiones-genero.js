'use strict';
/**
 * Torneos con varios géneros: divisiones = categoría × género.
 *
 *  - torneos.generos (JSON): géneros habilitados ['masculino','femenino','mixto'] (uno o varios).
 *    torneos.genero se conserva como género principal (compatibilidad: listados, tickets, avisos).
 *  - torneo_categorias.genero: cada fila pasa a ser una DIVISIÓN (categoría + género) con su propio
 *    estado, llave, inicio y puntos, como hasta ahora. Único: (torneo_id, categoria_id, genero).
 *  - torneo_parejas / torneo_zonas / torneo_partidos / torneo_llave_programacion /
 *    torneo_inscripcion_eventos .genero: la división a la que pertenecen (no se mezclan géneros).
 *
 * Backfill: todo lo existente toma el género actual del torneo → los torneos existentes quedan con
 * una sola división por categoría, exactamente como antes. No se borran ni modifican registros.
 * Rollback: down() quita las columnas y restaura los índices (solo si cada torneo quedó con un único
 * género por categoría; si no, falla a propósito para no perder datos).
 */
const GEN = ['masculino', 'femenino', 'mixto'];

module.exports = {
  async up(qi, S) {
    const q = (sql) => qi.sequelize.query(sql);
    const tiene = async (t, c) => Boolean((await qi.describeTable(t))[c]);
    const indices = async (t) => (await qi.showIndex(t)).map(i => i.name);

    if (!(await tiene('torneos', 'generos'))) {
      await qi.addColumn('torneos', 'generos', { type: S.JSON, allowNull: true });
    }
    await q("UPDATE torneos SET generos = JSON_ARRAY(genero) WHERE generos IS NULL");

    for (const t of ['torneo_categorias', 'torneo_parejas', 'torneo_zonas', 'torneo_partidos', 'torneo_llave_programacion', 'torneo_inscripcion_eventos']) {
      if (!(await tiene(t, 'genero'))) await qi.addColumn(t, 'genero', { type: S.ENUM(...GEN), allowNull: true });
      await q(`UPDATE ${t} x JOIN torneos tr ON tr.id = x.torneo_id SET x.genero = tr.genero WHERE x.genero IS NULL`);
    }
    // La división siempre tiene género
    await qi.changeColumn('torneo_categorias', 'genero', { type: S.ENUM(...GEN), allowNull: false, defaultValue: 'masculino' });

    // Únicos por división
    const ic = await indices('torneo_categorias');
    if (!ic.includes('uq_torneo_categoria_genero')) await qi.addIndex('torneo_categorias', ['torneo_id', 'categoria_id', 'genero'], { unique: true, name: 'uq_torneo_categoria_genero' });
    if (ic.includes('uq_torneo_categoria')) await qi.removeIndex('torneo_categorias', 'uq_torneo_categoria');
    const il = await indices('torneo_llave_programacion');
    if (!il.includes('uq_llave_prog_division')) await qi.addIndex('torneo_llave_programacion', ['torneo_id', 'categoria_id', 'genero', 'clave'], { unique: true, name: 'uq_llave_prog_division' });
    if (il.includes('uq_llave_prog_clave')) await qi.removeIndex('torneo_llave_programacion', 'uq_llave_prog_clave');
    // Búsquedas por división
    for (const t of ['torneo_parejas', 'torneo_zonas', 'torneo_partidos']) {
      const nombre = `idx_${t}_division`;
      if (!(await indices(t)).includes(nombre)) await qi.addIndex(t, ['torneo_id', 'categoria_id', 'genero'], { name: nombre });
    }
  },

  async down(qi) {
    const [dup] = await qi.sequelize.query('SELECT torneo_id, categoria_id FROM torneo_categorias GROUP BY torneo_id, categoria_id HAVING COUNT(*) > 1 LIMIT 1');
    if (dup.length) throw new Error('Hay torneos con varias divisiones de género en una categoría: no se puede revertir sin perder datos.');
    await qi.addIndex('torneo_categorias', ['torneo_id', 'categoria_id'], { unique: true, name: 'uq_torneo_categoria' }).catch(() => {});
    await qi.removeIndex('torneo_categorias', 'uq_torneo_categoria_genero').catch(() => {});
    await qi.addIndex('torneo_llave_programacion', ['torneo_id', 'categoria_id', 'clave'], { unique: true, name: 'uq_llave_prog_clave' }).catch(() => {});
    await qi.removeIndex('torneo_llave_programacion', 'uq_llave_prog_division').catch(() => {});
    for (const t of ['torneo_parejas', 'torneo_zonas', 'torneo_partidos']) await qi.removeIndex(t, `idx_${t}_division`).catch(() => {});
    for (const t of ['torneo_inscripcion_eventos', 'torneo_llave_programacion', 'torneo_partidos', 'torneo_zonas', 'torneo_parejas', 'torneo_categorias']) {
      await qi.removeColumn(t, 'genero').catch(() => {});
    }
    await qi.removeColumn('torneos', 'generos').catch(() => {});
  },
};
