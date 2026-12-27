const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// Torneo de un club (tenant), de cualquier deporte (por defecto pádel). Categoría 1ª (mejor) a 8ª.
const Torneo = sequelize.define('Torneo', {
  id:                 { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  id_tenant:          { type: DataTypes.INTEGER, allowNull: false },   // complexes.id
  // Liga obligatoria (torneo_ligas). Sus categorías están en torneo_categorias;
  // `categoria` queda como categoría principal (la de menor nivel) por compatibilidad.
  liga_id:            { type: DataTypes.INTEGER, allowNull: false },
  nombre:             { type: DataTypes.STRING(150), allowNull: false },
  deporte:            { type: DataTypes.ENUM('futbol', 'padel', 'tenis', 'basquet', 'voley', 'squash', 'otro'), allowNull: false, defaultValue: 'padel' },
  descripcion:        { type: DataTypes.TEXT },
  categoria:          { type: DataTypes.TINYINT, allowNull: false, validate: { min: 1, max: 8 } },
  genero:             { type: DataTypes.ENUM('masculino', 'femenino', 'mixto'), allowNull: false },   // género principal (compatibilidad)
  // Géneros habilitados (uno o varios): las divisiones son categoría × género (torneo_categorias)
  generos:            { type: DataTypes.JSON, allowNull: true },
  // borrador → inscripcion → zonas → llaves → finalizado  (o cancelado)
  estado:             { type: DataTypes.ENUM('borrador', 'inscripcion', 'zonas', 'llaves', 'finalizado', 'cancelado'), defaultValue: 'borrador' },
  fecha_inicio:       { type: DataTypes.DATEONLY, allowNull: false },
  fecha_fin:          { type: DataTypes.DATEONLY, allowNull: false },
  cupo_parejas:       { type: DataTypes.INTEGER, defaultValue: 16 },
  precio_inscripcion: { type: DataTypes.DECIMAL(10, 2), defaultValue: 0 },
  parejas_por_zona:   { type: DataTypes.TINYINT, defaultValue: 3 },
  clasifican_por_zona:{ type: DataTypes.TINYINT, defaultValue: 2 },
  duracion_partido:   { type: DataTypes.INTEGER, defaultValue: 90 },   // minutos
  descanso_minimo:    { type: DataTypes.INTEGER, defaultValue: 60 },   // minutos entre partidos de una pareja
  imagen_evento:      { type: DataTypes.STRING(255) },
  // 'unico' → zonas por sorteo · 'anual' → zonas por ranking (cabezas de serie) y suma puntos
  tipo:               { type: DataTypes.ENUM('unico', 'anual'), defaultValue: 'unico' },
  // 3er set: set normal o súper tie-break (a 10, diferencia de 2)
  tercer_set:         { type: DataTypes.ENUM('set', 'super_tiebreak'), defaultValue: 'set' },
  // Modalidad: 'tradicional' | 'relampago' (Relámpago con Zonas y Llaves APA) | 'relampago_rr' (Relámpago Todos contra Todos por Zonas)
  // Nombres en formatoPartido.FORMATOS; los relámpago usan la regla de partido configurable por fase
  formato:            { type: DataTypes.ENUM('tradicional', 'relampago', 'relampago_rr', 'zona_unica'), allowNull: false, defaultValue: 'tradicional' },
  formato_partidos:   { type: DataTypes.JSON, allowNull: true },
  // Clasificación a la llave (services/torneos/clasificacion.js). NULL = clasifican_por_zona por zona (comportamiento anterior)
  clasificacion:      { type: DataTypes.JSON, allowNull: true },
  // Zonas de 4 · segunda ronda: 'cruzada' (APA: G1 vs P2 · G2 vs P1, comportamiento anterior) | 'ganadores' (G1 vs G2 · P1 vs P2)
  zona4_segunda_ronda:{ type: DataTypes.ENUM('cruzada', 'ganadores'), allowNull: false, defaultValue: 'cruzada' },   // { zonas, cuartos, semifinal, final } (formatoPartido.js)
  // Grilla: el torneo se inició ("Iniciar torneo"); los partidos EN CURSO tienen torneo_partidos.iniciado_at
  iniciado_at:        { type: DataTypes.DATE, allowNull: true },
  iniciado_por:       { type: DataTypes.STRING(150), allowNull: true },
  // Creador (permisos por propiedad). NULL en torneos anteriores a la migración 080: se asigna de forma explícita.
  creado_por_tipo:    { type: DataTypes.ENUM('usuario', 'organizador'), allowNull: true },
  creado_por_id:      { type: DataTypes.INTEGER, allowNull: true },
  creado_por_nombre:  { type: DataTypes.STRING(150), allowNull: true },
  puntos_asignados:   { type: DataTypes.BOOLEAN, defaultValue: false },
}, { tableName: 'torneos' });

module.exports = Torneo;
