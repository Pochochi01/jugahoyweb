'use strict';
/**
 * services/torneos/zonaEnfrentamientos.js — Enfrentamientos de las zonas de 4 (formato P1/P2 → P3/P4).
 *
 *  - Armado de los partidos iniciales por zona (torneo_zonas.enfrentamientos):
 *      clásico      1v3 · 2v4 (orden de la zona, numero_zona) — lo que se genera siempre
 *      personalizado cualquier combinación válida elegida por el organizador
 *  - Segunda ronda por torneo (torneos.zona4_segunda_ronda): 'cruzada' (APA) | 'ganadores'. P3 y P4 nunca tienen
 *    parejas fijas: se completan con los ganadores / perdedores al cargar P1 y P2 (siguiente_partido_id / perdedor_partido_id,
 *    la misma lógica de avance de registrarResultado).
 *
 * Se edita SOBRE los partidos existentes (no se borran ni recrean): se conservan id, día, hora y cancha. Solo si es
 * seguro: P1 y P2 sin resultado ni iniciados, P3 y P4 sin parejas ni resultado. Las zonas de "todos contra todos"
 * (relámpago RR, Zona Única, zonas de 3/5) no tienen este formato y se rechazan.
 */
const { Op } = require('sequelize');
const m = require('../../models');
const fx = require('./fixtureService');
const fmt = require('./formatoPartido');

const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const JUGADO = ['jugado', 'walkover'];
const SEGUNDA = { cruzada: 'Ganador P1 vs Perdedor P2 · Ganador P2 vs Perdedor P1', ganadores: 'Ganador P1 vs Ganador P2 · Perdedor P1 vs Perdedor P2' };

/** P1..P4 de una zona con formato de 4 (o null si la zona no lo tiene). */
function estructura(partidos) {
  const zona = partidos.filter(p => p.ronda === 'zona');
  if (zona.length !== 4) return null;
  const por = Object.fromEntries(zona.map(p => [p.orden, p]));
  if (!por[1] || !por[2] || !por[3] || !por[4]) return null;
  if (!por[1].perdedor_partido_id || !por[2].perdedor_partido_id) return null;   // P1/P2 alimentan P3/P4
  return por;
}

/** ¿Se pueden cambiar los partidos iniciales? → null o el motivo. */
function motivoBloqueo(torneo, por) {
  if (['finalizado', 'cancelado'].includes(torneo.estado)) return `El torneo está ${torneo.estado}.`;
  for (const n of [1, 2]) {
    if (JUGADO.includes(por[n].estado)) return `El partido ${n} ya tiene resultado: no se puede cambiar el armado sin alterar resultados.`;
    if (por[n].iniciado_at) return `El partido ${n} ya comenzó.`;
  }
  for (const n of [3, 4]) {
    if (JUGADO.includes(por[n].estado) || por[n].iniciado_at || por[n].pareja1_id || por[n].pareja2_id) return `La segunda ronda de la zona ya está en marcha.`;
  }
  return null;
}

const ordenZona = (parejas) => [...parejas].sort((a, b) => (a.numero_zona ?? 99) - (b.numero_zona ?? 99) || a.id - b.id).map(p => p.id);
const clasico = (ids) => ({ partido1: [ids[0], ids[2]], partido2: [ids[1], ids[3]] });

/** Datos de la zona para la pantalla (null si no es de 4 con este formato). */
function vista(torneo, zona, partidos, parejas) {
  const por = estructura(partidos);
  if (!por || parejas.length !== 4) return null;
  const ids = ordenZona(parejas);
  const cfg = zona.enfrentamientos || null;
  return {
    modo: cfg?.modo === 'personalizado' ? 'personalizado' : 'clasico',
    parejas: ids,
    partido1: [por[1].pareja1_id, por[1].pareja2_id],
    partido2: [por[2].pareja1_id, por[2].pareja2_id],
    clasico: clasico(ids),
    segunda_ronda: torneo.zona4_segunda_ronda || 'cruzada',
    segunda_ronda_label: SEGUNDA[torneo.zona4_segunda_ronda || 'cruzada'],
    editable: !motivoBloqueo(torneo, por),
    bloqueo: motivoBloqueo(torneo, por),
    ...(cfg && { modificado: { usuario: cfg.usuario || null, fecha: cfg.fecha || null } }),
  };
}

/** Valida { modo, partido1, partido2 } contra las 4 parejas de la zona. */
function validar(body, ids) {
  const modo = body.modo === 'personalizado' ? 'personalizado' : body.modo === 'clasico' ? 'clasico' : null;
  if (!modo) throw httpError(400, 'Elegí el tipo de armado (clásico o personalizado).');
  if (modo === 'clasico') return { modo, ...clasico(ids) };
  const p1 = (body.partido1 || []).map(Number), p2 = (body.partido2 || []).map(Number);
  if (p1.length !== 2 || p2.length !== 2 || [...p1, ...p2].some(x => !Number.isInteger(x))) throw httpError(400, 'Elegí las dos parejas de cada partido.');
  if (p1[0] === p1[1] || p2[0] === p2[1]) throw httpError(400, 'Una pareja no puede enfrentarse a sí misma.');
  const todas = [...p1, ...p2];
  if (new Set(todas).size !== 4) throw httpError(400, 'Cada pareja juega un único partido inicial: no se puede repetir una pareja.');
  if (todas.some(x => !ids.includes(x))) throw httpError(400, 'Las parejas tienen que ser las cuatro de la zona.');
  return { modo, partido1: p1, partido2: p2 };
}

/**
 * PUT /torneos/:id/zonas/:zonaId/enfrentamientos { modo, partido1, partido2, aplicar }
 * aplicar=false → vista previa con advertencias de programación (no guarda).
 */
async function editar(torneo, zonaId, body = {}, { usuario = {}, aplicar = false } = {}) {
  return m.sequelize.transaction(async (t) => {
    const zona = await m.TorneoZona.findOne({ where: { id: zonaId, torneo_id: torneo.id }, transaction: t, lock: t.LOCK.UPDATE });
    if (!zona) throw httpError(404, 'Zona no encontrada.');
    if (fmt.esTodosContraTodos(torneo) || fmt.esZonaUnica(torneo)) throw httpError(409, 'En esta modalidad las zonas juegan todos contra todos: no hay partidos iniciales para elegir.');
    const partidos = await m.TorneoPartido.findAll({ where: { zona_id: zona.id }, transaction: t, lock: t.LOCK.UPDATE });
    const parejas = await m.TorneoPareja.findAll({ where: { zona_id: zona.id }, transaction: t });
    const por = estructura(partidos);
    if (!por || parejas.length !== 4) throw httpError(409, 'Solo las zonas de cuatro parejas con partidos iniciales y segunda ronda permiten editar los enfrentamientos.');
    const bloqueo = motivoBloqueo(torneo, por);
    if (bloqueo) throw httpError(409, bloqueo, { codigo: 'ENFRENTAMIENTOS_BLOQUEADOS' });
    const ids = ordenZona(parejas);
    const nuevo = validar(body, ids);

    // Advertencias de programación: horarios y canchas se conservan; cambia QUIÉN juega cada partido
    const porId = new Map(parejas.map(p => [p.id, p]));
    const dur = Number(torneo.duracion_partido) || 90;
    const advertencias = [];
    const cambios = [];
    for (const [n, par] of [[1, nuevo.partido1], [2, nuevo.partido2]]) {
      const p = por[n];
      const antes = [p.pareja1_id, p.pareja2_id];
      if (antes.join() === par.join()) continue;
      cambios.push({ partido: n, antes, despues: par, fecha: p.fecha, hora: p.hora, field_id: p.field_id });
      if (p.fecha && p.hora) {
        const fuera = par.filter(id => !fx.encajaPreferencia(porId.get(id), { fecha: p.fecha, hora: String(p.hora).slice(0, 5), dur }));
        if (fuera.length) advertencias.push(`Partido ${n} (${p.fecha} ${String(p.hora).slice(0, 5)}): queda fuera del horario preferido de ${fuera.map(id => porId.get(id)?.nombre || `pareja ${id}`).join(' y ')}.`);
      }
    }
    if (cambios.some(c => c.fecha)) advertencias.unshift('Se conservan día, hora y cancha de cada partido: cambian las parejas que los juegan.');
    const resumen = { modo: nuevo.modo, partido1: nuevo.partido1, partido2: nuevo.partido2, cambios, advertencias, segunda_ronda: SEGUNDA[torneo.zona4_segunda_ronda || 'cruzada'] };
    if (!aplicar) return { vista_previa: true, ...resumen };

    for (const c of cambios) {
      const p = por[c.partido];
      const slot = p.fecha && p.hora ? { fecha: p.fecha, hora: String(p.hora).slice(0, 5), dur } : null;
      const fuera = slot ? !c.despues.every(id => fx.encajaPreferencia(porId.get(id), slot)) : p.fuera_preferencia;
      await p.update({ pareja1_id: c.despues[0], pareja2_id: c.despues[1], fuera_preferencia: fuera }, { transaction: t });
    }
    await zona.update({ enfrentamientos: { ...nuevo, usuario: usuario.nombre || null, usuario_id: usuario.id ?? null, fecha: new Date().toISOString() } }, { transaction: t });
    await require('./torneoService').sincronizarAgenda(torneo, t);
    console.log(`[torneos] enfrentamientos · torneo ${torneo.id} · ${zona.nombre} (${zona.id}) · ${nuevo.modo} · P1 ${nuevo.partido1.join('v')} · P2 ${nuevo.partido2.join('v')} · por ${usuario.nombre || usuario.id || '?'}`);
    return { ok: true, ...resumen };
  });
}

/**
 * Aplica la segunda ronda del torneo a las zonas de 4 YA generadas en las que todavía es seguro (P1/P2 sin resultado
 * ni iniciados, P3/P4 vacíos). Las demás conservan su cruce. Se llama dentro de la transacción del update.
 */
async function aplicarSegundaRonda(torneo, segunda, t) {
  const e = fx.enlacesZona4(segunda);
  const zonas = await m.TorneoZona.findAll({ where: { torneo_id: torneo.id }, transaction: t });
  const out = { actualizadas: [], conservadas: [] };
  for (const z of zonas) {
    const partidos = await m.TorneoPartido.findAll({ where: { zona_id: z.id }, transaction: t, lock: t.LOCK.UPDATE });
    const por = estructura(partidos);
    if (!por) continue;
    if (motivoBloqueo({ estado: 'zonas' }, por)) { out.conservadas.push(z.nombre); continue; }
    for (const n of [1, 2]) {
      await por[n].update({
        siguiente_partido_id: por[e[n].ganador.n].id, siguiente_slot: e[n].ganador.slot,
        perdedor_partido_id: por[e[n].perdedor.n].id, perdedor_slot: e[n].perdedor.slot,
      }, { transaction: t });
    }
    out.actualizadas.push(z.nombre);
  }
  return out;
}

module.exports = { estructura, vista, validar, editar, aplicarSegundaRonda, motivoBloqueo, SEGUNDA, JUGADO, Op };
