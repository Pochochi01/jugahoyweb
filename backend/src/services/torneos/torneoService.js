'use strict';
/**
 * services/torneos/torneoService.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Casos de uso del torneo con acceso a BD. Los controllers son finos y delegan acá.
 *
 *   inscribirPareja()      validaciones de cupo / categoría / género + alta
 *   confirmarPago()        pareja → 'pagado', genera tickets QR y avisa
 *   generarZonas()         zonas por sorteo (único) o ranking en serpentina (anual) + cruces
 *   generarLlave()         cruces eliminatorios con byes a partir de las zonas
 *   registrarResultado()   valida sets/tie-breaks, avanza ganador (y perdedor en zonas de 4),
 *                          recalcula la tabla persistida y dispara los avisos
 *   reprogramarPartido()   cambio manual de cancha / horario con control de choques
 *   fixture()              vista completa (zonas, tablas, llave) para las pantallas
 *
 * MULTI-CATEGORÍA: un torneo juega 1..N categorías (torneo_categorias). Cada categoría
 * arma su propio cuadro (zonas → llave → final) con su estado y sus puntos; las canchas
 * del torneo se comparten (los partidos de una categoría bloquean los horarios de las
 * otras). El estado global del torneo se deriva de sus categorías (sincronizarEstado).
 * Los puntos anuales van a ranking_puntos por liga + categoría (services/torneos/rankingService).
 */
const crypto = require('crypto');
const { Op } = require('sequelize');
const {
  sequelize, Torneo, TorneoCancha, TorneoZona, TorneoPareja, TorneoJugador,
  TorneoPartido, TorneoResultado, TorneoTicket, Field, Booking, TimeSlot,
  TorneoTablaPosicion, TorneoCategoria, TorneoPuntajeHistorial, TorneoZonaHistorial,
  TorneoReprogramacion, TorneoNotificacion, TorneoLlaveProgramacion,
} = require('../../models');
const rk = require('./rankingService');
const fx = require('./fixtureService');
const notifier = require('./torneoNotifier');
const brackets = require('../brackets/bracketService');
const clasif = require('./clasificacion');
const { validarLlave } = brackets;
const { validateResult } = require('./resultValidation');
const fmt = require('./formatoPartido');
const inscr = require('./inscripcionesService');
const dniProv = require('./dniProvisional');
const dv = require('./divisiones');
const visibilidad = require('./visibilidad');
const { frontendUrl } = require('../../config/urls');

const PAREJAS_ACTIVAS = { [Op.in]: ['pendiente', 'pagado'] };
const JUGADORES_PUBLICOS = ['id', 'nombre', 'categoria', 'puntos_manual'];

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

// ── Carga ─────────────────────────────────────────────────────
const incluirPareja = (as, publico) => ({
  model: TorneoPareja, as,
  include: [{ model: TorneoJugador, as: 'jugadores', ...(publico ? { attributes: JUGADORES_PUBLICOS } : {}) }],
});

function incluirPartido(publico = false) {
  return [
    incluirPareja('pareja1', publico),
    incluirPareja('pareja2', publico),
    { model: Field, as: 'field', attributes: ['id', 'nombre', 'identificador'] },
    { model: TorneoZona, as: 'zona', attributes: ['id', 'nombre'] },
    { model: TorneoResultado, as: 'resultado' },
  ];
}

async function cargarPartido(id, transaction) {
  return TorneoPartido.findByPk(id, { include: incluirPartido(false), transaction });
}

const canchaLabel = (field) => field ? `${field.nombre}${field.identificador ? ` (${field.identificador})` : ''}` : null;

// ── Categorías del torneo ─────────────────────────────────────
/** Divisiones del torneo (categoría × género), 8va → 1ra y, dentro de cada una, masculino / femenino / mixto. */
async function categoriasDe(torneo, transaction) {
  const filas = await TorneoCategoria.findAll({ where: { torneo_id: torneo.id }, order: [['categoria_id', 'DESC'], ['genero', 'ASC']], transaction });
  return filas.sort((a, b) => (b.categoria_id - a.categoria_id) || (dv.GENEROS.indexOf(a.genero) - dv.GENEROS.indexOf(b.genero)));
}

/**
 * División sobre la que se opera. `categoriaId` admite la clave "5:femenino", la categoría sola (5, si
 * tiene una sola división) o un objeto { categoria_id, genero } (partido, zona, pareja). Si el torneo
 * tiene una sola división, es esa. Una combinación no habilitada → 400 con mensaje claro.
 */
async function resolverCategoria(torneo, categoriaId, transaction) {
  const cats = await categoriasDe(torneo, transaction);
  if (!cats.length) throw httpError(409, 'El torneo no tiene categorías asignadas.');
  const pedido = dv.parseClave(categoriaId);
  if (!pedido) {
    if (cats.length === 1) return cats[0];
    throw httpError(400, `Indicá la categoría y el género: el torneo juega ${cats.map(c => dv.nombreDe(c)).join(', ')}.`);
  }
  const deCat = cats.filter(c => c.categoria_id === pedido.categoria_id);
  if (!deCat.length) throw httpError(400, `El torneo no juega la categoría ${rk.nombreCat(pedido.categoria_id)}.`);
  if (pedido.genero) {
    const tc = deCat.find(c => c.genero === pedido.genero);
    if (!tc) throw httpError(400, `El torneo no habilita ${dv.nombreDivision(pedido.categoria_id, pedido.genero)} (habilitado: ${deCat.map(c => dv.nombreDe(c)).join(', ')}).`);
    return tc;
  }
  if (deCat.length === 1) return deCat[0];
  throw httpError(400, `Indicá el género de ${rk.nombreCat(pedido.categoria_id)}: ${deCat.map(c => dv.GENERO_LABEL[c.genero]).join(', ')}.`);
}

/** Estado global del torneo según sus categorías (no toca borrador/inscripción/cancelado salvo al empezar). */
/**
 * Estado del torneo a partir de sus divisiones. FINALIZADO automático solo si la estructura está COMPLETA:
 *  - todas las divisiones que compiten terminaron (su final jugada → torneo_categorias.estado = 'finalizado';
 *    vale para todos los formatos: zonas + llave, relámpago y Zona Única, que también termina con una final);
 *  - una división que NUNCA puede jugar (inscripción cerrada, ninguna pareja activa y sin actividad) no bloquea
 *    el cierre; tiene que haber al menos una finalizada. Las de 1-2 parejas SÍ bloquean: todavía se pueden jugar;
 *  - no queda ningún partido jugable (con sus dos parejas) sin resultado en todo el torneo.
 */
async function torneoCompleto(torneo, cats, transaction) {
  if (!cats.some(c => c.estado === 'finalizado')) return false;
  const resto = cats.filter(c => c.estado !== 'finalizado');
  if (resto.length) {
    const vis = await require('./visibilidad').calcular(torneo, cats);   // "cerrada" se evalúa con TODAS las divisiones
    const sinJuego = (c) => { const v = vis.get(`${c.torneo_id}|${dv.claveDe(c)}`); return Boolean(v?.cerrada && v.inscriptas === 0 && !v.actividad); };
    if (!resto.every(sinJuego)) return false;
  }
  const pendientes = await TorneoPartido.count({
    where: { torneo_id: torneo.id, es_bye: false, estado: { [Op.notIn]: ['jugado', 'walkover'] }, pareja1_id: { [Op.ne]: null }, pareja2_id: { [Op.ne]: null } },
    transaction,
  });
  return pendientes === 0;
}

async function sincronizarEstado(torneo, transaction) {
  if (torneo.estado === 'cancelado') return;
  const cats = await categoriasDe(torneo, transaction);
  const estados = cats.map(c => c.estado);
  let estado = torneo.estado;
  if (estados.length && await torneoCompleto(torneo, cats, transaction)) estado = 'finalizado';
  else if (estados.includes('zonas')) estado = 'zonas';
  else if (estados.includes('llaves')) estado = 'llaves';
  else if (['zonas', 'llaves', 'finalizado'].includes(torneo.estado)) estado = 'inscripcion';
  if (estado !== torneo.estado) await torneo.update({ estado }, { transaction });
}

// ── Inscripción ───────────────────────────────────────────────

/**
 * Inscribe una pareja.
 * @param {Torneo} torneo
 * @param {{jugadores: Array, horarios_preferidos: Array}} data
 * @param {{userId?:number, porOrganizador?:boolean, metodoPago?:string, usuario?:{id,nombre}}} opts
 *   porOrganizador = alta desde el panel (administrativa): puede seguir sin email / teléfono.
 * Inscripciones inteligentes (inscripcionesService): autocompleta DNI / email / teléfono con la base,
 * rechaza duplicados (DNI, email, teléfono, jugador) y respeta el bloqueo tras armar zonas.
 */
async function inscribirPareja(torneo, data, opts = {}) {
  if (torneo.estado !== 'inscripcion' && !opts.porOrganizador) {
    throw httpError(409, 'La inscripción de este torneo no está abierta.');
  }
  if (['finalizado', 'cancelado'].includes(torneo.estado)) throw httpError(409, 'El torneo ya no admite inscripciones.');

  const jugadores = Array.isArray(data.jugadores) ? data.jugadores : [];
  if (jugadores.length !== 2) throw httpError(400, 'Una pareja son exactamente 2 jugadores.');
  // División (categoría + género) en la que juega la pareja: debe estar habilitada en el torneo
  const tc = await resolverCategoria(torneo, data.genero ? dv.clave(data.categoria_id, data.genero) : data.categoria_id);
  if (tc.estado !== 'pendiente' && !opts.porOrganizador) throw httpError(409, `${dv.nombreDe(tc)} ya armó su fixture.`);
  const catTorneo = tc.categoria_id;
  inscr.asegurarAbiertas(tc);

  // Autocompletado de DNI / email / teléfono faltantes con la base (registro del club y usuarios)
  const autocompletados = [];
  const base = [];
  for (const [i, j] of jugadores.entries()) {
    const crudo = { nombre: String(j.nombre || '').trim(), dni: inscr.soloDigitos(j.dni) || null, email: inscr.emailLimpio(j.email), whatsapp: inscr.soloDigitos(j.whatsapp) || null };
    const { jugador, completados } = await inscr.completarDatos(torneo.id_tenant, crudo);
    if (completados.length) autocompletados.push({ jugador: i + 1, campos: completados });
    base.push(jugador);
  }

  const limpios = jugadores.map((j, i) => {
    const { nombre, dni, whatsapp, email } = base[i];
    const categoria = parseInt(j.categoria, 10);
    if (nombre.length < 3) throw httpError(400, `Jugador ${i + 1}: nombre y apellido requeridos.`);
    inscr.exigirDatos(base[i], i, { admin: Boolean(opts.porOrganizador) });
    if (!(categoria >= 1 && categoria <= 8)) throw httpError(400, `Jugador ${i + 1}: categoría inválida (1ª a 8ª).`);
    if (!['masculino', 'femenino'].includes(j.genero)) throw httpError(400, `Jugador ${i + 1}: género inválido.`);
    // Se puede jugar la categoría propia o una superior (número menor), nunca una inferior
    if (categoria < catTorneo) {
      throw httpError(400, `${nombre} es de ${categoria}ª y no puede jugar la categoría ${catTorneo}ª.`);
    }
    return { nombre, dni, whatsapp: whatsapp || null, categoria, genero: j.genero, email: email || null };
  });
  if (limpios[0].dni && limpios[0].dni === limpios[1].dni) throw httpError(400, 'Los dos jugadores no pueden tener el mismo DNI.');
  // Género de los jugadores (dato de cada jugador) compatible con la división elegida
  if (!dv.generoParejaOk(tc.genero, limpios.map(j => j.genero))) throw httpError(400, dv.mensajeGenero(tc.genero));

  const horarios = fx.validarFranjas(data.horarios_preferidos, {
    fechaInicio: torneo.fecha_inicio, fechaFin: torneo.fecha_fin, requerida: true,
  });

  const gratis = Number(torneo.precio_inscripcion) <= 0;

  const pareja = await sequelize.transaction(async (t) => {
    // Lock del torneo → serializa inscripciones concurrentes (control de cupo)
    await Torneo.findByPk(torneo.id, { lock: t.LOCK.UPDATE, transaction: t });
    // El bloqueo se relee dentro del lock (zonas armadas en paralelo)
    inscr.asegurarAbiertas(await TorneoCategoria.findByPk(tc.id, { transaction: t }));
    const ocupados = await TorneoPareja.count({ where: { torneo_id: torneo.id, estado_pago: PAREJAS_ACTIVAS }, transaction: t });
    if (ocupados >= torneo.cupo_parejas) throw httpError(409, 'No quedan cupos disponibles.');

    // DNI, email, teléfono y jugador únicos entre las parejas activas del torneo (y dentro de la pareja)
    await inscr.verificarDuplicados(torneo, limpios, { transaction: t });

    const p = await TorneoPareja.create({
      torneo_id: torneo.id,
      categoria_id: catTorneo,
      genero: tc.genero,
      horarios_preferidos: horarios,
      estado_pago: gratis ? 'pagado' : 'pendiente',
      metodo_pago: gratis ? 'sin_cargo' : (opts.metodoPago || null),
      monto: torneo.precio_inscripcion,
      user_id: opts.userId || null,
    }, { transaction: t });
    // Registro único del jugador en el club (base del ranking por liga). Sin DNI → identificador provisional
    // único, generado acá dentro de la transacción (si la inscripción falla, se revierte con ella).
    const registros = [];
    const reservados = new Set();
    for (const j of limpios) {
      if (j.dni) { registros.push(await rk.upsertJugador(torneo.id_tenant, j, t)); continue; }
      const reg = await dniProv.registrarJugadorProvisional(torneo.id_tenant, j, t, reservados);
      j.dni = reg.dni;
      j.dni_provisional = true;
      registros.push(reg);
    }
    await TorneoJugador.bulkCreate(limpios.map(({ dni_provisional, ...j }, i) => ({ ...j, pareja_id: p.id, jugador_id: registros[i].id })), { transaction: t });
    await inscr.auditar(torneo, {
      categoria_id: catTorneo, genero: tc.genero, pareja_id: p.id, accion: 'inscripcion_creada',
      detalle: { origen: opts.porOrganizador ? 'panel' : 'publico', jugadores: limpios.map(j => ({ nombre: j.nombre, dni: j.dni, ...(j.dni_provisional ? { dni_provisional: true } : {}) })), autocompletados },
      usuario: opts.usuario || (opts.userId ? { id: opts.userId } : {}),
    }, t);
    return p;
  });

  const completa = await TorneoPareja.findByPk(pareja.id, { include: [{ model: TorneoJugador, as: 'jugadores' }] });
  completa.setDataValue('autocompletados', autocompletados);
  notifier.aPareja(torneo.id_tenant, completa, notifier.mensajes.inscripcion(torneo, completa));
  if (gratis) await emitirTickets(torneo, completa);
  return completa;
}

// ── Pagos + tickets ───────────────────────────────────────────
/** Crea (idempotente) los tickets QR de la pareja y los envía por WhatsApp. */
async function emitirTickets(torneo, pareja) {
  const QRCode = require('qrcode');
  for (const j of pareja.jugadores) {
    const [ticket, creado] = await TorneoTicket.findOrCreate({
      where: { jugador_id: j.id },
      defaults: {
        jugador_id: j.id, torneo_id: torneo.id,
        codigo_qr: crypto.randomBytes(16).toString('hex'),
        imagen_evento: torneo.imagen_evento,     // snapshot de la imagen al emitir
      },
    });
    if (!creado) continue;
    const url = frontendUrl(`/torneos/ticket/${ticket.codigo_qr}`);
    const png = await QRCode.toBuffer(url, { width: 480, margin: 1 });
    notifier.enviar(torneo.id_tenant, j.whatsapp, notifier.mensajes.pagoConfirmado(torneo, pareja, j, url), { imagen: png, torneoId: torneo.id });
  }
}

/**
 * Marca la pareja como pagada (idempotente) → tickets + aviso.
 * @param {object} extra  { metodo_pago, mp_payment_id, monto }
 */
async function confirmarPago(parejaId, extra = {}, transaction) {
  const pareja = await TorneoPareja.findByPk(parejaId, {
    include: [{ model: TorneoJugador, as: 'jugadores' }, { model: Torneo, as: 'torneo' }],
    transaction,
  });
  if (!pareja) throw httpError(404, 'Inscripción no encontrada');
  if (pareja.estado_pago !== 'pagado') {
    await pareja.update({ estado_pago: 'pagado', ...extra }, { transaction });
  }
  return pareja;
}

// ── Canchas / slots ───────────────────────────────────────────
async function slotsDisponibles(torneo) {
  const canchas = await TorneoCancha.findAll({ where: { torneo_id: torneo.id } });
  if (canchas.length === 0) throw httpError(400, 'Asigná canchas y horarios al torneo antes de armar el fixture.');
  return fx.generarSlots(canchas, torneo, await ocupacionExterna(torneo, canchas));
}

/**
 * TORNEOS INDEPENDIENTES: la programación de un torneo solo choca con SUS propios partidos (eso lo valida cada
 * programador / mover / reprogramar con la ocupación propia) y con la ocupación FÍSICA real del complejo
 * (reservas y clases). Los partidos de OTROS torneos ya no cuentan: varios torneos pueden usar las mismas
 * canchas, días y franjas. Tampoco cuentan los turnos de agenda que hayan dejado torneos anteriores a este cambio.
 *
 * Ocupación de las canchas del torneo AJENA al torneo (reservas y clases), como
 * [{ field_id, fecha, hora_inicio, hora_fin }]. La usan slotsDisponibles() y la grilla (slots bloqueados).
 */
async function ocupacionExterna(torneo, canchas) {
  const fieldIds = canchas.map(c => c.field_id);
  if (!fieldIds.length) return [];

  // Turnos ocupados de la agenda: reservas y clases de profesores. Los de partidos de torneo (de este o de
  // otro torneo) no bloquean: cada torneo tiene su propia programación.
  const turnos = await TimeSlot.findAll({
    where: {
      field_id: fieldIds,
      fecha: { [Op.between]: [torneo.fecha_inicio, torneo.fecha_fin] },
      estado: 'ocupado',
      torneo_partido_id: null,
    },
    attributes: ['field_id', 'fecha', 'hora'],
    raw: true,
  });
  // Reservas (compatibilidad con reservas sin time_slots)
  const reservas = await Booking.findAll({
    where: {
      field_id: fieldIds,
      fecha: { [Op.between]: [torneo.fecha_inicio, torneo.fecha_fin] },
      estado: { [Op.notIn]: ['cancelado', 'rechazado'] },
    },
    attributes: ['field_id', 'fecha', 'hora_inicio', 'hora_fin'],
    raw: true,
  });
  const ocupados = [
    ...reservas,
    ...turnos.map(s => ({ field_id: s.field_id, fecha: s.fecha, hora_inicio: s.hora, hora_fin: fx.toHHMM(fx.toMin(s.hora) + 60) })),
  ];
  return ocupados;
}

/**
 * Agenda general (time_slots) y torneos: los partidos de torneo YA NO ocupan la agenda de reservas
 * (torneos independientes: varios torneos pueden programar las mismas canchas y horarios, y la grilla de un
 * torneo no crea reservas globales). Esta función solo LIBERA los turnos que un partido de este torneo haya
 * dejado tomados antes de este cambio, para que no bloqueen reservas ni otros torneos. Se mantiene el nombre y
 * las llamadas existentes (generar zonas, llave, reprogramar, cancelar…).
 */
async function sincronizarAgenda(torneo, transaction) {
  const ids = (await TorneoPartido.findAll({ where: { torneo_id: torneo.id }, attributes: ['id'], transaction })).map(p => p.id);
  if (ids.length) await TimeSlot.destroy({ where: { torneo_partido_id: ids }, transaction });
}

/**
 * Borra partidos (y sus resultados / turnos de agenda) sin depender del
 * ON DELETE CASCADE: primero corta los vínculos entre partidos.
 */
async function borrarPartidos(where, transaction) {
  const ids = (await TorneoPartido.findAll({ where, attributes: ['id'], transaction })).map(p => p.id);
  if (!ids.length) return;
  await TimeSlot.destroy({ where: { torneo_partido_id: ids }, transaction });
  await TorneoResultado.destroy({ where: { partido_id: ids }, transaction });
  // Cualquier partido (de este lote o no) que apunte a los que se borran
  await TorneoPartido.update({ siguiente_partido_id: null }, { where: { siguiente_partido_id: ids }, transaction });
  await TorneoPartido.update({ perdedor_partido_id: null }, { where: { perdedor_partido_id: ids }, transaction });
  await TorneoPartido.destroy({ where: { id: ids }, transaction });
}

/**
 * Elimina un torneo y todo lo que cuelga de él.
 * Se borra en orden desde la aplicación: dejar todo al ON DELETE CASCADE de MySQL
 * supera el límite de 30 tablas por cascada (partidos se autorreferencian por
 * siguiente/perdedor y cuelgan resultados, tabla, time_slots…).
 */
async function eliminarTorneo(torneo) {
  await sequelize.transaction(async (transaction) => {
    const o = { transaction };
    const parejas = (await TorneoPareja.findAll({ where: { torneo_id: torneo.id }, attributes: ['id'], ...o })).map(p => p.id);
    await borrarPartidos({ torneo_id: torneo.id }, transaction);
    await TorneoTablaPosicion.destroy({ where: { torneo_id: torneo.id }, ...o });
    await TorneoTicket.destroy({ where: { torneo_id: torneo.id }, ...o });
    if (parejas.length) await TorneoJugador.destroy({ where: { pareja_id: parejas }, ...o });
    await TorneoPareja.destroy({ where: { torneo_id: torneo.id }, ...o });
    await TorneoZona.destroy({ where: { torneo_id: torneo.id }, ...o });
    await TorneoCancha.destroy({ where: { torneo_id: torneo.id }, ...o });
    await TorneoCategoria.destroy({ where: { torneo_id: torneo.id }, ...o });
    await Torneo.destroy({ where: { id: torneo.id }, ...o });
  });
}

/** Ejecuta fn en una transacción y traduce el choque del índice único de time_slots. */
async function conTransaccion(fn) {
  try { return await sequelize.transaction(fn); } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') throw httpError(409, 'Una cancha se reservó mientras se programaba el torneo: intentá de nuevo.');
    throw err;
  }
}

/** Agenda y slots ya usados por los partidos programados de este torneo. */
async function estadoAgenda(torneo, slots, whereExtra = {}) {
  const dias = fx.diasEntre(torneo.fecha_inicio, torneo.fecha_fin);
  const partidos = await TorneoPartido.findAll({ where: { torneo_id: torneo.id, fecha: { [Op.ne]: null }, ...whereExtra } });
  const agenda = new Map();
  const usados = new Set();
  let maxAbs = 0;
  for (const p of partidos) {
    const abs = dias.indexOf(p.fecha) * 1440 + fx.toMin(p.hora);
    usados.add(`${p.field_id}|${abs}`);
    maxAbs = Math.max(maxAbs, abs + torneo.duracion_partido);
    for (const pid of [p.pareja1_id, p.pareja2_id]) {
      if (!pid) continue;
      if (!agenda.has(pid)) agenda.set(pid, []);
      agenda.get(pid).push([abs, abs + torneo.duracion_partido]);
    }
  }
  return { agenda, usados, maxAbs, dias };
}

// ── Zonas ─────────────────────────────────────────────────────
/**
 * Arma zonas + partidos de zona y los programa.
 * Sólo entran las parejas PAGADAS (o también pendientes con incluirPendientes).
 */
/**
 * Prepara la siembra de una categoría (sin escribir nada): valida, junta las parejas con
 * sus puntos y criterios de desempate (consultas agregadas, sin N+1) y arma las zonas en
 * serpiente (fx.generateSnakeSeedingZones). La `firma` identifica el resultado: si entre
 * la vista previa y la confirmación cambian las parejas o sus puntos, cambia la firma.
 */
async function prepararSiembra(torneo, { categoria_id, incluirPendientes = false } = {}) {
  if (['finalizado', 'cancelado'].includes(torneo.estado)) throw httpError(409, `El torneo está ${torneo.estado}.`);
  const tc = await resolverCategoria(torneo, categoria_id);
  const cat = tc.categoria_id;
  if (!['pendiente', 'zonas'].includes(tc.estado)) {
    throw httpError(409, `Las zonas de ${rk.nombreCat(cat)} sólo se pueden (re)armar antes de la fase de llaves.`);
  }
  const jugados = await TorneoPartido.count({ where: { torneo_id: torneo.id, ...dv.div(tc), estado: ['jugado', 'walkover'], es_bye: false } });
  if (jugados > 0) throw httpError(409, 'Ya hay resultados cargados: no se pueden rearmar las zonas.');

  const parejas = await TorneoPareja.findAll({
    where: { torneo_id: torneo.id, ...dv.div(tc), estado_pago: incluirPendientes ? PAREJAS_ACTIVAS : 'pagado' },
    include: [{ model: TorneoJugador, as: 'jugadores' }],
    order: [['id', 'ASC']],
  });
  if (parejas.length < 2) throw httpError(409, `${dv.nombreDe(tc)}: se necesitan al menos 2 parejas ${incluirPendientes ? 'inscriptas' : 'pagadas'}.`);
  if (fmt.esZonaUnica(torneo) && parejas.length < 3) throw httpError(409, `${rk.nombreCat(cat)}: la Zona Única necesita al menos 3 parejas ${incluirPendientes ? 'inscriptas' : 'pagadas'} (los 2 primeros juegan la final).`);

  // Inscripciones inteligentes: duplicados (DNI, email, teléfono, jugador), parejas completas y datos obligatorios
  const problemas = inscr.inconsistencias(parejas);
  if (problemas.length) throw Object.assign(httpError(409, `Corregí las inscripciones antes de armar las zonas: ${problemas.slice(0, 5).join(' ')}${problemas.length > 5 ? ` (y ${problemas.length - 5} más)` : ''}`), { inconsistencias: problemas });
  // Validaciones: parejas completas y sin jugadores repetidos entre parejas
  const incompletas = parejas.filter(p => p.jugadores.length !== 2 || p.jugadores.some(j => !j.dni || !String(j.nombre || '').trim()));
  if (incompletas.length) throw httpError(409, `Hay parejas con jugadores faltantes o sin datos: ${incompletas.map(p => notifier.nombrePareja(p) || `#${p.id}`).join(', ')}.`);
  const vistos = new Map();
  for (const p of parejas) for (const j of p.jugadores) {
    if (vistos.has(j.dni) && vistos.get(j.dni) !== p.id) throw httpError(409, `El DNI ${j.dni} (${j.nombre}) está inscripto en dos parejas: corregí las inscripciones.`);
    vistos.set(j.dni, p.id);
  }

  // Puntos (ranking de la liga + categoría + año, en todos los tipos de torneo) y desempates
  const puntosPorDni = await puntosRanking(torneo, cat, tc.genero);
  const combinacion = { liga_id: torneo.liga_id, categoria_id: cat, genero: tc.genero, temporada: temporadaDe(torneo) };
  const stats = await require('./rankingAnualService').statsPorJugador(torneo.id_tenant, combinacion, parejas.flatMap(p => p.jugadores.map(j => j.jugador_id)).filter(Boolean));
  const suma = (p, f) => p.jugadores.reduce((acc, j) => acc + f(j), 0);
  const st = (j, k) => stats.get(j.jugador_id)?.[k] || 0;
  const conDatos = parejas.map(p => ({
    id: p.id,
    nombre: notifier.nombrePareja(p),
    horarios_preferidos: p.horarios_preferidos,
    puntos_totales: suma(p, j => puntosPorDni.get(j.dni) || 0),
    titulos: suma(p, j => st(j, 'titulos')),
    finales: suma(p, j => st(j, 'finales')),
    torneos_jugados: suma(p, j => st(j, 'torneos')),
    jugadores: p.jugadores.map(j => ({ nombre: j.nombre, puntos: puntosPorDni.get(j.dni) || 0 })),
    inscripcion: p.createdAt,
  }));
  // Relámpago todos contra todos: zonas de 4 (y de 5 con el sobrante); resto: parejas_por_zona del torneo
  const zonas = fx.generateSnakeSeedingZones(conDatos, { parejasPorZona: torneo.parejas_por_zona, zonas: cantidadZonasDe(torneo, conDatos.length) });
  const firma = crypto.createHash('sha1')
    .update(zonas.map(z => `${z.zona}:${z.parejas.map(p => `${p.id}/${p.puntos_totales}`).join(',')}`).join('|'))
    .digest('hex').slice(0, 16);
  return { tc, cat, parejas, zonas, firma };
}

/** Vista previa de las zonas (no guarda nada). */
/** Zonas de la modalidad "todos contra todos" (o undefined = según parejas_por_zona). */
function cantidadZonasDe(torneo, n) {
  if (fmt.esZonaUnica(torneo)) return 1;   // Zona Única: todas las parejas en una zona
  return fmt.esTodosContraTodos(torneo) ? fx.cantidadZonasTodosContraTodos(n) : undefined;
}

/**
 * Relámpago: el horario de un partido de zona respeta el orden de generación (P1 ≤ P2 ≤ P3…).
 * Se compara con el partido programado más cercano antes y después dentro de la misma zona.
 */
async function validarOrdenZona(partido, fecha, hora) {
  const hermanos = await TorneoPartido.findAll({
    where: { zona_id: partido.zona_id, id: { [Op.ne]: partido.id }, fecha: { [Op.ne]: null }, hora: { [Op.ne]: null } },
    attributes: ['orden', 'fecha', 'hora'], order: [['orden', 'ASC']],
  });
  const clave = `${fecha} ${hora}`;
  const txt = (p) => `P${p.orden} (${p.fecha} ${p.hora} hs)`;
  const anterior = hermanos.filter(p => p.orden < partido.orden).at(-1);
  const siguiente = hermanos.find(p => p.orden > partido.orden);
  if (anterior && `${anterior.fecha} ${anterior.hora}` > clave) {
    throw httpError(409, `En un torneo relámpago los partidos de la zona se juegan en orden: P${partido.orden} no puede quedar antes que ${txt(anterior)}.`);
  }
  if (siguiente && `${siguiente.fecha} ${siguiente.hora}` < clave) {
    throw httpError(409, `En un torneo relámpago los partidos de la zona se juegan en orden: P${partido.orden} no puede quedar después que ${txt(siguiente)}.`);
  }
}

async function previsualizarZonas(torneo, opts = {}) {
  const { tc, cat, zonas, firma, parejas } = await prepararSiembra(torneo, opts);
  return {
    categoria_id: cat, genero: tc.genero, division: dv.claveDe(tc), metodo: 'ranking_anual_snake', firma,
    ranking: { liga_id: torneo.liga_id, categoria_id: cat, genero: tc.genero, temporada: temporadaDe(torneo) }, cantidad_zonas: zonas.length, parejas: parejas.length,
    modalidad: fmt.nombreFormato(torneo.formato),
    // Todos contra todos: zonas de 5 llevan sorteo + partido compensatorio; zonas de 3 = caso límite (6, 7 u 11 parejas)
    ...(fmt.esTodosContraTodos(torneo) && {
      todos_contra_todos: {
        zonas_de_5: zonas.filter(z => z.parejas.length === 5).length,
        zonas_de_3: zonas.filter(z => z.parejas.length === 3).length,
        aviso: zonas.some(z => z.parejas.length === 3) ? `Con ${parejas.length} parejas no alcanza para zonas de 4 y 5: hay zonas de 3 (cada pareja juega 2 partidos en lugar de 3).` : null,
      },
    }),
    zonas: zonas.map(z => ({
      zona: z.zona,
      parejas: z.parejas.map(p => ({
        id: p.id, nombre: p.nombre, siembra: p.siembra, numero_zona: p.numero_zona, cabeza_serie: p.cabeza_serie,
        puntos_totales: p.puntos_totales, titulos: p.titulos, finales: p.finales, torneos_jugados: p.torneos_jugados, jugadores: p.jugadores,
      })),
    })),
  };
}

/**
 * Cruces de UNA zona según la modalidad (extraído de generarZonas; lo reutiliza el traslado de parejas):
 *   Zona Única → todos contra todos · Relámpago todos contra todos → fixture equilibrado (zona de 5: sorteo +
 *   compensatorio) · 4 parejas → 1v3 / 2v4 / G1vP2 / G2vP1 (APA) · resto → todos contra todos.
 * Si hay sorteo lo guarda en la zona. @param ids parejas en orden de numero_zona
 */
async function crucesDeZona(torneo, zona, ids, { usuario, transaction: t } = {}) {
  const cruces = [];
  let sorteoInfo = null;
  const key = (n) => `${zona.id}-${n}`;
  if (fmt.esZonaUnica(torneo)) {
    // Zona Única: todas contra todas, todos los partidos puntúan (sin compensatorio)
    fx.roundRobin(ids).forEach(([a, b], k) => cruces.push({ key: key(k + 1), zona_id: zona.id, orden: k + 1, pareja1_id: a, pareja2_id: b, despuesDe: [] }));
  } else if (fmt.esTodosContraTodos(torneo)) {
    // Relámpago todos contra todos: todos contra todos equilibrado; zona de 5 → sorteo + compensatorio
    const semilla = crypto.randomInt(1, 2 ** 31 - 1);
    const { cruces: fixture, sorteo } = fx.fixtureZonaEquilibrada(ids, fx.rngDesdeSemilla(semilla));
    fixture.forEach((c, k) => cruces.push({ key: key(k + 1), zona_id: zona.id, orden: k + 1, ...c, despuesDe: [] }));
    if (sorteo) {
      await zona.update({
        pareja_sorteada_id: sorteo.pareja_sorteada_id,
        sorteo: { ...sorteo, semilla, algoritmo: 'mulberry32', fecha: new Date().toISOString(), usuario: usuario?.nombre || null, usuario_id: usuario?.id || null },
      }, { transaction: t });
      sorteoInfo = { zona: zona.nombre, ...sorteo, semilla };
    }
  } else if (ids.length === 4) {
    for (const c of fx.crucesZona4(ids, torneo.zona4_segunda_ronda || 'cruzada')) {
      cruces.push({
        key: key(c.n), zona_id: zona.id, orden: c.n, pareja1_id: c.pareja1_id, pareja2_id: c.pareja2_id,
        ganador: c.ganador && { key: key(c.ganador.n), slot: c.ganador.slot },
        perdedor: c.perdedor && { key: key(c.perdedor.n), slot: c.perdedor.slot },
        despuesDe: c.despuesDe.map(key),
      });
    }
  } else {
    fx.roundRobin(ids).forEach(([a, b], k) =>
      cruces.push({ key: key(k + 1), zona_id: zona.id, orden: k + 1, pareja1_id: a, pareja2_id: b, despuesDe: [] }));
  }
  return { cruces, sorteo: sorteoInfo };
}

/**
 * Programa y crea los partidos de zona (extraído de generarZonas; lo reutiliza el traslado de parejas).
 * Relámpago (ambas modalidades): una sola pasada en el orden de generación de cada zona
 * (P1, P2, P3… intercalando zonas); cada partido recibe un horario ≥ al del anterior de su zona.
 * Resto de modalidades:
 * 1ª pasada: partidos con parejas definidas (los más restringidos primero);
 * 2ª pasada: G1vP2 / G2vP1, siempre después de sus dos partidos previos.
 * @returns cantidad de partidos que quedaron sin horario
 */
async function crearPartidosZona(torneo, div, cruces, { slots, porId, deOtras }, t) {
  const relampago = fmt.esRelampago(torneo);
  const primeros = relampago ? fx.ordenSecuencial(cruces) : cruces.filter(c => !c.despuesDe.length);
  const asignacion1 = fx.programar(primeros, slots, porId, { descanso: torneo.descanso_minimo, usados: new Set(deOtras.usados), secuencial: relampago });
  const usados = new Set([...deOtras.usados, ...[...asignacion1.values()].filter(Boolean).map(a => `${a.field_id}|${a.abs}`)]);
  const agenda = new Map();
  for (const c of primeros) {
    const a = asignacion1.get(c.key);
    if (!a) continue;
    for (const pid of [c.pareja1_id, c.pareja2_id]) {
      if (!agenda.has(pid)) agenda.set(pid, []);
      agenda.get(pid).push([a.abs, a.abs + torneo.duracion_partido]);
    }
  }
  const asignacion = relampago ? asignacion1 : fx.programar(cruces.filter(c => c.despuesDe.length), slots, porId, {
    descanso: torneo.descanso_minimo, usados, agenda, previos: asignacion1,
  });

  // Se crean de atrás hacia adelante para conocer los ids de destino (ganador/perdedor)
  const idPorKey = new Map();
  let pendientes = 0;
  for (const c of [...cruces].sort((x, y) => y.despuesDe.length - x.despuesDe.length)) {
    const a = asignacion.get(c.key);
    if (!a) pendientes++;
    const creado = await TorneoPartido.create({
      torneo_id: torneo.id, ...dv.div(div), zona_id: c.zona_id, ronda: 'zona', orden: c.orden,
      pareja1_id: c.pareja1_id, pareja2_id: c.pareja2_id,
      siguiente_partido_id: c.ganador ? idPorKey.get(c.ganador.key) : null,
      siguiente_slot: c.ganador?.slot ?? null,
      perdedor_partido_id: c.perdedor ? idPorKey.get(c.perdedor.key) : null,
      perdedor_slot: c.perdedor?.slot ?? null,
      field_id: a?.field_id ?? null, fecha: a?.fecha ?? null, hora: a?.hora ?? null,
      fuera_preferencia: a?.fuera_preferencia ?? false,
      estado: a ? 'programado' : 'pendiente',
      compensatorio: Boolean(c.compensatorio), puntua_pareja1: c.puntua_pareja1 !== false, puntua_pareja2: c.puntua_pareja2 !== false,
    }, { transaction: t });
    idPorKey.set(c.key, creado.id);
  }
  return pendientes;
}

async function generarZonas(torneo, { categoria_id, incluirPendientes = false, notificar = true, firma, usuario } = {}) {
  const { tc, cat, parejas, zonas: siembra, firma: actual } = await prepararSiembra(torneo, { categoria_id, incluirPendientes });
  if (firma && firma !== actual) {
    throw httpError(409, 'Cambiaron las inscripciones o los puntos desde la vista previa: revisá la nueva distribución antes de confirmar.');
  }
  const grupos = siembra.map(z => z.parejas);
  const slots = await slotsDisponibles(torneo);
  const porId = new Map(parejas.map(p => [p.id, p]));
  // Horarios ya tomados por las OTRAS categorías del torneo (canchas compartidas)
  const deOtras = await estadoAgenda(torneo, slots, { [Op.not]: dv.div(tc) });   // otras divisiones

  const sinProgramar = await conTransaccion(async (t) => {
    const zonasViejas = (await TorneoZona.findAll({ where: { torneo_id: torneo.id, ...dv.div(tc) }, attributes: ['id'], transaction: t })).map(z => z.id);
    await borrarPartidos({ torneo_id: torneo.id, ...dv.div(tc) }, t);
    if (zonasViejas.length) await TorneoTablaPosicion.destroy({ where: { zona_id: zonasViejas }, transaction: t });
    await TorneoPareja.update({ zona_id: null, numero_zona: null }, { where: { torneo_id: torneo.id, ...dv.div(tc) }, transaction: t });
    await TorneoZona.destroy({ where: { torneo_id: torneo.id, ...dv.div(tc) }, transaction: t });

    // Cruces por zona: 4 parejas → formato 1v3 / 2v4 / G1vP2 / G2vP1 (APA); resto → todos contra todos.
    // Relámpago todos contra todos: siempre todos contra todos (zonas de 5 equilibradas).
    const sorteos = [];
    const cruces = [];
    for (const [i, grupo] of grupos.entries()) {
      const zona = await TorneoZona.create({ torneo_id: torneo.id, ...dv.div(tc), nombre: fx.nombreZona(i) }, { transaction: t });
      for (const p of grupo) {
        await TorneoPareja.update({ zona_id: zona.id, numero_zona: p.numero_zona, puntos_totales: p.puntos_totales, siembra: p.siembra },
          { where: { id: p.id }, transaction: t });
      }
      const ids = grupo.map(p => p.id);   // ya vienen en orden de numero_zona
      const r = await crucesDeZona(torneo, zona, ids, { usuario, transaction: t });
      cruces.push(...r.cruces);
      if (r.sorteo) sorteos.push(r.sorteo);
    }

    const pendientes = await crearPartidosZona(torneo, tc, cruces, { slots, porId, deOtras }, t);

    await tc.update({ estado: 'zonas' }, { transaction: t });
    await sincronizarEstado(torneo, t);
    // Auditoría + bloqueo automático de inscripciones de la categoría
    await inscr.auditar(torneo, { ...dv.div(tc), accion: 'zonas_generadas', detalle: { zonas: siembra.length, parejas: parejas.length, modalidad: torneo.formato, ...(sorteos.length && { sorteos }) }, usuario }, t);
    await inscr.cerrar(torneo, tc, usuario, t);
    const zonas = await TorneoZona.findAll({ where: { torneo_id: torneo.id, ...dv.div(tc) }, transaction: t });
    for (const z of zonas) await recalcularTablaZona(z.id, t);
    // Auditoría del armado (en la misma transacción)
    await TorneoZonaHistorial.create({
      torneo_id: torneo.id, categoria_id: cat, metodo: 'ranking_anual_snake', zonas: siembra.length, parejas: parejas.length,
      // Ranking usado y puntos de cada pareja (y de sus jugadores) al momento del armado
      reparto: {
        ranking: { liga_id: torneo.liga_id, categoria_id: cat, genero: tc.genero, temporada: temporadaDe(torneo) },
        zonas: siembra.map(z => ({ zona: z.zona, parejas: z.parejas.map(p => ({ id: p.id, nombre: p.nombre, siembra: p.siembra, puntos: p.puntos_totales, jugadores: p.jugadores })) })),
      },
      usuario_id: usuario?.id || null, usuario: usuario?.nombre || null,
    }, { transaction: t });
    await sincronizarAgenda(torneo, t);
    return pendientes;
  });

  if (notificar) await notificarProximos(torneo, { parejaIds: parejas.map(p => p.id) });
  return {
    categoria_id: cat, genero: tc.genero, division: dv.claveDe(tc),
    tipo: torneo.tipo,
    zonas: grupos.length,
    parejas: parejas.length,
    sin_programar: sinProgramar,
    // Reparto final (para mostrar el sorteo / los cabezas de serie)
    metodo: 'ranking_anual_snake',
    reparto: siembra.map(z => ({ zona: z.zona, parejas: z.parejas.map(p => ({ id: p.id, nombre: p.nombre, numero: p.numero_zona, siembra: p.siembra, cabeza_serie: p.cabeza_serie, puntos: p.puntos_totales })) })),
  };
}

// ── Ranking anual ─────────────────────────────────────────────
const temporadaDe = (torneo) => Number(String(torneo.fecha_inicio).slice(0, 4));

/** Puntos de ranking por DNI para la liga + categoría + género + temporada del torneo. */
function puntosRanking(torneo, categoriaId = torneo.categoria, genero = torneo.genero) {
  return rk.puntosPorDni(torneo.id_tenant, { liga_id: torneo.liga_id, categoria_id: Number(categoriaId), genero: genero || torneo.genero, temporada: temporadaDe(torneo) });
}

/**
 * Puntos que suma cada jugador según la instancia a la que llegó su pareja.
 * Se aplican una sola vez, al finalizar un torneo 'anual'.
 */
/**
 * Al finalizar una categoría de un torneo 'anual' se aplican sus puntos al ranking anual con la
 * configuración vigente de la temporada + categoría (rankingAnualService.applyTournamentPoints).
 * Idempotente: ranking_resultados es único por torneo + categoría + jugador.
 */
async function asignarPuntosAnuales(torneo, tc, transaction) {
  if (torneo.tipo !== 'anual' || tc.puntos_asignados) return;
  const r = await require('./rankingAnualService').applyTournamentPoints(torneo, tc, transaction);
  await tc.update({ puntos_asignados: true }, { transaction });
  const pendientes = await TorneoCategoria.count({ where: { torneo_id: torneo.id, puntos_asignados: false }, transaction });
  if (!pendientes) await torneo.update({ puntos_asignados: true }, { transaction });
  console.log(`[torneos] puntos anuales asignados · torneo ${torneo.id} · ${dv.nombreDe(tc)} · liga ${torneo.liga_id} · ${r.aplicados} jugador(es)${r.ya_procesado ? ' (ya procesado: sin cambios)' : ''}`);
}

// ── Tablas ────────────────────────────────────────────────────
/**
 * Recalcula y PERSISTE la tabla de posiciones de una zona (torneo_tabla_posiciones).
 * Se llama al armar zonas y cada vez que se carga, corrige o borra un resultado.
 */
async function recalcularTablaZona(zonaId, transaction) {
  const zona = await TorneoZona.findByPk(zonaId, {
    include: [
      { model: TorneoPareja, as: 'parejas', attributes: ['id'] },
      { model: TorneoPartido, as: 'partidos', include: [{ model: TorneoResultado, as: 'resultado' }] },
    ],
    transaction,
  });
  if (!zona) return;
  // Relámpago con zonas a 2 sets + súper TB: el súper TB cuenta como set pero sus puntos no son games
  const torneo = await Torneo.findByPk(zona.torneo_id, { attributes: ['formato', 'formato_partidos', 'tercer_set'], transaction });
  const regla = fmt.esRelampago(torneo) ? fmt.reglaPartido(torneo, 'zona') : null;
  // Zona Única: 1 punto por set, desempates puntos → dif. sets → sets ganados → entre sí → sorteo manual
  const filas = fx.tablaZona(zona.parejas, zona.partidos, { superTb: regla ? fmt.indiceSuperTb(regla) : -1, ...fmt.opcionesTabla(torneo), desempate: zona.desempate || null });
  await TorneoTablaPosicion.destroy({ where: { zona_id: zonaId }, transaction });
  await TorneoTablaPosicion.bulkCreate(filas.map(r => ({
    torneo_id: zona.torneo_id, zona_id: zonaId, pareja_id: r.pareja_id, posicion: r.posicion,
    pj: r.pj, pg: r.pg, pp: r.pp, puntos: r.puntos,
    sets_favor: r.sf, sets_contra: r.sc, games_favor: r.gf, games_contra: r.gc,
    diferencia_sets: r.dif_sets, diferencia_games: r.dif_games, empate_grupo: r.empate_grupo ?? null,
  })), { transaction });
}

/** Tablas de todas las zonas (leídas de la tabla persistida). */
/** @param {{categoria_id, genero}|null} d  división (null = todas) */
async function tablasDeZonas(torneo, publico = false, d = null) {
  const zonas = await TorneoZona.findAll({
    where: { torneo_id: torneo.id, ...(d && dv.div(d)) },
    include: [
      incluirPareja('parejas', publico),
      { model: TorneoPartido, as: 'partidos', attributes: ['id', 'estado', 'compensatorio'] },
      { model: TorneoTablaPosicion, as: 'tabla' },
    ],
    order: [['nombre', 'ASC'], [{ model: TorneoTablaPosicion, as: 'tabla' }, 'posicion', 'ASC']],
  });
  return zonas.map(z => {
    const parejaDe = (id) => z.parejas.find(p => p.id === id);
    const tabla = z.tabla.map(r => ({
      pareja_id: r.pareja_id, posicion: r.posicion, pj: r.pj, pg: r.pg, pp: r.pp, puntos: r.puntos,
      sf: r.sets_favor, sc: r.sets_contra, gf: r.games_favor, gc: r.games_contra,
      dif_sets: r.diferencia_sets, dif_games: r.diferencia_games,
      pareja: notifier.nombrePareja(parejaDe(r.pareja_id)),
      numero_zona: parejaDe(r.pareja_id)?.numero_zona ?? null,
      siembra: parejaDe(r.pareja_id)?.siembra ?? null,
      puntos_ranking: parejaDe(r.pareja_id)?.puntos_totales ?? 0,
      pareja_sorteada: z.pareja_sorteada_id === r.pareja_id,
      empate_grupo: r.empate_grupo ?? null,
      pe: Math.max(0, r.pj - r.pg - r.pp),   // empates (Zona Única: 2 sets 1-1)
    }));
    return {
      zona_id: z.id, categoria_id: z.categoria_id, genero: z.genero, nombre: z.nombre, tabla,
      pareja_sorteada_id: z.pareja_sorteada_id || null,
      ...(!publico && { enfrentamientos: z.enfrentamientos || null }),
      // Zona Única: tabla por sets (1 punto por set), clasifican 1° y 2° a la final, sorteo manual
      ...(fmt.esZonaUnica(torneo) && { tabla_sets: true, clasifican: 2, desempate: z.desempate || null }),
      ...(z.sorteo && !publico && { sorteo: z.sorteo }),
      ...(z.sorteo && publico && { sorteo: { fecha: z.sorteo.fecha, semilla: z.sorteo.semilla, rival_id: z.sorteo.rival_id } }),
      completa: z.partidos.every(p => ['jugado', 'walkover'].includes(p.estado)) };
  });
}

/** Posiciones por jugador (cada jugador hereda los números de su pareja). */
/**
 * Posiciones por jugador. Parte de TODOS los inscriptos activos (pendientes y pagados),
 * tengan o no zona/partidos: el que no jugó aparece con 0 en todo (equivalente a un
 * LEFT JOIN con COALESCE(…, 0)). Si un administrador fijó un puntaje manual
 * (torneo_jugadores.puntos_manual) se usa ese; los PJ/PG/PP y diferencias son los reales.
 * Tres consultas en total (inscriptos, tablas de zona, partidos de llave): sin N+1.
 */
async function rankingJugadores(torneo, categoriaId = null) {
  const d = categoriaId ? await resolverCategoria(torneo, categoriaId) : null;
  const [zonas, parejas, llave] = await Promise.all([
    tablasDeZonas(torneo, true, d),
    TorneoPareja.findAll({
      where: { torneo_id: torneo.id, estado_pago: PAREJAS_ACTIVAS, ...(d && dv.div(d)) },
      include: [{ model: TorneoJugador, as: 'jugadores', attributes: JUGADORES_PUBLICOS }, { model: TorneoZona, as: 'zona', attributes: ['nombre'] }],
      order: [['id', 'ASC']],
    }),
    // Partidos de llave jugados suman al ranking general
    TorneoPartido.findAll({
      where: { torneo_id: torneo.id, ronda: { [Op.ne]: 'zona' }, es_bye: false, estado: ['jugado', 'walkover'], ...(d && dv.div(d)) },
      include: [{ model: TorneoResultado, as: 'resultado' }],
    }),
  ]);
  const tablaDe = new Map(zonas.flatMap(z => z.tabla.map(r => [r.pareja_id, r])));
  const n = (v) => Number(v) || 0;   // COALESCE(v, 0)
  const filas = [];
  for (const p of parejas) {
    const r = tablaDe.get(p.id) || {};
    const extra = llave.filter(m => [m.pareja1_id, m.pareja2_id].includes(p.id));
    const pgLlave = extra.filter(m => m.resultado?.ganador_id === p.id).length;
    const calculados = n(r.puntos) + pgLlave * fx.PUNTOS_VICTORIA + (extra.length - pgLlave) * fx.PUNTOS_DERROTA;
    for (const j of p.jugadores) {
      const manual = j.puntos_manual !== null && j.puntos_manual !== undefined;
      filas.push({
        jugador_id: j.id, jugador: j.nombre, categoria: j.categoria, pareja: notifier.nombrePareja(p),
        zona: p.zona?.nombre || null, categoria_id: p.categoria_id, genero: p.genero,
        pj: n(r.pj) + extra.length, pg: n(r.pg) + pgLlave, pp: n(r.pp) + (extra.length - pgLlave),
        dif_sets: n(r.dif_sets), dif_games: n(r.dif_games),
        puntos_calculados: calculados, puntos: manual ? j.puntos_manual : calculados, manual,
      });
    }
  }
  filas.sort((a, b) => (b.puntos - a.puntos) || (b.dif_sets - a.dif_sets) || (b.dif_games - a.dif_games) || a.jugador.localeCompare(b.jugador, 'es'));
  // Empates de puntos y diferencias comparten posición (1, 2, 2, 4)
  filas.forEach((f, i) => {
    const prev = filas[i - 1];
    f.posicion = prev && prev.puntos === f.puntos && prev.dif_sets === f.dif_sets && prev.dif_games === f.dif_games ? prev.posicion : i + 1;
  });
  return filas;
}

/**
 * Modifica a mano el puntaje de un jugador en las posiciones del torneo (con auditoría).
 * puntaje: entero ≥ 0, o null para volver al cálculo automático por partidos.
 * @returns {{ jugador: object, ranking: object[] }} fila actualizada (con su posición) + ranking de su categoría
 */
async function modificarPuntaje(torneo, jugadorId, { puntaje, motivo } = {}, usuario = {}) {
  const automatico = puntaje === null;
  const valor = automatico ? null : Number(puntaje);
  if (!automatico && (puntaje === undefined || puntaje === '' || !Number.isInteger(valor))) throw httpError(400, 'El puntaje debe ser un número entero.');
  if (!automatico && valor < 0) throw httpError(400, 'El puntaje no puede ser negativo.');
  if (!automatico && valor > 100000) throw httpError(400, 'Puntaje fuera de rango.');
  const mot = motivo ? String(motivo).trim().slice(0, 255) : null;
  if (torneo.estado === 'cancelado') throw httpError(409, 'El torneo está cancelado.');

  const jugador = await TorneoJugador.findOne({
    where: { id: Number(jugadorId) },
    include: [{ model: TorneoPareja, as: 'pareja', attributes: ['id', 'torneo_id', 'categoria_id', 'genero', 'estado_pago'], where: { torneo_id: torneo.id } }],
  });
  if (!jugador) throw httpError(404, 'El jugador no está inscripto en este torneo.');
  if (!['pendiente', 'pagado'].includes(jugador.pareja.estado_pago)) throw httpError(409, 'La inscripción del jugador está cancelada.');

  const cat = jugador.pareja.categoria_id ? { categoria_id: jugador.pareja.categoria_id, genero: jugador.pareja.genero || torneo.genero } : null;
  const antes = (await rankingJugadores(torneo, cat)).find(f => f.jugador_id === jugador.id);
  const anterior = antes?.puntos ?? 0;
  await sequelize.transaction(async (t) => {
    await jugador.update({ puntos_manual: valor }, { transaction: t });
    await TorneoPuntajeHistorial.create({
      torneo_id: torneo.id, jugador_id: jugador.id, puntaje_anterior: anterior,
      puntaje_nuevo: automatico ? (antes?.puntos_calculados ?? 0) : valor, automatico,
      motivo: mot, usuario_id: usuario.id || null, usuario: usuario.nombre || null,
    }, { transaction: t });
  });
  const ranking = await rankingJugadores(torneo, cat);
  const fila = ranking.find(f => f.jugador_id === jugador.id);
  console.log(`[torneos] puntaje manual · torneo ${torneo.id} · jugador ${jugador.id} (${jugador.nombre}): ${anterior} → ${fila.puntos}${automatico ? ' (automático)' : ''} · ${usuario.nombre || '?'}${mot ? ` · "${mot}"` : ''}`);
  return { jugador: fila, ranking };
}

/** Historial de modificaciones manuales de puntaje del torneo. */
function historialPuntajes(torneo, { jugadorId } = {}) {
  return TorneoPuntajeHistorial.findAll({
    where: { torneo_id: torneo.id, ...(jugadorId && { jugador_id: Number(jugadorId) }) },
    include: [{ model: TorneoJugador, as: 'jugador', attributes: ['id', 'nombre'] }],
    order: [['id', 'DESC']], limit: 300,
  });
}

// ── Llave ─────────────────────────────────────────────────────
/**
 * Borra la llave (fase final) de una categoría: elimina sus partidos y resultados de llave y la
 * categoría vuelve a "zonas" (las zonas, posiciones y resultados de zona NO se tocan).
 * Solo el Administrador General (lo controla la ruta). Si la categoría ya asignó puntos al
 * ranking anual se bloquea: borrar la llave dejaría el ranking inconsistente.
 */
/**
 * Zona Única · sorteo manual del administrador para un empate que ningún criterio resolvió.
 * @param {number[]} orden  ids de pareja de la zona, en el orden decidido (las empatadas, o todas)
 * Recalcula la tabla y, si la zona está completa, arma la final.
 */
async function definirDesempate(torneo, zonaId, orden, { usuario = {} } = {}) {
  if (!fmt.esZonaUnica(torneo)) throw httpError(400, 'El sorteo manual es de la modalidad Zona Única.');
  const zona = await TorneoZona.findOne({ where: { id: Number(zonaId), torneo_id: torneo.id }, include: [{ model: TorneoPareja, as: 'parejas', attributes: ['id'] }] });
  if (!zona) throw httpError(404, 'Zona no encontrada.');
  const tc = await TorneoCategoria.findOne({ where: { torneo_id: torneo.id, categoria_id: zona.categoria_id, genero: zona.genero || torneo.genero } });
  if (tc && tc.estado !== 'zonas') throw httpError(409, 'La final ya está armada: borrá la llave para cambiar el sorteo.');
  const ids = new Set(zona.parejas.map(p => p.id));
  const lista = Array.isArray(orden) ? orden.map(Number) : [];
  if (lista.length < 2 || new Set(lista).size !== lista.length || lista.some(id => !ids.has(id))) throw httpError(400, 'Indicá el orden de las parejas empatadas (al menos 2, de esta zona, sin repetir).');
  const desempate = { ...(zona.desempate || {}) };
  lista.forEach((id, i) => { desempate[id] = i + 1; });
  await sequelize.transaction(async (t) => {
    await zona.update({ desempate }, { transaction: t });
    await recalcularTablaZona(zona.id, t);
  });
  console.log(`[torneos] torneo ${torneo.id} · zona ${zona.id}: sorteo manual ${lista.join(' > ')} · ${usuario?.nombre || '?'}`);
  let llave = null;
  const pendientes = await TorneoPartido.count({ where: { zona_id: zona.id, estado: { [Op.notIn]: ['jugado', 'walkover'] } } });
  if (!pendientes && tc?.estado === 'zonas') llave = await generarLlave(await Torneo.findByPk(torneo.id), { categoria_id: dv.claveDe(tc) }).catch(err => ({ error: err.message }));
  return { ok: true, llave, tabla: (await tablasDeZonas(torneo, false, tc)).find(z => z.zona_id === zona.id)?.tabla || [] };
}

async function borrarLlave(torneo, categoriaId, { usuario = {} } = {}) {
  const tc = await resolverCategoria(torneo, categoriaId);
  const cat = tc.categoria_id;
  if (!['llaves', 'finalizado'].includes(tc.estado)) throw httpError(409, `${rk.nombreCat(cat)} no tiene llave generada.`);
  if (tc.puntos_asignados) throw httpError(409, `${rk.nombreCat(cat)} ya asignó puntos al ranking anual: no se puede borrar la llave sin alterar el ranking.`);
  const where = { torneo_id: torneo.id, ...dv.div(tc), ronda: { [Op.ne]: 'zona' } };
  const partidos = await TorneoPartido.count({ where });
  const jugados = await TorneoPartido.count({ where: { ...where, es_bye: false, estado: JUGADO } });
  await conTransaccion(async (t) => {
    await borrarPartidos(where, t);
    await tc.update({ estado: 'zonas' }, { transaction: t });
    await sincronizarEstado(torneo, t);
    await sincronizarAgenda(torneo, t);
  });
  console.log(`[torneos] llave borrada · torneo ${torneo.id} · ${rk.nombreCat(cat)} · ${partidos} partido(s), ${jugados} con resultado · por ${usuario.nombre || usuario.id || '—'}`);
  return { categoria_id: cat, genero: tc.genero, partidos_borrados: partidos, resultados_borrados: jugados };
}

/**
 * Terceros que clasifican según torneos.clasificacion (null si la config no suma adicionales).
 * Empate absoluto en el corte: se resuelve con `ordenTerceros` (desempate manual autorizado, queda registrado
 * en torneos.clasificacion.desempates) o se corta con 409 EMPATE_TERCEROS.
 */
async function seleccionTerceros(torneo, tc, zonas, { ordenTerceros = null, usuario = {} } = {}) {
  const K = Number(torneo.clasifican_por_zona);
  const clave = dv.claveDe(tc);
  if (!clasif.normalizar(torneo.clasificacion)) return null;
  let sel = clasif.seleccionar(zonas, K, torneo.clasificacion, clave);
  if (sel.empate && Array.isArray(ordenTerceros) && ordenTerceros.length) {
    const ids = new Set(sel.empate.map(r => r.pareja_id));
    const orden = ordenTerceros.map(Number).filter(id => ids.has(id));
    if (orden.length !== ids.size) throw httpError(400, 'El desempate tiene que ordenar a todas las parejas empatadas.');
    const cfg = clasif.conDesempate(torneo.clasificacion, clave, orden, { id: usuario.id ?? null, nombre: usuario.nombre ?? null });
    await Torneo.update({ clasificacion: cfg }, { where: { id: torneo.id } });
    torneo.clasificacion = cfg;
    console.log(`[torneos] desempate de terceros · torneo ${torneo.id} · ${dv.nombreDe(tc)} · orden ${orden.join(' > ')} · por ${usuario.nombre || usuario.id || '?'}`);
    sel = clasif.seleccionar(zonas, K, cfg, clave);
  }
  if (sel.empate) {
    throw Object.assign(httpError(409, `Empate absoluto entre terceros (${sel.empate.map(r => `${r.pareja} · ${r.zona}`).join(', ')}): definí el desempate para armar la llave.`),
      { codigo: 'EMPATE_TERCEROS', empatados: sel.empate.map(r => ({ pareja_id: r.pareja_id, pareja: r.pareja, zona: r.zona })) });
  }
  return sel;
}

/** Cuadro con terceros adicionales: siembra genérica (1°s, 2°s…, terceros) evitando cruces de la misma zona. */
function cuadroConAdicionales(torneo, tamanios, asignar, terceros) {
  const K = Number(torneo.clasifican_por_zona);
  const p = clasif.plan(K, tamanios, torneo.clasificacion);
  const plazas = clasif.plazasConAdicionales(tamanios, K, p, terceros, fx.nombreZona);
  const lista = plazas.map(pl => ({ pareja_id: asignar ? asignar(pl) : pl.key, zona_id: pl.zona_idx ?? `x${pl.key}`, plaza: pl }));
  return { ...fx.armarLlave(lista), plazas, clasificacion: p };
}

async function generarLlave(torneo, { categoria_id, forzar = false, notificar = true, ordenTerceros = null, usuario = {} } = {}) {
  const tc = await resolverCategoria(torneo, categoria_id);
  const cat = tc.categoria_id;
  if (tc.estado !== 'zonas') throw httpError(409, `La llave de ${dv.nombreDe(tc)} se genera al terminar su fase de zonas.`);
  const zonas = await tablasDeZonas(torneo, false, tc);
  if (zonas.length === 0) throw httpError(409, 'Primero armá las zonas.');
  if (!forzar && zonas.some(z => !z.completa)) throw httpError(409, 'Faltan resultados de zona.');

  // Llave FIJA por zona y posición (la misma que se muestra como referencia antes de jugar)
  const asignar = (pl) => zonas[pl.zona_idx]?.tabla.find(r => r.posicion === pl.posicion)?.pareja_id ?? null;
  // Clasificación configurada (torneos.clasificacion): terceros de zonas de 4 / mejores terceros / personalizada.
  // Sin adicionales → exactamente el armado de siempre.
  const sel = fmt.esZonaUnica(torneo) ? null : await seleccionTerceros(torneo, tc, zonas, { ordenTerceros, usuario });
  const cuadro = sel?.plan.adicionales
    ? cuadroConAdicionales(torneo, zonas.map(z => z.tabla.length), asignar, sel.elegidos)
    : fx.armarLlavePorZonas(zonas.length, torneo.clasifican_por_zona, asignar,
      { clubId: torneo.id_tenant, parejas: zonas.reduce((a, z) => a + z.tabla.length, 0) });
  const clasificados = cuadro.plazas.map(pl => zonas[pl.zona_idx]?.tabla.find(r => r.posicion === pl.posicion)?.pareja_id).filter(Boolean).map(id => ({ pareja_id: id }));
  // Validación antes de guardar: sin faltantes, sin duplicados, sin cruces de la misma zona en 1ª ronda
  const zonaDe = (id) => zonas.findIndex(z => z.tabla.some(r => r.pareja_id === id));
  // (el armado genérico puede no evitarlo, ej. 1 sola zona: se valida estricto solo con regla oficial)
  // Zona Única: si el 2° y el 3° quedaron empatados en todo, decide el sorteo del administrador
  if (fmt.esZonaUnica(torneo)) {
    const [, seg, ter] = zonas[0]?.tabla || [];
    if (seg?.empate_grupo && seg.empate_grupo === ter?.empate_grupo) {
      throw Object.assign(httpError(409, `Empate en el 2° puesto entre ${seg.pareja} y ${ter.pareja}: definí el sorteo para armar la final.`), { codigo: 'EMPATE_SORTEO' });
    }
  }
  const errores = validarLlave(cuadro, cuadro.regla ? { zonaDe, esperados: clasificados.length } : cuadro.clasificacion ? { esperados: clasificados.length } : {});
  if (cuadro.clasificacion && clasificados.length !== cuadro.clasificacion.total) errores.push(`clasificados ${clasificados.length} de ${cuadro.clasificacion.total}`);
  if (errores.length) throw httpError(409, `No se pudo armar la llave: ${errores.join('; ')}.`);
  const slots = await slotsDisponibles(torneo);
  // Ocupación: todo el torneo menos la llave vieja de esta categoría (se reescribe);
  // la llave arranca después de la fase de zonas DE ESTA categoría y no antes del inicio configurado.
  const { agenda, usados } = await estadoAgenda(torneo, slots, { [Op.or]: [{ [Op.not]: dv.div(tc) }, { ronda: 'zona' }] });
  const { maxAbs, dias } = await estadoAgenda(torneo, slots, { ...dv.div(tc), ronda: 'zona' });
  const inicioAbs = tc.llave_inicio_fecha && tc.llave_inicio_hora && dias.includes(tc.llave_inicio_fecha)
    ? dias.indexOf(tc.llave_inicio_fecha) * 1440 + fx.toMin(tc.llave_inicio_hora) : 0;
  const parejas = new Map((await TorneoPareja.findAll({ where: { torneo_id: torneo.id, ...dv.div(tc) } })).map(p => [p.id, p]));

  // Programación ronda por ronda, siempre después de la fase de zonas
  const todos = cuadro.rondas.flatMap(r => r.partidos.map(p => ({ ...p, ronda: r.ronda })));
  const aProgramar = todos.filter(p => !p.es_bye);
  // Horarios fijados a mano en la llave de referencia: se respetan (y los de otras categorías se reservan)
  const fijados = await fijadosLlave(torneo);
  reservarFijados(fijados, dias, usados, dv.claveDe(tc));
  const { previos, resto } = aplicarFijados(aProgramar, fijados.get(dv.claveDe(tc)), dias, usados, agenda, Number(torneo.duracion_partido) || 90);
  const asignacion = fx.programar(resto, slots, parejas, {
    descanso: torneo.descanso_minimo, agenda, usados, previos, minAbs: Math.max(maxAbs + torneo.descanso_minimo, inicioAbs),
    minDe: minimosPorRonda(tc, dias),
  });

  await conTransaccion(async (t) => {
    await borrarPartidos({ torneo_id: torneo.id, ...dv.div(tc), ronda: { [Op.ne]: 'zona' } }, t);
    const idPorKey = new Map();
    // De la final hacia atrás, para conocer el id del partido siguiente
    for (const p of [...todos].reverse()) {
      const a = asignacion.get(p.key);
      const creado = await TorneoPartido.create({
        torneo_id: torneo.id, ...dv.div(tc), ronda: p.ronda, orden: p.orden,
        pareja1_id: p.pareja1_id, pareja2_id: p.pareja2_id, es_bye: p.es_bye,
        siguiente_partido_id: p.siguiente_key ? idPorKey.get(p.siguiente_key) : null,
        siguiente_slot: p.siguiente_slot ?? null,
        field_id: a?.field_id ?? null, fecha: a?.fecha ?? null, hora: a?.hora ?? null,
        fuera_preferencia: a?.fuera_preferencia ?? false,
        estado: p.es_bye ? 'walkover' : (a ? 'programado' : 'pendiente'),
      }, { transaction: t });
      idPorKey.set(p.key, creado.id);
    }
    await tc.update({ estado: 'llaves' }, { transaction: t });
    await TorneoLlaveProgramacion.destroy({ where: { torneo_id: torneo.id, ...dv.div(tc) }, transaction: t });
    await sincronizarEstado(torneo, t);
    await sincronizarAgenda(torneo, t);
  });

  if (notificar) {
    // Agradecimiento a los que quedaron afuera en zonas
    const clasif = new Set(clasificados.map(c => c.pareja_id));
    const afuera = await TorneoPareja.findAll({
      where: { torneo_id: torneo.id, ...dv.div(tc), zona_id: { [Op.ne]: null }, id: { [Op.notIn]: [...clasif] } },
      include: [{ model: TorneoJugador, as: 'jugadores' }],
    });
    for (const p of afuera) notifier.aPareja(torneo.id_tenant, p, notifier.mensajes.eliminados(torneo, p));
    await notificarProximos(torneo, { parejaIds: [...parejas.keys()] });
  }
  return { categoria_id: cat, genero: tc.genero, tam: cuadro.tam, clasificados: clasificados.length, byes: Math.max(0, cuadro.tam - clasificados.length) };
}

/**
 * Inicio de la llave de una categoría (día y hora). null = después de la fase de zonas.
 * Solo se puede cambiar antes de generar la llave (después, reprogramar partido a partido).
 */
async function configurarInicioLlave(torneo, categoriaId, body = {}) {
  const tc = await resolverCategoria(torneo, categoriaId);
  if (['llaves', 'finalizado'].includes(tc.estado)) throw httpError(409, 'La llave ya está armada: reprogramá sus partidos desde "Partidos".');
  // Cada par (día, hora) es opcional; vacío = por defecto (inicio: al terminar las zonas; semis y final: último día)
  const par = (fecha, hora, etiqueta) => {
    if (!fecha && !hora) return [null, null];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ''))) throw httpError(400, `Día de ${etiqueta} inválido.`);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(hora || ''))) throw httpError(400, `Hora de ${etiqueta} inválida (HH:MM).`);
    if (fecha < torneo.fecha_inicio || fecha > torneo.fecha_fin) throw httpError(400, `${etiqueta[0].toUpperCase()}${etiqueta.slice(1)}: el día debe estar entre el ${torneo.fecha_inicio} y el ${torneo.fecha_fin}.`);
    return [fecha, hora];
  };
  const patchTc = {};
  if ('fecha' in body || 'hora' in body) [patchTc.llave_inicio_fecha, patchTc.llave_inicio_hora] = par(body.fecha, body.hora, 'inicio de la llave');
  if ('semis_fecha' in body || 'semis_hora' in body) [patchTc.semis_fecha, patchTc.semis_hora] = par(body.semis_fecha, body.semis_hora, 'semifinales');
  if ('final_fecha' in body || 'final_hora' in body) [patchTc.final_fecha, patchTc.final_hora] = par(body.final_fecha, body.final_hora, 'la final');
  const v = { ...tc.toJSON(), ...patchTc };
  const cuando = (f, h) => (f && h ? `${f} ${h}` : null);
  if (cuando(v.semis_fecha, v.semis_hora) && cuando(v.final_fecha, v.final_hora) && cuando(v.final_fecha, v.final_hora) <= cuando(v.semis_fecha, v.semis_hora)) throw httpError(400, 'La final tiene que ser después de las semifinales.');
  if (cuando(v.llave_inicio_fecha, v.llave_inicio_hora) && cuando(v.semis_fecha, v.semis_hora) && cuando(v.semis_fecha, v.semis_hora) < cuando(v.llave_inicio_fecha, v.llave_inicio_hora)) throw httpError(400, 'Las semifinales no pueden ser antes del inicio de la llave.');
  await tc.update(patchTc);
  const r = tc.toJSON();
  return { categoria_id: r.categoria_id, genero: r.genero, llave_inicio_fecha: r.llave_inicio_fecha, llave_inicio_hora: r.llave_inicio_hora, semis_fecha: r.semis_fecha, semis_hora: r.semis_hora, final_fecha: r.final_fecha, final_hora: r.final_hora };
}

/**
 * Mínimo de horario por ronda: semifinal y final, por defecto el ÚLTIMO día del torneo
 * (desde el primer horario libre); si se configuró día y hora, desde ese momento.
 */
function minimosPorRonda(tc, dias) {
  const abs = (f, h) => dias.indexOf(f) * 1440 + fx.toMin(h);
  const ultimo = Math.max(0, dias.length - 1) * 1440;
  const semis = tc.semis_fecha && tc.semis_hora && dias.includes(tc.semis_fecha) ? abs(tc.semis_fecha, tc.semis_hora) : ultimo;
  const final = tc.final_fecha && tc.final_hora && dias.includes(tc.final_fecha) ? abs(tc.final_fecha, tc.final_hora) : ultimo;
  return (p) => (p.ronda === 'semifinal' ? semis : p.ronda === 'final' ? final : 0);
}

/** Cuadro de referencia de una división (zonas reales o estimadas con las inscriptas). @param {{categoria_id, genero}} d */
async function cuadroReferencia(torneo, d, zonas) {
  let numZonas = zonas.length;
  let n = zonas.reduce((a, z) => a + z.tabla.length, 0);
  if (!numZonas) {
    n = await TorneoPareja.count({ where: { torneo_id: torneo.id, ...dv.div(d), estado_pago: PAREJAS_ACTIVAS } });
    if (n < 2) return null;
    numZonas = cantidadZonasDe(torneo, n) ?? fx.cantidadZonas(n, torneo.parejas_por_zona);
  }
  const K = Math.min(torneo.clasifican_por_zona, torneo.parejas_por_zona);
  if (numZonas * K < 2) return null;
  const opts = { clubId: torneo.id_tenant, parejas: n };
  // Terceros adicionales (torneos.clasificacion): con zonas reales se usan sus tamaños; si no, los estimados
  if (!fmt.esZonaUnica(torneo) && clasif.normalizar(torneo.clasificacion)) {
    const tamanios = zonas.length ? zonas.map(z => z.tabla.length) : fx.tamaniosZonas(n, numZonas);
    const p = clasif.plan(Number(torneo.clasifican_por_zona), tamanios, torneo.clasificacion);
    if (p.adicionales) return { numZonas, K, estimada: !zonas.length, cuadro: cuadroConAdicionales(torneo, tamanios, null, null), regla: null, clasificacion: p };
  }
  return { numZonas, K, estimada: !zonas.length, cuadro: fx.armarLlavePorZonas(numZonas, K, null, opts), regla: brackets.reglaPara(numZonas, K, opts) };
}

/** Horarios fijados a mano en la llave de referencia: Map(clave de división "5:femenino" → Map(clave → fila)). */
async function fijadosLlave(torneo) {
  const filas = await TorneoLlaveProgramacion.findAll({ where: { torneo_id: torneo.id }, raw: true });
  const out = new Map();
  for (const f of filas) {
    const k = dv.clave(f.categoria_id, f.genero || torneo.genero);
    if (!out.has(k)) out.set(k, new Map());
    out.get(k).set(f.clave, f);
  }
  return out;
}

/**
 * Separa los partidos con horario fijado: los devuelve como asignaciones previas (respetadas
 * por fx.programar para el orden de rondas) y reserva su cancha/hora (y la agenda de las
 * parejas, si ya se conocen) para que el resto no los pise.
 */
function aplicarFijados(partidos, fijados, dias, usados, agenda, dur) {
  const previos = new Map();
  const resto = [];
  for (const p of partidos) {
    const f = fijados?.get(p.key);
    if (!f || !dias.includes(f.fecha)) { resto.push(p); continue; }
    const abs = dias.indexOf(f.fecha) * 1440 + fx.toMin(f.hora);
    previos.set(p.key, { field_id: f.field_id, fecha: f.fecha, hora: f.hora, abs, fuera_preferencia: false, manual: true });
    usados.add(`${f.field_id}|${abs}`);
    for (const pid of [p.pareja1_id, p.pareja2_id]) {
      if (pid == null || !agenda) continue;
      if (!agenda.has(pid)) agenda.set(pid, []);
      agenda.get(pid).push([abs, abs + dur]);
    }
  }
  return { previos, resto };
}

/** Reserva en `usados` los horarios fijados de TODAS las categorías (antes de simular cualquiera). */
function reservarFijados(todos, dias, usados, excepto = null) {
  for (const [cat, mapa] of todos) {
    if (cat === excepto) continue;
    for (const f of mapa.values()) if (dias.includes(f.fecha)) usados.add(`${f.field_id}|${dias.indexOf(f.fecha) * 1440 + fx.toMin(f.hora)}`);
  }
}

/**
 * Simula los horarios de las llaves todavía no generadas de TODAS las categorías del torneo,
 * con la disponibilidad real: franjas de las canchas cedidas, agenda general (reservas,
 * clases, otros torneos) y los partidos ya programados del torneo. Las categorías se simulan
 * en orden (8va → 1ra) y cada una reserva sus horarios antes de la siguiente, así no se pisan.
 * Una categoría se simula si tiene inicio de llave configurado o zonas programadas.
 * @returns {Map<categoria_id, { asignacion: Map<key, slot|null>, canchas: Map<field_id, nombre> }>}
 */
async function simularLlaves(torneo) {
  const pendientes = (await categoriasDe(torneo)).filter(c => ['pendiente', 'zonas'].includes(c.estado));
  if (!pendientes.length) return new Map();
  let slots;
  try { slots = await slotsDisponibles(torneo); } catch { return new Map(); }   // sin canchas asignadas
  const { usados, dias } = await estadoAgenda(torneo, slots, {});
  const fijados = await fijadosLlave(torneo);
  reservarFijados(fijados, dias, usados);   // los horarios fijados a mano no los toma ninguna otra categoría
  const fieldIds = new Set([...slots.map(s => s.field_id), ...[...fijados.values()].flatMap(m => [...m.values()].map(f => f.field_id))]);
  const fields = await Field.findAll({ where: { id: [...fieldIds] }, attributes: ['id', 'nombre', 'identificador'] });
  const canchas = new Map(fields.map(f => [f.id, canchaLabel(f)]));
  const dur = Number(torneo.duracion_partido) || 90;
  const out = new Map();
  for (const tc of pendientes) {
    const zonas = await tablasDeZonas(torneo, false, tc);
    const ref = await cuadroReferencia(torneo, tc, zonas);
    if (!ref) continue;
    const { maxAbs } = await estadoAgenda(torneo, slots, { ...dv.div(tc), ronda: 'zona' });
    const inicioAbs = tc.llave_inicio_fecha && tc.llave_inicio_hora && dias.includes(tc.llave_inicio_fecha)
      ? dias.indexOf(tc.llave_inicio_fecha) * 1440 + fx.toMin(tc.llave_inicio_hora) : 0;
    const propios = fijados.get(dv.claveDe(tc));
    if (!inicioAbs && !maxAbs && !propios?.size) continue;   // sin inicio, zonas ni horarios fijados: nada que simular
    const partidos = ref.cuadro.rondas.flatMap(r => r.partidos.map(p => ({ ...p, ronda: r.ronda }))).filter(p => !p.es_bye);
    const { previos, resto } = aplicarFijados(partidos, propios, dias, new Set(), null, dur);   // ya reservados arriba
    const asignacion = fx.programar(resto, slots, new Map(), {
      descanso: torneo.descanso_minimo, usados, previos,
      minAbs: Math.max(maxAbs ? maxAbs + torneo.descanso_minimo : 0, inicioAbs),
      minDe: minimosPorRonda(tc, dias),
    });
    // Conflicto: un partido fijado a mano que empieza antes de que terminen los que lo alimentan
    const conflictos = new Set();
    for (const p of partidos) {
      const a = asignacion.get(p.key);
      if (!a?.manual) continue;
      for (const dep of p.despuesDe || []) {
        const d = asignacion.get(dep);
        if (d && d.abs + dur + Number(torneo.descanso_minimo || 0) > a.abs) conflictos.add(p.key);
      }
    }
    out.set(dv.claveDe(tc), { asignacion, canchas, conflictos });
  }
  return out;
}

/**
 * Llave de REFERENCIA antes de generarla: mismos cruces que la real ("1° Zona A vs 2° Zona D");
 * si una zona ya terminó, su lugar muestra la pareja que quedó en esa posición.
 * Sin zonas armadas, estima la cantidad de zonas con las parejas inscriptas.
 */
async function llavePrevista(torneo, d, zonas, simulacion = null) {
  const ref = await cuadroReferencia(torneo, d, zonas);
  if (!ref) return null;
  const { numZonas, K, cuadro, regla } = ref;
  // Horario simulado de cada partido (si la categoría tiene inicio o zonas programadas)
  const horario = (key) => {
    const a = simulacion?.asignacion.get(key);
    return a ? { fecha: a.fecha, hora: a.hora, field_id: a.field_id, cancha: simulacion.canchas.get(a.field_id) || null, sin_lugar: false, fijado: Boolean(a.manual), conflicto: simulacion.conflictos?.has(key) || false }
      : { fecha: null, hora: null, field_id: null, cancha: null, sin_lugar: Boolean(simulacion), fijado: false, conflicto: false };
  };
  const porKey = new Map(cuadro.plazas.map(p => [p.key, p]));
  const lugar = (key) => {
    const pl = porKey.get(key);
    if (!pl) return null;
    const z = zonas[pl.zona_idx];
    const real = z?.completa ? z.tabla.find(r => r.posicion === pl.posicion) : null;
    return real ? { id: null, nombre: real.pareja, referencia: pl.etiqueta, pendiente: false } : { id: null, nombre: pl.etiqueta, referencia: pl.etiqueta, pendiente: true };
  };
  return {
    ...fx.rondaInicial(numZonas, K), zonas: numZonas, estimada: !zonas.length, simulada: Boolean(simulacion),
    ...(ref.clasificacion && { tam: ref.clasificacion.llave, ronda: ref.clasificacion.ronda, clasificados: ref.clasificacion.total, byes: ref.clasificacion.byes, clasificacion: ref.clasificacion }),
    rondas: cuadro.rondas.map((r, i) => {
      // Lugares que vienen de otro partido: "Ganador Cuartos 1", "Ganador Repechaje 2"…
      const previa = i > 0 ? cuadro.rondas[i - 1].ronda : null;
      const etiquetaGanador = (rondaOrigen, n) => ({ id: null, nombre: `Ganador ${brackets.nombreRonda(regla, rondaOrigen).replace('Semifinal', 'Semi')} ${n}`, pendiente: true });
      const ganadorDe = (p, lado, nGenerico) => {
        const ref = p.origen?.[lado];
        const m = /^W:(.+)-(\d+)$/.exec(ref || '');
        return m ? etiquetaGanador(m[1], Number(m[2])) : etiquetaGanador(previa, nGenerico);
      };
      return {
        ronda: r.ronda, nombre: brackets.nombreRonda(regla, r.ronda),
        partidos: r.partidos.map(p => ({
          id: `prev-${p.key}`, clave: p.key, ronda: r.ronda, orden: p.orden, es_bye: p.es_bye, prevista: true,
          pareja1: p.pareja1_id ? lugar(p.pareja1_id) : (i === 0 ? null : ganadorDe(p, 'local', p.orden * 2 - 1)),
          pareja2: p.pareja2_id ? lugar(p.pareja2_id) : (i === 0 ? null : ganadorDe(p, 'visitante', p.orden * 2)),
          resultado: null, ...(p.es_bye ? { fecha: null, hora: null, cancha: null } : horario(p.key)),
        })),
      };
    }),
  };
}

// ── Resultados ────────────────────────────────────────────────
const JUGADO = ['jugado', 'walkover'];

/**
 * Partidos que dependen de éste (ganador → siguiente, perdedor → perdedor_partido).
 * Si alguno ya se jugó, este resultado queda congelado.
 */
async function dependientes(partido, t) {
  const out = [];
  for (const [campo, slotCampo, rol] of [['siguiente_partido_id', 'siguiente_slot', 'ganador'], ['perdedor_partido_id', 'perdedor_slot', 'perdedor']]) {
    if (!partido[campo]) continue;
    const dest = await TorneoPartido.findByPk(partido[campo], { lock: t.LOCK.UPDATE, transaction: t });
    if (!dest) continue;
    if (JUGADO.includes(dest.estado) && !dest.es_bye) {
      throw httpError(409, `El partido siguiente (${dest.ronda === 'zona' ? `zona, partido ${dest.orden}` : dest.ronda}) ya se jugó; no se puede modificar este resultado.`);
    }
    // Ya comenzó (en curso): sus participantes no se cambian → el resultado de origen queda fijo
    if (dest.iniciado_at && !dest.es_bye) {
      throw httpError(409, `El partido siguiente (${dest.ronda === 'zona' ? `zona, partido ${dest.orden}` : dest.ronda}) ya comenzó; no se puede modificar este resultado.`);
    }
    out.push({ dest, slot: partido[slotCampo], rol });
  }
  return out;
}

/**
 * Carga (o corrige) el resultado de un partido.
 * @param {{sets?: number[][], tie_breaks?: Array<number[]|null>, walkover_ganador?: 1|2}} data
 * @param {{ usuario?: { id?: number, nombre?: string } }} [opts]  quién carga (auditoría)
 */
async function registrarResultado(torneo, partidoId, data, { usuario = {}, avanzarSiguiente = false } = {}) {
  const avisos = [];
  let avance = null;
  await sequelize.transaction(async (t) => {
    // Grilla: el avance automático se serializa con "Iniciar torneo" / "Iniciar siguiente" (lock del torneo)
    if (avanzarSiguiente) await Torneo.findByPk(torneo.id, { lock: t.LOCK.UPDATE, transaction: t });
    const partido = await TorneoPartido.findOne({
      where: { id: partidoId, torneo_id: torneo.id }, lock: t.LOCK.UPDATE, transaction: t,
    });
    if (!partido) throw httpError(404, 'Partido no encontrado');
    if (partido.es_bye) throw httpError(400, 'Un bye no lleva resultado.');
    if (!partido.pareja1_id || !partido.pareja2_id) throw httpError(409, 'Todavía no están definidas las dos parejas.');
    const tc = await resolverCategoria(torneo, { categoria_id: partido.categoria_id, genero: partido.genero }, t);
    if (partido.ronda === 'final' && tc.puntos_asignados) {
      throw httpError(409, 'Los puntos anuales de este torneo ya se asignaron: corregí el ranking a mano.');
    }

    // Validación: sets 6-x / 7-5 / 7-6 + tie-break (ver fixtureService.validarResultado)
    // Validación estricta (services/torneos/resultValidation): sets 6-x / 7-5 / 7-6 + tie-break, o W.O. → 6-0 6-0
    // Torneo relámpago: la regla depende de la fase del partido (formatoPartido.reglaPartido)
    const regla = fmt.esRelampago(torneo) ? fmt.reglaPartido(torneo, partido.ronda) : null;
    // Zona Única: el administrador eligió cargar "en sets" (2-1) o el detalle de cada set
    const modo = fmt.modoCarga(torneo);
    const d = { ...(data || {}) };
    if (d.walkover_ganador == null) {
      if (modo === 'sets' && d.marcador_sets == null) throw httpError(400, 'Este torneo se carga con el resultado en sets (ej. 2-1).');
      if (modo !== 'sets') delete d.marcador_sets;
    }
    const { lado, sets, tie_breaks: tieBreaks, is_walkover: wo, marcador_sets: marcadorSets } = validateResult(d, torneo.tercer_set, regla);
    // Empate (2 sets 1-1, solo fase regular de Zona Única)
    if (lado === 0 && partido.ronda !== 'zona') throw httpError(400, 'La final no puede terminar empatada.');
    const ganadorId = lado === 1 ? partido.pareja1_id : lado === 2 ? partido.pareja2_id : null;
    const perdedorId = lado === 1 ? partido.pareja2_id : lado === 2 ? partido.pareja1_id : null;

    const destinos = await dependientes(partido, t);

    const datosRes = {
      sets, tie_breaks: tieBreaks, ganador_id: ganadorId, is_walkover: wo, marcador_sets: marcadorSets || null,
      cargado_por_id: usuario.id ?? null, cargado_por: usuario.nombre ?? null, cargado_at: new Date(),
    };
    const [res] = await TorneoResultado.findOrCreate({
      where: { partido_id: partido.id }, defaults: { partido_id: partido.id, ...datosRes }, transaction: t,
    });
    await res.update(datosRes, { transaction: t });
    // ¿Estaba EN CURSO? (iniciado y todavía sin resultado). Una corrección de un partido ya finalizado no avanza nada.
    const estabaEnCurso = Boolean(partido.iniciado_at) && !['jugado', 'walkover'].includes(partido.estado);
    await partido.update({ estado: wo ? 'walkover' : 'jugado' }, { transaction: t });

    // Avance: ganador (llave y zonas de 4) y perdedor (zonas de 4)
    for (const { dest, slot, rol } of destinos) {
      await dest.update({ [`pareja${slot}_id`]: rol === 'ganador' ? ganadorId : perdedorId }, { transaction: t });
    }
    const siguiente = destinos.find(d => d.rol === 'ganador')?.dest || null;

    avisos.push({ tipo: 'resultado', partidoId: partido.id });
    if (partido.ronda === 'zona') {
      await recalcularTablaZona(partido.zona_id, t);
      for (const { dest } of destinos) {
        if (dest.pareja1_id && dest.pareja2_id) avisos.push({ tipo: 'proximo', partidoId: dest.id });
      }
    } else {
      if (partido.ronda === 'final') {
        avisos.push({ tipo: 'campeon', parejaId: ganadorId }, { tipo: 'subcampeon', parejaId: perdedorId });
        await tc.update({ estado: 'finalizado' }, { transaction: t });
        await sincronizarEstado(torneo, t);
        await asignarPuntosAnuales(torneo, tc, t);
      } else {
        avisos.push({ tipo: 'eliminados', parejaId: perdedorId });
        if (partido.ronda === 'semifinal') avisos.push({ tipo: 'finalistas', parejaId: ganadorId });
        if (siguiente?.pareja1_id && siguiente?.pareja2_id) avisos.push({ tipo: 'proximo', partidoId: siguiente.id });
      }
    }
    // Grilla: EN CURSO → FINALIZADO y la cancha liberada arranca su PRÓXIMO (mismo criterio que "Iniciar siguiente":
    // primer partido de ESA cancha sin terminar ni iniciar, con las dos parejas definidas y libres). En la misma
    // transacción: si algo falla no queda ni el resultado ni el avance.
    if (avanzarSiguiente && estabaEnCurso && torneo.iniciado_at && partido.field_id) {
      const r = await require('./grillaService').arrancarCancha(torneo, partido.field_id, t);
      avance = { field_id: partido.field_id, iniciado: r.partido?.id || null };
    }
  });

  await despacharAvisos(torneo, avisos);

  // Zona de la categoría terminada → armar SU llave automáticamente
  let llave = null;
  const fresh = await Torneo.findByPk(torneo.id);
  const jugado = await TorneoPartido.findByPk(partidoId, { attributes: ['categoria_id', 'genero'] });
  const divJugado = { categoria_id: jugado.categoria_id, genero: jugado.genero || torneo.genero };
  const tcFresh = await TorneoCategoria.findOne({ where: { torneo_id: torneo.id, ...divJugado } });
  if (tcFresh?.estado === 'zonas') {
    const pendientes = await TorneoPartido.count({ where: { torneo_id: torneo.id, ...divJugado, ronda: 'zona', estado: { [Op.notIn]: ['jugado', 'walkover'] } } });
    if (pendientes === 0) llave = await generarLlave(fresh, { categoria_id: dv.claveDe(divJugado) }).catch(err => ({ error: err.message }));
  }
  return { ok: true, llave, ...(avanzarSiguiente && { avance }) };
}

/**
 * Borra el resultado de un partido de ZONA (antes de armar la llave).
 * En zonas de 4, vacía los lugares que había ocupado en G1vP2 / G2vP1
 * (si esos partidos ya se jugaron, no se puede).
 */
async function quitarResultado(torneo, partidoId) {
  await sequelize.transaction(async (t) => {
    const p = await TorneoPartido.findOne({ where: { id: partidoId, torneo_id: torneo.id }, lock: t.LOCK.UPDATE, transaction: t });
    if (!p) throw httpError(404, 'Partido no encontrado');
    const tc = await resolverCategoria(torneo, { categoria_id: p.categoria_id, genero: p.genero }, t);
    if (tc.estado !== 'zonas') throw httpError(409, 'Solo se pueden borrar resultados de zona antes de generar la llave.');
    if (p.ronda !== 'zona') throw httpError(409, 'Solo se pueden borrar resultados de zona.');
    for (const { dest, slot } of await dependientes(p, t)) {
      await dest.update({ [`pareja${slot}_id`]: null }, { transaction: t });
    }
    await TorneoResultado.destroy({ where: { partido_id: p.id }, transaction: t });
    await p.update({ estado: p.fecha ? 'programado' : 'pendiente' }, { transaction: t });
    await recalcularTablaZona(p.zona_id, t);
  });
  return { ok: true };
}

async function despacharAvisos(torneo, avisos) {
  const club = torneo.id_tenant;
  const conJugadores = (id) => TorneoPareja.findByPk(id, { include: [{ model: TorneoJugador, as: 'jugadores' }] });
  for (const a of avisos) {
    try {
      if (a.tipo === 'resultado' || a.tipo === 'proximo') {
        const p = await cargarPartido(a.partidoId);
        const texto = a.tipo === 'resultado'
          ? notifier.mensajes.resultado(torneo, p, p.resultado, !p.resultado.ganador_id ? null : p.resultado.ganador_id === p.pareja1_id ? p.pareja1 : p.pareja2)   // null = empate
          : notifier.mensajes.proximoPartido(torneo, p, canchaLabel(p.field));
        if (a.tipo === 'proximo' && !p.fecha) continue;
        for (const par of [p.pareja1, p.pareja2]) if (par) notifier.aPareja(club, par, texto);
      } else {
        const p = await conJugadores(a.parejaId);
        if (p) notifier.aPareja(club, p, notifier.mensajes[a.tipo](torneo, p));
      }
    } catch (err) {
      console.error('[torneos] aviso', a.tipo, err.message);
    }
  }
}

/** Envía a cada pareja su próximo partido programado (definido y sin jugar). */
async function notificarProximos(torneo, { parejaIds } = {}) {
  const partidos = await TorneoPartido.findAll({
    where: {
      torneo_id: torneo.id, estado: 'programado', es_bye: false,
      pareja1_id: { [Op.ne]: null }, pareja2_id: { [Op.ne]: null },
    },
    include: incluirPartido(false),
    order: [['fecha', 'ASC'], ['hora', 'ASC']],
  });
  const avisadas = new Set();
  let enviados = 0;
  const manual = await notifier.esManual();
  const destinatarios = [];   // modo manual: un mensaje por jugador para el WhatsApp del dispositivo
  for (const p of partidos) {
    for (const par of [p.pareja1, p.pareja2]) {
      if (avisadas.has(par.id) || (parejaIds && !parejaIds.includes(par.id))) continue;
      avisadas.add(par.id);
      const texto = notifier.mensajes.proximoPartido(torneo, p, canchaLabel(p.field));
      if (manual) { destinatarios.push(...notifier.destinosPareja(par, texto)); continue; }
      const r = await notifier.aPareja(torneo.id_tenant, par, texto);
      enviados += r.filter(x => x.ok).length;
    }
  }
  if (manual) return { modo: 'manual', parejas: avisadas.size, destinatarios };
  return { parejas: avisadas.size, mensajes: enviados };
}

// ── Reprogramación manual (auditada) ─────────────────────────
const ISO_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Reprograma un partido: nuevo día / horario / cancha, o lo deja "sin programar"
 * (estado = 'pendiente'). Valida: partido no jugado, torneo en curso, cancha cedida al
 * torneo, horario dentro de la franja de la cancha y libre en la agenda general
 * (reservas, clases, otros torneos), sin otro partido del torneo en esa cancha y hora,
 * y sin que las parejas pierdan el descanso mínimo.
 * Registra el cambio (torneo_partido_reprogramaciones) y deja preparadas las notificaciones.
 * @param {object} datos  { field_id, fecha, hora, estado?: 'programado'|'pendiente' }
 * @param {object} opts   { motivo, usuario, puede?: (permiso) => boolean, notificar }
 */
async function reprogramarPartido(torneo, partidoId, datos = {}, { notificar = true, motivo = null, usuario = {}, puede = () => true } = {}) {
  const partido = await TorneoPartido.findOne({ where: { id: partidoId, torneo_id: torneo.id } });
  if (!partido) throw httpError(404, 'Partido no encontrado');
  if (['jugado', 'walkover'].includes(partido.estado)) throw httpError(409, 'El partido ya se jugó: no se puede reprogramar.');
  if (['finalizado', 'cancelado'].includes(torneo.estado)) throw httpError(409, `El torneo está ${torneo.estado}.`);
  if (partido.es_bye) throw httpError(400, 'Un BYE no se programa.');
  const mot = motivo ? String(motivo).trim().slice(0, 255) || null : null;
  const antes = { fecha: partido.fecha, hora: partido.hora, field_id: partido.field_id, estado: partido.estado };
  const estado = datos.estado === 'pendiente' ? 'pendiente' : 'programado';

  let cambios;
  if (estado === 'pendiente') {
    if (antes.estado === 'pendiente' && !antes.fecha) throw httpError(400, 'El partido ya está sin programar.');
    cambios = { field_id: null, fecha: null, hora: null, estado: 'pendiente', fuera_preferencia: false };
  } else {
    const fieldId = Number(datos.field_id);
    const { fecha, hora } = datos;
    if (!Number.isInteger(fieldId) || fieldId <= 0) throw httpError(400, 'Elegí la cancha.');
    if (!ISO_FECHA.test(String(fecha || ''))) throw httpError(400, 'Fecha inválida.');
    if (!HHMM.test(String(hora || ''))) throw httpError(400, 'Horario inválido (HH:MM).');
    if (fecha < torneo.fecha_inicio || fecha > torneo.fecha_fin) throw httpError(400, `La fecha debe estar entre el ${torneo.fecha_inicio} y el ${torneo.fecha_fin}.`);
    // Relámpago: el partido de zona no puede quedar antes del anterior ni después del siguiente de su zona
    if (fmt.esRelampago(torneo) && partido.ronda === 'zona' && partido.zona_id) await validarOrdenZona(partido, fecha, hora);
    if (fecha === antes.fecha && hora === antes.hora && fieldId === antes.field_id && antes.estado === 'programado') throw httpError(400, 'No hay cambios: es el mismo día, horario y cancha.');
    // Permisos granulares por tipo de cambio
    const faltan = [
      fecha !== antes.fecha && 'tournament.match.change_date',
      hora !== antes.hora && 'tournament.match.change_time',
      fieldId !== antes.field_id && 'tournament.match.change_court',
    ].filter(Boolean).filter(p => !puede(p));
    if (faltan.length) throw Object.assign(httpError(403, `No tenés permiso para: ${faltan.map(p => ({ 'tournament.match.change_date': 'cambiar el día', 'tournament.match.change_time': 'cambiar el horario', 'tournament.match.change_court': 'cambiar la cancha' }[p])).join(', ')}.`), { permisos: faltan });

    const cancha = await TorneoCancha.findOne({ where: { torneo_id: torneo.id, field_id: fieldId } });
    if (!cancha) throw httpError(400, 'Esa cancha no está cedida al torneo.');
    const slots = await slotsDisponibles(torneo);
    const slot = slots.find(s => s.field_id === fieldId && s.fecha === fecha && s.hora === hora);
    if (!slot) throw httpError(409, 'Ese horario no está disponible en la cancha: está fuera de la franja cedida al torneo o ya hay una reserva, clase u otro torneo.');
    const { agenda, usados } = await estadoAgenda(torneo, slots, { id: { [Op.ne]: partido.id } });
    if (usados.has(`${slot.field_id}|${slot.abs}`)) throw httpError(409, 'Ya hay otro partido del torneo en esa cancha y horario.');
    const choca = [partido.pareja1_id, partido.pareja2_id].filter(Boolean).some(pid =>
      (agenda.get(pid) || []).some(([a, b]) => slot.abs < b + torneo.descanso_minimo && a < slot.abs + slot.dur + torneo.descanso_minimo));
    if (choca) throw httpError(409, 'Una de las parejas ya juega en ese horario (o sin el descanso mínimo).');
    const parejas = await TorneoPareja.findAll({ where: { id: [partido.pareja1_id, partido.pareja2_id].filter(Boolean) } });
    cambios = { field_id: fieldId, fecha, hora, estado: 'programado', fuera_preferencia: !parejas.every(p => fx.encajaPreferencia(p, slot)) };
  }

  let registro;
  await conTransaccion(async (t) => {
    await partido.update(cambios, { transaction: t });
    registro = await TorneoReprogramacion.create({
      partido_id: partido.id, torneo_id: torneo.id,
      old_fecha: antes.fecha, old_hora: antes.hora, old_field_id: antes.field_id, old_estado: antes.estado,
      new_fecha: cambios.fecha, new_hora: cambios.hora, new_field_id: cambios.field_id, new_estado: cambios.estado,
      motivo: mot, usuario_id: usuario.id || null, usuario: usuario.nombre || null,
    }, { transaction: t });
    // Estructura preparada para avisos futuros (hoy no se envían: Torneos es canal manual)
    const destinatarios = [partido.pareja1_id, partido.pareja2_id].filter(Boolean).map(id => ({ destinatario_tipo: 'pareja', destinatario_id: id }));
    if (destinatarios.length) {
      await TorneoNotificacion.bulkCreate(destinatarios.map(d => ({
        ...d, torneo_id: torneo.id, partido_id: partido.id, tipo: 'reprogramacion', canal: 'manual', estado: 'pendiente',
        payload: { antes, despues: { fecha: cambios.fecha, hora: cambios.hora, field_id: cambios.field_id, estado: cambios.estado }, motivo: mot },
      })), { transaction: t });
    }
    await sincronizarAgenda(torneo, t);
  });
  console.log(`[torneos] partido ${partido.id} reprogramado · torneo ${torneo.id} · ${antes.fecha || '—'} ${antes.hora || ''} cancha ${antes.field_id || '—'} → ${cambios.fecha || 'sin programar'} ${cambios.hora || ''} cancha ${cambios.field_id || '—'} · ${usuario.nombre || '?'}${mot ? ` · "${mot}"` : ''}`);

  if (notificar && estado === 'programado' && partido.pareja1_id && partido.pareja2_id) await despacharAvisos(torneo, [{ tipo: 'proximo', partidoId: partido.id }]);
  return { partido: await cargarPartido(partido.id), reprogramacion: registro };
}

/**
 * Fija día / hora / cancha de un partido de la llave de REFERENCIA (antes de generarla).
 * Valida: categoría sin llave, partido del cuadro, fecha del torneo, cancha cedida, horario
 * dentro de su franja y libre (agenda general, partidos del torneo y otros horarios fijados).
 * datos.estado === 'pendiente' → vuelve a la simulación automática.
 */
async function programarPrevista(torneo, categoriaId, clave, datos = {}, { usuario = {}, motivo = null, puede = () => true } = {}) {
  const tc = await resolverCategoria(torneo, categoriaId);
  if (!['pendiente', 'zonas'].includes(tc.estado)) throw httpError(409, 'La llave ya está generada: reprogramá el partido desde la llave.');
  const zonas = await tablasDeZonas(torneo, false, tc);
  const ref = await cuadroReferencia(torneo, tc, zonas);
  const partido = ref?.cuadro.rondas.flatMap(r => r.partidos).find(p => p.key === clave);
  if (!partido) throw httpError(404, 'Partido de la llave no encontrado.');
  if (partido.es_bye) throw httpError(400, 'Un BYE no se programa.');
  const actual = await TorneoLlaveProgramacion.findOne({ where: { torneo_id: torneo.id, ...dv.div(tc), clave } });
  if (datos.estado === 'pendiente') {
    if (actual) await actual.destroy();
    return { clave, automatico: true };
  }
  const fieldId = Number(datos.field_id);
  const { fecha, hora } = datos;
  if (!Number.isInteger(fieldId) || fieldId <= 0) throw httpError(400, 'Elegí la cancha.');
  if (!ISO_FECHA.test(String(fecha || ''))) throw httpError(400, 'Fecha inválida.');
  if (!HHMM.test(String(hora || ''))) throw httpError(400, 'Horario inválido (HH:MM).');
  if (fecha < torneo.fecha_inicio || fecha > torneo.fecha_fin) throw httpError(400, `La fecha debe estar entre el ${torneo.fecha_inicio} y el ${torneo.fecha_fin}.`);
  const faltan = [
    actual && fecha !== actual.fecha && 'tournament.match.change_date',
    actual && hora !== actual.hora && 'tournament.match.change_time',
    actual && fieldId !== actual.field_id && 'tournament.match.change_court',
  ].filter(Boolean).filter(p => !puede(p));
  if (faltan.length) throw httpError(403, 'No tenés permiso para hacer ese cambio.');
  if (!(await TorneoCancha.count({ where: { torneo_id: torneo.id, field_id: fieldId } }))) throw httpError(400, 'Esa cancha no está cedida al torneo.');
  const slots = await slotsDisponibles(torneo);
  const slot = slots.find(s => s.field_id === fieldId && s.fecha === fecha && s.hora === hora);
  if (!slot) throw httpError(409, 'Ese horario no está disponible en la cancha: está fuera de la franja cedida al torneo o ya hay una reserva, clase u otro torneo.');
  const { usados } = await estadoAgenda(torneo, slots, {});
  if (usados.has(`${slot.field_id}|${slot.abs}`)) throw httpError(409, 'Ya hay un partido del torneo en esa cancha y horario.');
  const otro = await TorneoLlaveProgramacion.findOne({ where: { torneo_id: torneo.id, field_id: fieldId, fecha, hora, ...(actual && { id: { [Op.ne]: actual.id } }) } });
  if (otro) throw httpError(409, 'Ese horario ya está fijado para otro partido de la llave.');
  const fila = { torneo_id: torneo.id, ...dv.div(tc), clave, field_id: fieldId, fecha, hora, motivo: motivo ? String(motivo).trim().slice(0, 255) || null : null, usuario_id: usuario.id || null, usuario: usuario.nombre || null };
  if (actual) await actual.update(fila); else await TorneoLlaveProgramacion.create(fila);
  console.log(`[torneos] llave de referencia · torneo ${torneo.id} · ${dv.nombreDe(tc)} · ${clave} fijado ${fecha} ${hora} cancha ${fieldId} · ${usuario.nombre || '?'}`);
  return { clave, automatico: false, fecha, hora, field_id: fieldId };
}

/** Historial de reprogramaciones de un partido (con nombres de cancha). */
async function historialPartido(torneo, partidoId) {
  const partido = await TorneoPartido.findOne({ where: { id: partidoId, torneo_id: torneo.id }, attributes: ['id'] });
  if (!partido) throw httpError(404, 'Partido no encontrado');
  const filas = await TorneoReprogramacion.findAll({ where: { partido_id: partido.id }, order: [['id', 'DESC']] });
  const ids = [...new Set(filas.flatMap(f => [f.old_field_id, f.new_field_id]).filter(Boolean))];
  const fields = ids.length ? await Field.findAll({ where: { id: ids }, attributes: ['id', 'nombre', 'identificador'] }) : [];
  const nombre = (id) => canchaLabel(fields.find(f => f.id === id)) || null;
  return filas.map(f => ({ ...f.toJSON(), old_cancha: nombre(f.old_field_id), new_cancha: nombre(f.new_field_id) }));
}

// ── Vista completa ────────────────────────────────────────────
const tc_llaveEditable = (tc) => !tc || tc.estado === 'llaves';

async function fixture(torneo, { publico = true, categoria_id } = {}) {
  const todas = await categoriasDe(torneo);
  // Visibilidad (< 3 inscripciones con inscripciones cerradas): lo público no ve esas divisiones
  const vis = await visibilidad.calcular(torneo, todas);
  const cats = publico ? todas.filter(c => !visibilidad.campos(vis, c).oculta) : todas;
  // Sin categoría pedida: la primera que tenga fixture (o la primera del torneo)
  let elegida = categoria_id ? await resolverCategoria(torneo, categoria_id) : (cats.find(c => c.estado !== 'pendiente') || cats[0]);
  if (publico && elegida && !cats.some(c => c.id === elegida.id)) elegida = cats.find(c => c.estado !== 'pendiente') || cats[0] || null;
  const cat = elegida?.categoria_id ?? null;
  const partidos = await TorneoPartido.findAll({
    where: { torneo_id: torneo.id, ...(elegida && dv.div(elegida)) },
    include: incluirPartido(publico),
    order: [['fecha', 'ASC'], ['hora', 'ASC'], ['orden', 'ASC']],
  });
  const zonas = await tablasDeZonas(torneo, publico, elegida || null);
  // Última reprogramación de cada partido (auditoría visible)
  const ultimas = new Map();
  if (!publico && partidos.length) {
    const reps = await TorneoReprogramacion.findAll({ where: { partido_id: partidos.map(p => p.id) }, attributes: ['partido_id', 'usuario', 'createdAt', 'motivo'], order: [['id', 'DESC']] });
    for (const r of reps) if (!ultimas.has(r.partido_id)) ultimas.set(r.partido_id, { usuario: r.usuario, fecha: r.createdAt, motivo: r.motivo });
  }
  // Lugar todavía vacío que llega de otro partido de la zona → "Ganador P1" / "Perdedor P2"
  const origen = (p, slot) => {
    const g = partidos.find(x => x.siguiente_partido_id === p.id && x.siguiente_slot === slot && x.ronda === 'zona');
    if (g) return `Ganador P${g.orden}`;
    const l = partidos.find(x => x.perdedor_partido_id === p.id && x.perdedor_slot === slot);
    return l ? `Perdedor P${l.orden}` : null;
  };
  // Llave: de qué zona y posición viene cada clasificado ("1° Zona A")
  const K = Math.min(torneo.clasifican_por_zona, torneo.parejas_por_zona);
  // (K + 1: terceros adicionales; solo se muestra para las parejas que efectivamente están en la llave)
  const procedencia = new Map(zonas.flatMap(z => (z.completa ? z.tabla : []).filter(r => r.posicion <= K + 1).map(r => [r.pareja_id, `${r.posicion}° ${z.nombre}`])));
  const porId = new Map(partidos.map(p => [p.id, p]));
  const regla = brackets.reglaPara(zonas.length, K, { clubId: torneo.id_tenant, parejas: zonas.reduce((a, z) => a + z.tabla.length, 0) });
  const pareja = (p, slot) => {
    const par = p[`pareja${slot}`];
    if (par) return { id: par.id, nombre: notifier.nombrePareja(par), numero_zona: par.numero_zona ?? null, ...(p.ronda !== 'zona' && procedencia.has(par.id) && { referencia: procedencia.get(par.id) }) };
    const o = p.ronda === 'zona' ? origen(p, slot) : null;
    return o ? { id: null, nombre: o, pendiente: true } : null;
  };
  const serial = (p) => ({
    id: p.id, ronda: p.ronda, orden: p.orden, zona: p.zona?.nombre || null, zona_id: p.zona_id,
    pareja1: pareja(p, 1),
    pareja2: pareja(p, 2),
    es_bye: p.es_bye, estado: p.estado, fuera_preferencia: p.fuera_preferencia,
    compensatorio: Boolean(p.compensatorio), puntua_pareja1: p.puntua_pareja1 !== false, puntua_pareja2: p.puntua_pareja2 !== false,
    fecha: p.fecha, hora: p.hora, field_id: p.field_id, cancha: canchaLabel(p.field),
    siguiente_partido_id: p.siguiente_partido_id, siguiente_slot: p.siguiente_slot ?? null,
    siguiente: p.ronda !== 'zona' && p.siguiente_partido_id && porId.has(p.siguiente_partido_id)
      ? `${brackets.nombreRonda(regla, porId.get(p.siguiente_partido_id).ronda)} ${porId.get(p.siguiente_partido_id).orden}` : null,
    ultima_modificacion: ultimas.get(p.id) || null,
    resultado: p.resultado ? {
      sets: p.resultado.sets, tie_breaks: p.resultado.tie_breaks || [], ganador_id: p.resultado.ganador_id,
      marcador_sets: p.resultado.marcador_sets || null,
      is_walkover: Boolean(p.resultado.is_walkover) || p.estado === 'walkover',
      ...(!publico && { cargado_por: p.resultado.cargado_por, cargado_at: p.resultado.cargado_at }),
    } : null,
  });
  const llave = fx.ORDEN_RONDAS
    .map(r => ({ ronda: r, nombre: brackets.nombreRonda(regla, r), partidos: partidos.filter(p => p.ronda === r).sort((a, b) => a.orden - b.orden).map(serial) }))
    .filter(r => r.partidos.length);
  const simulacion = cat && !llave.length ? await simularLlaves(torneo).catch(() => new Map()) : null;
  const prevista = cat && !llave.length ? await llavePrevista(torneo, elegida, zonas, simulacion?.get(dv.claveDe(elegida)) || null).catch(() => null) : null;
  return {
    categoria_id: cat, genero: elegida?.genero || null, division: dv.claveDe(elegida),
    // Divisiones (categoría × género); `clave` es la que usan las pantallas y la API ("5:femenino")
    categorias: cats.map(c => ({
      ...visibilidad.campos(vis, c),
      clave: dv.claveDe(c), categoria_id: c.categoria_id, genero: c.genero, nombre: dv.nombreDe(c), categoria_nombre: dv.categoriaNombreDe(c), categoria_original: rk.nombreCat(c.categoria_id), nombre_personalizado: c.nombre_personalizado || null,
      estado: c.estado, puntos_asignados: c.puntos_asignados, inscripciones_cerradas: Boolean(c.inscripciones_cerradas),
      llave_inicio_fecha: c.llave_inicio_fecha, llave_inicio_hora: c.llave_inicio_hora,
      semis_fecha: c.semis_fecha, semis_hora: c.semis_hora, final_fecha: c.final_fecha, final_hora: c.final_hora,
    })),
    llave_prevista: prevista,
    // Clasificación a la llave (config del torneo) con las posiciones actuales: se recalcula con cada resultado
    clasificacion: !fmt.esZonaUnica(torneo) && zonas.length && clasif.normalizar(torneo.clasificacion)
      ? (() => { const s = clasif.seleccionar(zonas, Number(torneo.clasifican_por_zona), torneo.clasificacion, elegida ? dv.claveDe(elegida) : null); const { candidatas_idx, ...plan } = s.plan; return { config: clasif.normalizar(torneo.clasificacion) && { modo: plan.modo }, ...plan, terceros: s.ranking, empate: s.empate ? s.empate.map(r => r.pareja_id) : null }; })()
      : null,
    zonas: zonas.map(z => ({
      ...z,
      partidos: partidos.filter(p => p.zona_id === z.zona_id).sort((a, b) => a.orden - b.orden).map(serial),
      // Zona de 4 (P1/P2 → P3/P4): armado actual, si se puede editar y la segunda ronda del torneo
      ...(!publico && { zona4: require('./zonaEnfrentamientos').vista(torneo, { enfrentamientos: z.enfrentamientos }, partidos.filter(p => p.zona_id === z.zona_id), z.tabla.map(r => ({ id: r.pareja_id, numero_zona: r.numero_zona }))) }),
    })),
    llave,
    // "Editar llave": primera ronda real, partidos bloqueados y versión (token de concurrencia) — solo panel
    ...(!publico && llave.length && tc_llaveEditable(elegida) && { llave_edicion: require('./llaveIntercambio').vista(partidos) }),
    campeon: llave.find(r => r.ronda === 'final')?.partidos[0]?.resultado?.ganador_id ?? null,
  };
}

module.exports = {
  httpError, canchaLabel, incluirPartido,
  inscribirPareja, confirmarPago, emitirTickets, sincronizarAgenda, conTransaccion, eliminarTorneo,
  slotsDisponibles, ocupacionExterna, generarZonas, generarLlave, tablasDeZonas, rankingJugadores, definirDesempate,
  registrarResultado, quitarResultado, recalcularTablaZona, puntosRanking, notificarProximos, reprogramarPartido, fixture,
  categoriasDe, resolverCategoria, sincronizarEstado, modificarPuntaje, historialPuntajes,
  previsualizarZonas, prepararSiembra, historialZonas, historialPartido, configurarInicioLlave, llavePrevista, simularLlaves,
  programarPrevista, borrarLlave,
  crucesDeZona, crearPartidosZona, estadoAgenda, borrarPartidos,
};

/** Historial de armados de zonas del torneo (auditoría). */
function historialZonas(torneo) {
  return TorneoZonaHistorial.findAll({ where: { torneo_id: torneo.id }, order: [['id', 'DESC']], limit: 100 });
}
