'use strict';
/**
 * Turnos por WhatsApp Web (chat dentro de la aplicación).
 *  - chat_web_sesiones: una conversación de un usuario con el chatbot de un complejo
 *    (teléfono usado en la reserva, paso actual, estado pendiente del motor, última interacción).
 *  - chat_web_mensajes: historial (entrada = usuario, salida = bot) con el contenido ya
 *    normalizado para dibujar burbujas, listas y botones.
 * Las reservas NO se guardan acá: el motor del chatbot las crea en bookings/time_slots igual que
 * por WhatsApp. Rollback: down() elimina las dos tablas (no toca reservas).
 */
module.exports = {
  async up(qi, S) {
    const tablas = await qi.showAllTables();
    if (!tablas.includes('chat_web_sesiones')) {
      await qi.createTable('chat_web_sesiones', {
        id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
        user_id: { type: S.INTEGER, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
        complex_id: { type: S.INTEGER, allowNull: false, references: { model: 'complexes', key: 'id' }, onDelete: 'CASCADE' },
        telefono: { type: S.STRING(30), allowNull: true },
        estado: { type: S.ENUM('esperando_telefono', 'activa', 'cerrada'), allowNull: false, defaultValue: 'activa' },
        paso: { type: S.STRING(40), allowNull: true },
        pendiente: { type: S.JSON, allowNull: true },
        ultima_interaccion: { type: S.DATE, allowNull: false, defaultValue: S.literal('CURRENT_TIMESTAMP') },
        created_at: { type: S.DATE, allowNull: false, defaultValue: S.literal('CURRENT_TIMESTAMP') },
        updated_at: { type: S.DATE, allowNull: false, defaultValue: S.literal('CURRENT_TIMESTAMP') },
      });
      await qi.addIndex('chat_web_sesiones', ['user_id', 'complex_id', 'estado']);
    }
    if (!tablas.includes('chat_web_mensajes')) {
      await qi.createTable('chat_web_mensajes', {
        id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
        sesion_id: { type: S.INTEGER, allowNull: false, references: { model: 'chat_web_sesiones', key: 'id' }, onDelete: 'CASCADE' },
        direccion: { type: S.ENUM('entrada', 'salida'), allowNull: false },
        tipo: { type: S.STRING(20), allowNull: false },          // texto | lista | botones | link | imagen
        contenido: { type: S.JSON, allowNull: false },
        estado: { type: S.ENUM('enviado', 'entregado', 'leido'), allowNull: false, defaultValue: 'enviado' },
        created_at: { type: S.DATE(3), allowNull: false, defaultValue: S.literal('CURRENT_TIMESTAMP(3)') },
      });
      await qi.addIndex('chat_web_mensajes', ['sesion_id', 'id']);
    }
  },
  async down(qi) {
    await qi.dropTable('chat_web_mensajes').catch(() => {});
    await qi.dropTable('chat_web_sesiones').catch(() => {});
  },
};
