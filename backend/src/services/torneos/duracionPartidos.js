'use strict';
/**
 * services/torneos/duracionPartidos.js — Cambio de la duración de los partidos ANTES del inicio del torneo.
 *
 * "Iniciado" no se decide por la fecha: torneo iniciado ("Iniciar torneo" → iniciado_at), algún partido iniciado
 * (torneo_partidos.iniciado_at), algún resultado cargado (jugado / walkover que no sea BYE), o torneo finalizado /
 * cancelado → 409 TORNEO_INICIADO.
 *
 * Reprogramación mínima (no se rearma la grilla): por cancha y día, los partidos conservan su cancha y su orden; el
 * primero conserva su hora y cada siguiente arranca al terminar el anterior con la NUEVA duración, respetando el hueco
 * que tenía (ej. la espera hasta la llave). Se valida todo antes de guardar:
 *   - dentro de la disponibilidad de la cancha cedida al torneo · sin reservas / clases (ocupacionExterna)
 *   - sin superposición en la cancha · ninguna pareja en dos partidos a la vez y con su descanso mínimo
 *   - P3/P4 de zona y llave: después de los partidos que los alimentan (+ descanso)
 * Con conflictos no se guarda nada y se informan. aplicar=false = vista previa.
 */
const m = require('../../models');
const fx = require('./fixtureService');
const fmt = require('./formatoPartido');

const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const h5 = (h) => String(h || '').slice(0, 5);

function rangoDuracion(torneo) { return fmt.esRelampago(torneo) ? [10, 180] : [30, 180]; }

async function motivoIniciado(torneo, t) {
  if (['finalizado', 'cancelado'].includes(torneo.estado)) return `El torneo está ${torneo.estado}.`;
  if (torneo.iniciado_at) return 'El torneo ya fue iniciado.';
  if (await m.TorneoPartido.count({ where: { torneo_id: torneo.id, iniciado_at: { [require('sequelize').Op.ne]: null } }, transaction: t })) return 'Hay partidos que ya comenzaron.';
  if (await m.TorneoPartido.count({ where: { torneo_id: torneo.id, es_bye: false, estado: ['jugado', 'walkover'] }, transaction: t })) return 'Ya hay resultados cargados.';
  return null;
}

/** Nuevos horarios (sin guardar) + conflictos. */
async function planificar(torneo, dur, t) {
  const durAnt = Number(torneo.duracion_partido) || 90;
  const desc = Number(torneo.descanso_minimo) || 0;
  const dias = fx.diasEntre(torneo.fecha_inicio, torneo.fecha_fin);
  const abs = (f, h) => dias.indexOf(f) * 1440 + fx.toMin(h5(h));
  const etq = (x) => `${dias[Math.floor(x / 1440)]} ${fx.toHHMM(x % 1440)}`;
  const todos = await m.TorneoPartido.findAll({ where: { torneo_id: torneo.id }, transaction: t, ...(t && { lock: t.LOCK.UPDATE }) });
  const prog = todos.filter(p => !p.es_bye && p.fecha && p.hora && p.field_id && dias.includes(p.fecha));
  const nuevo = new Map();   // id → abs
  const grupos = new Map();
  for (const p of prog) { const k = `${p.field_id}|${p.fecha}`; if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(p); }
  for (const lista of grupos.values()) {
    lista.sort((a, b) => abs(a.fecha, a.hora) - abs(b.fecha, b.hora) || a.id - b.id);
    let finPrev = null, finPrevAnt = null;
    for (const p of lista) {
      const ini = abs(p.fecha, p.hora);
      const hueco = finPrevAnt == null ? 0 : Math.max(0, ini - finPrevAnt);
      const n = finPrev == null ? ini : finPrev + hueco;
      nuevo.set(p.id, n);
      finPrev = n + dur; finPrevAnt = ini + durAnt;
    }
  }
  // Validaciones
  const conflictos = [];
  const nombre = (p) => `${p.ronda === 'zona' ? 'Zona' : p.ronda} P${p.orden} (#${p.id})`;
  const canchas = await m.TorneoCancha.findAll({ where: { torneo_id: torneo.id }, transaction: t });
  const porCancha = new Map(canchas.map(c => [c.field_id, c]));
  const externas = await require('./torneoService').ocupacionExterna(torneo, canchas);
  for (const p of prog) {
    const n = nuevo.get(p.id), d = dias[Math.floor(n / 1440)], ini = n % 1440, fin = ini + dur;
    const franjas = fx.franjasDelDia(porCancha.get(p.field_id)?.disponibilidad_horaria, d);
    if (!franjas.some(f => ini >= fx.toMin(f.desde) && fin <= fx.toMin(f.hasta, true))) conflictos.push(`${nombre(p)} quedaría ${etq(n)}–${fx.toHHMM(fin)}, fuera del horario disponible de la cancha.`);
    if (externas.some(o => o.field_id === p.field_id && o.fecha === d && ini < fx.toMin(o.hora_fin, true) && fx.toMin(o.hora_inicio) < fin)) conflictos.push(`${nombre(p)} quedaría ${etq(n)} encima de una reserva o clase de la cancha.`);
  }
  // Parejas: sin superposición y con descanso
  const porPareja = new Map();
  for (const p of prog) for (const id of [p.pareja1_id, p.pareja2_id].filter(Boolean)) { if (!porPareja.has(id)) porPareja.set(id, []); porPareja.get(id).push(p); }
  for (const lista of porPareja.values()) {
    lista.sort((a, b) => nuevo.get(a.id) - nuevo.get(b.id));
    for (let i = 1; i < lista.length; i++) {
      if (nuevo.get(lista[i].id) < nuevo.get(lista[i - 1].id) + dur + desc) conflictos.push(`${nombre(lista[i])} no respeta el descanso de una pareja después de ${nombre(lista[i - 1])}.`);
    }
  }
  // Dependencias: un partido va después de los que lo alimentan
  for (const p of prog) {
    for (const q of todos.filter(x => (x.siguiente_partido_id === p.id || x.perdedor_partido_id === p.id) && nuevo.has(x.id))) {
      if (nuevo.get(p.id) < nuevo.get(q.id) + dur) conflictos.push(`${nombre(p)} empezaría antes de que termine ${nombre(q)}.`);
    }
  }
  const cambios = prog.filter(p => nuevo.get(p.id) !== abs(p.fecha, p.hora)).map(p => {
    const n = nuevo.get(p.id);
    return { partido_id: p.id, ronda: p.ronda, orden: p.orden, field_id: p.field_id, antes: `${p.fecha} ${h5(p.hora)}`, despues: etq(n), fecha: dias[Math.floor(n / 1440)], hora: fx.toHHMM(n % 1440) };
  });
  return { cambios, conflictos: [...new Set(conflictos)], programados: prog.length, prog };
}

/**
 * POST /torneos/:id/duracion { duracion_partido, aplicar }
 */
async function cambiarDuracion(torneo, body = {}, { usuario = {}, aplicar = false } = {}) {
  const dur = Number(body.duracion_partido);
  const [min, max] = rangoDuracion(torneo);
  if (!Number.isInteger(dur) || dur < min || dur > max) throw httpError(400, `Duración del partido: ${min} a ${max} minutos.`);
  const run = async (t) => {
    const tr = await m.Torneo.findByPk(torneo.id, { transaction: t, ...(t && { lock: t.LOCK.UPDATE }) });
    const motivo = await motivoIniciado(tr, t);
    if (motivo) throw httpError(409, `No se puede cambiar la duración: ${motivo}`, { codigo: 'TORNEO_INICIADO' });
    const antes = Number(tr.duracion_partido) || 90;
    const plan = await planificar(tr, dur, t);
    const resumen = { duracion_anterior: antes, duracion_nueva: dur, programados: plan.programados, cambios: plan.cambios, conflictos: plan.conflictos };
    if (!aplicar) return { vista_previa: true, ...resumen };
    if (plan.conflictos.length) throw httpError(409, `La nueva duración genera conflictos de programación: ${plan.conflictos.slice(0, 3).join(' ')}${plan.conflictos.length > 3 ? ` (y ${plan.conflictos.length - 3} más)` : ''}`, { codigo: 'CONFLICTOS_DURACION', conflictos: plan.conflictos });
    await tr.update({ duracion_partido: dur }, { transaction: t });
    const porId = new Map(plan.prog.map(p => [p.id, p]));
    for (const c of plan.cambios) {
      const p = porId.get(c.partido_id);
      await m.TorneoReprogramacion.create({
        partido_id: p.id, torneo_id: tr.id,
        old_fecha: p.fecha, old_hora: p.hora, old_field_id: p.field_id, old_estado: p.estado,
        new_fecha: c.fecha, new_hora: c.hora, new_field_id: p.field_id, new_estado: p.estado,
        motivo: `Cambio de duración ${antes} → ${dur} min`, usuario_id: typeof usuario.id === 'number' ? usuario.id : null, usuario: usuario.nombre || null,
      }, { transaction: t });
      await p.update({ fecha: c.fecha, hora: c.hora }, { transaction: t });
    }
    await require('./torneoService').sincronizarAgenda(tr, t);
    console.log(`[torneos] duración · torneo ${tr.id} · ${antes} → ${dur} min · ${plan.cambios.length} partido(s) reprogramados · por ${usuario.nombre || usuario.id || '?'}`);
    return { ok: true, ...resumen };
  };
  return aplicar ? m.sequelize.transaction(run) : run(null);
}

module.exports = { cambiarDuracion, motivoIniciado, rangoDuracion };
