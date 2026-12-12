const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// sets: [[games pareja1, games pareja2], ...]  ej. [[6,3],[6,7],[7,5]]
// tie_breaks: alineado con sets → [null, [5,7], null] (solo en sets 7-6)
const TorneoResultado = sequelize.define('TorneoResultado', {
  id:         { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  partido_id: { type: DataTypes.INTEGER, allowNull: false, unique: true },
  sets:       { type: DataTypes.JSON, allowNull: false },
  ganador_id: { type: DataTypes.INTEGER, allowNull: true },
  tie_breaks: { type: DataTypes.JSON, allowNull: true },
  marcador_sets: { type: DataTypes.JSON, allowNull: true },   // [sets p1, sets p2] si se cargó "en sets" (Zona Única)
  is_walkover:    { type: DataTypes.BOOLEAN, defaultValue: false },   // W.O.: se guarda 6-0 6-0 para el ganador
  cargado_por_id: { type: DataTypes.INTEGER },
  cargado_por:    { type: DataTypes.STRING(150) },
  cargado_at:     { type: DataTypes.DATE },
}, { tableName: 'torneo_resultados' });

module.exports = TorneoResultado;
