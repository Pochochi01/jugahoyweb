'use strict';
/**
 * services/torneos/grillaService.js — Grilla de partidos (orden de juego general del torneo).
 *
 * No hay un sistema paralelo de partidos: la grilla es la programación real de torneo_partidos.
 *   ORDEN    = cada horario (fecha + hora) del torneo, en orden cronológico.
 *   CANCHA   = cada cancha cedida al torneo (torneo_canchas): una columna por cancha, sin cantidades fijas.
 *   Partido N = numeración correlativa recorriendo orden por orden y cancha por cancha.
 * Todas las divisiones (categoría + género) comparten la grilla.
 *
 * Estados:
 *   FINALIZADO  estado jugado / walkover (existente)
 *   EN CURSO    torneo_partidos.iniciado_at y sin resultado (lo marca "Iniciar torneo" / "Iniciar siguiente")
 *   PRÓXIMO     calculado: por cancha, el primer partido pendiente después del que está en curso
 *   PENDIENTE   el resto (si a un partido le faltan parejas, se marca "A definir" y no puede iniciarse)
 *
 * Acciones (todas en transacción, con lock de filas):
 *   intercambiar(a, b)   cambia cancha + día + hora entre dos partidos pendientes (2 toques)
 *   iniciarTorneo()      idempotente: marca el torneo iniciado y arranca un partido por cancha
 *   iniciarSiguiente()   cancha libre → arranca su siguiente partido habilitado (acción explícita)
 */
const { Op } = require('sequelize');
const m = require('../../models');
const fx = require('./fixtureService');
const dv = require('./divisiones');
const notifier = require('./torneoNotifier');
const visibilidad = require('./visibilidad');

const httpError = (status, message, extra) => Object.assign(new Error(message), { status }, extra);
const svc = () => require('./torneoService');
const FINALES = ['jugado', 'walkover'];
const finalizado = (p) => FINALES.includes(p.estado);
const enCurso = (p) => Boolean(p.iniciado_at) && !finalizado(p);
const habilitado = (p) => Boolean(p.pareja1_id && p.pareja2_id) && !p.es_bye;
const RONDA = { zona: 'Zona', '16avos': '16avos', octavos: 'Octavos', cuartos: 'Cuartos', semifinal: 'Semifinal', final: 'Final' };

/** Canchas del torneo (cedidas), ordenadas por nombre natural (C1, C2, … C10). */
async function canchasDe(torneo, transaction) {
  const cedidas = await m.TorneoCancha.findAll({ where: { torneo_id: torneo.id }, attributes: ['field_id'], transaction });
  const fields = cedidas.length ? await m.Field.findAll({ where: { id: cedidas.map(c => c.field_id) }, attributes: ['id', 'nombre', 'identificador'], transaction }) : [];
  return fields
    .map(f => ({ field_id: f.id, nombre: svc().canchaLabel(f) }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { numeric: true }));
}

const incluir = [
  { model: m.TorneoPareja, as: 'pareja1', include: [{ model: m.TorneoJugador, as: 'jugadores', attributes: ['id', 'nombre'] }] },
  { model: m.TorneoPareja, as: 'pareja2', include: [{ model: m.TorneoJugador, as: 'jugadores', attributes: ['id', 'nombre'] }] },
  { model: m.TorneoZona, as: 'zona', attributes: ['id', 'nombre'] },
];

/** Minutos absolutos desde el primer día del torneo (para comparar horarios). */
const absDe = (torneo) => {
  const dias = fx.diasEntre(torneo.fecha_inicio, torneo.fecha_fin);
  return (fecha, hora) => (fecha && hora ? dias.indexOf(fecha) * 1440 + fx.toMin(hora) : null);
};

/**
 * Vista de la grilla: canchas (columnas), órdenes (filas) con una celda por cancha, partidos sin
 * programar, y los EN CURSO / PRÓXIMOS por cancha.
 */
async function grilla(torneo, { todas = false } = {}) {
  const canchas = await canchasDe(torneo);
  const cats = await m.TorneoCategoria.findAll({ where: { torneo_id: torneo.id }, raw: true });
  // Divisiones con menos de 3 inscripciones (cerradas y sin actividad): fuera de la vista, salvo "todas"
  const vis = await visibilidad.calcular(torneo, cats);
  const ocultas = new Set(cats.filter(c => visibilidad.campos(vis, c).oculta).map(dv.claveDe));
  const partidos = (await m.TorneoPartido.findAll({ where: { torneo_id: torneo.id, es_bye: false }, include: incluir }))
    .filter(p => todas || !ocultas.has(dv.clave(p.categoria_id || torneo.categoria, p.genero || torneo.genero)));
  // Nombre visible de cada división (respeta el nombre personalizado del torneo relámpago)
  const personalizados = new Map(cats.map(c => [dv.claveDe(c), c.nombre_personalizado]));
  // Color de cada división (categoría + género): índice estable según TODAS las divisiones del torneo
  // (8va → 1ra; masculino, femenino, mixto). No depende de la cancha, el orden ni del filtro de visibilidad.
  const colorDe = new Map([...cats].sort((a, b) => (b.categoria_id - a.categoria_id) || (dv.GENEROS.indexOf(a.genero) - dv.GENEROS.indexOf(b.genero)))
    .map((c, i) => [dv.claveDe(c), i]));
  // Canchas que ya no están cedidas pero tienen partidos: se muestran igual (marcadas)
  const extra = [...new Set(partidos.map(p => p.field_id).filter(id => id && !canchas.some(c => c.field_id === id)))];
  if (extra.length) {
    const fs = await m.Field.findAll({ where: { id: extra }, attributes: ['id', 'nombre', 'identificador'] });
    for (const f of fs) canchas.push({ field_id: f.id, nombre: svc().canchaLabel(f), no_cedida: true });
  }
  const iCancha = new Map(canchas.map((c, i) => [c.field_id, i]));
  const programados = partidos.filter(p => p.fecha && p.hora && p.field_id)
    .sort((a, b) => `${a.fecha} ${a.hora}`.localeCompare(`${b.fecha} ${b.hora}`) || (iCancha.get(a.field_id) - iCancha.get(b.field_id)));
  const claves = [...new Set(programados.map(p => `${p.fecha} ${p.hora}`))];
  const numero = new Map(programados.map((p, i) => [p.id, i + 1]));

  // EN CURSO y PRÓXIMO por cancha (próximo = primer partido sin terminar ni iniciar, después del en curso)
  const iniciado = Boolean(torneo.iniciado_at);
  const enCursoPorCancha = new Map();
  const proximoPorCancha = new Map();
  for (const c of canchas) {
    const columna = programados.filter(p => p.field_id === c.field_id);
    const ec = columna.find(enCurso);
    if (ec) enCursoPorCancha.set(c.field_id, ec.id);
    if (iniciado) {
      const sig = columna.find(p => !finalizado(p) && !enCurso(p));
      if (sig) proximoPorCancha.set(c.field_id, sig.id);
    }
  }
  const proximos = new Set(proximoPorCancha.values());

  const serial = (p) => {
    const estado = finalizado(p) ? 'finalizado' : enCurso(p) ? 'en_curso' : proximos.has(p.id) ? 'proximo' : 'pendiente';
    const par = (x) => (x ? notifier.nombrePareja(x) : null);
    return {
      id: p.id, numero: numero.get(p.id) || null, estado, habilitado: habilitado(p),
      field_id: p.field_id, cancha: canchas.find(c => c.field_id === p.field_id)?.nombre || null, fecha: p.fecha, hora: p.hora,
      orden: p.fecha && p.hora ? claves.indexOf(`${p.fecha} ${p.hora}`) + 1 : null,
      pareja1: par(p.pareja1), pareja2: par(p.pareja2),
      division: dv.nombreDivision(p.categoria_id || torneo.categoria, p.genero || torneo.genero, personalizados.get(dv.clave(p.categoria_id || torneo.categoria, p.genero || torneo.genero))), division_clave: dv.clave(p.categoria_id || torneo.categoria, p.genero || torneo.genero),
      division_color: colorDe.get(dv.clave(p.categoria_id || torneo.categoria, p.genero || torneo.genero)) ?? 0,
      instancia: p.ronda === 'zona' ? `${p.zona?.nombre || 'Zona'} · P${p.orden}` : RONDA[p.ronda] || p.ronda,
      iniciado_at: p.iniciado_at,
      // Bloqueado para intercambiar: finalizado o en curso
      intercambiable: !finalizado(p) && !enCurso(p),
    };
  };
  const porId = new Map(programados.map(p => [p.id, serial(p)]));
  return {
    torneo: { id: torneo.id, nombre: torneo.nombre, iniciado_at: torneo.iniciado_at, iniciado_por: torneo.iniciado_por },
    canchas,
    ordenes: claves.map((k, i) => {
      const [fecha, hora] = k.split(' ');
      return { orden: i + 1, fecha, hora, celdas: canchas.map(c => ({ field_id: c.field_id, partido: porId.get(programados.find(p => p.field_id === c.field_id && `${p.fecha} ${p.hora}` === k)?.id) || null })) };
    }),
    sin_programar: partidos.filter(p => !(p.fecha && p.hora && p.field_id)).map(serial),
    en_curso: canchas.map(c => ({ field_id: c.field_id, cancha: c.nombre, partido: porId.get(enCursoPorCancha.get(c.field_id)) || null })),
    proximos: canchas.map(c => ({ field_id: c.field_id, cancha: c.nombre, partido: porId.get(proximoPorCancha.get(c.field_id)) || null })),
    totales: { partidos: partidos.length, finalizados: partidos.filter(finalizado).length, en_curso: partidos.filter(enCurso).length },
  };
}

/**
 * Recalcula el `orden` (P1, P2, …) de los partidos de una zona según su programación real:
 * fecha + hora, luego cancha (orden de la grilla); los no programados quedan al final, en su orden previo.
 * Solo toca la columna `orden` de esa zona (mismos ids, parejas, resultados y vínculos).
 * @returns {{id:number, antes:number, despues:number}[]} los partidos cuyo número cambió
 */
async function renumerarZona(zonaId, iCancha, t) {
  const ps = await m.TorneoPartido.findAll({ where: { zona_id: zonaId, ronda: 'zona' }, attributes: ['id', 'orden', 'fecha', 'hora', 'field_id'], lock: t.LOCK.UPDATE, transaction: t });
  const k = (p) => (p.fecha && p.hora ? `${p.fecha} ${String(p.hora).slice(0, 5)}` : '\uffff');
  ps.sort((a, b) => k(a).localeCompare(k(b)) || ((iCancha.get(a.field_id) ?? 1e9) - (iCancha.get(b.field_id) ?? 1e9)) || (a.orden - b.orden) || (a.id - b.id));
  const cambios = [];
  for (const [i, p] of ps.entries()) {
    if (p.orden === i + 1) continue;
    cambios.push({ id: p.id, antes: p.orden, despues: i + 1 });
    await m.TorneoPartido.update({ orden: i + 1 }, { where: { id: p.id }, transaction: t });
  }
  return cambios;
}

/** Clave de posición: para detectar que otro administrador movió un partido mientras tanto. */
const pos = (p) => `${p.field_id}|${p.fecha}|${String(p.hora).slice(0, 5)}`;

/**
 * Intercambia cancha + día + hora entre dos partidos (orden de juego). Atómico: lock de las dos filas.
 * @param {{ a:number, b:number, posiciones?: { [id]: {field_id, fecha, hora} } }} body
 *   posiciones = lo que veía la pantalla: si cambió en el medio (otro administrador) → 409.
 */
async function intercambiar(torneo, body = {}, { usuario = {} } = {}) {
  const ids = [Number(body.a), Number(body.b)];
  if (!ids.every(Number.isInteger) || ids[0] === ids[1]) throw httpError(400, 'Elegí dos partidos distintos.');
  const dur = Number(torneo.duracion_partido) || 90;
  const abs = absDe(torneo);
  let resultado;
  const renumeradas = [];
  try { await m.sequelize.transaction(async (t) => {
    // Lock en orden de id (evita deadlocks entre dos intercambios simultáneos)
    const filas = await m.TorneoPartido.findAll({ where: { id: [...ids].sort((x, y) => x - y), torneo_id: torneo.id }, lock: t.LOCK.UPDATE, transaction: t, order: [['id', 'ASC']] });
    if (filas.length !== 2) throw httpError(404, 'Partido no encontrado en este torneo.');
    const [A, B] = ids.map(id => filas.find(f => f.id === id));
    for (const p of [A, B]) {
      if (p.es_bye) throw httpError(400, 'Un BYE no está en la grilla.');
      if (finalizado(p)) throw httpError(409, 'Un partido finalizado no se puede mover.', { codigo: 'FINALIZADO' });
      if (enCurso(p)) throw httpError(409, 'Un partido EN CURSO no se puede mover con el intercambio.', { codigo: 'EN_CURSO' });
      if (!p.fecha || !p.hora || !p.field_id) throw httpError(409, 'Solo se intercambian partidos programados (con cancha y horario).');
      const visto = body.posiciones?.[p.id];
      if (visto && pos(visto) !== pos(p)) throw httpError(409, 'Otro administrador cambió el orden mientras tanto: se actualizó la grilla, volvé a intentarlo.', { codigo: 'CONFLICTO' });
    }
    // Canchas habilitadas para el torneo
    const cedidas = new Set((await m.TorneoCancha.findAll({ where: { torneo_id: torneo.id }, attributes: ['field_id'], transaction: t })).map(c => c.field_id));
    if (!cedidas.has(A.field_id) || !cedidas.has(B.field_id)) throw httpError(409, 'Una de las canchas ya no está cedida al torneo.');

    const nuevo = new Map([[A.id, { field_id: B.field_id, fecha: B.fecha, hora: B.hora }], [B.id, { field_id: A.field_id, fecha: A.fecha, hora: A.hora }]]);
    const absNuevo = (p) => (nuevo.has(p.id) ? abs(nuevo.get(p.id).fecha, nuevo.get(p.id).hora) : abs(p.fecha, p.hora));

    // Dependencias entre rondas / cruces: quien alimenta a un partido juega antes; el que sigue, después
    const relacionados = await m.TorneoPartido.findAll({
      where: { torneo_id: torneo.id, [Op.or]: [{ siguiente_partido_id: ids }, { perdedor_partido_id: ids }, { id: [A.siguiente_partido_id, A.perdedor_partido_id, B.siguiente_partido_id, B.perdedor_partido_id].filter(Boolean) }] },
      transaction: t,
    });
    for (const p of [A, B]) {
      const yo = absNuevo(p);
      for (const r of relacionados) {
        const ra = absNuevo(r);   // si r es el otro partido del intercambio, ya cuenta con su posición nueva
        if (ra == null) continue;
        const meAlimenta = r.siguiente_partido_id === p.id || r.perdedor_partido_id === p.id;
        const loAlimento = p.siguiente_partido_id === r.id || p.perdedor_partido_id === r.id;
        if (meAlimenta && ra + dur > yo) throw httpError(409, 'Ese intercambio pone un partido antes de que terminen los partidos que definen a sus parejas.', { codigo: 'DEPENDENCIA' });
        if (loAlimento && yo + dur > ra) throw httpError(409, 'Ese intercambio pone un partido después del partido de la ronda siguiente que depende de él.', { codigo: 'DEPENDENCIA' });
      }
    }
    // Una pareja no puede jugar dos partidos a la vez
    for (const p of [A, B]) {
      const parejas = [p.pareja1_id, p.pareja2_id].filter(Boolean);
      if (!parejas.length) continue;
      const yo = absNuevo(p);
      const otros = await m.TorneoPartido.findAll({
        where: { torneo_id: torneo.id, id: { [Op.notIn]: ids }, fecha: { [Op.ne]: null }, [Op.or]: [{ pareja1_id: parejas }, { pareja2_id: parejas }] },
        attributes: ['id', 'fecha', 'hora'], transaction: t,
      });
      const choca = otros.some(o => { const oa = abs(o.fecha, o.hora); return oa != null && oa < yo + dur && yo < oa + dur; });
      // El otro partido del intercambio también cuenta si comparten pareja
      const q = p === A ? B : A;
      const compartida = [q.pareja1_id, q.pareja2_id].some(x => x && parejas.includes(x)) && Math.abs(absNuevo(q) - yo) < dur;
      if (choca || compartida) throw httpError(409, 'Con ese intercambio una pareja quedaría jugando dos partidos al mismo tiempo.', { codigo: 'PAREJA_OCUPADA' });
    }

    // Aplicar y auditar (mismo registro que la reprogramación manual)
    for (const p of [A, B]) {
      const antes = { fecha: p.fecha, hora: p.hora, field_id: p.field_id, estado: p.estado };
      const n = nuevo.get(p.id);
      await p.update({ ...n }, { transaction: t });
      await m.TorneoReprogramacion.create({
        partido_id: p.id, torneo_id: torneo.id,
        old_fecha: antes.fecha, old_hora: antes.hora, old_field_id: antes.field_id, old_estado: antes.estado,
        new_fecha: n.fecha, new_hora: n.hora, new_field_id: n.field_id, new_estado: p.estado,
        motivo: `Intercambio en la grilla (partido #${p.id === A.id ? B.id : A.id})`, usuario_id: usuario.id || null, usuario: usuario.nombre || null,
      }, { transaction: t });
    }
    // Numeración de las zonas afectadas (P1, P2, …): se recalcula según la nueva programación real.
    // No es una restricción: las dependencias deportivas reales (ganador/perdedor) ya se validaron arriba.
    const zonas = [...new Set([A, B].filter(p => p.ronda === 'zona' && p.zona_id).map(p => p.zona_id))];
    if (zonas.length) {
      const iCancha = new Map((await canchasDe(torneo)).map((c, i) => [c.field_id, i]));
      for (const zonaId of zonas) renumeradas.push(...await renumerarZona(zonaId, iCancha, t));
    }
    await svc().sincronizarAgenda(torneo, t);
    resultado = { a: A.id, b: B.id, renumerados: renumeradas };
  }); } catch (err) {
    // Transacción revertida completa: nada quedó a medias. Los rechazos de validación (4xx) no son fallas.
    if (!err.status || err.status >= 500) console.error(`[torneos] grilla · torneo ${torneo.id} · intercambio ${ids.join(' ↔ ')} falló:`, err);
    throw err;
  }
  console.log(`[torneos] grilla · torneo ${torneo.id} · intercambio partidos ${ids.join(' ↔ ')} · ${usuario.nombre || '?'}`);
  return { ok: true, intercambio: resultado, grilla: await grilla(await m.Torneo.findByPk(torneo.id)) };
}

/** Siguiente partido habilitado de una cancha (sin terminar, sin iniciar, con las dos parejas y libres). */
async function siguienteDe(torneo, fieldId, transaction) {
  const columna = await m.TorneoPartido.findAll({
    where: { torneo_id: torneo.id, field_id: fieldId, es_bye: false, estado: { [Op.notIn]: FINALES }, iniciado_at: null, fecha: { [Op.ne]: null } },
    order: [['fecha', 'ASC'], ['hora', 'ASC']], transaction,
  });
  const ocupadas = new Set((await m.TorneoPartido.findAll({
    where: { torneo_id: torneo.id, iniciado_at: { [Op.ne]: null }, estado: { [Op.notIn]: FINALES } }, attributes: ['pareja1_id', 'pareja2_id'], transaction,
  })).flatMap(p => [p.pareja1_id, p.pareja2_id]).filter(Boolean));
  return columna.find(p => habilitado(p) && !ocupadas.has(p.pareja1_id) && !ocupadas.has(p.pareja2_id)) || null;
}

/** Arranca el siguiente partido de UNA cancha libre (acción explícita). @returns partido iniciado o null */
async function arrancarCancha(torneo, fieldId, transaction) {
  const ocupada = await m.TorneoPartido.findOne({ where: { torneo_id: torneo.id, field_id: fieldId, iniciado_at: { [Op.ne]: null }, estado: { [Op.notIn]: FINALES } }, transaction, lock: transaction.LOCK.UPDATE });
  if (ocupada) return { ocupada };
  const sig = await siguienteDe(torneo, fieldId, transaction);
  if (!sig) return { partido: null };
  await m.TorneoPartido.update({ iniciado_at: new Date() }, { where: { id: sig.id, iniciado_at: null }, transaction });
  return { partido: sig };
}

/**
 * INICIAR TORNEO (idempotente): valida canchas y orden de juego, marca el torneo iniciado y arranca un
 * partido por cancha (el primero habilitado de cada una). Pulsarlo de nuevo no reinicia nada.
 */
async function iniciarTorneo(torneo, { usuario = {} } = {}) {
  let iniciados = [];
  let yaIniciado = false;
  await m.sequelize.transaction(async (t) => {
    const tr = await m.Torneo.findByPk(torneo.id, { lock: t.LOCK.UPDATE, transaction: t });
    if (['cancelado', 'finalizado'].includes(tr.estado)) throw httpError(409, `El torneo está ${tr.estado}.`);
    if (tr.iniciado_at) { yaIniciado = true; return; }
    const canchas = await canchasDe(tr, t);
    if (!canchas.length) throw httpError(409, 'Asigná canchas al torneo antes de iniciarlo.');
    const programados = await m.TorneoPartido.count({ where: { torneo_id: tr.id, es_bye: false, fecha: { [Op.ne]: null }, field_id: { [Op.ne]: null }, estado: { [Op.notIn]: FINALES } }, transaction: t });
    if (!programados) throw httpError(409, 'No hay orden de juego: armá las zonas (o programá los partidos) antes de iniciar el torneo.');
    await tr.update({ iniciado_at: new Date(), iniciado_por: usuario.nombre || null }, { transaction: t });
    for (const c of canchas) {
      const r = await arrancarCancha(tr, c.field_id, t);
      if (r.partido) iniciados.push(r.partido.id);
    }
  });
  console.log(`[torneos] grilla · torneo ${torneo.id} ${yaIniciado ? 'ya estaba iniciado (sin cambios)' : `INICIADO · ${iniciados.length} partido(s) en curso`} · ${usuario.nombre || '?'}`);
  return { ok: true, ya_iniciado: yaIniciado, iniciados, grilla: await grilla(await m.Torneo.findByPk(torneo.id)) };
}

/** Cancha libre → iniciar su siguiente partido habilitado (acción explícita y autorizada). */
async function iniciarSiguiente(torneo, fieldId, { usuario = {} } = {}) {
  let r;
  await m.sequelize.transaction(async (t) => {
    const tr = await m.Torneo.findByPk(torneo.id, { lock: t.LOCK.UPDATE, transaction: t });
    if (!tr.iniciado_at) throw httpError(409, 'Primero iniciá el torneo.');
    const cedida = await m.TorneoCancha.findOne({ where: { torneo_id: tr.id, field_id: Number(fieldId) }, transaction: t });
    if (!cedida) throw httpError(404, 'Esa cancha no está cedida al torneo.');
    r = await arrancarCancha(tr, Number(fieldId), t);
  });
  if (r.ocupada) throw httpError(409, 'Esa cancha tiene un partido EN CURSO: cargá su resultado para liberarla.', { codigo: 'CANCHA_OCUPADA' });
  if (!r.partido) throw httpError(409, 'No hay partidos habilitados para esa cancha (pendientes de resultados anteriores, o parejas jugando en otra cancha).', { codigo: 'SIN_PARTIDOS' });
  console.log(`[torneos] grilla · torneo ${torneo.id} · cancha ${fieldId}: inicia partido ${r.partido.id} · ${usuario.nombre || '?'}`);
  return { ok: true, iniciado: r.partido.id, grilla: await grilla(await m.Torneo.findByPk(torneo.id)) };
}

module.exports = { grilla, intercambiar, iniciarTorneo, iniciarSiguiente };
