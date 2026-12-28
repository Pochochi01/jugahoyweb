'use strict';
/**
 * Configuración de Chatbot: intervalo de visualización de horarios (60 | 30 minutos), por complejo.
 * Solo AGREGA una columna con valor por defecto 60 (= comportamiento actual): no toca datos existentes.
 */
module.exports = {
  async up(qi, Sequelize) {
    const cols = await qi.describeTable('club_integrations');
    if (!cols.chatbot_intervalo) {
      await qi.addColumn('club_integrations', 'chatbot_intervalo', { type: Sequelize.TINYINT.UNSIGNED, allowNull: false, defaultValue: 60 });
    }
  },
  async down(qi) {
    const cols = await qi.describeTable('club_integrations');
    if (cols.chatbot_intervalo) await qi.removeColumn('club_integrations', 'chatbot_intervalo');
  },
};
