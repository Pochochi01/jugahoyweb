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
 *   mover(partido, slot) lleva un partido a un slot VACÍO (cancha + día + hora)
 *   iniciarTorneo()      idempotente: marca el torneo iniciado y arranca un partido por cancha
 *   iniciarSiguiente()   cancha libre → arranca su siguiente partido habilitado (acción explícita)
 */
const { Op } = require('sequelize');
const m = require('../../models');
const fx = require('./fixtureService');
const dv = require('./divisiones');
const notifier = require('./torneoNotifier');
const visibilidad = require('./visibilidad');
const fmt = require('./formatoPartido');

const httpError = (status, message, extra) => Object.assign(new Error(message), { status }, extra);
const svc = () => require('./torneoService');
const FINALES = ['jugado', 'walkover'];
const finalizado = (p) => FINALES.includes(p.estado);
const enCurso = (p) => Boolean(p.iniciado_at) && !finalizado(p);
const habilitado = (p) => Boolean(p.pareja1_id && p.pareja2_id) && !p.es_bye;
const h5 = (h) => String(h || '').slice(0, 5);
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
  { model: m.TorneoResultado, as: 'resultado', attributes: ['sets', 'tie_breaks', 'ganador_id', 'is_walkover'] },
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
  const numero = new Map(programados.map((p, i) => [p.id, i + 1]));

  // ── Slots: TODOS los turnos posibles (canchas cedidas × franjas × duración del partido) ──
  // base     = turnos dentro de la disponibilidad cedida (fx.generarSlots, la misma que arma el fixture)
  // libres   = base sin la ocupación ajena (reservas, clases, otros torneos) → lo demás es BLOQUEADO
  const dur = Number(torneo.duracion_partido) || 90;
  const abs = absDe(torneo);
  const cedidas = await m.TorneoCancha.findAll({ where: { torneo_id: torneo.id } });
  const kSlot = (f, fecha, hora) => `${f}|${fecha}|${h5(hora)}`;
  const base = fx.generarSlots(cedidas, torneo, []);
  const enBase = new Set(base.map(x => kSlot(x.field_id, x.fecha, x.hora)));
  const libresExt = new Set(fx.generarSlots(cedidas, torneo, await svc().ocupacionExterna(torneo, cedidas)).map(x => kSlot(x.field_id, x.fecha, x.hora)));
  // Ocupación propia: TODOS los partidos programados del torneo (también los de divisiones ocultas)
  const propios = (await m.TorneoPartido.findAll({ where: { torneo_id: torneo.id, es_bye: false, fecha: { [Op.ne]: null }, field_id: { [Op.ne]: null } }, attributes: ['id', 'field_id', 'fecha', 'hora'], raw: true }))
    .map(p => ({ id: p.id, field_id: p.field_id, ini: abs(p.fecha, p.hora) }));
  // Filas = horarios de los slots + horarios de partidos programados fuera de la grilla teórica
  const claves = [...new Set([...base.map(x => `${x.fecha} ${h5(x.hora)}`), ...programados.map(p => `${p.fecha} ${h5(p.hora)}`)])].sort();
  const enCelda = new Map(programados.map(p => [kSlot(p.field_id, p.fecha, p.hora), p]));
  const estadoSlot = (fieldId, fecha, hora) => {
    const t = abs(fecha, hora);
    const occ = propios.find(o => o.field_id === fieldId && o.ini < t + dur && t < o.ini + dur);
    if (occ) return { estado: 'ocupado', partido_id: occ.id, partido_numero: numero.get(occ.id) || null };
    const k = kSlot(fieldId, fecha, hora);
    if (!enBase.has(k)) return { estado: 'no_disponible' };
    return { estado: libresExt.has(k) ? 'libre' : 'bloqueado' };
  };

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
      orden: p.fecha && p.hora ? claves.indexOf(`${p.fecha} ${h5(p.hora)}`) + 1 : null,
      pareja1: par(p.pareja1), pareja2: par(p.pareja2),
      division: dv.nombreDivision(p.categoria_id || torneo.categoria, p.genero || torneo.genero, personalizados.get(dv.clave(p.categoria_id || torneo.categoria, p.genero || torneo.genero))), division_clave: dv.clave(p.categoria_id || torneo.categoria, p.genero || torneo.genero),
      division_color: colorDe.get(dv.clave(p.categoria_id || torneo.categoria, p.genero || torneo.genero)) ?? 0,
      instancia: p.ronda === 'zona' ? `${p.zona?.nombre || 'Zona'} · P${p.orden}` : RONDA[p.ronda] || p.ronda,
      // Para el modal de resultado (mismo formato que el fixture)
      ronda: p.ronda, zona: p.zona?.nombre || null, orden_zona: p.orden,
      compensatorio: Boolean(p.compensatorio), puntua_pareja1: p.puntua_pareja1 !== false, puntua_pareja2: p.puntua_pareja2 !== false,
      iniciado_at: p.iniciado_at,
      // Resultado (solo lectura): sets desde el punto de vista de pareja1; ganador 1 / 2
      resultado: p.resultado ? {
        sets: p.resultado.sets, tie_breaks: p.resultado.tie_breaks || null, walkover: Boolean(p.resultado.is_walkover),
        ganador: p.resultado.ganador_id == null ? null : p.resultado.ganador_id === p.pareja1_id ? 1 : 2,
      } : null,
      // Bloqueado para intercambiar: finalizado o en curso
      intercambiable: !finalizado(p) && !enCurso(p),
    };
  };
  const porId = new Map(programados.map(p => [p.id, serial(p)]));
  const ordenes = claves.map((k, i) => {
    const [fecha, hora] = k.split(' ');
    const celdas = canchas.map(c => {
      const p = enCelda.get(kSlot(c.field_id, fecha, hora));
      return { field_id: c.field_id, fecha, hora, partido: (p && porId.get(p.id)) || null, slot: estadoSlot(c.field_id, fecha, hora) };
    });
    return { orden: i + 1, fecha, hora, celdas, con_partidos: celdas.some(c => c.partido) };
  });
  const enGrilla = ordenes.flatMap(o => o.celdas).filter(c => enBase.has(kSlot(c.field_id, c.fecha, c.hora)));
  const cuenta = (e) => enGrilla.filter(c => c.slot.estado === e).length;
  return {
    torneo: { id: torneo.id, nombre: torneo.nombre, iniciado_at: torneo.iniciado_at, iniciado_por: torneo.iniciado_por },
    canchas,
    ordenes,
    duracion_partido: dur,
    sin_programar: partidos.filter(p => !(p.fecha && p.hora && p.field_id)).map(serial),
    en_curso: canchas.map(c => ({ field_id: c.field_id, cancha: c.nombre, partido: porId.get(enCursoPorCancha.get(c.field_id)) || null })),
    proximos: canchas.map(c => ({ field_id: c.field_id, cancha: c.nombre, partido: porId.get(proximoPorCancha.get(c.field_id)) || null })),
    totales: { partidos: partidos.length, finalizados: partidos.filter(finalizado).length, en_curso: partidos.filter(enCurso).length },
    slots: { total: enGrilla.length, libres: cuenta('libre'), ocupados: cuenta('ocupado'), bloqueados: cuenta('bloqueado') },
  };
}

/**
 * Vista PÚBLICA (sin login) de la grilla: misma fuente de datos que la administración, pero con
 * LISTA BLANCA de campos. No expone estados de slots ajenos (reservas, clases, otros torneos),
 * usuarios que iniciaron el torneo, ids internos de jugadores ni datos de contacto.
 * Las divisiones ocultas (menos de 3 inscripciones) nunca se incluyen.
 */
async function grillaPublica(torneo) {
  const g = await grilla(torneo);
  const P = (p) => p && ({
    id: p.id, numero: p.numero, estado: p.estado, cancha: p.cancha, field_id: p.field_id, fecha: p.fecha, hora: p.hora,
    pareja1: p.pareja1, pareja2: p.pareja2, division: p.division, division_color: p.division_color,
    instancia: p.instancia, resultado: p.resultado,
  });
  return {
    torneo: { id: g.torneo.id, nombre: g.torneo.nombre, iniciado: Boolean(g.torneo.iniciado_at) },
    canchas: g.canchas.map(c => ({ field_id: c.field_id, nombre: c.nombre })),
    // Solo horarios con partidos: los turnos vacíos revelarían la ocupación del complejo
    ordenes: g.ordenes.filter(o => o.con_partidos).map(o => ({
      orden: o.orden, fecha: o.fecha, hora: o.hora, celdas: o.celdas.map(c => ({ field_id: c.field_id, partido: P(c.partido) })),
    })),
    en_curso: g.en_curso.map(x => ({ cancha: x.cancha, partido: P(x.partido) })),
    proximos: g.proximos.map(x => ({ cancha: x.cancha, partido: P(x.partido) })),
    totales: g.totales,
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

/**
 * Dependencias deportivas (ganador/perdedor): quien alimenta a un partido juega antes (con su duración);
 * el partido que sigue, después. `nuevo` = Map(id → {fecha, hora}) con las posiciones propuestas.
 */
async function validarDependencias(torneo, movidos, nuevo, t) {
  const dur = Number(torneo.duracion_partido) || 90;
  const abs = absDe(torneo);
  const ids = movidos.map(p => p.id);
  const absNuevo = (p) => (nuevo.has(p.id) ? abs(nuevo.get(p.id).fecha, nuevo.get(p.id).hora) : abs(p.fecha, p.hora));
  const relacionados = await m.TorneoPartido.findAll({
    where: { torneo_id: torneo.id, [Op.or]: [{ siguiente_partido_id: ids }, { perdedor_partido_id: ids }, { id: movidos.flatMap(p => [p.siguiente_partido_id, p.perdedor_partido_id]).filter(Boolean) }] },
    transaction: t,
  });
  for (const p of movidos) {
    const yo = absNuevo(p);
    for (const r of relacionados) {
      const ra = absNuevo(r);   // si r también se mueve, ya cuenta con su posición nueva
      if (ra == null) continue;
      const meAlimenta = r.siguiente_partido_id === p.id || r.perdedor_partido_id === p.id;
      const loAlimento = p.siguiente_partido_id === r.id || p.perdedor_partido_id === r.id;
      if (meAlimenta && ra + dur > yo) throw httpError(409, 'Ese cambio pone un partido antes de que terminen los partidos que definen a sus parejas.', { codigo: 'DEPENDENCIA' });
      if (loAlimento && yo + dur > ra) throw httpError(409, 'Ese cambio pone un partido después del partido de la ronda siguiente que depende de él.', { codigo: 'DEPENDENCIA' });
    }
  }
}

/** Clave de posición: para detectar que otro administrador movió un partido mientras tanto. */
const pos = (p) => `${p.field_id ?? ''}|${p.fecha ?? ''}|${h5(p.hora)}`;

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
    // Lock del torneo: serializa intercambios / movimientos simultáneos de distintos administradores
    await m.Torneo.findByPk(torneo.id, { lock: t.LOCK.UPDATE, transaction: t });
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

    await validarDependencias(torneo, [A, B], nuevo, t);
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

/**
 * MOVER un partido a un slot (cancha + día + hora) VACÍO de la grilla. Atómico, con lock del torneo y del partido.
 * Valida: partido del torneo, no finalizado ni en curso, posición vista (concurrencia), permisos granulares de
 * día / hora / cancha, cancha cedida, slot dentro de la franja y sin ocupación ajena, slot libre en el torneo,
 * dependencias deportivas y que ninguna pareja juegue a la vez (con el descanso mínimo).
 * Recalcula la numeración P1, P2… de su zona y re-escribe la agenda general (libera el slot anterior).
 * @param {{ partido_id, field_id, fecha, hora, posicion?: {field_id, fecha, hora} }} body
 */
async function mover(torneo, body = {}, { usuario = {}, puede = () => true } = {}) {
  const id = Number(body.partido_id);
  const fieldId = Number(body.field_id);
  const fecha = String(body.fecha || '');
  const hora = h5(body.hora);
  if (!Number.isInteger(id)) throw httpError(400, 'Elegí el partido a mover.');
  if (!Number.isInteger(fieldId) || fieldId <= 0) throw httpError(400, 'Elegí la cancha.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) throw httpError(400, 'Día u horario inválido.');
  if (fecha < torneo.fecha_inicio || fecha > torneo.fecha_fin) throw httpError(400, `La fecha debe estar entre el ${torneo.fecha_inicio} y el ${torneo.fecha_fin}.`);
  const dur = Number(torneo.duracion_partido) || 90;
  const desc = Number(torneo.descanso_minimo) || 0;
  const abs = absDe(torneo);
  let resultado;
  const renumeradas = [];
  try {
    await m.sequelize.transaction(async (t) => {
      const tr = await m.Torneo.findByPk(torneo.id, { lock: t.LOCK.UPDATE, transaction: t });
      if (['finalizado', 'cancelado'].includes(tr.estado)) throw httpError(409, `El torneo está ${tr.estado}.`);
      const p = await m.TorneoPartido.findOne({ where: { id, torneo_id: torneo.id }, lock: t.LOCK.UPDATE, transaction: t });
      if (!p) throw httpError(404, 'Partido no encontrado en este torneo.');
      if (p.es_bye) throw httpError(400, 'Un BYE no está en la grilla.');
      if (finalizado(p)) throw httpError(409, 'Un partido finalizado no se puede mover.', { codigo: 'FINALIZADO' });
      if (enCurso(p)) throw httpError(409, 'Un partido EN CURSO no se puede mover.', { codigo: 'EN_CURSO' });
      if (body.posicion && pos(body.posicion) !== pos(p)) throw httpError(409, 'Otro administrador cambió ese partido mientras tanto: se actualizó la grilla, volvé a intentarlo.', { codigo: 'CONFLICTO' });
      if (p.field_id === fieldId && p.fecha === fecha && h5(p.hora) === hora) throw httpError(400, 'No hay cambios: es el mismo día, horario y cancha.');
      // Permisos granulares (los mismos de la reprogramación manual)
      const faltan = [
        p.fecha !== fecha && 'tournament.match.change_date',
        h5(p.hora) !== hora && 'tournament.match.change_time',
        p.field_id !== fieldId && 'tournament.match.change_court',
      ].filter(Boolean).filter(x => !puede(x));
      if (faltan.length) throw httpError(403, 'No tenés permiso para ese cambio de día, horario o cancha.', { permisos: faltan });

      const cedida = await m.TorneoCancha.findOne({ where: { torneo_id: torneo.id, field_id: fieldId }, transaction: t });
      if (!cedida) throw httpError(409, 'Esa cancha no está cedida al torneo.', { codigo: 'CANCHA_NO_CEDIDA' });
      const slot = (await svc().slotsDisponibles(tr)).find(x => x.field_id === fieldId && x.fecha === fecha && x.hora === hora);
      if (!slot) throw httpError(409, 'Ese horario no está disponible en la cancha: está fuera de la franja del torneo o lo ocupa una reserva, clase u otro torneo.', { codigo: 'SLOT_NO_DISPONIBLE' });
      const yo = slot.abs;
      const otros = await m.TorneoPartido.findAll({ where: { torneo_id: torneo.id, id: { [Op.ne]: p.id }, es_bye: false, fecha: { [Op.ne]: null } }, attributes: ['id', 'field_id', 'fecha', 'hora', 'pareja1_id', 'pareja2_id'], transaction: t });
      const solapa = (o, margen = 0) => { const oa = abs(o.fecha, o.hora); return oa != null && oa < yo + dur + margen && yo < oa + dur + margen; };
      if (otros.some(o => o.field_id === fieldId && solapa(o))) throw httpError(409, 'Ese slot ya está ocupado por otro partido del torneo.', { codigo: 'SLOT_OCUPADO' });
      await validarDependencias(torneo, [p], new Map([[p.id, { fecha, hora }]]), t);
      const parejas = [p.pareja1_id, p.pareja2_id].filter(Boolean);
      if (otros.some(o => [o.pareja1_id, o.pareja2_id].some(x => x && parejas.includes(x)) && solapa(o, desc))) {
        throw httpError(409, `Una de las parejas ya juega en ese horario${desc ? ` (o sin el descanso mínimo de ${desc} min)` : ''}.`, { codigo: 'PAREJA_OCUPADA' });
      }
      const prefs = await m.TorneoPareja.findAll({ where: { id: parejas }, transaction: t });
      const antes = { fecha: p.fecha, hora: p.hora, field_id: p.field_id, estado: p.estado };
      const n = { field_id: fieldId, fecha, hora, estado: 'programado', fuera_preferencia: !prefs.every(x => fx.encajaPreferencia(x, slot)) };
      await p.update(n, { transaction: t });
      await m.TorneoReprogramacion.create({
        partido_id: p.id, torneo_id: torneo.id,
        old_fecha: antes.fecha, old_hora: antes.hora, old_field_id: antes.field_id, old_estado: antes.estado,
        new_fecha: fecha, new_hora: hora, new_field_id: fieldId, new_estado: 'programado',
        motivo: 'Movido a un slot libre en la grilla', usuario_id: usuario.id || null, usuario: usuario.nombre || null,
      }, { transaction: t });
      if (p.ronda === 'zona' && p.zona_id) {
        const iCancha = new Map((await canchasDe(torneo, t)).map((c, i) => [c.field_id, i]));
        renumeradas.push(...await renumerarZona(p.zona_id, iCancha, t));
      }
      await svc().sincronizarAgenda(tr, t);   // libera el turno anterior y ocupa el nuevo en la agenda general
      resultado = { partido_id: p.id, antes: { ...antes, hora: h5(antes.hora) }, despues: { field_id: fieldId, fecha, hora }, fuera_preferencia: n.fuera_preferencia, renumerados: renumeradas };
    });
  } catch (err) {
    if (!err.status || err.status >= 500) console.error(`[torneos] grilla · torneo ${torneo.id} · mover partido ${id} falló:`, err);
    throw err;
  }
  console.log(`[torneos] grilla · torneo ${torneo.id} · partido ${id} movido → cancha ${fieldId} ${fecha} ${hora} · ${usuario.nombre || '?'}`);
  return { ok: true, movimiento: resultado, grilla: await grilla(await m.Torneo.findByPk(torneo.id)) };
}

/**
 * OPTIMIZAR la grilla: re-distribuye los partidos de ZONA que todavía se pueden mover (no finalizados ni en
 * curso; programados o sin programar) para ocupar los slots más tempranos de forma correlativa, con el mismo
 * algoritmo que arma el fixture (fx.programar, slot por slot). Quedan FIJOS: finalizados, en curso y partidos
 * de llave (sus horarios y sus parejas se respetan). Respeta descanso mínimo, preferencias, dependencias,
 * orden de zona en relámpago y ocupación ajena. Si el torneo ya arrancó, nada se programa antes del último
 * partido iniciado.
 * Nunca deja sin horario a un partido que lo tenía, y solo aplica si el resultado mejora (más partidos
 * programados o termina antes / más compacto). aplicar=false → solo vista previa.
 */
async function optimizar(torneo, { aplicar = false, usuario = {} } = {}) {
  const plan = async (t) => {
    const tr = await m.Torneo.findByPk(torneo.id, { ...(t && { lock: t.LOCK.UPDATE, transaction: t }) });
    if (['finalizado', 'cancelado'].includes(tr.estado)) throw httpError(409, `El torneo está ${tr.estado}.`);
    const dur = Number(tr.duracion_partido) || 90;
    const desc = Number(tr.descanso_minimo) || 0;
    const abs = absDe(tr);
    const slots = await svc().slotsDisponibles(tr);
    const todos = await m.TorneoPartido.findAll({ where: { torneo_id: tr.id, es_bye: false }, transaction: t, ...(t && { lock: t.LOCK.UPDATE }) });
    const movible = (p) => p.ronda === 'zona' && !finalizado(p) && !enCurso(p);
    const prog = (p) => Boolean(p.fecha && p.hora && p.field_id);
    const fijos = todos.filter(p => !movible(p) && prog(p));
    const movibles = todos.filter(movible);
    // Slots tomados por partidos fijos (aunque estén fuera de la grilla teórica) y agenda de sus parejas
    const usados = new Set(slots.filter(x => fijos.some(f => f.field_id === x.field_id && abs(f.fecha, f.hora) < x.abs + x.dur && x.abs < abs(f.fecha, f.hora) + dur)).map(x => `${x.field_id}|${x.abs}`));
    const agenda = new Map();
    for (const f of fijos) for (const pid of [f.pareja1_id, f.pareja2_id].filter(Boolean)) {
      if (!agenda.has(pid)) agenda.set(pid, []);
      agenda.get(pid).push([abs(f.fecha, f.hora), abs(f.fecha, f.hora) + dur]);
    }
    const iniciados = todos.filter(p => prog(p) && (enCurso(p) || finalizado(p)) && tr.iniciado_at).map(p => abs(p.fecha, p.hora));
    const minAbs = iniciados.length ? Math.max(...iniciados) : 0;
    const alimentan = (p) => todos.filter(q => q.siguiente_partido_id === p.id || q.perdedor_partido_id === p.id);
    const cruces = movibles.map(p => ({
      key: p.id, zona_id: p.zona_id, orden: p.orden, pareja1_id: p.pareja1_id, pareja2_id: p.pareja2_id,
      despuesDe: alimentan(p).filter(movible).map(q => q.id),
      // Alimentado por un partido fijo (ya jugado / en curso): después de que termine
      minFijo: Math.max(0, ...alimentan(p).filter(q => !movible(q) && prog(q)).map(q => abs(q.fecha, q.hora) + dur + desc)),
    }));
    const relampago = fmt.esRelampago(tr);
    const lista = relampago ? fx.ordenSecuencial(cruces) : [...cruces].sort((a, b) => a.despuesDe.length - b.despuesDe.length || a.zona_id - b.zona_id || a.orden - b.orden);
    const parejas = new Map((await m.TorneoPareja.findAll({ where: { torneo_id: tr.id }, transaction: t })).map(x => [x.id, x]));
    const asign = fx.programar(lista, slots, parejas, { descanso: desc, usados, agenda, minAbs, secuencial: relampago, minDe: (c) => c.minFijo });

    // Medición: programados, fin del último partido y suma de inicios (menor = más compacto)
    const medir = (pos) => {
      const xs = movibles.map(pos).filter(Boolean);
      return { programados: xs.length, fin: Math.max(0, ...xs.map(x => x.abs + dur)), suma: xs.reduce((a, x) => a + x.abs, 0) };
    };
    const actual = medir(p => (prog(p) ? { abs: abs(p.fecha, p.hora) } : null));
    const nuevo = medir(p => asign.get(p.id) || null);
    const perderia = movibles.filter(p => prog(p) && !asign.get(p.id));
    const mejora = !perderia.length && (nuevo.programados > actual.programados || (nuevo.programados === actual.programados && (nuevo.fin < actual.fin || (nuevo.fin === actual.fin && nuevo.suma < actual.suma))));
    const cambios = mejora ? movibles.map(p => ({ p, a: asign.get(p.id) })).filter(({ p, a }) => a && !(a.field_id === p.field_id && a.fecha === p.fecha && a.hora === h5(p.hora))) : [];
    const finTxt = (x) => { if (!x) return null; const d = fx.diasEntre(tr.fecha_inicio, tr.fecha_fin)[Math.floor(x / 1440)]; return `${d} ${fx.toHHMM(x % 1440)}`; };
    return {
      tr, dur, cambios, mejora,
      resumen: {
        mejora, cambios: cambios.length,
        antes: { programados: actual.programados, termina: finTxt(actual.fin) },
        despues: mejora ? { programados: nuevo.programados, termina: finTxt(nuevo.fin) } : null,
        sin_programar: mejora ? movibles.filter(p => !asign.get(p.id)).length : movibles.filter(p => !prog(p)).length,
        motivo: mejora ? null : perderia.length ? 'Optimizar dejaría partidos sin horario: no se cambia nada.' : 'La grilla ya está optimizada: no hay una distribución más compacta posible con las restricciones actuales.',
      },
    };
  };

  if (!aplicar) { const { resumen } = await plan(null); return { ok: true, vista_previa: true, ...resumen }; }
  let resumen;
  const renumeradas = [];
  try {
    await m.sequelize.transaction(async (t) => {
      const r = await plan(t);
      resumen = r.resumen;
      if (!r.cambios.length) return;
      const parejas = new Map((await m.TorneoPareja.findAll({ where: { torneo_id: torneo.id }, transaction: t })).map(x => [x.id, x]));
      const zonas = new Set();
      for (const { p, a } of r.cambios) {
        const antes = { fecha: p.fecha, hora: p.hora, field_id: p.field_id, estado: p.estado };
        const slot = { fecha: a.fecha, hora: a.hora, dur: r.dur };
        const fuera = ![p.pareja1_id, p.pareja2_id].filter(Boolean).every(id => fx.encajaPreferencia(parejas.get(id), slot));
        await p.update({ field_id: a.field_id, fecha: a.fecha, hora: a.hora, estado: 'programado', fuera_preferencia: fuera }, { transaction: t });
        await m.TorneoReprogramacion.create({
          partido_id: p.id, torneo_id: torneo.id,
          old_fecha: antes.fecha, old_hora: antes.hora, old_field_id: antes.field_id, old_estado: antes.estado,
          new_fecha: a.fecha, new_hora: a.hora, new_field_id: a.field_id, new_estado: 'programado',
          motivo: 'Optimización automática de la grilla', usuario_id: usuario.id || null, usuario: usuario.nombre || null,
        }, { transaction: t });
        if (p.zona_id) zonas.add(p.zona_id);
      }
      const iCancha = new Map((await canchasDe(torneo, t)).map((c, i) => [c.field_id, i]));
      for (const z of zonas) renumeradas.push(...await renumerarZona(z, iCancha, t));
      await svc().sincronizarAgenda(r.tr, t);
    });
  } catch (err) {
    if (!err.status || err.status >= 500) console.error(`[torneos] grilla · torneo ${torneo.id} · optimizar falló:`, err);
    throw err;
  }
  console.log(`[torneos] grilla · torneo ${torneo.id} · optimizada: ${resumen.cambios} partido(s) movidos · ${usuario.nombre || '?'}`);
  return { ok: true, ...resumen, renumerados: renumeradas, grilla: await grilla(await m.Torneo.findByPk(torneo.id)) };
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
    await require('./inscripcionesService').auditar(tr, { accion: 'torneo_iniciado', detalle: { estado_anterior: 'sin_iniciar', estado_nuevo: 'iniciado', partidos_en_curso: iniciados }, usuario: { id: typeof usuario.id === 'number' ? usuario.id : null, nombre: usuario.nombre || null } }, t);
  });
  console.log(`[torneos] grilla · torneo ${torneo.id} ${yaIniciado ? 'ya estaba iniciado (sin cambios)' : `INICIADO · ${iniciados.length} partido(s) en curso`} · ${usuario.nombre || '?'}`);
  return { ok: true, ya_iniciado: yaIniciado, iniciados, grilla: await grilla(await m.Torneo.findByPk(torneo.id)) };
}

/**
 * VOLVER A "SIN INICIAR" (corrección de un inicio por error). Solo revierte lo que hizo "Iniciar torneo":
 *  - torneos.iniciado_at / iniciado_por → NULL
 *  - los partidos EN CURSO sin resultado (los arrancó el inicio o "Iniciar siguiente" y no se jugaron) → iniciado_at NULL
 * No toca zonas, parejas, partidos, horarios, canchas, enfrentamientos, resultados ni clasificaciones. Los partidos
 * jugados conservan su resultado y siguen protegidos por las validaciones de siempre (editor de enfrentamientos,
 * resultados, intercambios): el estado del torneo no las saltea. aplicar=false → vista previa con advertencias.
 */
async function desiniciarTorneo(torneo, { usuario = {}, aplicar = false } = {}) {
  const run = async (t) => {
    const tr = await m.Torneo.findByPk(torneo.id, { transaction: t, ...(t && { lock: t.LOCK.UPDATE }) });
    if (['cancelado', 'finalizado'].includes(tr.estado)) throw httpError(409, `El torneo está ${tr.estado}.`);
    if (!tr.iniciado_at) return { ok: true, ya_sin_iniciar: true, en_curso: [], jugados: 0, advertencias: [] };
    const todos = await m.TorneoPartido.findAll({ where: { torneo_id: tr.id, es_bye: false }, include: [{ model: m.TorneoResultado, as: 'resultado', required: false }], transaction: t, ...(t && { lock: t.LOCK.UPDATE }) });
    const enCurso = todos.filter(p => p.iniciado_at && !finalizado(p) && !p.resultado);
    const jugados = todos.filter(p => finalizado(p) || p.resultado);
    const llaveJugada = jugados.filter(p => p.ronda !== 'zona').length;
    const advertencias = [];
    if (enCurso.length) advertencias.push(`${enCurso.length} partido(s) EN CURSO sin resultado vuelven a "programado" (conservan día, hora y cancha).`);
    if (jugados.length) advertencias.push(`Hay ${jugados.length} partido(s) con resultado${llaveJugada ? ` (${llaveJugada} de llave)` : ''}: se conservan y siguen protegidos; solo se podrán corregir los enfrentamientos que todavía no se disputaron.`);
    const resumen = {
      estado_anterior: 'iniciado', estado_nuevo: 'sin_iniciar', iniciado_at: tr.iniciado_at, iniciado_por: tr.iniciado_por,
      en_curso: enCurso.map(p => ({ id: p.id, ronda: p.ronda, orden: p.orden, field_id: p.field_id, fecha: p.fecha, hora: h5(p.hora) })),
      jugados: jugados.length, advertencias,
    };
    if (!aplicar) return { vista_previa: true, ...resumen };
    await tr.update({ iniciado_at: null, iniciado_por: null }, { transaction: t });
    if (enCurso.length) await m.TorneoPartido.update({ iniciado_at: null }, { where: { id: enCurso.map(p => p.id), estado: { [Op.notIn]: FINALES } }, transaction: t });
    await require('./inscripcionesService').auditar(tr, {
      accion: 'torneo_sin_iniciar',
      detalle: { estado_anterior: 'iniciado', estado_nuevo: 'sin_iniciar', iniciado_at: resumen.iniciado_at, iniciado_por: resumen.iniciado_por, partidos_en_curso_revertidos: enCurso.map(p => p.id), partidos_con_resultado: jugados.length },
      usuario: { id: typeof usuario.id === 'number' ? usuario.id : null, nombre: usuario.nombre || null },   // organizador: id no numérico
    }, t);
    return { ok: true, ...resumen };
  };
  const r = aplicar ? await m.sequelize.transaction(run) : await run(null);
  if (aplicar && !r.ya_sin_iniciar) console.log(`[torneos] torneo ${torneo.id} · vuelto a SIN INICIAR · ${r.en_curso.length} partido(s) en curso revertidos · ${r.jugados} con resultado conservados · por ${usuario.nombre || usuario.id || '?'}`);
  return r;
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

module.exports = { grilla, grillaPublica, intercambiar, mover, optimizar, iniciarTorneo, desiniciarTorneo, iniciarSiguiente, arrancarCancha };
