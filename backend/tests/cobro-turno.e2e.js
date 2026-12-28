/**
 * tests/cobro-turno.e2e.js — Cobro de turnos por partes, por jugador, consumos compartidos/individuales y QR.
 *
 *   npm run test:cobro:turno
 *
 * Usa complejos, usuarios, productos y reservas TEMPORALES (se borran al final). No toca datos existentes.
 */
process.chdir(require('path').join(__dirname, '..'));
require('dotenv').config();
process.env.TORNEO_PUSH_JOBS = '0';

let fallas = 0, total = 0;
const ok = (c, msg) => { total++; console.log(`${c ? '✔' : '✘'} ${msg}`); if (!c) fallas++; };

(async () => {
  const jwt = require('jsonwebtoken');
  const app = require('../src/app');
  const m = require('../src/models');
  const svc = require('../src/services/cobros/cobroTurno');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const s = Date.now();
  const usuarios = [], clubes = [], canchas = [], colabs = [], productos = [], cajas = [];
  const mkU = async (n, rol = 'complex_admin') => { const u = await m.User.create({ nombre: n, apellido: 'CT', email: `ct-${n}-${s}@test.local`, password: 'x', rol, activo: true }); usuarios.push(u); return u; };
  const tok = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '30m' });
  const call = async (method, path, body, u) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...(u && { Authorization: `Bearer ${tok(u)}` }), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const key = () => `k-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const FECHA = '2027-05-20';

  // ── Cálculo puro ──
  ok(svc.repartir(1000, 3).join() === '334,333,333' && svc.repartir(1000, 3).reduce((a, b) => a + b) === 1000, 'redondeo: $10,00 entre 3 = 3,34 + 3,33 + 3,33 (suma exacta)');
  const pura = svc.calcular({ canchaTotal: 100, jugadores: [{ id: 1, nombre: 'A' }, { id: 2, nombre: 'B' }, { id: 3, nombre: 'C' }], consumos: [{ id: 9, subtotal: 10, modo: 'compartido' }], pagos: [] });
  ok(Math.abs(pura.jugadores.reduce((a, j) => a + j.total, 0) - pura.total) < 0.001 && pura.total === 110, 'conciliación: la suma de los totales por jugador = total del turno');

  try {
    const admin = await mkU('Admin'), admin2 = await mkU('Admin2'), colabU = await mkU('Colab', 'collaborator'), colabCaja = await mkU('ColabCaja', 'collaborator');
    const club = await m.Complex.create({ nombre: `CT TEST ${s}`, direccion: 'x', owner_id: admin.id, activo: true }); clubes.push(club);
    const club2 = await m.Complex.create({ nombre: `CT TEST2 ${s}`, direccion: 'x', owner_id: admin2.id, activo: true }); clubes.push(club2);
    colabs.push(await m.Collaborator.create({ complex_id: club.id, user_id: colabU.id, nombre: 'Colab', activo: true, permisos: { agenda: true } }));
    colabs.push(await m.Collaborator.create({ complex_id: club.id, user_id: colabCaja.id, nombre: 'ColabCaja', activo: true, permisos: { agenda: true, caja: true } }));
    cajas.push(await m.CashRegister.create({ complex_id: club.id, estado: 'abierta', monto_inicial: 0 }));
    const r = await call('POST', `/settings/${club.id}/fields`, { nombre: 'Cancha CT', deporte: 'padel', superficie: 'dura', activa: true, hora_apertura: '08:00', hora_cierre: '23:00', precio_base: 40000, duraciones_permitidas: [60, 90, 120] }, admin);
    if (r.status !== 201) throw new Error(`cancha ${r.status} ${JSON.stringify(r.data)}`);
    const f1 = r.data; canchas.push(f1);
    const prod = await m.CantinaProducto.create({ complex_id: club.id, nombre: 'Bebida CT', precio_venta: 3000, stock: 100, activo: true }); productos.push(prod);

    const reservar = async (hora) => {
      const x = await call('POST', `/agenda/${club.id}/reservar`, { field_id: f1.id, fecha: FECHA, hora, duracion: 60, nombre_cliente: `Cliente ${hora}` }, admin);
      if (x.status !== 201) throw new Error(`reserva ${x.status} ${JSON.stringify(x.data)}`);
      const b = await m.Booking.findOne({ where: { field_id: f1.id, fecha: FECHA, hora_inicio: hora } });
      await b.update({ monto: 40000 });
      return b;
    };
    const T = (b) => `/agenda/${club.id}/turno/${b.id}`;
    const pagar = (b, body, u = admin) => call('POST', `${T(b)}/pagos`, { idempotency_key: key(), ...body }, u);

    // ── Pagos parciales (ejemplo del requerimiento) ──
    const b1 = await reservar('10:00');
    let e = await call('GET', `${T(b1)}/cobro`, null, admin);
    ok(e.status === 200 && e.data.total === 40000 && e.data.saldo === 40000 && e.data.estado === 'pendiente', 'estado inicial: total $40.000, pendiente');
    e = await pagar(b1, { monto: 10000, metodo: 'efectivo' });
    ok(e.status === 200 && e.data.cobro.saldo === 30000 && e.data.cobro.estado === 'parcial', 'pago parcial: efectivo $10.000 → saldo $30.000 (parcialmente pagado)');
    e = await pagar(b1, { monto: 15000, metodo: 'transferencia', referencia: 'OP-123' });
    ok(e.data.cobro.saldo === 15000, 'segundo pago: transferencia $15.000 → saldo $15.000');
    e = await pagar(b1, { monto: 20000, metodo: 'efectivo' });
    ok(e.status === 400, 'no se permite pagar más que el saldo pendiente');
    e = await pagar(b1, { monto: 15000, metodo: 'qr' });
    ok(e.status === 400, 'un pago "qr" no se puede marcar a mano (lo confirma MercadoPago)');
    e = await pagar(b1, { monto: 15000, metodo: 'efectivo' });
    await b1.reload();
    ok(e.data.cobro.saldo === 0 && e.data.cobro.estado === 'pagado' && b1.cobrado === true, 'tercer pago completa: saldo $0, PAGADO y turno marcado cobrado');
    ok(e.data.cobro.historial.length === 3 && e.data.cobro.historial[1].referencia === 'OP-123' && e.data.cobro.historial.every(h => h.usuario), 'historial: 3 operaciones con referencia y usuario que registró');
    const caja1 = await m.CashTransaction.findAll({ where: { agenda_id: b1.id, tipo: 'ingreso' } });
    ok(Math.abs(caja1.reduce((a, x) => a + Number(x.monto), 0) - 40000) < 0.01, 'caja: los ingresos del turno suman exactamente $40.000 (sin duplicar)');

    // ── Idempotencia y concurrencia ──
    const b2 = await reservar('11:00');
    const k = key();
    const [d1, d2] = await Promise.all([pagar(b2, { monto: 5000, metodo: 'efectivo', idempotency_key: k }), pagar(b2, { monto: 5000, metodo: 'efectivo', idempotency_key: k })]);
    const n2 = await m.BookingPago.count({ where: { booking_id: b2.id } });
    ok(d1.status === 200 && d2.status === 200 && n2 === 1, 'doble clic / reintento con la misma clave → un solo pago registrado');
    const conc = await Promise.all([pagar(b2, { monto: 35000, metodo: 'efectivo' }), pagar(b2, { monto: 35000, metodo: 'transferencia' })]);
    ok(conc.filter(x => x.status === 200).length === 1 && conc.filter(x => x.status === 400).length === 1, 'dos pagos simultáneos por el saldo completo → uno pasa y el otro se rechaza');
    e = await call('GET', `${T(b2)}/cobro`, null, admin);
    ok(e.data.saldo === 0 && e.data.pagado === 40000, 'tras la concurrencia el total pagado no supera el total');

    // ── Pago por jugador + consumos compartidos/individuales ──
    const b3 = await reservar('12:00');
    e = await call('POST', `${T(b3)}/jugadores`, { jugadores: ['Juan', 'Pedro', 'Martín', 'Lucas', ' juan '] }, colabU);
    ok(e.status === 200 && e.data.cobro.jugadores.length === 4, 'jugadores: alta de 4 sin duplicar ("juan" = "Juan")');
    const J = Object.fromEntries(e.data.cobro.jugadores.map(j => [j.nombre, j]));
    ok(e.data.cobro.jugadores.every(j => j.cancha === 10000), 'cancha dividida: $10.000 por jugador');
    e = await call('POST', `${T(b3)}/consumos`, { items: [{ producto_id: prod.id, cantidad: 4, modo: 'compartido' }] }, admin);
    ok(e.status === 201, 'consumo compartido: 4 bebidas ($12.000)');
    e = await call('POST', `${T(b3)}/consumos`, { items: [{ producto_id: prod.id, cantidad: 2, modo: 'individual', jugador_id: J.Pedro.id }] }, admin);
    ok(e.status === 201, 'consumo individual: 2 bebidas para Pedro ($6.000)');
    e = await call('POST', `${T(b3)}/consumos`, { items: [{ producto_id: prod.id, cantidad: 1, modo: 'individual', jugador_nombre: 'pedro' }] }, admin);
    let c3 = (await call('GET', `${T(b3)}/cobro`, null, admin)).data;
    ok(e.status === 201 && c3.jugadores.length === 4, 'nombre ingresado a mano ("pedro") se vincula al jugador existente, sin duplicar');
    const P = c3.jugadores.find(j => j.nombre === 'Pedro'), Jn = c3.jugadores.find(j => j.nombre === 'Juan');
    ok(Jn.total === 13000 && Jn.consumos_compartidos === 3000 && P.total === 22000 && P.consumos_individuales === 9000, 'por jugador: Juan $10.000 + $3.000 = $13.000 · Pedro $13.000 + $9.000 individuales = $22.000');
    ok(c3.total === 40000 + 12000 + 9000 && Math.abs(c3.jugadores.reduce((a, j) => a + j.total, 0) - c3.total) < 0.01, 'total turno = cancha + consumos y concilia con la suma por jugador');
    const consCompartido = c3.consumos_detalle.find(x => x.modo === 'compartido');
    ok(consCompartido.participantes === 4 && consCompartido.por_jugador === 3000, 'detalle: consumo compartido con 4 participantes y $3.000 por jugador');

    e = await pagar(b3, { monto: 5000, metodo: 'efectivo', jugador_id: Jn.id });
    e = await pagar(b3, { monto: 8000, metodo: 'transferencia', jugador_id: Jn.id });
    let jj = e.data.cobro.jugadores.find(j => j.nombre === 'Juan');
    ok(jj.estado === 'pagado' && jj.medios.map(x => x.metodo).sort().join('+') === 'efectivo+transferencia', 'Juan PAGADO con Efectivo + Transferencia');
    e = await pagar(b3, { monto: 1, metodo: 'efectivo', jugador_id: Jn.id });
    ok(e.status === 400, 'no se puede pagar de más para un jugador ya saldado');
    e = await pagar(b3, { monto: 5000, metodo: 'efectivo', jugador_id: P.id, pagado_por: 'Juan' });
    jj = e.data.cobro.jugadores.find(j => j.nombre === 'Pedro');
    ok(jj.estado === 'parcial' && jj.saldo === 17000 && e.data.cobro.historial.at(-1).pagado_por === 'Juan', 'Juan paga $5.000 por Pedro: se imputa a Pedro (parcial, debe $17.000) y queda registrado quién pagó');
    ok(e.data.cobro.saldo === 61000 - 18000, 'el pago individual también descuenta del saldo general del turno');

    // Consumo agregado después de que Juan pagó → su saldo se reabre sin borrar sus pagos
    e = await call('POST', `${T(b3)}/consumos`, { items: [{ producto_id: prod.id, cantidad: 4, modo: 'compartido' }] }, admin);
    c3 = (await call('GET', `${T(b3)}/cobro`, null, admin)).data;
    jj = c3.jugadores.find(j => j.nombre === 'Juan');
    ok(jj.pagado === 13000 && jj.saldo === 3000 && jj.estado === 'parcial', 'consumo posterior al pago: Juan conserva $13.000 pagados y ahora debe $3.000');

    // Modificar / eliminar consumos
    const indiv = c3.consumos_detalle.find(x => x.modo === 'individual');
    e = await call('PATCH', `${T(b3)}/consumos/${indiv.id}`, { modo: 'compartido' }, admin);
    ok(e.status === 200 && e.data.cobro.jugadores.find(j => j.nombre === 'Pedro').consumos_individuales < 9000, 'modificación: un consumo individual pasa a compartido');
    const otroComp = e.data.cobro.consumos_detalle.find(x => x.modo === 'compartido');
    e = await call('DELETE', `${T(b3)}/consumos/${otroComp.id}`, null, admin);
    ok(e.status === 409, 'eliminar un consumo que dejaría a Juan con pago por encima de su total → bloqueado');
    e = await call('DELETE', `${T(b3)}/jugadores/${Jn.id}`, null, admin);
    ok(e.status === 409, 'no se puede quitar un jugador con pagos');

    // Anulación (requiere permiso de caja)
    const pagoAnular = c3.historial.find(h => h.jugador === 'Pedro');
    e = await call('POST', `${T(b3)}/pagos/${pagoAnular.id}/anular`, { motivo: 'error' }, colabU);
    ok(e.status === 403, 'colaborador sin permiso de caja no puede anular pagos');
    e = await call('POST', `${T(b3)}/pagos/${pagoAnular.id}/anular`, { motivo: 'error de carga' }, colabCaja);
    const anul = e.data.historial.find(h => h.id === pagoAnular.id);
    ok(e.status === 200 && anul.estado === 'anulado' && e.data.jugadores.find(j => j.nombre === 'Pedro').pagado === 0, 'anulación: el pago queda en el historial como anulado y el saldo de Pedro vuelve');
    ok(await m.CashTransaction.count({ where: { agenda_id: b3.id, tipo: 'egreso' } }) === 1, 'anulación: egreso en caja registrado');

    // QR: sin MercadoPago conectado no se genera un QR ficticio
    e = await call('POST', `${T(b3)}/qr`, { jugador_id: P.id }, admin);
    ok(e.status === 409, 'QR: sin MercadoPago conectado → 409 (no se generan QR ficticios)');

    // QR confirmado por el proveedor: simula la aprobación vía motor de pagos (mismo camino que el webhook firmado)
    const engine = require('../src/services/pay/payEngine');
    const pend = (await call('GET', `${T(b3)}/cobro`, null, admin)).data.jugadores.find(j => j.nombre === 'Pedro');
    const orden = await engine.createPaymentOrder({ complexId: club.id, modulo: 'reserva_cobro', referencia: { tipo: 'booking', id: b3.id }, cliente: { nombre: 'Pedro' }, concepto: 'Turno QR test', importe: pend.saldo, metadata: { jugador_id: P.id } });
    c3 = (await call('GET', `${T(b3)}/cobro`, null, admin)).data;
    ok(c3.jugadores.find(j => j.nombre === 'Pedro').pagado === 0 && c3.qr_pendientes.length === 1, 'QR pendiente: generar la orden NO marca nada como pagado');
    const pagoMP = { provider: 'mercadopago', id: `TEST-${s}`, estado: 'approved', monto: pend.saldo, aprobadoAt: new Date() };
    await engine.aplicarPago(orden, pagoMP, { origen: 'test' });
    await engine.aplicarPago(orden, pagoMP, { origen: 'test' });   // webhook repetido
    c3 = (await call('GET', `${T(b3)}/cobro`, null, admin)).data;
    const pq = c3.jugadores.find(j => j.nombre === 'Pedro');
    ok(pq.estado === 'pagado' && pq.medios.some(x => x.metodo === 'qr') && c3.historial.filter(h => h.metodo === 'qr').length === 1, 'QR confirmado por el proveedor: Pedro PAGADO (medio QR), webhook repetido no duplica');

    // Completar y verificar conciliación final
    for (const j of c3.jugadores.filter(x => x.saldo > 0)) await pagar(b3, { monto: j.saldo, metodo: 'efectivo', jugador_id: j.id });
    c3 = (await call('GET', `${T(b3)}/cobro`, null, admin)).data;
    await b3.reload();
    const cajaNeto = (await m.CashTransaction.findAll({ where: { agenda_id: b3.id } })).reduce((a, x) => a + (x.tipo === 'ingreso' ? 1 : -1) * Number(x.monto), 0);
    ok(c3.estado === 'pagado' && b3.cobrado && Math.abs(cajaNeto - c3.total) < 0.01, `conciliación final: PAGADO y caja neta = total del turno (${cajaNeto} = ${c3.total})`);
    ok(await m.BookingConsumo.count({ where: { booking_id: b3.id, cantina_venta_id: null } }) === 0, 'al completar, los consumos pasan a venta de cantina (una sola vez)');
    e = await call('POST', `${T(b3)}/cobrar`, { jugadores: 1 }, admin);
    ok(e.status === 409, 'el cierre único anterior no puede volver a cobrar un turno con pagos parciales');

    // Aislamiento entre complejos
    e = await call('GET', `/agenda/${club2.id}/turno/${b3.id}/cobro`, null, admin2);
    ok(e.status === 403, 'otro complejo no puede ver ni cobrar el turno (403)');
    e = await call('POST', `/agenda/${club.id}/turno/${b3.id}/pagos`, { idempotency_key: key(), monto: 1, metodo: 'efectivo' }, admin2);
    ok(e.status === 403, 'admin de otro complejo no puede registrar pagos (403)');

    // Persistencia: el estado sale de la BD (nueva lectura)
    const fresh = await svc.estado(club.id, b1.id);
    ok(fresh.estado === 'pagado' && fresh.historial.length === 3, 'persistencia: los pagos parciales se mantienen al volver a consultar');
  } catch (err) {
    console.error(err); fallas++;
  } finally {
    for (const c of canchas) {
      const bs = await m.Booking.findAll({ where: { field_id: c.id }, attributes: ['id'] });
      const ids = bs.map(x => x.id);
      if (ids.length) {
        await m.BookingPago.destroy({ where: { booking_id: ids } }).catch(() => {});
        await m.BookingJugador.destroy({ where: { booking_id: ids } }).catch(() => {});
        await m.BookingConsumo.destroy({ where: { booking_id: ids } }).catch(() => {});
      }
      await m.TimeSlot.destroy({ where: { field_id: c.id } }).catch(() => {});
      await m.Booking.destroy({ where: { field_id: c.id } }).catch(() => {});
    }
    for (const cl of clubes) {
      const ords = await m.PayOrder.findAll({ where: { complex_id: cl.id }, attributes: ['id'] }).catch(() => []);
      if (ords.length) {
        const ids = ords.map(o => o.id);
        await m.PayPayment.destroy({ where: { order_id: ids } }).catch(() => {});
        await m.PayEvent.destroy({ where: { order_id: ids } }).catch(() => {});
        await m.PayAccountMovement.destroy({ where: { complex_id: cl.id } }).catch(() => {});
        await m.PayOrder.destroy({ where: { id: ids } }).catch(() => {});
      }
      const vs = await m.CantinaVenta.findAll({ where: { complex_id: cl.id }, attributes: ['id'] });
      if (vs.length) await m.CantinaDetalleVenta.destroy({ where: { venta_id: vs.map(v => v.id) } }).catch(() => {});
      await m.CantinaVenta.destroy({ where: { complex_id: cl.id } }).catch(() => {});
      await m.CantinaMovimiento.destroy({ where: { complex_id: cl.id } }).catch(() => {});
      await m.Operation.destroy({ where: { complex_id: cl.id } }).catch(() => {});
    }
    for (const cj of cajas) { await m.CashTransaction.destroy({ where: { cash_register_id: cj.id } }).catch(() => {}); await cj.destroy().catch(() => {}); }
    for (const p of productos) await p.destroy().catch(() => {});
    for (const c of colabs) await c.destroy().catch(() => {});
    for (const c of canchas) await m.Field.destroy({ where: { id: c.id } }).catch(() => {});
    for (const cl of clubes) { await m.ClubIntegration.destroy({ where: { club_id: cl.id } }).catch(() => {}); await m.sequelize.query('DELETE FROM complexes WHERE id = ?', { replacements: [cl.id] }).catch(e => console.error('limpieza club', e.message)); }
    for (const u of usuarios) await u.destroy().catch(() => {});
    server.close();
    await m.sequelize.close();
    console.log(`\n${total - fallas}/${total} OK${fallas ? ` · ${fallas} FALLA(S)` : ''}`);
    process.exit(fallas ? 1 : 0);
  }
})();
