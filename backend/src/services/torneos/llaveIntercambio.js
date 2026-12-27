'use strict';
/**
 * services/torneos/llaveIntercambio.js — "Editar llave": reorganizar las parejas de la PRIMERA RONDA real
 * de una llave eliminatoria ya generada (cuartos si arranca en cuartos, semis si arranca en semis, la final
 * si es de 2 parejas).
 *
 * Modelo real (sin tablas nuevas): cada partido de llave guarda pareja1_id / pareja2_id y apunta a
 * siguiente_partido_id / siguiente_slot. Reorganizar = reescribir pareja1_id / pareja2_id de los partidos
 * EXISTENTES de la primera ronda: no se crean ni borran partidos, no cambia la estructura ni los enlaces,
 * y día / hora / cancha quedan como estaban (se recalcula solo `fuera_preferencia`, como en las zonas).
 *
 * BYE: un partido BYE de primera ronda ya dejó a su pareja en el partido siguiente (bracketGenerator). Si esa
 * pareja cambia, el lugar que ocupaba en la ronda siguiente se actualiza también (siempre que ese partido no
 * haya comenzado ni tenga resultado). Los lugares vacíos del BYE no se mueven: solo se intercambian parejas.
 *
 * Bloquea (sin cambiar nada): otra división / torneo, partidos fuera de la primera ronda, partidos
 * jugados / en curso / con resultado, partidos siguientes que ya comenzaron o tienen resultado,
 * parejas duplicadas o faltantes, y cambios concurrentes (token `version` de la llave).
 */
const crypto = require('crypto');
const m = require('../../models');
const fx = require('./fixtureService');
const dv = require('./divisiones');
const notifier = require('./torneoNotifier');

const httpError = (status, message, extra) => Object.assign(new Error(message), { status }, extra);
const FINALES = ['jugado', 'walkover'];
const LLAVE = fx.ORDEN_RONDAS;

/** Primera ronda real (la de más partidos presente en la llave). */
const primeraRonda = (partidos) => LLAVE.find(r => partidos.some(p => p.ronda === r)) || null;

/** Huella de la llave de una división: cambia con cualquier cambio de parejas, estado, inicio o resultado. */
function version(partidos, conResultado) {
  const txt = partidos.filter(p => p.ronda !== 'zona').sort((a, b) => a.id - b.id)
    .map(p => [p.id, p.pareja1_id ?? '', p.pareja2_id ?? '', p.estado, p.iniciado_at ? 1 : 0, conResultado.has(p.id) ? 1 : 0].join(':')).join('|');
  return crypto.createHash('sha1').update(txt).digest('hex').slice(0, 16);
}

/**
 * Motivo por el que un partido de primera ronda no se puede reorganizar (null = editable).
 * `porId`: todos los partidos de la llave (para mirar el partido siguiente).
 */
function motivoBloqueo(p, porId, conResultado) {
  const sig = p.siguiente_partido_id ? porId.get(p.siguiente_partido_id) : null;
  const sigTrabado = sig && !sig.es_bye && (sig.iniciado_at || conResultado.has(sig.id) || FINALES.includes(sig.estado));
  if (p.es_bye) return sigTrabado ? 'El partido siguiente ya comenzó o tiene resultado.' : null;
  if (conResultado.has(p.id) || FINALES.includes(p.estado)) return 'Ya tiene resultado.';
  if (p.iniciado_at) return 'Ya comenzó (en curso).';
  if (sigTrabado) return 'El partido siguiente ya comenzó o tiene resultado.';
  return null;
}

/** Estado de edición para el panel: ronda editable, partidos bloqueados y versión (token de concurrencia). */
function vista(partidos) {
  const llave = partidos.filter(p => p.ronda !== 'zona');
  const ronda = primeraRonda(llave);
  if (!ronda) return null;
  const conResultado = new Set(llave.filter(p => p.resultado).map(p => p.id));
  const porId = new Map(llave.map(p => [p.id, p]));
  const bloqueados = {};
  for (const p of llave.filter(x => x.ronda === ronda)) {
    const mot = motivoBloqueo(p, porId, conResultado);
    if (mot) bloqueados[p.id] = mot;
  }
  const primera = llave.filter(x => x.ronda === ronda);
  const parejas = primera.flatMap(p => [p.pareja1_id, p.pareja2_id]).filter(Boolean);
  return {
    ronda, version: version(llave, conResultado), bloqueados,
    editable: primera.some(p => !bloqueados[p.id] && (p.pareja1_id || p.pareja2_id)) && parejas.length >= 2,
  };
}

/**
 * Guarda la nueva distribución de la primera ronda.
 * body: { version, partidos: [{ id, pareja1_id, pareja2_id }] } — solo los partidos que cambian (o todos).
 */
async function reorganizar(torneo, body = {}, { usuario = {} } = {}) {
  const pedidos = Array.isArray(body.partidos) ? body.partidos : [];
  if (!pedidos.length) throw httpError(400, 'No hay cambios para guardar.');
  if (!body.version) throw httpError(400, 'Falta la versión de la llave: actualizá la pantalla.');
  const nuevo = new Map();
  for (const x of pedidos) {
    const id = Number(x?.id);
    const slot = (v) => (v == null ? null : Number(v));
    if (!Number.isInteger(id) || nuevo.has(id)) throw httpError(400, 'Partidos inválidos.');
    const [a, b] = [slot(x.pareja1_id), slot(x.pareja2_id)];
    if ([a, b].some(v => v !== null && !Number.isInteger(v))) throw httpError(400, 'Parejas inválidas.');
    nuevo.set(id, [a, b]);
  }
  let resumen;
  try {
    await m.sequelize.transaction(async (t) => {
      // Lock del torneo: serializa con resultados, grilla y otros editores de la llave
      const tr = await m.Torneo.findByPk(torneo.id, { lock: t.LOCK.UPDATE, transaction: t });
      if (['finalizado', 'cancelado'].includes(tr.estado)) throw httpError(409, `El torneo está ${tr.estado}.`);
      const elegidos = await m.TorneoPartido.findAll({ where: { id: [...nuevo.keys()], torneo_id: torneo.id }, transaction: t });
      if (elegidos.length !== nuevo.size) throw httpError(404, 'Partido no encontrado en este torneo.');
      const divs = new Set(elegidos.map(p => `${p.categoria_id}:${p.genero || ''}`));
      if (divs.size !== 1) throw httpError(400, 'Solo se reorganiza la llave de una misma categoría.', { codigo: 'OTRA_DIVISION' });
      const div = { categoria_id: elegidos[0].categoria_id, genero: elegidos[0].genero };
      const tc = await m.TorneoCategoria.findOne({ where: { torneo_id: torneo.id, ...div }, transaction: t });
      if (tc && tc.estado !== 'llaves') throw httpError(409, tc.estado === 'finalizado' ? 'La llave de esta categoría ya terminó.' : 'La llave de esta categoría todavía no está generada.');

      const llave = await m.TorneoPartido.findAll({ where: { torneo_id: torneo.id, ...div, ronda: LLAVE }, lock: t.LOCK.UPDATE, transaction: t });
      const conResultado = new Set((await m.TorneoResultado.findAll({ where: { partido_id: llave.map(p => p.id) }, attributes: ['partido_id'], transaction: t })).map(r => r.partido_id));
      if (version(llave, conResultado) !== String(body.version)) {
        throw httpError(409, 'La llave cambió mientras la editabas (otro administrador o un resultado nuevo). Actualizá y volvé a hacer los intercambios.', { codigo: 'CONFLICTO' });
      }
      const ronda = primeraRonda(llave);
      const primera = llave.filter(p => p.ronda === ronda);
      const porId = new Map(llave.map(p => [p.id, p]));
      const fuera = elegidos.find(p => p.ronda !== ronda);
      if (fuera) throw httpError(400, `Solo se reorganiza la primera ronda de la llave (${ronda}); el partido ${fuera.ronda} ${fuera.orden} no se puede editar.`, { codigo: 'OTRA_RONDA' });

      // Distribución resultante de toda la primera ronda: mismas parejas, sin duplicados, BYE en su lugar
      const final = new Map(primera.map(p => [p.id, nuevo.get(p.id) || [p.pareja1_id, p.pareja2_id]]));
      const antes = primera.flatMap(p => [p.pareja1_id, p.pareja2_id]).filter(Boolean).sort((a, b) => a - b);
      const despues = [...final.values()].flat().filter(Boolean).sort((a, b) => a - b);
      if (new Set(despues).size !== despues.length) throw httpError(400, 'Una pareja quedaría dos veces en la llave.', { codigo: 'DUPLICADA' });
      if (antes.join() !== despues.join()) throw httpError(400, 'Solo se pueden intercambiar las parejas que ya están en la primera ronda (no agregar ni quitar).', { codigo: 'PAREJAS_DISTINTAS' });
      for (const p of primera) {
        const [a, b] = final.get(p.id);
        if ((a == null) !== (p.pareja1_id == null) || (b == null) !== (p.pareja2_id == null)) throw httpError(400, 'Los lugares libres (BYE) no se mueven: intercambiá parejas entre sí.', { codigo: 'BYE' });
      }
      const cambiados = primera.filter(p => { const [a, b] = final.get(p.id); return a !== p.pareja1_id || b !== p.pareja2_id; });
      if (!cambiados.length) throw httpError(400, 'No hay cambios para guardar.');
      for (const p of cambiados) {
        const mot = motivoBloqueo(p, porId, conResultado);
        if (mot) throw httpError(409, `${ronda} ${p.orden}: ${mot} No se puede cambiar su pareja.`, { codigo: 'BLOQUEADO' });
      }

      const prefs = new Map((await m.TorneoPareja.findAll({ where: { id: antes, torneo_id: torneo.id }, include: [{ model: m.TorneoJugador, as: 'jugadores', attributes: ['id', 'nombre'] }], transaction: t })).map(p => [p.id, p]));
      if (prefs.size !== antes.length) throw httpError(409, 'Alguna pareja de la llave ya no existe: actualizá la pantalla.');
      const cambios = [];
      for (const p of cambiados) {
        const [a, b] = final.get(p.id);
        const upd = { pareja1_id: a, pareja2_id: b };
        if (!p.es_bye && p.fecha && p.hora && p.field_id) {
          const slot = { fecha: p.fecha, hora: String(p.hora).slice(0, 5), dur: Number(torneo.duracion_partido) || 90 };
          upd.fuera_preferencia = ![a, b].filter(Boolean).every(id => fx.encajaPreferencia(prefs.get(id), slot));
        }
        cambios.push({ partido_id: p.id, orden: p.orden, antes: [p.pareja1_id, p.pareja2_id], despues: [a, b] });
        // BYE: la pareja que pasa directo cambia también en el partido siguiente
        if (p.es_bye && p.siguiente_partido_id) {
          const sig = porId.get(p.siguiente_partido_id);
          const viejo = p.pareja1_id ?? p.pareja2_id, nueva = a ?? b;
          const campo = `pareja${p.siguiente_slot}_id`;
          if (sig && sig[campo] === viejo) {
            await sig.update({ [campo]: nueva }, { transaction: t });
            cambios.push({ partido_id: sig.id, ronda: sig.ronda, orden: sig.orden, por_bye: true, slot: p.siguiente_slot, antes: viejo, despues: nueva });
          }
        }
        await p.update(upd, { transaction: t });
      }
      const nombre = (id) => (id ? notifier.nombrePareja(prefs.get(id)) : 'BYE');
      resumen = {
        division: dv.nombreDivision(div.categoria_id, div.genero, tc?.nombre_personalizado),
        ronda, partidos_actualizados: cambiados.length,
        cambios: cambios.map(c => (c.por_bye ? { ...c, antes: nombre(c.antes), despues: nombre(c.despues) } : { ...c, antes: c.antes.map(nombre), despues: c.despues.map(nombre) })),
      };
      // Auditoría (mismo historial que los movimientos de parejas en zonas)
      await m.TorneoZonaHistorial.create({
        torneo_id: torneo.id, categoria_id: div.categoria_id, metodo: 'reorganizacion_llave',
        zonas: await m.TorneoZona.count({ where: { torneo_id: torneo.id, ...div }, transaction: t }), parejas: antes.length,
        reparto: { genero: div.genero, ronda, version_anterior: String(body.version), cambios },
        usuario_id: Number.isInteger(usuario.id) ? usuario.id : null, usuario: usuario.nombre || null,
      }, { transaction: t });
    });
  } catch (err) {
    if (!err.status || err.status >= 500) console.error(`[torneos] llave · torneo ${torneo.id} · reorganización falló:`, err);
    throw err;
  }
  console.log(`[torneos] llave · torneo ${torneo.id} · ${resumen.division} · ${resumen.ronda}: ${resumen.partidos_actualizados} partido(s) reorganizado(s) · ${usuario.nombre || '?'}`);
  return { ok: true, reorganizacion: resumen };
}

module.exports = { reorganizar, vista, primeraRonda, motivoBloqueo, version };
