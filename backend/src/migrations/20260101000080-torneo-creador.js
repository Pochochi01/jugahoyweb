'use strict';
/**
 * Creador del torneo (permisos por propiedad: solo el creador modifica; el Administrador General, para soporte).
 *  - torneos.creado_por_tipo   'usuario' (users) | 'organizador' (torneo_organizadores) — dos tablas de credenciales.
 *  - torneos.creado_por_id     id en esa tabla.
 *  - torneos.creado_por_nombre nombre al momento de crear (para mostrar; no se usa para autorizar).
 * Los torneos EXISTENTES quedan con NULL (sin creador identificado): NO se les asigna dueño automáticamente.
 * Se resuelven con la acción explícita "Asignar creador" (PUT /torneos/:id/creador, dueño del complejo o Admin General).
 * No destructiva. Rollback: down() quita las tres columnas (se vuelve al esquema anterior; nada más depende de ellas).
 */
module.exports = {
  async up(qi, S) {
    const t = await qi.describeTable('torneos');
    if (!t.creado_por_tipo) await qi.addColumn('torneos', 'creado_por_tipo', { type: S.ENUM('usuario', 'organizador'), allowNull: true });
    if (!t.creado_por_id) await qi.addColumn('torneos', 'creado_por_id', { type: S.INTEGER, allowNull: true });
    if (!t.creado_por_nombre) await qi.addColumn('torneos', 'creado_por_nombre', { type: S.STRING(150), allowNull: true });
    const idx = await qi.showIndex('torneos');
    if (!idx.some(i => i.name === 'torneos_creador_idx')) await qi.addIndex('torneos', ['id_tenant', 'creado_por_tipo', 'creado_por_id'], { name: 'torneos_creador_idx' });
  },
  async down(qi) {
    await qi.removeIndex('torneos', 'torneos_creador_idx').catch(() => {});
    for (const c of ['creado_por_nombre', 'creado_por_id', 'creado_por_tipo']) await qi.removeColumn('torneos', c).catch(() => {});
  },
};
