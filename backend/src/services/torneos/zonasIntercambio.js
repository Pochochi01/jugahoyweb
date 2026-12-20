'use strict';
/**
 * services/torneos/zonasIntercambio.js — Intercambio de PAREJAS entre dos zonas de la misma división.
 *
 * Modelo real: la unidad que compite es la pareja (torneo_parejas.zona_id / numero_zona) y los partidos de
 * zona apuntan a pareja1_id / pareja2_id. Intercambiar X (Zona A) por Y (Zona B) = cada una ocupa el LUGAR
 * de la otra en el fixture de su nueva zona:
 *   - torneo_parejas: X.zona_id ↔ Y.zona_id, X.numero_zona ↔ Y.numero_zona (siembra y puntos viajan con la pareja)
 *   - partidos de Zona A: X → Y · partidos de Zona B: Y → X (fecha, hora y cancha se conservan)
 *   - zona: pareja sorteada / sorteo (relámpago 5) y desempate manual, con los ids reemplazados
 *   - tablas de ambas zonas recalculadas
 * Cada pareja sigue jugando una vez contra cada rival de su nueva zona: el fixture sigue siendo válido.
 * Como las dos parejas solo juegan dentro de su zona (la llave todavía no existe), heredar los horarios de la
 * otra no genera superposiciones; lo que sí puede pasar es quedar fuera de su horario preferido: se recalcula
 * `fuera_preferencia` y se informa.
 *
 * Bloquea (sin cambiar nada): otra división u otro torneo, misma zona, llave generada, partidos de esas zonas
 * jugados / en curso / con resultado cargado.
 */
const { Op } = require('sequelize');
const m = require('../../models');
const fx = require('./fixtureService');
const dv = require('./divisiones');
const notifier = require('./torneoNotifier');

const httpError = (status, message, extra) => Object.assign(new Error(message), { status }, extra);
const svc = () => require('./torneoService');
const FINALES = ['jugado', 'walkover'];

/** Reemplaza ids de pareja dentro de un JSON de zona (sorteo / desempate), sin tocar lo demás. */
function remapear(valor, de, a) {
  if (Array.isArray(valor)) return valor.map(v => remapear(v, de, a));
  if (valor && typeof valor === 'object') {
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [String(k) === String(de) ? String(a) : k, remapear(v, de, a)]));
  }
  return valor === de ? a : valor;
}

async function intercambiarParejas(torneo, body = {}, { usuario = {} } = {}) {
  const ids = [Number(body.pareja_a), Number(body.pareja_b)];
  if (!ids.every(Number.isInteger)) throw httpError(400, 'Elegí las dos parejas a intercambiar.');
  if (ids[0] === ids[1]) throw httpError(400, 'Elegí dos parejas distintas.');
  let resumen;
  try {
    await m.sequelize.transaction(async (t) => {
      // Lock del torneo: serializa con otros intercambios / movimientos de la grilla
      const tr = await m.Torneo.findByPk(torneo.id, { lock: t.LOCK.UPDATE, transaction: t });
      if (['finalizado', 'cancelado'].includes(tr.estado)) throw httpError(409, `El torneo está ${tr.estado}.`);
      const filas = await m.TorneoPareja.findAll({
        where: { id: [...ids].sort((a, b) => a - b), torneo_id: torneo.id }, include: [{ model: m.TorneoJugador, as: 'jugadores', attributes: ['id', 'nombre'] }],
        lock: { level: t.LOCK.UPDATE, of: m.TorneoPareja }, transaction: t,
      });
      if (filas.length !== 2) throw httpError(404, 'Pareja no encontrada en este torneo.');
      const [X, Y] = ids.map(id => filas.find(f => f.id === id));
      if (!X.zona_id || !Y.zona_id) throw httpError(409, 'Las dos parejas tienen que estar en una zona (armá las zonas primero).');
      const cat = (p) => p.categoria_id || torneo.categoria;
      const gen = (p) => p.genero || torneo.genero;
      if (cat(X) !== cat(Y) || gen(X) !== gen(Y)) throw httpError(400, 'Solo se intercambian parejas de la misma categoría y género.', { codigo: 'OTRA_DIVISION' });
      if (X.zona_id === Y.zona_id) throw httpError(400, 'Las dos parejas están en la misma zona: elegí una pareja de otra zona.', { codigo: 'MISMA_ZONA' });

      const zonas = await m.TorneoZona.findAll({ where: { id: [X.zona_id, Y.zona_id], torneo_id: torneo.id }, lock: t.LOCK.UPDATE, transaction: t });
      if (zonas.length !== 2) throw httpError(404, 'Zona no encontrada en este torneo.');
      const zA = zonas.find(z => z.id === X.zona_id), zB = zonas.find(z => z.id === Y.zona_id);
      const div = { categoria_id: cat(X), genero: gen(X) };
      const tc = await m.TorneoCategoria.findOne({ where: { torneo_id: torneo.id, ...div }, transaction: t });
      if (tc && tc.estado !== 'zonas') throw httpError(409, 'La llave de esta división ya está generada (o terminó): las zonas ya no se pueden cambiar.', { codigo: 'LLAVE_GENERADA' });
      const llave = await m.TorneoPartido.count({ where: { torneo_id: torneo.id, ...div, ronda: { [Op.ne]: 'zona' } }, transaction: t });
      if (llave) throw httpError(409, 'La llave de esta división ya está generada: las zonas ya no se pueden cambiar.', { codigo: 'LLAVE_GENERADA' });

      const partidos = await m.TorneoPartido.findAll({ where: { zona_id: [zA.id, zB.id] }, lock: t.LOCK.UPDATE, transaction: t });
      const conResultado = new Set((await m.TorneoResultado.findAll({ where: { partido_id: partidos.map(p => p.id) }, attributes: ['partido_id'], transaction: t })).map(r => r.partido_id));
      const trabado = partidos.find(p => FINALES.includes(p.estado) || p.iniciado_at || conResultado.has(p.id));
      if (trabado) {
        const z = trabado.zona_id === zA.id ? zA : zB;
        throw httpError(409, `${z.nombre} ya tiene partidos jugados, en curso o con resultado: intercambiar parejas cambiaría resultados y posiciones. Quitá esos resultados primero si de verdad hay que corregir la zona.`, { codigo: 'CON_RESULTADOS' });
      }

      // Partidos: cada pareja toma el lugar de la otra (solo en esas dos zonas)
      const prefs = new Map((await m.TorneoPareja.findAll({ where: { zona_id: [zA.id, zB.id] }, transaction: t })).map(p => [p.id, p]));
      const swap = (id, z) => (z === zA.id && id === X.id ? Y.id : z === zB.id && id === Y.id ? X.id : id);
      const fueraPref = [];
      let tocados = 0;
      for (const p of partidos) {
        const n1 = swap(p.pareja1_id, p.zona_id), n2 = swap(p.pareja2_id, p.zona_id);
        if (n1 === p.pareja1_id && n2 === p.pareja2_id) continue;
        tocados++;
        const cambios = { pareja1_id: n1, pareja2_id: n2 };
        if (p.fecha && p.hora && p.field_id) {
          const slot = { fecha: p.fecha, hora: String(p.hora).slice(0, 5), dur: Number(torneo.duracion_partido) || 90 };
          cambios.fuera_preferencia = ![n1, n2].filter(Boolean).every(id => fx.encajaPreferencia(prefs.get(id), slot));
          if (cambios.fuera_preferencia && !p.fuera_preferencia) fueraPref.push(p.id);
        }
        await p.update(cambios, { transaction: t });
      }
      // Parejas: zona y número dentro de la zona
      const [zx, nx, zy, ny] = [X.zona_id, X.numero_zona, Y.zona_id, Y.numero_zona];
      await X.update({ zona_id: zy, numero_zona: ny }, { transaction: t });
      await Y.update({ zona_id: zx, numero_zona: nx }, { transaction: t });
      // Zona: sorteo (relámpago de 5) y desempate manual con los ids nuevos
      for (const [z, de, a] of [[zA, X.id, Y.id], [zB, Y.id, X.id]]) {
        const c = {};
        if (z.pareja_sorteada_id === de) c.pareja_sorteada_id = a;
        if (z.sorteo) c.sorteo = remapear(z.sorteo, de, a);
        if (z.desempate) c.desempate = remapear(z.desempate, de, a);
        if (Object.keys(c).length) await z.update(c, { transaction: t });
      }
      for (const z of [zA, zB]) await svc().recalcularTablaZona(z.id, t);

      const nombre = (p) => notifier.nombrePareja(p);
      resumen = {
        division: dv.nombreDivision(div.categoria_id, div.genero, tc?.nombre_personalizado),
        a: { pareja_id: X.id, nombre: nombre(X), de: zA.nombre, a: zB.nombre },
        b: { pareja_id: Y.id, nombre: nombre(Y), de: zB.nombre, a: zA.nombre },
        partidos_actualizados: tocados,
        fuera_preferencia: fueraPref,
      };
      // Auditoría (misma tabla que los armados de zonas)
      const total = await m.TorneoZona.count({ where: { torneo_id: torneo.id, ...div }, transaction: t });
      const parejas = await m.TorneoPareja.count({ where: { torneo_id: torneo.id, ...div, zona_id: { [Op.ne]: null } }, transaction: t });
      await m.TorneoZonaHistorial.create({
        torneo_id: torneo.id, categoria_id: div.categoria_id, metodo: 'intercambio_parejas', zonas: total, parejas,
        reparto: { genero: div.genero, intercambio: resumen }, usuario_id: usuario.id || null, usuario: usuario.nombre || null,
      }, { transaction: t });
    });
  } catch (err) {
    if (!err.status || err.status >= 500) console.error(`[torneos] zonas · torneo ${torneo.id} · intercambio de parejas ${ids.join(' ↔ ')} falló:`, err);
    throw err;
  }
  console.log(`[torneos] zonas · torneo ${torneo.id} · ${resumen.a.nombre} (${resumen.a.de}) ↔ ${resumen.b.nombre} (${resumen.b.de}) · ${resumen.partidos_actualizados} partido(s) · ${usuario.nombre || '?'}`);
  return { ok: true, intercambio: resumen };
}

// ── Traslado de UNA pareja a otra zona (cambia el tamaño de las dos zonas) ──────────────────────────────
/**
 * Mueve una pareja de su zona a otra zona de la misma división, sin reemplazo (p. ej. 4 → 3 queda 3 / 4).
 * A diferencia del intercambio, el fixture de las dos zonas deja de ser válido (cambia la cantidad de rivales),
 * así que se REGENERAN sus partidos con las mismas funciones que usa "Generar zonas"
 * (torneoService.crucesDeZona + crearPartidosZona): la cantidad de partidos depende de la modalidad
 * (todos contra todos: 3 parejas = 3 partidos, 4 = 6, 5 = 8 con sorteo + compensatorio; tradicional de 4 = 1v3/2v4/G1vP2/G2vP1).
 * Las demás zonas y divisiones no se tocan. Los partidos nuevos se programan en los turnos libres
 * (incluye los que liberan los partidos viejos de esas dos zonas).
 *
 * Solo procede si NINGÚN partido de las dos zonas está jugado, en curso o con resultado y la llave no existe:
 * así nunca se borra información de resultados. Los partidos viejos (sin resultado) quedan en la auditoría.
 * aplicar=false → vista previa: hace todo en una transacción y la revierte (lo que se ve es lo que pasará).
 */
const hooks = { antesDeConfirmar: null };   // solo para pruebas (simular una falla dentro de la transacción)
const VISTA_PREVIA = Symbol('vista-previa');

function limitesZona(torneo) {
  // Mínimo: una zona necesita al menos 3 parejas (y no menos que las que clasifican).
  // Máximo: relámpago todos contra todos admite zonas de 3, 4 y 5 (la de 5 lleva sorteo + compensatorio).
  const min = Math.max(3, Number(torneo.clasifican_por_zona) || 0);
  const max = fmtMod().esTodosContraTodos(torneo) ? 5 : null;
  return { min, max };
}
const fmtMod = () => require('./formatoPartido');

async function trasladarPareja(torneo, body = {}, { usuario = {}, aplicar = false } = {}) {
  const parejaId = Number(body.pareja_id), destinoId = Number(body.zona_destino_id);
  if (!Number.isInteger(parejaId)) throw httpError(400, 'Elegí la pareja a trasladar.');
  if (!Number.isInteger(destinoId)) throw httpError(400, 'Elegí la zona de destino.');
  const S = svc();
  let resumen;
  try {
    await m.sequelize.transaction(async (t) => {
      const tr = await m.Torneo.findByPk(torneo.id, { lock: t.LOCK.UPDATE, transaction: t });
      if (['finalizado', 'cancelado'].includes(tr.estado)) throw httpError(409, `El torneo está ${tr.estado}.`);
      const X = await m.TorneoPareja.findOne({ where: { id: parejaId, torneo_id: torneo.id }, include: [{ model: m.TorneoJugador, as: 'jugadores', attributes: ['id', 'nombre'] }], lock: { level: t.LOCK.UPDATE, of: m.TorneoPareja }, transaction: t });
      if (!X) throw httpError(404, 'Pareja no encontrada en este torneo.');
      if (!X.zona_id) throw httpError(409, 'La pareja no está en ninguna zona (armá las zonas primero).');
      if (Number(body.zona_origen_id) && Number(body.zona_origen_id) !== X.zona_id) throw httpError(409, 'La pareja ya no está en la zona de origen elegida: actualizá la pantalla.', { codigo: 'ORIGEN_CAMBIO' });
      if (X.zona_id === destinoId) throw httpError(400, 'La pareja ya está en esa zona: elegí otra zona de destino.', { codigo: 'MISMA_ZONA' });
      const zonas = await m.TorneoZona.findAll({ where: { id: [X.zona_id, destinoId], torneo_id: torneo.id }, lock: t.LOCK.UPDATE, transaction: t });
      const zA = zonas.find(z => z.id === X.zona_id), zB = zonas.find(z => z.id === destinoId);
      if (!zA) throw httpError(404, 'Zona de origen no encontrada en este torneo.');
      if (!zB) throw httpError(404, 'La zona de destino no existe en este torneo.', { codigo: 'ZONA_INEXISTENTE' });
      const div = { categoria_id: X.categoria_id || torneo.categoria, genero: X.genero || torneo.genero };
      if (zB.categoria_id !== zA.categoria_id || zB.genero !== zA.genero) throw httpError(400, 'Solo se puede trasladar a una zona de la misma categoría y género.', { codigo: 'OTRA_DIVISION' });
      const tc = await m.TorneoCategoria.findOne({ where: { torneo_id: torneo.id, ...div }, transaction: t });
      if (tc && tc.estado !== 'zonas') throw httpError(409, 'La llave de esta división ya está generada (o terminó): las zonas ya no se pueden cambiar.', { codigo: 'LLAVE_GENERADA' });
      if (await m.TorneoPartido.count({ where: { torneo_id: torneo.id, ...div, ronda: { [Op.ne]: 'zona' } }, transaction: t })) {
        throw httpError(409, 'La llave de esta división ya está generada: las zonas ya no se pueden cambiar.', { codigo: 'LLAVE_GENERADA' });
      }
      const viejos = await m.TorneoPartido.findAll({ where: { zona_id: [zA.id, zB.id] }, include: [{ model: m.Field, as: 'field', attributes: ['id', 'nombre', 'identificador'] }], lock: { level: t.LOCK.UPDATE, of: m.TorneoPartido }, transaction: t });
      const conResultado = new Set((await m.TorneoResultado.findAll({ where: { partido_id: viejos.map(p => p.id) }, attributes: ['partido_id'], transaction: t })).map(r => r.partido_id));
      const trabado = viejos.find(p => FINALES.includes(p.estado) || p.iniciado_at || conResultado.has(p.id));
      if (trabado) {
        const z = trabado.zona_id === zA.id ? zA : zB;
        throw httpError(409, `${z.nombre} ya tiene partidos jugados, en curso o con resultado: trasladar la pareja cambiaría resultados y posiciones. Quitá esos resultados primero si de verdad hay que corregir la zona.`, { codigo: 'CON_RESULTADOS' });
      }

      const miembros = await m.TorneoPareja.findAll({ where: { zona_id: [zA.id, zB.id], torneo_id: torneo.id }, include: [{ model: m.TorneoJugador, as: 'jugadores', attributes: ['id', 'nombre'] }], order: [['numero_zona', 'ASC'], ['id', 'ASC']], transaction: t });
      const enA = miembros.filter(p => p.zona_id === zA.id && p.id !== X.id);
      const enB = miembros.filter(p => p.zona_id === zB.id);
      const { min, max } = limitesZona(torneo);
      if (enA.length < min) throw httpError(409, `${zA.nombre} quedaría con ${enA.length} pareja(s): el mínimo para esta modalidad es ${min}.`, { codigo: 'ZONA_CHICA' });
      if (max && enB.length + 1 > max) throw httpError(409, `${zB.nombre} quedaría con ${enB.length + 1} parejas: esta modalidad admite zonas de hasta ${max}.`, { codigo: 'ZONA_GRANDE' });

      // Turnos: todos los del torneo menos los ocupados por OTROS partidos (los de estas dos zonas se liberan)
      const slots = await S.slotsDisponibles(torneo);
      const deOtras = await S.estadoAgenda(torneo, slots, { [Op.or]: [{ zona_id: null }, { zona_id: { [Op.notIn]: [zA.id, zB.id] } }] });

      // 1) Partidos viejos de las dos zonas (ninguno con resultado: verificado arriba) y su agenda
      await S.borrarPartidos({ zona_id: [zA.id, zB.id] }, t);
      // 2) Composición: la pareja pasa a la última posición de la zona destino; la de origen se renumera 1..n
      await X.update({ zona_id: zB.id, numero_zona: enB.length + 1 }, { transaction: t });
      for (const [i, p] of enA.entries()) if (p.numero_zona !== i + 1) await p.update({ numero_zona: i + 1 }, { transaction: t });
      // 3) Sorteo (zona de 5) y desempate manual de las zonas: dejan de valer con otra composición
      const previos = { [zA.nombre]: { sorteo: zA.sorteo, desempate: zA.desempate }, [zB.nombre]: { sorteo: zB.sorteo, desempate: zB.desempate } };
      for (const z of [zA, zB]) if (z.pareja_sorteada_id || z.sorteo || z.desempate) await z.update({ pareja_sorteada_id: null, sorteo: null, desempate: null }, { transaction: t });
      // 4) Partidos nuevos con el generador de la modalidad, programados en los turnos libres
      const nuevaA = enA, nuevaB = [...enB, X];
      const cruces = [];
      const sorteos = [];
      for (const [z, ps] of [[zA, nuevaA], [zB, nuevaB]]) {
        const r = await S.crucesDeZona(torneo, z, ps.map(p => p.id), { usuario, transaction: t });
        cruces.push(...r.cruces);
        if (r.sorteo) sorteos.push(r.sorteo);
      }
      const porId = new Map([...nuevaA, ...nuevaB].map(p => [p.id, p]));
      const sinProgramar = await S.crearPartidosZona(torneo, div, cruces, { slots, porId, deOtras }, t);
      for (const z of [zA, zB]) await S.recalcularTablaZona(z.id, t);
      await S.sincronizarAgenda(torneo, t);

      const nuevos = await m.TorneoPartido.findAll({ where: { zona_id: [zA.id, zB.id] }, include: [{ model: m.Field, as: 'field', attributes: ['id', 'nombre', 'identificador'] }], order: [['zona_id', 'ASC'], ['orden', 'ASC']], transaction: t });
      const nombre = (p) => notifier.nombrePareja(p);
      const serial = (p) => ({ zona: p.zona_id === zA.id ? zA.nombre : zB.nombre, orden: p.orden, fecha: p.fecha, hora: p.hora ? String(p.hora).slice(0, 5) : null, cancha: p.field ? S.canchaLabel(p.field) : null, pareja1: nombre(porId.get(p.pareja1_id) || miembros.find(x => x.id === p.pareja1_id)), pareja2: nombre(porId.get(p.pareja2_id) || miembros.find(x => x.id === p.pareja2_id)), compensatorio: Boolean(p.compensatorio) });
      const cuenta = (zid, lista) => lista.filter(p => p.zona_id === zid).length;
      resumen = {
        division: dv.nombreDivision(div.categoria_id, div.genero, tc?.nombre_personalizado),
        pareja: { id: X.id, nombre: nombre(X) },
        origen: { zona_id: zA.id, nombre: zA.nombre, parejas_antes: enA.length + 1, parejas_despues: nuevaA.length, partidos_antes: cuenta(zA.id, viejos), partidos_despues: cuenta(zA.id, nuevos), parejas: nuevaA.map(nombre) },
        destino: { zona_id: zB.id, nombre: zB.nombre, parejas_antes: enB.length, parejas_despues: nuevaB.length, partidos_antes: cuenta(zB.id, viejos), partidos_despues: cuenta(zB.id, nuevos), parejas: nuevaB.map(nombre) },
        partidos_reemplazados: viejos.length,
        horarios_liberados: viejos.filter(p => p.fecha && p.hora && p.field_id).length,
        sin_programar: sinProgramar,
        partidos: nuevos.map(serial),
        sorteo_nuevo: sorteos.length > 0,
        desempate_borrado: Object.values(previos).some(v => v.desempate),
      };
      if (!aplicar) throw VISTA_PREVIA;   // revierte todo: la vista previa no guarda nada

      if (hooks.antesDeConfirmar) await hooks.antesDeConfirmar(t);
      // Auditoría: composición y partidos reemplazados (con horarios), para no perder nada en silencio
      const total = await m.TorneoZona.count({ where: { torneo_id: torneo.id, ...div }, transaction: t });
      const parejas = await m.TorneoPareja.count({ where: { torneo_id: torneo.id, ...div, zona_id: { [Op.ne]: null } }, transaction: t });
      await m.TorneoZonaHistorial.create({
        torneo_id: torneo.id, categoria_id: div.categoria_id, metodo: 'traslado_pareja', zonas: total, parejas,
        reparto: {
          genero: div.genero, traslado: { ...resumen, partidos: undefined }, zonas_previas: previos,
          partidos_reemplazados: viejos.map(p => ({ id: p.id, zona: p.zona_id === zA.id ? zA.nombre : zB.nombre, orden: p.orden, pareja1_id: p.pareja1_id, pareja2_id: p.pareja2_id, fecha: p.fecha, hora: p.hora, field_id: p.field_id, estado: p.estado })),
          ...(sorteos.length && { sorteos }),
        },
        usuario_id: usuario.id || null, usuario: usuario.nombre || null,
      }, { transaction: t });
    });
  } catch (err) {
    if (err === VISTA_PREVIA) return { ok: true, vista_previa: true, traslado: resumen };
    if (!err.status || err.status >= 500) console.error(`[torneos] zonas · torneo ${torneo.id} · traslado de pareja ${parejaId} → zona ${destinoId} falló:`, err);
    throw err;
  }
  console.log(`[torneos] zonas · torneo ${torneo.id} · ${resumen.pareja.nombre}: ${resumen.origen.nombre} → ${resumen.destino.nombre} · ${resumen.partidos_reemplazados} → ${resumen.partidos.length} partido(s) · ${usuario.nombre || '?'}`);
  return { ok: true, traslado: resumen };
}

module.exports = { intercambiarParejas, trasladarPareja, remapear, hooks };
