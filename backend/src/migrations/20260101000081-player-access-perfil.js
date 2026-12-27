'use strict';
/**
 * Perfil del jugador en player_access (inscripción por enlace + "MIS TORNEOS").
 *  - nombre / email / telefono / genero / categoria: datos con los que el jugador se inscribe (los completa una vez).
 *  - user_id: cuenta de la app (users) vinculada, para ingresar con Google. Una cuenta ↔ un DNI.
 *  - origen: 'login' (primer ingreso de un jugador ya inscripto), 'registro', 'invitado' (lo registró su compañero), 'google'.
 * Solo AGREGA columnas nullables: no toca filas existentes. Rollback: down() las quita.
 */
const COLS = ['nombre', 'email', 'telefono', 'genero', 'categoria', 'user_id', 'origen'];
module.exports = {
  async up(qi, S) {
    const t = await qi.describeTable('player_access');
    const def = {
      nombre: { type: S.STRING(120), allowNull: true },
      email: { type: S.STRING(150), allowNull: true },
      telefono: { type: S.STRING(20), allowNull: true },
      genero: { type: S.STRING(10), allowNull: true },
      categoria: { type: S.TINYINT, allowNull: true },
      user_id: { type: S.INTEGER, allowNull: true },
      origen: { type: S.STRING(20), allowNull: true },
    };
    for (const c of COLS) if (!t[c]) await qi.addColumn('player_access', c, def[c]);
    const idx = await qi.showIndex('player_access');
    if (!idx.some(i => i.name === 'player_access_user_uq')) await qi.addIndex('player_access', ['user_id'], { name: 'player_access_user_uq', unique: true });
  },
  async down(qi) {
    await qi.removeIndex('player_access', 'player_access_user_uq').catch(() => {});
    for (const c of [...COLS].reverse()) await qi.removeColumn('player_access', c).catch(() => {});
  },
};
