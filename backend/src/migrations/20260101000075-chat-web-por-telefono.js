'use strict';
/**
 * Turnos por WhatsApp Web — acceso directo desde la opción 5 del chatbot.
 * La persona llega identificada por el número de WhatsApp de su conversación (igual que el chatbot),
 * puede no tener cuenta: user_id pasa a ser opcional (se completa si el número coincide con una cuenta).
 * Índice para encontrar la conversación abierta de un número en un complejo.
 * Rollback: down() vuelve user_id a NOT NULL (antes, borrar las sesiones sin usuario) y quita el índice.
 */
module.exports = {
  async up(qi, S) {
    await qi.changeColumn('chat_web_sesiones', 'user_id', { type: S.INTEGER, allowNull: true });
    const idx = await qi.showIndex('chat_web_sesiones');
    if (!idx.some(i => i.name === 'chat_web_sesiones_complex_telefono')) {
      await qi.addIndex('chat_web_sesiones', ['complex_id', 'telefono', 'estado'], { name: 'chat_web_sesiones_complex_telefono' });
    }
  },
  async down(qi, S) {
    await qi.removeIndex('chat_web_sesiones', 'chat_web_sesiones_complex_telefono').catch(() => {});
    await qi.sequelize.query('DELETE FROM chat_web_sesiones WHERE user_id IS NULL');
    await qi.changeColumn('chat_web_sesiones', 'user_id', { type: S.INTEGER, allowNull: false });
  },
};
