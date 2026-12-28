'use strict';
/**
 * Cobro de turnos por partes / por jugador y cola persistente de avisos push (migración 086).
 */
const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/** Jugador real de un turno (nombre único por turno, normalizado). */
const BookingJugador = sequelize.define('BookingJugador', {
  id:          { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  booking_id:  { type: DataTypes.INTEGER, allowNull: false },
  complex_id:  { type: DataTypes.INTEGER, allowNull: false },
  nombre:      { type: DataTypes.STRING(120), allowNull: false },
  nombre_norm: { type: DataTypes.STRING(120), allowNull: false },
  telefono:    { type: DataTypes.STRING(30) },
  user_id:     { type: DataTypes.INTEGER },
  orden:       { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
}, { tableName: 'booking_jugadores' });

/** Pago (o parte de pago) de un turno. Nunca se borra: se anula. */
const BookingPago = sequelize.define('BookingPago', {
  id:               { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  booking_id:       { type: DataTypes.INTEGER, allowNull: false },
  complex_id:       { type: DataTypes.INTEGER, allowNull: false },
  jugador_id:       { type: DataTypes.INTEGER },
  pagado_por:       { type: DataTypes.STRING(120) },
  monto:            { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  monto_cancha:     { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  monto_consumos:   { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  metodo:           { type: DataTypes.ENUM('efectivo', 'transferencia', 'qr'), allowNull: false },
  estado:           { type: DataTypes.ENUM('confirmado', 'anulado'), allowNull: false, defaultValue: 'confirmado' },
  referencia:       { type: DataTypes.STRING(120) },
  pay_order_id:     { type: DataTypes.INTEGER },
  idempotency_key:  { type: DataTypes.STRING(80), allowNull: false },
  cash_transaction_id: { type: DataTypes.INTEGER },
  usuario_id:       { type: DataTypes.INTEGER },
  anulado_por:      { type: DataTypes.INTEGER },
  anulado_at:       { type: DataTypes.DATE },
  motivo_anulacion: { type: DataTypes.STRING(200) },
}, { tableName: 'booking_pagos' });

/** Aviso push programado / enviado. `clave` única = un mismo aviso nunca sale dos veces. */
const PushEnvio = sequelize.define('PushEnvio', {
  id:           { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  clave:        { type: DataTypes.STRING(191), allowNull: false },
  tipo:         { type: DataTypes.STRING(30), allowNull: false },
  user_id:      { type: DataTypes.INTEGER, allowNull: false },
  complex_id:   { type: DataTypes.INTEGER },
  booking_id:   { type: DataTypes.INTEGER },
  payload:      { type: DataTypes.JSON, allowNull: false },
  estado:       { type: DataTypes.ENUM('pendiente', 'enviando', 'enviado', 'sin_destino', 'error', 'descartado'), allowNull: false, defaultValue: 'pendiente' },
  intentos:     { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  proximo_at:   { type: DataTypes.DATE },
  ultimo_error: { type: DataTypes.STRING(300) },
  enviado_at:   { type: DataTypes.DATE },
}, { tableName: 'push_envios' });

module.exports = { modelos: { BookingJugador, BookingPago, PushEnvio } };
