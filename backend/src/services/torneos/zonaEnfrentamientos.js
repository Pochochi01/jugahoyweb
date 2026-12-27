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
 *  - Cruces de la segunda ronda por zona (torneo_zonas.enfrentamientos.cruces): 'defecto' (= segunda ronda del torneo,
 *    comportamiento anterior) | 'personalizado' { p3: [ref, ref], p4: [ref, ref] } con ref ∈ G1, P1, G2, P2. Se aplican
 *    reescribiendo los enlaces ganador / perdedor de P1 y P2 (los mismos que usa registrarResultado para avanzar): las
 *    parejas de P3 / P4 se resuelven solas con los resultados. La tabla de la zona se calcula por puntos / sets / games
 *    de los partidos jugados (fixtureService.tablaZona): no depende de quién cruza con quién.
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
// Referencias de la segunda ronda: partido de origen y rol (campo de enlace)
const REFS = { G1: [1, 'ganador'], P1: [1, 'perdedor'], G2: [2, 'ganador'], P2: [2, 'perdedor'] };
const REF_LABEL = { G1: 'Ganador P1', P1: 'Perdedor P1', G2: 'Ganador P2', P2: 'Perdedor P2' };

/** P1..P4 de una zona con formato de 4 (o null si la zona no lo tiene). */
function estructura(partidos) {
  const zona = partidos.filter(p => p.ronda === 'zona');
  if (zona.length !== 4) return null;
  const por = Object.fromEntries(zona.map(p => [p.orden, p]));
  if (!por[1] || !por[2] || !por[3] || !por[4]) return null;
  if (!por[1].perdedor_partido_id || !por[2].perdedor_partido_id) return null;   // P1/P2 alimentan P3/P4
  return por;
}

/** ¿Se pueden cambiar los partidos INICIALES? → null o el motivo. */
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
/** ¿Se pueden cambiar los CRUCES de la segunda ronda? Hasta que P3 / P4 comiencen o tengan resultado. */
function motivoBloqueoCruces(torneo, por) {
  if (['finalizado', 'cancelado'].includes(torneo.estado)) return `El torneo está ${torneo.estado}.`;
  for (const n of [3, 4]) {
    if (JUGADO.includes(por[n].estado)) return `El partido ${n} ya tiene resultado: los cruces de la segunda ronda quedan fijos.`;
    if (por[n].iniciado_at) return `El partido ${n} ya comenzó: los cruces de la segunda ronda quedan fijos.`;
  }
  return null;
}

const ordenZona = (parejas) => [...parejas].sort((a, b) => (a.numero_zona ?? 99) - (b.numero_zona ?? 99) || a.id - b.id).map(p => p.id);
const clasico = (ids) => ({ partido1: [ids[0], ids[2]], partido2: [ids[1], ids[3]] });

/** Cruces por defecto (segunda ronda del torneo) como referencias { p3, p4 }. */
function crucesDefecto(segunda) {
  const e = fx.enlacesZona4(segunda || 'cruzada');
  const out = { p3: [null, null], p4: [null, null] };
  for (const [ref, [n, rol]] of Object.entries(REFS)) out[`p${e[n][rol].n}`][e[n][rol].slot - 1] = ref;
  return out;
}
/** Cruces vigentes leídos de los enlaces de P1 / P2. */
function crucesActuales(por) {
  const out = { p3: [null, null], p4: [null, null] };
  for (const [ref, [n, rol]] of Object.entries(REFS)) {
    const dest = rol === 'ganador' ? por[n].siguiente_partido_id : por[n].perdedor_partido_id;
    const slot = rol === 'ganador' ? por[n].siguiente_slot : por[n].perdedor_slot;
    const k = dest === por[3].id ? 'p3' : dest === por[4].id ? 'p4' : null;
    if (k && slot) out[k][slot - 1] = ref;
  }
  return out;
}
const iguales = (a, b) => a.p3.join() === b.p3.join() && a.p4.join() === b.p4.join();
const textoCruces = (c) => `P3: ${c.p3.map(r => REF_LABEL[r]).join(' vs ')} · P4: ${c.p4.map(r => REF_LABEL[r]).join(' vs ')}`;

/** Valida { modo, p3, p4 } de la segunda ronda. */
function validarCruces(body, segunda) {
  const modo = body?.modo === 'personalizado' ? 'personalizado' : body?.modo === 'defecto' ? 'defecto' : null;
  if (!modo) throw httpError(400, 'Elegí el tipo de cruces (por defecto o personalizados).');
  if (modo === 'defecto') return { modo, ...crucesDefecto(segunda) };
  const p3 = (body.p3 || []).map(String), p4 = (body.p4 || []).map(String);
  if (p3.length !== 2 || p4.length !== 2) throw httpError(400, 'Elegí los dos participantes de los partidos 3 y 4.');
  const todas = [...p3, ...p4];
  if (todas.some(r => !REFS[r])) throw httpError(400, 'Referencia inválida (Ganador / Perdedor de P1 o P2).');
  if (new Set(todas).size !== 4) throw httpError(400, 'Cada referencia se usa una sola vez: no se puede repetir.');
  return { modo, p3, p4 };
}

/** Avisos deportivos de una configuración de cruces (la tabla sigue siendo válida: todos juegan 2 partidos). */
function avisosCruces(c) {
  const out = [];
  for (const k of ['p3', 'p4']) {
    const [a, b] = c[k];
    if (REFS[a][0] === REFS[b][0]) out.push(`Partido ${k.slice(1)}: ${REF_LABEL[a]} vs ${REF_LABEL[b]} es una revancha del partido ${REFS[a][0]}. La posición se define por puntos, diferencia de sets y de games (el enfrentamiento directo queda con el último resultado).`);
  }
  return out;
}

/** Reescribe los enlaces de P1 / P2 según los cruces y recalcula las parejas de P3 / P4 con los resultados cargados. */
async function aplicarCruces(por, cruces, t) {
  const destino = {};
  for (const k of ['p3', 'p4']) cruces[k].forEach((ref, i) => { destino[ref] = { id: por[k === 'p3' ? 3 : 4].id, slot: i + 1 }; });
  for (const n of [1, 2]) {
    const g = destino[`G${n}`], l = destino[`P${n}`];
    await por[n].update({ siguiente_partido_id: g.id, siguiente_slot: g.slot, perdedor_partido_id: l.id, perdedor_slot: l.slot }, { transaction: t });
  }
  // Participantes de P3 / P4: desde los resultados de P1 / P2 (referencias dinámicas, nunca parejas fijas a mano)
  const parejas = { 3: [null, null], 4: [null, null] };
  for (const n of [1, 2]) {
    if (!JUGADO.includes(por[n].estado)) continue;
    const res = await m.TorneoResultado.findOne({ where: { partido_id: por[n].id }, transaction: t });
    if (!res?.ganador_id) continue;
    const perdedor = res.ganador_id === por[n].pareja1_id ? por[n].pareja2_id : por[n].pareja1_id;
    for (const [ref, pid] of [[`G${n}`, res.ganador_id], [`P${n}`, perdedor]]) {
      const d = destino[ref];
      parejas[d.id === por[3].id ? 3 : 4][d.slot - 1] = pid;
    }
  }
  for (const n of [3, 4]) await por[n].update({ pareja1_id: parejas[n][0], pareja2_id: parejas[n][1] }, { transaction: t });
}

/** Datos de la zona para la pantalla (null si no es de 4 con este formato). */
function vista(torneo, zona, partidos, parejas) {
  const por = estructura(partidos);
  if (!por || parejas.length !== 4) return null;
  const ids = ordenZona(parejas);
  const cfg = zona.enfrentamientos || null;
  const actuales = crucesActuales(por);
  const defecto = crucesDefecto(torneo.zona4_segunda_ronda);
  return {
    modo: cfg?.modo === 'personalizado' ? 'personalizado' : 'clasico',
    parejas: ids,
    partido1: [por[1].pareja1_id, por[1].pareja2_id],
    partido2: [por[2].pareja1_id, por[2].pareja2_id],
    clasico: clasico(ids),
    segunda_ronda: torneo.zona4_segunda_ronda || 'cruzada',
    segunda_ronda_label: SEGUNDA[torneo.zona4_segunda_ronda || 'cruzada'],
    cruces: { modo: cfg?.cruces?.modo === 'personalizado' ? 'personalizado' : 'defecto', p3: actuales.p3, p4: actuales.p4, texto: textoCruces(actuales) },
    cruces_defecto: defecto,
    editable: !motivoBloqueo(torneo, por),
    bloqueo: motivoBloqueo(torneo, por),
    editable_cruces: !motivoBloqueoCruces(torneo, por),
    bloqueo_cruces: motivoBloqueoCruces(torneo, por),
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
 * PUT /torneos/:id/zonas/:zonaId/enfrentamientos { modo, partido1, partido2, cruces?: { modo, p3, p4 }, aplicar }
 * Partidos iniciales: solo si P1 / P2 no se jugaron ni comenzaron (y P3 / P4 vacíos). Cruces: hasta que P3 / P4
 * comiencen. Todo en una transacción (sin configuraciones parciales). aplicar=false → vista previa (no guarda).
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
    const ids = ordenZona(parejas);
    const cfgAnt = zona.enfrentamientos || {};

    // ── Partidos iniciales ──
    const nuevo = validar(body, ids);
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
    const modoAnt = cfgAnt.modo === 'personalizado' ? 'personalizado' : 'clasico';
    if (cambios.length || nuevo.modo !== modoAnt) {
      const bloqueo = motivoBloqueo(torneo, por);
      if (bloqueo) throw httpError(409, bloqueo, { codigo: 'ENFRENTAMIENTOS_BLOQUEADOS' });
    }
    if (cambios.some(c => c.fecha)) advertencias.unshift('Se conservan día, hora y cancha de cada partido: cambian las parejas que los juegan.');

    // ── Cruces de la segunda ronda (opcional: sin `cruces` se conservan los vigentes) ──
    const actuales = crucesActuales(por);
    const cruces = body.cruces ? validarCruces(body.cruces, torneo.zona4_segunda_ronda) : { modo: cfgAnt.cruces?.modo === 'personalizado' ? 'personalizado' : 'defecto', ...actuales };
    const cambianCruces = !iguales(cruces, actuales) || (cfgAnt.cruces?.modo || 'defecto') !== cruces.modo;
    if (cambianCruces) {
      const b = motivoBloqueoCruces(torneo, por);
      if (b) throw httpError(409, b, { codigo: 'CRUCES_BLOQUEADOS' });
      if (!iguales(cruces, actuales) && [3, 4].some(n => por[n].pareja1_id || por[n].pareja2_id)) advertencias.push('La segunda ronda ya tiene parejas asignadas por resultados cargados: se recalculan con los nuevos cruces.');
    }
    advertencias.push(...avisosCruces(cruces));
    const resumen = {
      modo: nuevo.modo, partido1: nuevo.partido1, partido2: nuevo.partido2, cambios, advertencias,
      cruces: { modo: cruces.modo, p3: cruces.p3, p4: cruces.p4, texto: textoCruces(cruces), cambian: !iguales(cruces, actuales) },
      segunda_ronda: textoCruces(cruces),
    };
    if (!aplicar) return { vista_previa: true, ...resumen };

    for (const c of cambios) {
      const p = por[c.partido];
      const slot = p.fecha && p.hora ? { fecha: p.fecha, hora: String(p.hora).slice(0, 5), dur } : null;
      const fuera = slot ? !c.despues.every(id => fx.encajaPreferencia(porId.get(id), slot)) : p.fuera_preferencia;
      await p.update({ pareja1_id: c.despues[0], pareja2_id: c.despues[1], fuera_preferencia: fuera }, { transaction: t });
    }
    if (!iguales(cruces, actuales)) await aplicarCruces(por, cruces, t);
    await zona.update({ enfrentamientos: {
      modo: nuevo.modo, partido1: nuevo.partido1, partido2: nuevo.partido2,
      cruces: { modo: cruces.modo, ...(cruces.modo === 'personalizado' && { p3: cruces.p3, p4: cruces.p4 }) },
      usuario: usuario.nombre || null, usuario_id: usuario.id ?? null, fecha: new Date().toISOString(),
    } }, { transaction: t });
    await require('./torneoService').sincronizarAgenda(torneo, t);
    console.log(`[torneos] enfrentamientos · torneo ${torneo.id} · ${zona.nombre} (${zona.id}) · ${nuevo.modo} · P1 ${nuevo.partido1.join('v')} · P2 ${nuevo.partido2.join('v')} · cruces ${cruces.modo} (${textoCruces(cruces)}) · por ${usuario.nombre || usuario.id || '?'}`);
    return { ok: true, ...resumen };
  });
}

/**
 * Aplica la segunda ronda del torneo a las zonas de 4 YA generadas en las que todavía es seguro (P1/P2 sin resultado
 * ni iniciados, P3/P4 vacíos). Las demás conservan su cruce; las zonas con cruces PERSONALIZADOS no se tocan.
 */
async function aplicarSegundaRonda(torneo, segunda, t) {
  const e = fx.enlacesZona4(segunda);
  const zonas = await m.TorneoZona.findAll({ where: { torneo_id: torneo.id }, transaction: t });
  const out = { actualizadas: [], conservadas: [], personalizadas: [] };
  for (const z of zonas) {
    const partidos = await m.TorneoPartido.findAll({ where: { zona_id: z.id }, transaction: t, lock: t.LOCK.UPDATE });
    const por = estructura(partidos);
    if (!por) continue;
    if (z.enfrentamientos?.cruces?.modo === 'personalizado') { out.personalizadas.push(z.nombre); continue; }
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

module.exports = { estructura, vista, validar, validarCruces, crucesDefecto, crucesActuales, editar, aplicarSegundaRonda, motivoBloqueo, motivoBloqueoCruces, SEGUNDA, REFS, JUGADO, Op };
