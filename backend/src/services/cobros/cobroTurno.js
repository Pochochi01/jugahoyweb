'use strict';
/**
 * services/cobros/cobroTurno.js — Cobro de turnos por partes y por jugador (fuente única de cálculo).
 *
 *  TOTAL A COBRAR  = saldo de cancha (cancha − pago online previo) + consumos
 *  SALDO PENDIENTE = TOTAL − pagos confirmados (booking_pagos.estado = 'confirmado')
 *
 *  - Cada pago es una fila de booking_pagos (efectivo | transferencia | qr). Nunca se borra: se anula.
 *  - El pago se imputa a un jugador (jugador_id) o al turno en general (null).
 *  - Reparto por jugador: cancha en partes iguales; consumo compartido dividido entre todos;
 *    consumo individual solo a su jugador. Todo en CENTAVOS: los restos se asignan a los primeros
 *    jugadores, así la suma coincide exactamente con el total.
 *  - Cada pago entra a la caja al registrarse, separado en 'turno' (cancha) y 'cantina' (consumos).
 *  - Cuando el saldo llega a 0 el turno queda `cobrado` (compatibilidad con el resto del sistema) y los
 *    consumos pasan a venta de cantina (sin nuevo ingreso de caja: ya entró con cada pago).
 *  - Concurrencia: todo dentro de una transacción con lock de la fila del turno.
 *    Idempotencia: `idempotency_key` única (doble clic, reintentos, cortes de red → mismo pago).
 */
const { Op, UniqueConstraintError } = require('sequelize');
const m = require('../../models');
const caja = require('../cajaService');

const METODOS_MANUALES = ['efectivo', 'transferencia'];
const METODO_CAJA = { efectivo: 'efectivo', transferencia: 'transferencia', qr: 'mercadopago' };
const ESTADOS_ACTIVOS_LEGACY = ['pendiente', 'procesando', 'parcial', 'aprobado'];

const c = (x) => Math.round((Number(x) || 0) * 100);      // a centavos
const p = (cents) => Math.round(cents) / 100;              // a pesos
const err = (status, message) => Object.assign(new Error(message), { status });
const normNombre = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Reparte `cents` en `n` partes enteras; el resto (centavos) va a las primeras. */
function repartir(cents, n) {
  if (n <= 0) return [];
  const base = Math.floor(cents / n);
  const resto = cents - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < resto ? 1 : 0));
}

/**
 * Cálculo puro (sin BD). Devuelve todo en pesos.
 * @param {{ canchaTotal, pagadoOnline, jugadores:[{id,nombre}], consumos:[{id,subtotal,modo,jugador_id,...}], pagos:[{jugador_id,monto,monto_cancha,metodo,estado}] }} d
 */
function calcular({ canchaTotal = 0, pagadoOnline = 0, jugadores = [], consumos = [], pagos = [] }) {
  const canchaSaldo = Math.max(0, c(canchaTotal) - c(pagadoOnline));
  const n = jugadores.length;
  const ids = new Set(jugadores.map(j => j.id));
  const confirmados = pagos.filter(x => x.estado !== 'anulado');

  const porJug = new Map(jugadores.map(j => [j.id, { cancha: 0, compartidos: 0, individuales: 0, detalle: [] }]));
  const canchaShares = repartir(canchaSaldo, n);
  jugadores.forEach((j, i) => { porJug.get(j.id).cancha = canchaShares[i]; });

  let consCompartidos = 0, consIndividuales = 0, sinAsignar = 0;
  const consumosVista = consumos.map(cn => {
    const sub = c(cn.subtotal);
    const individual = cn.modo === 'individual' && cn.jugador_id && ids.has(cn.jugador_id);
    if (individual) {
      consIndividuales += sub;
      const pj = porJug.get(cn.jugador_id);
      pj.individuales += sub;
      pj.detalle.push({ consumo_id: cn.id, producto: cn.nombre_producto, cantidad: Number(cn.cantidad), importe: p(sub), modo: 'individual' });
      return { ...cn, modo: 'individual', participantes: 1, por_jugador: p(sub) };
    }
    consCompartidos += sub;
    if (!n) { sinAsignar += sub; return { ...cn, modo: 'compartido', participantes: 0, por_jugador: null }; }
    const partes = repartir(sub, n);
    jugadores.forEach((j, i) => {
      const pj = porJug.get(j.id);
      pj.compartidos += partes[i];
      pj.detalle.push({ consumo_id: cn.id, producto: cn.nombre_producto, cantidad: Number(cn.cantidad), importe: p(partes[i]), modo: 'compartido' });
    });
    return { ...cn, modo: 'compartido', participantes: n, por_jugador: p(partes[0]) };
  });

  const total = canchaSaldo + consCompartidos + consIndividuales;
  const pagado = confirmados.reduce((a, x) => a + c(x.monto), 0);
  const saldo = total - pagado;
  const estado = total > 0 && saldo <= 0 ? 'pagado' : pagado > 0 ? 'parcial' : (total === 0 ? 'pagado' : 'pendiente');

  const vistaJugadores = jugadores.map(j => {
    const pj = porJug.get(j.id);
    const propios = confirmados.filter(x => x.jugador_id === j.id);
    const tot = pj.cancha + pj.compartidos + pj.individuales;
    const pag = propios.reduce((a, x) => a + c(x.monto), 0);
    const canchaCubierta = propios.reduce((a, x) => a + c(x.monto_cancha), 0);
    const sj = tot - pag;
    const porMetodo = {};
    propios.forEach(x => { porMetodo[x.metodo] = (porMetodo[x.metodo] || 0) + c(x.monto); });
    return {
      id: j.id, nombre: j.nombre, telefono: j.telefono || null,
      cancha: p(pj.cancha), consumos_compartidos: p(pj.compartidos), consumos_individuales: p(pj.individuales),
      total: p(tot), pagado: p(pag), saldo: p(Math.max(0, sj)), excedente: p(Math.max(0, -sj)),
      cancha_pendiente: p(Math.max(0, pj.cancha - canchaCubierta)),
      estado: sj <= 0 || saldo <= 0 ? 'pagado' : pag > 0 ? 'parcial' : 'pendiente',
      cubierto_por_pago_general: sj > 0 && saldo <= 0,
      medios: Object.entries(porMetodo).map(([metodo, cents]) => ({ metodo, monto: p(cents) })),
      consumos: pj.detalle,
    };
  });

  const generales = confirmados.filter(x => !x.jugador_id);
  return {
    cancha_total: p(c(canchaTotal)), pagado_online: p(Math.min(c(pagadoOnline), c(canchaTotal))), cancha: p(canchaSaldo),
    consumos: p(consCompartidos + consIndividuales), consumos_compartidos: p(consCompartidos), consumos_individuales: p(consIndividuales),
    consumos_sin_asignar: p(sinAsignar),
    total: p(total), pagado: p(pagado), saldo: p(Math.max(0, saldo)), excedente: p(Math.max(0, -saldo)), estado,
    pagos_generales: p(generales.reduce((a, x) => a + c(x.monto), 0)),
    cancha_pendiente_general: p(Math.max(0, canchaSaldo - confirmados.reduce((a, x) => a + c(x.monto_cancha), 0))),
    jugadores: vistaJugadores, consumos_detalle: consumosVista,
  };
}

/** Cuánto de un pago corresponde a cancha y cuánto a consumos (primero se cubre la cancha). */
function imputar(calc, montoCents, jugadorId) {
  const canchaPend = jugadorId
    ? c(calc.jugadores.find(j => j.id === jugadorId)?.cancha_pendiente || 0)
    : c(calc.cancha_pendiente_general);
  const aCancha = Math.min(montoCents, Math.max(0, canchaPend));
  return { cancha: aCancha, consumos: montoCents - aCancha };
}

/** Máximo que admite un pago nuevo (saldo del jugador acotado por el saldo del turno). */
function maximoPago(calc, jugadorId) {
  const global = c(calc.saldo);
  if (!jugadorId) return global;
  const j = calc.jugadores.find(x => x.id === jugadorId);
  return j ? Math.min(c(j.saldo), global) : 0;
}

// ── Acceso a datos ───────────────────────────────────────────────────────────

const pagadoOnlineDe = (b) => (b.mp_payment_id && b.estado === 'confirmado' ? Math.min(Number(b.monto_pagado) || 0, Number(b.monto) || 0) : 0);

async function cargar(complexId, bookingId, { transaction, lock } = {}) {
  const booking = await m.Booking.findByPk(bookingId, { transaction, lock: lock && transaction ? transaction.LOCK.UPDATE : undefined });
  if (!booking) throw err(404, 'Turno no encontrado.');
  const field = await m.Field.findByPk(booking.field_id, { attributes: ['id', 'nombre', 'complex_id'], transaction });
  if (!field || String(field.complex_id) !== String(complexId)) throw err(403, 'El turno no pertenece a este complejo.');
  const [jugadores, consumos, pagos] = await Promise.all([
    m.BookingJugador.findAll({ where: { booking_id: booking.id }, order: [['orden', 'ASC'], ['id', 'ASC']], transaction }),
    m.BookingConsumo.findAll({ where: { booking_id: booking.id }, order: [['id', 'ASC']], transaction }),
    m.BookingPago.findAll({ where: { booking_id: booking.id }, order: [['id', 'ASC']], transaction }),
  ]);
  return { booking, field, jugadores, consumos, pagos };
}

function calcularDe({ booking, jugadores, consumos, pagos }) {
  return calcular({
    canchaTotal: booking.monto, pagadoOnline: pagadoOnlineDe(booking),
    jugadores: jugadores.map(j => ({ id: j.id, nombre: j.nombre, telefono: j.telefono })),
    consumos: consumos.map(x => ({ id: x.id, producto_id: x.producto_id, nombre_producto: x.nombre_producto, cantidad: Number(x.cantidad), precio_unitario: Number(x.precio_unitario), subtotal: Number(x.subtotal), modo: x.modo || 'compartido', jugador_id: x.jugador_id || null, cantina_venta_id: x.cantina_venta_id || null })),
    pagos: pagos.map(x => ({ id: x.id, jugador_id: x.jugador_id, monto: Number(x.monto), monto_cancha: Number(x.monto_cancha), metodo: x.metodo, estado: x.estado })),
  });
}

/** Turno cobrado con el flujo anterior (cobro único) → solo lectura. */
const esLegacy = (booking, pagos) => booking.cobrado && !pagos.length && booking.cobro_detalle?.via !== 'cobro_parcial';

async function ordenesLegacyActivas(bookingId, transaction) {
  return m.PayOrder.count({ where: { modulo: 'reserva', referencia_tipo: 'booking', referencia_id: bookingId, estado: ESTADOS_ACTIVOS_LEGACY }, transaction });
}

/** Vista completa del cobro del turno (lo que consume la UI). */
async function estado(complexId, bookingId) {
  const d = await cargar(complexId, bookingId);
  const calc = calcularDe(d);
  const nombres = new Map(d.jugadores.map(j => [j.id, j.nombre]));
  const usuarios = [...new Set(d.pagos.map(x => x.usuario_id).filter(Boolean))];
  const users = usuarios.length ? await m.User.findAll({ where: { id: usuarios }, attributes: ['id', 'nombre', 'apellido'], raw: true }) : [];
  const nomUser = new Map(users.map(u => [u.id, `${u.nombre} ${u.apellido || ''}`.trim()]));
  const qrPendientes = await m.PayOrder.findAll({
    where: { modulo: 'reserva_cobro', referencia_tipo: 'booking', referencia_id: d.booking.id, estado: ['pendiente', 'procesando', 'parcial'] },
    attributes: ['id', 'token', 'importe', 'estado', 'metadata', 'created_at'], order: [['id', 'DESC']],
  });
  return {
    legacy: esLegacy(d.booking, d.pagos),
    legacy_detalle: esLegacy(d.booking, d.pagos) ? d.booking.cobro_detalle : null,
    cobro_qr_anterior_activo: (await ordenesLegacyActivas(d.booking.id)) > 0,
    booking: { id: d.booking.id, estado: d.booking.estado, cobrado: d.booking.cobrado, nombre_cliente: d.booking.nombre_cliente },
    ...calc,
    historial: d.pagos.map(x => ({
      id: x.id, fecha: x.created_at, monto: Number(x.monto), metodo: x.metodo, estado: x.estado, referencia: x.referencia,
      jugador_id: x.jugador_id, jugador: x.jugador_id ? nombres.get(x.jugador_id) || null : null, pagado_por: x.pagado_por,
      usuario: x.usuario_id ? nomUser.get(x.usuario_id) || null : (x.metodo === 'qr' ? 'MercadoPago' : null),
      anulado_at: x.anulado_at, motivo_anulacion: x.motivo_anulacion,
    })),
    qr_pendientes: qrPendientes.map(o => ({ id: o.id, token: o.token, importe: Number(o.importe), estado: o.estado, jugador_id: o.metadata?.jugador_id || null })),
  };
}

// ── Estado del turno tras cada cambio ────────────────────────────────────────

/**
 * Recalcula y sincroniza booking.cobrado. Al quedar en 0 convierte los consumos pendientes en venta de
 * cantina (sin nuevo ingreso de caja). Si después se agrega un consumo, vuelve a quedar NO cobrado.
 */
async function sincronizar(complexId, bookingId, t, usuarioId) {
  const d = await cargar(complexId, bookingId, { transaction: t });
  const calc = calcularDe(d);
  const b = d.booking;
  if (esLegacy(b, d.pagos)) return calc;
  const completo = calc.estado === 'pagado' && (calc.total > 0 || d.pagos.length > 0);
  if (completo) {
    const pendientes = d.consumos.filter(x => !x.cantina_venta_id);
    if (pendientes.length) {
      const tot = pendientes.reduce((a, x) => a + Number(x.subtotal), 0);
      const metodos = [...new Set(d.pagos.filter(x => x.estado === 'confirmado').map(x => METODO_CAJA[x.metodo]))];
      const venta = await m.CantinaVenta.create({
        complex_id: complexId, subtotal: tot, descuento: 0, total: tot,
        metodo_pago: metodos.length === 1 ? metodos[0] : 'efectivo', estado: 'completada', usuario_id: usuarioId || null,
        notas: `Consumos turno #${b.id} — ${b.nombre_cliente || ''} (cobro por partes)`.trim(),
      }, { transaction: t });
      for (const x of pendientes) {
        await m.CantinaDetalleVenta.create({
          venta_id: venta.id, producto_id: x.producto_id, nombre_producto: x.nombre_producto,
          cantidad: Number(x.cantidad), precio_unitario: Number(x.precio_unitario), descuento_linea: 0, subtotal: Number(x.subtotal),
        }, { transaction: t });
        await x.update({ cantina_venta_id: venta.id }, { transaction: t });
      }
    }
  }
  const detalle = {
    via: 'cobro_parcial', total: calc.total, pagado: calc.pagado, saldo: calc.saldo, estado: calc.estado,
    jugadores: calc.jugadores.length || undefined,
    pagos: calc.jugadores.map(j => ({ nombre: j.nombre, importe: j.total, pagado: j.estado === 'pagado', metodo: j.medios.map(x => x.metodo).join('+') || null })),
  };
  if (completo !== !!b.cobrado || completo) {
    await b.update({ cobrado: completo, cobrado_at: completo ? (b.cobrado_at || new Date()) : null, cobro_detalle: detalle }, { transaction: t });
  } else if (d.pagos.length) {
    await b.update({ cobro_detalle: detalle }, { transaction: t });
  }
  return calc;
}

/** Ingreso a caja de un pago, separado en cancha ('turno') y consumos ('cantina'). */
async function aCaja(complexId, b, pago, partes, usuarioId, t, quien) {
  const metodo = METODO_CAJA[pago.metodo];
  const label = { efectivo: 'Efectivo', transferencia: 'Transferencia', qr: 'QR MercadoPago' }[pago.metodo];
  let txId = null;
  if (partes.cancha > 0) {
    const tx = await caja.registrarEnCaja(complexId, {
      tipo: 'ingreso', categoria: 'turno', metodo_pago: metodo, usuario_id: usuarioId || null, agenda_id: b.id, monto: p(partes.cancha),
      concepto: `Turno ${b.nombre_cliente || ''} — ${b.fecha} ${b.hora_inicio}${quien ? ` · ${quien}` : ''} (${label})`,
    }, t);
    txId = tx?.id || txId;
  }
  if (partes.consumos > 0) {
    const tx = await caja.registrarEnCaja(complexId, {
      tipo: 'ingreso', categoria: 'cantina', metodo_pago: metodo, usuario_id: usuarioId || null, agenda_id: b.id, monto: p(partes.consumos),
      concepto: `Consumos turno #${b.id}${quien ? ` · ${quien}` : ''} (${label})`,
    }, t);
    txId = txId || tx?.id || null;
  }
  return txId;
}

/** Registra en caja (una sola vez) el pago online previo (seña/total por MercadoPago), igual que el flujo anterior. */
async function pagoOnlineACaja(complexId, b, usuarioId, t) {
  const online = pagadoOnlineDe(b);
  if (online > 0 && !b.pago_online_en_caja) {
    await caja.registrarEnCaja(complexId, {
      tipo: 'ingreso', metodo_pago: 'mercadopago', categoria: 'turno', usuario_id: usuarioId || null, agenda_id: b.id, monto: online,
      concepto: `${b.tipo_pago === 'seña' ? 'Seña' : 'Pago'} online turno ${b.nombre_cliente} — ${b.fecha} ${b.hora_inicio} (MercadoPago)`,
    }, t);
    await b.update({ pago_online_en_caja: true }, { transaction: t });
  }
}

function validarTurnoCobrable(d) {
  if (['cancelado', 'rechazado'].includes(d.booking.estado)) throw err(409, `El turno está "${d.booking.estado}".`);
  if (esLegacy(d.booking, d.pagos)) throw err(409, 'Este turno ya fue cobrado con el sistema anterior.');
}

// ── Operaciones ──────────────────────────────────────────────────────────────

/** Pago manual (efectivo / transferencia). Idempotente por `idempotency_key`. */
async function registrarPago(complexId, bookingId, body, usuario) {
  const { monto, metodo, jugador_id, referencia, pagado_por, idempotency_key } = body || {};
  const key = String(idempotency_key || '').trim();
  if (!/^[\w-]{8,64}$/.test(key)) throw err(400, 'Falta la clave de operación (idempotency_key).');
  if (!METODOS_MANUALES.includes(metodo)) throw err(400, metodo === 'qr' ? 'El pago por QR se confirma automáticamente desde MercadoPago.' : 'Medio de pago inválido.');
  const montoC = c(monto);
  if (!Number.isFinite(Number(monto)) || montoC <= 0) throw err(400, 'El importe debe ser mayor a 0.');
  const fullKey = `m-${complexId}-${key}`;

  const previo = await m.BookingPago.findOne({ where: { idempotency_key: fullKey } });
  if (previo) {
    if (String(previo.booking_id) !== String(bookingId)) throw err(409, 'Clave de operación ya utilizada.');
    return { duplicado: true, pago: previo, cobro: await estado(complexId, bookingId) };
  }

  const t = await m.sequelize.transaction();
  let pago;
  try {
    const d = await cargar(complexId, bookingId, { transaction: t, lock: true });
    validarTurnoCobrable(d);
    if (await ordenesLegacyActivas(d.booking.id, t)) throw err(409, 'El turno tiene un cobro por QR anterior en curso (Jugahoy Pay): completalo o anulalo antes.');
    const jid = jugador_id ? Number(jugador_id) : null;
    if (jid && !d.jugadores.some(j => j.id === jid)) throw err(400, 'El jugador no pertenece a este turno.');
    const calc = calcularDe(d);
    const max = maximoPago(calc, jid);
    if (montoC > max) throw err(400, max <= 0 ? 'No hay saldo pendiente para registrar.' : `El importe supera el saldo pendiente (${p(max).toLocaleString('es-AR')}).`);

    await pagoOnlineACaja(complexId, d.booking, usuario?.id, t);
    const partes = imputar(calc, montoC, jid);
    pago = await m.BookingPago.create({
      booking_id: d.booking.id, complex_id: Number(complexId), jugador_id: jid,
      pagado_por: pagado_por ? String(pagado_por).trim().slice(0, 120) : null,
      monto: p(montoC), monto_cancha: p(partes.cancha), monto_consumos: p(partes.consumos), metodo,
      referencia: referencia ? String(referencia).trim().slice(0, 120) : null,
      idempotency_key: fullKey, usuario_id: usuario?.id || null,
    }, { transaction: t });
    const quien = jid ? d.jugadores.find(j => j.id === jid)?.nombre : null;
    const txId = await aCaja(complexId, d.booking, pago, partes, usuario?.id, t, quien);
    if (txId) await pago.update({ cash_transaction_id: txId }, { transaction: t });
    await sincronizar(complexId, d.booking.id, t, usuario?.id);
    await m.Operation.create({
      complex_id: complexId, tipo: 'pago', usuario_id: usuario?.id || null, monto: p(montoC),
      descripcion: `Pago turno #${d.booking.id} ${d.booking.nombre_cliente || ''} — $${p(montoC)} ${metodo}${quien ? ` (${quien})` : ''}`,
    }, { transaction: t });
    await t.commit();
  } catch (e) {
    await t.rollback();
    if (e instanceof UniqueConstraintError) {   // carrera con un reintento simultáneo: devolver el ya registrado
      const ya = await m.BookingPago.findOne({ where: { idempotency_key: fullKey } });
      if (ya) return { duplicado: true, pago: ya, cobro: await estado(complexId, bookingId) };
    }
    throw e;
  }
  return { duplicado: false, pago, cobro: await estado(complexId, bookingId) };
}

/** Anula un pago manual (queda en el historial). Registra el egreso en caja. */
async function anularPago(complexId, bookingId, pagoId, { motivo } = {}, usuario) {
  const t = await m.sequelize.transaction();
  try {
    const d = await cargar(complexId, bookingId, { transaction: t, lock: true });
    const pago = d.pagos.find(x => String(x.id) === String(pagoId));
    if (!pago) throw err(404, 'Pago no encontrado.');
    if (pago.estado === 'anulado') throw err(409, 'El pago ya estaba anulado.');
    if (pago.metodo === 'qr') throw err(409, 'Los pagos por QR se devuelven desde Jugahoy Pay (reembolso en MercadoPago).');
    await pago.update({ estado: 'anulado', anulado_por: usuario?.id || null, anulado_at: new Date(), motivo_anulacion: motivo ? String(motivo).slice(0, 200) : null }, { transaction: t });
    await caja.registrarEnCaja(complexId, {
      tipo: 'egreso', categoria: 'turno', metodo_pago: METODO_CAJA[pago.metodo], usuario_id: usuario?.id || null, agenda_id: d.booking.id,
      monto: Number(pago.monto), concepto: `Anulación pago turno #${d.booking.id}${motivo ? ` — ${String(motivo).slice(0, 80)}` : ''}`,
    }, t);
    await sincronizar(complexId, d.booking.id, t, usuario?.id);
    await m.Operation.create({ complex_id: complexId, tipo: 'pago', usuario_id: usuario?.id || null, monto: -Number(pago.monto), descripcion: `Anulación de pago #${pago.id} turno #${d.booking.id}` }, { transaction: t });
    await t.commit();
  } catch (e) { await t.rollback(); throw e; }
  return estado(complexId, bookingId);
}

/** Agrega jugadores por nombre (sin duplicar: mismo nombre normalizado = mismo jugador). */
async function agregarJugadores(complexId, bookingId, nombres) {
  const lista = (Array.isArray(nombres) ? nombres : [nombres]).map(x => (typeof x === 'string' ? { nombre: x } : x || {}))
    .map(x => ({ nombre: String(x.nombre || '').trim().replace(/\s+/g, ' ').slice(0, 120), telefono: x.telefono ? String(x.telefono).replace(/[^\d+]/g, '').slice(0, 30) : null }))
    .filter(x => x.nombre);
  if (!lista.length) throw err(400, 'Indicá al menos un nombre.');
  if (lista.length > 30) throw err(400, 'Máximo 30 jugadores por turno.');
  const t = await m.sequelize.transaction();
  const creados = [];
  try {
    const d = await cargar(complexId, bookingId, { transaction: t, lock: true });
    if (['cancelado', 'rechazado'].includes(d.booking.estado)) throw err(409, `El turno está "${d.booking.estado}".`);
    if (esLegacy(d.booking, d.pagos)) throw err(409, 'Este turno ya fue cobrado con el sistema anterior.');
    const existentes = new Map(d.jugadores.map(j => [j.nombre_norm, j]));
    if (existentes.size + lista.length > 30) throw err(400, 'Máximo 30 jugadores por turno.');
    let orden = d.jugadores.reduce((a, j) => Math.max(a, j.orden), 0);
    for (const x of lista) {
      const norm = normNombre(x.nombre);
      if (existentes.has(norm)) { creados.push(existentes.get(norm)); continue; }
      const j = await m.BookingJugador.create({ booking_id: d.booking.id, complex_id: Number(complexId), nombre: x.nombre, nombre_norm: norm, telefono: x.telefono, orden: ++orden }, { transaction: t });
      existentes.set(norm, j); creados.push(j);
    }
    await sincronizar(complexId, d.booking.id, t);
    await t.commit();
  } catch (e) { await t.rollback(); throw e; }
  return { jugadores: creados.map(j => ({ id: j.id, nombre: j.nombre })), cobro: await estado(complexId, bookingId) };
}

/** Quita un jugador sin pagos ni consumos individuales (si los tiene, se conserva para no perder datos). */
async function quitarJugador(complexId, bookingId, jugadorId) {
  const t = await m.sequelize.transaction();
  try {
    const d = await cargar(complexId, bookingId, { transaction: t, lock: true });
    const j = d.jugadores.find(x => String(x.id) === String(jugadorId));
    if (!j) throw err(404, 'Jugador no encontrado.');
    if (d.pagos.some(x => x.jugador_id === j.id)) throw err(409, `${j.nombre} tiene pagos registrados: no se puede quitar.`);
    if (d.consumos.some(x => x.jugador_id === j.id)) throw err(409, `${j.nombre} tiene consumos individuales: reasignalos antes de quitarlo.`);
    const resto = { ...d, jugadores: d.jugadores.filter(x => x.id !== j.id) };
    const cr = calcularDe(resto);
    if (cr.excedente > 0 || cr.jugadores.some(x => x.excedente > 0)) throw err(409, 'Quitar al jugador dejaría pagos por encima de lo que corresponde.');
    await j.destroy({ transaction: t });
    await sincronizar(complexId, d.booking.id, t);
    await t.commit();
  } catch (e) { await t.rollback(); throw e; }
  return estado(complexId, bookingId);
}

/**
 * Validación usada por la agenda al modificar consumos: la operación no puede dejar pagos por encima del total.
 * `aplicar(d)` devuelve el estado hipotético (jugadores/consumos) a validar.
 */
function validarSinExcedente(d, nuevosConsumos) {
  const calc = calcularDe({ ...d, consumos: nuevosConsumos });
  const jug = calc.jugadores.find(j => j.excedente > 0);
  if (calc.excedente > 0 || jug) throw err(409, `El cambio dejaría ${jug ? `a ${jug.nombre}` : 'el turno'} con pagos por encima de lo que corresponde. Anulá un pago antes.`);
  return calc;
}

// ── QR (Jugahoy Pay / MercadoPago) ───────────────────────────────────────────

/**
 * Genera un QR real de MercadoPago (página /pay/:token) por el saldo del jugador (o del turno).
 * El pago recién cuenta cuando MercadoPago lo aprueba (webhook firmado → handler 'reserva_cobro').
 * Anula QRs anteriores sin pagos del mismo jugador para no cobrar dos veces el mismo saldo.
 */
async function generarQR(complexId, bookingId, { jugador_id } = {}, usuario) {
  const engine = require('../pay/payEngine');
  const mpOAuth = require('../mercadopagoOAuth.service');
  if (!(await mpOAuth.puedeCobrar(complexId).catch(() => false))) throw err(409, 'MercadoPago no está conectado en este complejo (Configuración → Integraciones).');
  const d = await cargar(complexId, bookingId);
  validarTurnoCobrable(d);
  if (await ordenesLegacyActivas(d.booking.id)) throw err(409, 'El turno tiene un cobro por QR anterior en curso (Jugahoy Pay).');
  const jid = jugador_id ? Number(jugador_id) : null;
  const jug = jid ? d.jugadores.find(j => j.id === jid) : null;
  if (jid && !jug) throw err(400, 'El jugador no pertenece a este turno.');
  const calc = calcularDe(d);
  const importe = maximoPago(calc, jid);
  if (importe <= 0) throw err(409, 'No hay saldo pendiente para cobrar por QR.');

  const previas = await m.PayOrder.findAll({ where: { modulo: 'reserva_cobro', referencia_tipo: 'booking', referencia_id: d.booking.id, estado: ['pendiente', 'procesando'] } });
  for (const o of previas) {
    if ((o.metadata?.jugador_id || null) === jid && Number(o.importe_pagado) === 0 && o.estado === 'pendiente') {
      await engine.cancelPayment(o, { usuario: usuario?.nombre, motivo: 'Reemplazado por un QR nuevo' }).catch(() => {});
    }
  }
  const partes = imputar(calc, importe, jid);
  const detalle = [
    ...(partes.cancha > 0 ? [{ concepto: `Cancha ${d.field.nombre} ${d.booking.fecha} ${d.booking.hora_inicio}`, importe: p(partes.cancha), tipo: 'cancha' }] : []),
    ...(partes.consumos > 0 ? [{ concepto: 'Consumos', importe: p(partes.consumos), tipo: 'consumo' }] : []),
  ];
  const orden = await engine.createPaymentOrder({
    complexId, modulo: 'reserva_cobro', referencia: { tipo: 'booking', id: d.booking.id },
    cliente: { nombre: jug?.nombre || d.booking.nombre_cliente, telefono: jug?.telefono || null },
    concepto: `Turno ${d.booking.fecha} ${d.booking.hora_inicio}${jug ? ` · ${jug.nombre}` : ''}`.slice(0, 200),
    detalle, importe: p(importe), permiteParcial: false, venceAt: new Date(Date.now() + 6 * 3600 * 1000),
    creadoPor: { id: usuario?.id, nombre: usuario?.nombre }, metadata: { jugador_id: jid }, origen: 'agenda',
  });
  const { url, qr } = await engine.generatePaymentQR(orden);
  return { orden_id: orden.id, token: orden.token, importe: p(importe), url, qr, jugador_id: jid };
}

/**
 * Handler del pago aprobado por MercadoPago (corre dentro de la transacción del motor de pagos).
 * Registra el pago en el libro del turno. Idempotente por id de pago del proveedor. Si mientras tanto el
 * saldo se cubrió por otro medio, el dinero igual se registra (queda como excedente visible).
 */
async function registrarPagoProveedor(orden, pago, t) {
  const key = `qr-${pago.provider}-${pago.provider_payment_id}`;
  if (await m.BookingPago.findOne({ where: { idempotency_key: key }, transaction: t })) return;
  const complexId = orden.complex_id;
  const d = await cargar(complexId, orden.referencia_id, { transaction: t, lock: true });
  const jid = orden.metadata?.jugador_id && d.jugadores.some(j => j.id === orden.metadata.jugador_id) ? orden.metadata.jugador_id : null;
  const calc = calcularDe(d);
  const montoC = c(pago.monto);
  await pagoOnlineACaja(complexId, d.booking, orden.creado_por_id, t);
  const partes = imputar(calc, montoC, jid);
  const reg = await m.BookingPago.create({
    booking_id: d.booking.id, complex_id: complexId, jugador_id: jid, monto: p(montoC),
    monto_cancha: p(partes.cancha), monto_consumos: p(partes.consumos), metodo: 'qr',
    referencia: `MP ${pago.provider_payment_id}`.slice(0, 120), pay_order_id: orden.id, idempotency_key: key, usuario_id: null,
  }, { transaction: t });
  const txId = await aCaja(complexId, d.booking, reg, partes, null, t, jid ? d.jugadores.find(j => j.id === jid)?.nombre : null);
  if (txId) await reg.update({ cash_transaction_id: txId }, { transaction: t });
  await sincronizar(complexId, d.booking.id, t, null);
}

/** Reembolso de una orden QR (desde Jugahoy Pay): anula sus pagos en el libro + egreso de caja. */
async function revertirPagoProveedor(orden, { monto, transaction: t }) {
  const pagos = await m.BookingPago.findAll({ where: { pay_order_id: orden.id, estado: 'confirmado' }, transaction: t });
  for (const x of pagos) await x.update({ estado: 'anulado', anulado_at: new Date(), motivo_anulacion: 'Reembolso MercadoPago' }, { transaction: t });
  await caja.registrarEnCaja(orden.complex_id, {
    tipo: 'egreso', categoria: 'turno', metodo_pago: 'mercadopago', usuario_id: null, agenda_id: orden.referencia_id,
    monto: Number(monto) || pagos.reduce((a, x) => a + Number(x.monto), 0), concepto: `Reembolso QR turno #${orden.referencia_id}`,
  }, t);
  if (orden.referencia_id) await sincronizar(orden.complex_id, orden.referencia_id, t, null);
}

module.exports = {
  // cálculo puro (tests)
  repartir, calcular, imputar, maximoPago, normNombre,
  // operaciones
  cargar, calcularDe, estado, sincronizar, registrarPago, anularPago, agregarJugadores, quitarJugador,
  validarSinExcedente, generarQR, registrarPagoProveedor, revertirPagoProveedor, esLegacy,
};
