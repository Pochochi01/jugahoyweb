/**
 * models/chatWeb.js — Turnos por WhatsApp Web (migración 074).
 * La conversación y su historial; las reservas las crea el motor del chatbot en bookings.
 */
const { DataTypes: T } = require('sequelize');
const sequelize = require('../config/database');

const ChatWebSesion = sequelize.define('ChatWebSesion', {
  id: { type: T.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: T.INTEGER,                     // cuenta vinculada (null si llegó por WhatsApp sin cuenta)
  complex_id: { type: T.INTEGER, allowNull: false },
  telefono: T.STRING(30),                 // identificador del cliente: el `from` de WhatsApp (549…)
  estado: { type: T.ENUM('esperando_telefono', 'activa', 'cerrada'), defaultValue: 'activa' },
  paso: T.STRING(40),                     // último paso mostrado (dias, deporte, franja, duracion, hora, cancha, nombre, confirmar…)
  pendiente: T.JSON,                      // estado en memoria del motor (titular en curso) para retomar
  ultima_interaccion: { type: T.DATE, defaultValue: T.NOW },
}, { tableName: 'chat_web_sesiones', underscored: true });

const ChatWebMensaje = sequelize.define('ChatWebMensaje', {
  id: { type: T.INTEGER, primaryKey: true, autoIncrement: true },
  sesion_id: { type: T.INTEGER, allowNull: false },
  direccion: { type: T.ENUM('entrada', 'salida'), allowNull: false },
  tipo: { type: T.STRING(20), allowNull: false },
  contenido: { type: T.JSON, allowNull: false },
  estado: { type: T.ENUM('enviado', 'entregado', 'leido'), defaultValue: 'enviado' },
}, { tableName: 'chat_web_mensajes', underscored: true, updatedAt: false });

ChatWebSesion.hasMany(ChatWebMensaje, { foreignKey: 'sesion_id', as: 'mensajes' });
ChatWebMensaje.belongsTo(ChatWebSesion, { foreignKey: 'sesion_id', as: 'sesion' });

module.exports = { modelos: { ChatWebSesion, ChatWebMensaje } };
