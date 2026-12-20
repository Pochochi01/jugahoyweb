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

module.exports = { intercambiarParejas, remapear };
