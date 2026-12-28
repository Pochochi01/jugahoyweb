'use strict';
/**
 * Cobros parciales / por jugador, consumos compartidos o individuales y notificaciones push programadas.
 *
 * SOLO AGREGA (no modifica ni borra datos existentes):
 *  - booking_jugadores:  jugadores reales de un turno (antes solo existía un contador en cobro_detalle).
 *  - booking_pagos:      libro de pagos del turno (cada pago es una fila; las anulaciones no borran).
 *  - booking_consumos:   + modo (compartido|individual), jugador_id, cantina_venta_id.
 *                        Default 'compartido' = comportamiento actual (el consumo es de todo el turno).
 *  - configuracion_chatbot: + preferencias push por complejo (anticipación de recordatorios, etc.).
 *  - push_envios:        cola persistente de avisos push con clave única (dedupe entre procesos/reinicios).
 *  - users:              + notif_prefs (preferencias de notificación del usuario; null = todo activado).
 */
const ts = (S) => ({
  created_at: { type: S.DATE, allowNull: false, defaultValue: S.literal('CURRENT_TIMESTAMP') },
  updated_at: { type: S.DATE, allowNull: false, defaultValue: S.literal('CURRENT_TIMESTAMP') },
});

async function tablaExiste(qi, nombre) {
  try { await qi.describeTable(nombre); return true; } catch { return false; }
}
async function addCol(qi, tabla, col, def) {
  const cols = await qi.describeTable(tabla);
  if (!cols[col]) await qi.addColumn(tabla, col, def);
}

module.exports = {
  async up(qi, S) {
    if (!(await tablaExiste(qi, 'booking_jugadores'))) {
      await qi.createTable('booking_jugadores', {
        id:          { type: S.INTEGER, primaryKey: true, autoIncrement: true },
        booking_id:  { type: S.INTEGER, allowNull: false },
        complex_id:  { type: S.INTEGER, allowNull: false },
        nombre:      { type: S.STRING(120), allowNull: false },
        nombre_norm: { type: S.STRING(120), allowNull: false },
        telefono:    { type: S.STRING(30), allowNull: true },
        user_id:     { type: S.INTEGER, allowNull: true },
        orden:       { type: S.INTEGER, allowNull: false, defaultValue: 0 },
        ...ts(S),
      });
      await qi.addIndex('booking_jugadores', ['booking_id', 'nombre_norm'], { unique: true, name: 'uq_bjug_booking_nombre' });
      await qi.addIndex('booking_jugadores', ['complex_id'], { name: 'idx_bjug_complex' });
    }

    if (!(await tablaExiste(qi, 'booking_pagos'))) {
      await qi.createTable('booking_pagos', {
        id:               { type: S.INTEGER, primaryKey: true, autoIncrement: true },
        booking_id:       { type: S.INTEGER, allowNull: false },
        complex_id:       { type: S.INTEGER, allowNull: false },
        jugador_id:       { type: S.INTEGER, allowNull: true },        // a quién se imputa (null = pago general)
        pagado_por:       { type: S.STRING(120), allowNull: true },    // quién entregó el dinero, si es otro
        monto:            { type: S.DECIMAL(12, 2), allowNull: false },
        monto_cancha:     { type: S.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
        monto_consumos:   { type: S.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
        metodo:           { type: S.ENUM('efectivo', 'transferencia', 'qr'), allowNull: false },
        estado:           { type: S.ENUM('confirmado', 'anulado'), allowNull: false, defaultValue: 'confirmado' },
        referencia:       { type: S.STRING(120), allowNull: true },
        pay_order_id:     { type: S.INTEGER, allowNull: true },
        idempotency_key:  { type: S.STRING(80), allowNull: false },
        cash_transaction_id: { type: S.INTEGER, allowNull: true },
        usuario_id:       { type: S.INTEGER, allowNull: true },
        anulado_por:      { type: S.INTEGER, allowNull: true },
        anulado_at:       { type: S.DATE, allowNull: true },
        motivo_anulacion: { type: S.STRING(200), allowNull: true },
        ...ts(S),
      });
      await qi.addIndex('booking_pagos', ['idempotency_key'], { unique: true, name: 'uq_bpago_idem' });
      await qi.addIndex('booking_pagos', ['booking_id', 'estado'], { name: 'idx_bpago_booking' });
      await qi.addIndex('booking_pagos', ['complex_id', 'created_at'], { name: 'idx_bpago_complex' });
    }

    await addCol(qi, 'booking_consumos', 'modo', { type: S.ENUM('compartido', 'individual'), allowNull: false, defaultValue: 'compartido' });
    await addCol(qi, 'booking_consumos', 'jugador_id', { type: S.INTEGER, allowNull: true });
    await addCol(qi, 'booking_consumos', 'cantina_venta_id', { type: S.INTEGER, allowNull: true });

    await addCol(qi, 'configuracion_chatbot', 'push_recordatorio_normal_min', { type: S.INTEGER, allowNull: false, defaultValue: 120 });
    await addCol(qi, 'configuracion_chatbot', 'push_recordatorio_fijo_min', { type: S.INTEGER, allowNull: false, defaultValue: 120 });
    await addCol(qi, 'configuracion_chatbot', 'push_recordatorios', { type: S.BOOLEAN, allowNull: false, defaultValue: true });
    await addCol(qi, 'configuracion_chatbot', 'push_cancelacion', { type: S.BOOLEAN, allowNull: false, defaultValue: true });
    await addCol(qi, 'configuracion_chatbot', 'push_lista_espera', { type: S.BOOLEAN, allowNull: false, defaultValue: true });

    if (!(await tablaExiste(qi, 'push_envios'))) {
      await qi.createTable('push_envios', {
        id:           { type: S.INTEGER, primaryKey: true, autoIncrement: true },
        clave:        { type: S.STRING(191), allowNull: false },
        tipo:         { type: S.STRING(30), allowNull: false },
        user_id:      { type: S.INTEGER, allowNull: false },
        complex_id:   { type: S.INTEGER, allowNull: true },
        booking_id:   { type: S.INTEGER, allowNull: true },
        payload:      { type: S.JSON, allowNull: false },
        estado:       { type: S.ENUM('pendiente', 'enviando', 'enviado', 'sin_destino', 'error', 'descartado'), allowNull: false, defaultValue: 'pendiente' },
        intentos:     { type: S.INTEGER, allowNull: false, defaultValue: 0 },
        proximo_at:   { type: S.DATE, allowNull: true },
        ultimo_error: { type: S.STRING(300), allowNull: true },
        enviado_at:   { type: S.DATE, allowNull: true },
        ...ts(S),
      });
      await qi.addIndex('push_envios', ['clave'], { unique: true, name: 'uq_push_envio_clave' });
      await qi.addIndex('push_envios', ['estado', 'proximo_at'], { name: 'idx_push_envio_estado' });
    }

    await addCol(qi, 'users', 'notif_prefs', { type: S.JSON, allowNull: true });
  },

  async down(qi) {
    // Reversión solo de lo agregado (no toca datos previos).
    for (const t of ['push_envios', 'booking_pagos', 'booking_jugadores']) {
      try { await qi.dropTable(t); } catch { /* no existía */ }
    }
    const quitar = async (tabla, cols) => {
      const d = await qi.describeTable(tabla);
      for (const c of cols) if (d[c]) await qi.removeColumn(tabla, c);
    };
    await quitar('booking_consumos', ['modo', 'jugador_id', 'cantina_venta_id']);
    await quitar('configuracion_chatbot', ['push_recordatorio_normal_min', 'push_recordatorio_fijo_min', 'push_recordatorios', 'push_cancelacion', 'push_lista_espera']);
    await quitar('users', ['notif_prefs']);
  },
};
