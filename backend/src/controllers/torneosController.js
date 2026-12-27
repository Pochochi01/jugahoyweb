'use strict';
/**
 * controllers/torneosController.js
 * CRUD de torneos, imagen del evento, gestión de canchas/horarios y armado
 * del fixture (zonas + llave). Todo bajo /api/torneos/club/:complexId.
 */
const fs = require('fs');
const path = require('path');
const { Op } = require('sequelize');
const { Torneo, TorneoCancha, TorneoPartido, TorneoPareja, TorneoCategoria, TorneoLiga, Field, Profesor, sequelize } = require('../models');
const rk = require('../services/torneos/rankingService');
const permisos = require('../services/torneos/torneoPermisos');
const propiedad = require('../services/torneos/torneoPropiedad');
const { DEPORTES } = require('../models/Escuela');
const svc = require('../services/torneos/torneoService');
const fx  = require('../services/torneos/fixtureService');
const fmt = require('../services/torneos/formatoPartido');
const visibilidad = require('../services/torneos/visibilidad');
const dv  = require('../services/torneos/divisiones');
const clasif = require('../services/torneos/clasificacion');
const enfr = require('../services/torneos/zonaEnfrentamientos');
const duracionSvc = require('../services/torneos/duracionPartidos');

const send = (res, err) => res.status(err.status || 500).json({ message: err.message, ...(err.inconsistencias && { inconsistencias: err.inconsistencias }), ...(err.conflictos && { conflictos: err.conflictos }), ...(err.codigo && { codigo: err.codigo }) });

const CAMPO_LABEL = {
  deporte: 'deporte', genero: 'género', fecha_inicio: 'fecha de inicio', fecha_fin: 'fecha de fin', duracion_partido: 'duración del partido',
  tipo: 'tipo de torneo', formato: 'modalidad', clasificacion: 'reglas de clasificación', zona4_segunda_ronda: 'segunda ronda de las zonas de 4', tercer_set: '3er set', parejas_por_zona: 'parejas por zona', clasifican_por_zona: 'clasificados por zona',
};
const CAMPOS = ['nombre', 'deporte', 'descripcion', 'categoria', 'genero', 'generos', 'fecha_inicio', 'fecha_fin', 'cupo_parejas', 'tipo', 'tercer_set', 'formato', 'formato_partidos',
  'precio_inscripcion', 'parejas_por_zona', 'clasifican_por_zona', 'duracion_partido', 'descanso_minimo', 'clasificacion', 'zona4_segunda_ronda'];

// Transiciones de estado que el organizador puede pedir a mano
// (zonas / llaves se alcanzan generando el fixture).
const TRANSICIONES = {
  borrador:    ['inscripcion', 'cancelado'],
  inscripcion: ['borrador', 'cancelado'],
  zonas:       ['cancelado'],
  llaves:      ['cancelado'],
  finalizado:  [],
  cancelado:   ['borrador'],
};

function validarTorneo(body, actual = {}) {
  const d = {};
  for (const k of CAMPOS) if (body[k] !== undefined) d[k] = body[k];
  const v = { ...actual, ...d };
  const err = (m) => Object.assign(new Error(m), { status: 400 });
  if (!v.nombre || String(v.nombre).trim().length < 3) throw err('Nombre requerido.');
  if (v.deporte != null && !DEPORTES.includes(v.deporte)) throw err('Deporte inválido.');
  // Géneros habilitados (uno o varios). Clientes viejos mandan solo `genero` → [genero].
  if (d.generos !== undefined || d.genero !== undefined || !actual.id) {
    d.generos = dv.normalizarGeneros(d.generos !== undefined ? d.generos : [d.genero ?? actual.genero]);
    // genero = principal (compatibilidad: listados, tickets, avisos); se conserva si sigue habilitado
    d.genero = d.generos.includes(actual.genero) ? actual.genero : d.generos[0];
  }
  if (!v.fecha_inicio || !v.fecha_fin || v.fecha_fin < v.fecha_inicio) throw err('Fechas inválidas.');
  if (Number(v.cupo_parejas) < 2) throw err('El cupo mínimo es 2 parejas.');
  if (Number(v.precio_inscripcion) < 0) throw err('Precio inválido.');
  if (v.parejas_por_zona != null && !(v.parejas_por_zona >= 2 && v.parejas_por_zona <= 6)) throw err('Parejas por zona: 2 a 6.');
  if (v.clasifican_por_zona != null && !(v.clasifican_por_zona >= 1 && v.clasifican_por_zona <= 4)) throw err('Clasifican por zona: 1 a 4.');
  // Relámpago: partidos cortos (desde 10 min); tradicional: 30 a 180 como siempre
  { const [dmin, dmax] = duracionSvc.rangoDuracion(v); if (v.duracion_partido != null && !(v.duracion_partido >= dmin && v.duracion_partido <= dmax)) throw err(`Duración de partido: ${dmin} a ${dmax} min.`); }
  if (v.zona4_segunda_ronda != null && !['cruzada', 'ganadores'].includes(v.zona4_segunda_ronda)) throw err('Segunda ronda de zonas de 4 inválida (cruzada o ganadores).');
  if (v.tipo != null && !['unico', 'anual'].includes(v.tipo)) throw err('Tipo de torneo inválido (único o anual).');
  if (v.tercer_set != null && !['set', 'super_tiebreak'].includes(v.tercer_set)) throw err('Tercer set inválido.');
  if (v.formato != null && !fmt.FORMATOS[v.formato]) throw err(`Modalidad inválida (${Object.values(fmt.FORMATOS).map(f => f.label).join(', ')}).`);
  // Todos contra todos: zonas de 4 (de 5 con el sobrante), armadas por el sistema
  if (v.formato === 'relampago_rr') d.parejas_por_zona = 4;
  // Reglas de clasificación (terceros de zonas de 4 / mejores terceros / personalizada). null = tradicional anterior.
  // Los modos "dos primeros" (A, B, C) fijan clasifican_por_zona = 2.
  if (d.clasificacion !== undefined) {
    d.clasificacion = clasif.validar(d.clasificacion, actual.clasificacion);
    if (clasif.fuerzaDos(d.clasificacion)) d.clasifican_por_zona = 2;
  }
  // Zona Única: una zona con todas las parejas; los 2 primeros juegan la final
  if (v.formato === 'zona_unica') { d.clasifican_por_zona = 2; if (d.clasificacion !== undefined || actual.clasificacion) d.clasificacion = null; }
  // Relámpago / Zona Única: la regla de cada fase se valida y normaliza (games, tie-break, súper TB, final y método de carga)
  if (fmt.esRelampago(v)) {
    if (d.formato !== undefined || d.formato_partidos !== undefined) {
      const cfg = typeof v.formato_partidos === 'string' ? JSON.parse(v.formato_partidos) : (v.formato_partidos || {});
      d.formato_partidos = fmt.normalizarFormato(fmt.esZonaUnica(v) ? { ...cfg, zona_unica: true } : { ...cfg, zona_unica: undefined });
    }
  }
  else if (d.formato !== undefined || d.formato_partidos !== undefined) d.formato_partidos = null;
  return d;
}

/**
 * Liga + categorías del body. Compatibilidad: un cliente viejo que manda solo
 * `categoria` (número) se toma como categorias = [categoria].
 */
async function validarLigaYCategorias(clubId, body, actual = null) {
  const out = {};
  if (body.liga_id !== undefined || !actual) out.liga = await rk.ligaDelClub(clubId, body.liga_id, { activa: !actual || Number(body.liga_id) !== actual.liga_id });
  const lista = body.categorias ?? (body.categoria != null ? [body.categoria] : (actual ? undefined : []));
  if (lista !== undefined) out.categorias = await rk.validarCategorias(lista);
  return out;
}

/** Agrega categorías (con su estado) y liga a cada torneo de la respuesta. */
async function conCategorias(torneos, { publico = false } = {}) {
  const lista = Array.isArray(torneos) ? torneos : [torneos];
  const ids = lista.map(t => t.id);
  const [cats, ligas] = await Promise.all([
    TorneoCategoria.findAll({ where: { torneo_id: ids }, order: [['categoria_id', 'DESC'], ['genero', 'ASC']], raw: true }),
    TorneoLiga.findAll({ where: { id: [...new Set(lista.map(t => t.liga_id))] }, attributes: ['id', 'nombre', 'estado'], raw: true }),
  ]);
  // Visibilidad: con inscripciones cerradas, las divisiones con < 3 parejas (sin actividad) se ocultan.
  // Lo público nunca las recibe; el panel las recibe marcadas (`oculta`) para el filtro "Mostrar…".
  const vis = await visibilidad.calcular(lista, cats);
  const out = lista.map(t => ({
    ...(t.toJSON ? t.toJSON() : t),
    liga: ligas.find(l => l.id === t.liga_id) || null,
    // Público: solo los géneros que tienen alguna división visible (8va Femenino visible y 8va Masculino
    // oculta → no se anuncia "Masculino"). El panel recibe los habilitados (los usa el formulario).
    generos: publico ? dv.generosDe(t).filter(g => cats.some(c => c.torneo_id === t.id && c.genero === g && !visibilidad.campos(vis, c).oculta)) : dv.generosDe(t),
    // Divisiones (categoría × género); `clave` = "5:femenino" (la usan las pantallas y la API)
    categorias: cats.filter(c => c.torneo_id === t.id && !(publico && visibilidad.campos(vis, c).oculta)).map(c => ({
      ...visibilidad.campos(vis, c),
      clave: dv.claveDe(c), categoria_id: c.categoria_id, genero: c.genero, nombre: dv.nombreDe(c), categoria_nombre: dv.categoriaNombreDe(c), categoria_original: rk.nombreCat(c.categoria_id), nombre_personalizado: c.nombre_personalizado || null,
      estado: c.estado, puntos_asignados: !!c.puntos_asignados, inscripciones_cerradas: !!c.inscripciones_cerradas,
    })),
  }));
  return Array.isArray(torneos) ? out : out[0];
}

/**
 * Sincroniza las DIVISIONES del torneo (categorías × géneros habilitados).
 *  - Se agregan las combinaciones nuevas (pendientes).
 *  - Una división que deja de estar habilitada solo se quita si no tiene parejas ni fixture. Si tiene,
 *    NO se toca nada (no se borran ni mueven inscripciones): 409 con el detalle para que el
 *    administrador lo resuelva (dar de baja o pasar esas parejas) o vuelva a habilitarla.
 */
async function guardarDivisiones(torneo, categorias, generos, transaction) {
  const actuales = await TorneoCategoria.findAll({ where: { torneo_id: torneo.id }, transaction });
  const deseadas = categorias.flatMap(c => generos.map(g => dv.clave(c, g)));
  const quitar = actuales.filter(c => !deseadas.includes(dv.claveDe(c)));
  const agregar = deseadas.filter(k => !actuales.some(c => dv.claveDe(c) === k)).map(dv.parseClave);
  const conflictos = [];
  for (const c of quitar) {
    const n = await TorneoPareja.count({ where: { torneo_id: torneo.id, ...dv.div(c) }, transaction });
    if (n) conflictos.push(`${dv.nombreDe(c)} tiene ${n} pareja(s) inscripta(s)`);
    else if (c.estado !== 'pendiente') conflictos.push(`${dv.nombreDe(c)} ya armó su fixture`);
  }
  if (conflictos.length) {
    throw Object.assign(new Error(`No se puede deshabilitar: ${conflictos.join('; ')}. Dá de baja o pasá esas inscripciones a otra división, o mantené la división habilitada.`), { status: 409, conflictos });
  }
  for (const c of quitar) await c.destroy({ transaction });
  if (agregar.length) await TorneoCategoria.bulkCreate(agregar.map(d => ({ torneo_id: torneo.id, categoria_id: d.categoria_id, genero: d.genero, estado: 'pendiente' })), { transaction });
  // categoria = principal (compatibilidad: mensajes, listados viejos)
  await torneo.update({ categoria: Math.max(...categorias) }, { transaction });
}

/**
 * Nombres personalizados de las categorías (SOLO modalidades relámpago; solo visual).
 * body.nombres_categorias = { "8": "SUMA 15", "7": "" } → "" o null restaura el nombre original.
 * Se aplica a todas las divisiones (géneros) de esa categoría en ESTE torneo; el catálogo no se toca.
 * Si el torneo no es relámpago se limpian (las otras modalidades muestran siempre el nombre original).
 */
function validarNombres(body, categoriasTorneo) {
  const v = body.nombres_categorias;
  if (v === undefined) return undefined;
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error('nombres_categorias inválido.'), { status: 400 });
  const out = {};
  for (const [k, nombre] of Object.entries(v)) {
    const cat = Number(k);
    if (!categoriasTorneo.includes(cat)) throw Object.assign(new Error(`La categoría ${rk.nombreCat(cat) || k} no pertenece a este torneo.`), { status: 400 });
    out[cat] = dv.normalizarNombre(nombre, cat);
  }
  return out;
}
async function guardarNombres(torneo, nombres, transaction) {
  if (!fmt.esRelampago(torneo)) {
    await TorneoCategoria.update({ nombre_personalizado: null }, { where: { torneo_id: torneo.id }, transaction });
    return;
  }
  if (!nombres) return;
  for (const [cat, nombre] of Object.entries(nombres)) {
    await TorneoCategoria.update({ nombre_personalizado: nombre }, { where: { torneo_id: torneo.id, categoria_id: Number(cat) }, transaction });
  }
}

/** ¿El club tiene canchas activas del deporte? (sin deporte: de cualquiera) */
async function clubTieneDeporte(clubId, deporte = null) {
  return (await Field.count({ where: { complex_id: clubId, activa: true, ...(deporte ? { deporte } : {}) } })) > 0;
}

// ── CRUD ──────────────────────────────────────────────────────
async function list(req, res) {
  try {
    // Torneos exclusivos de pádel: el listado nunca muestra otros deportes
    const where = { id_tenant: req.clubId, deporte: 'padel' };
    const torneos = await Torneo.findAll({
      where,
      include: [{ model: Profesor, as: 'profesores', attributes: ['id', 'nombre', 'apellido'], through: { attributes: ['rol'] } }],
      order: [['fecha_inicio', 'DESC']],
    });
    const conteos = await TorneoPareja.findAll({
      where: { torneo_id: torneos.map(t => t.id) },
      attributes: ['torneo_id', 'estado_pago', [Torneo.sequelize.fn('COUNT', '*'), 'n']],
      group: ['torneo_id', 'estado_pago'], raw: true,
    });
    const enriquecidos = await conCategorias(torneos);
    res.json({
      habilitado: await clubTieneDeporte(req.clubId, 'padel'),
      torneos: enriquecidos.map((t, i) => ({
        ...t,
        ...propiedad.info(req, torneos[i]),   // creador, es_mio, puede_modificar (Mis torneos / Otros torneos)
        inscriptas: conteos.filter(c => c.torneo_id === t.id && ['pendiente', 'pagado'].includes(c.estado_pago)).reduce((a, c) => a + Number(c.n), 0),
        pagadas: conteos.filter(c => c.torneo_id === t.id && c.estado_pago === 'pagado').reduce((a, c) => a + Number(c.n), 0),
      })),
    });
  } catch (err) { send(res, err); }
}

async function get(req, res) {
  try { res.json({ ...(await conCategorias(req.torneo)), ...propiedad.info(req, req.torneo) }); } catch (err) { send(res, err); }
}

async function create(req, res) {
  try {
    // Deporte fijo en pádel y canchas de pádel validadas por requireTorneoPadel
    const data = { ...validarTorneo(req.body), deporte: 'padel' };
    const { liga, categorias } = await validarLigaYCategorias(req.clubId, req.body);
    const torneo = await sequelize.transaction(async (t) => {
      const nuevo = await Torneo.create({ ...data, categoria: Math.max(...categorias), liga_id: liga.id, id_tenant: req.clubId, estado: 'borrador', ...propiedad.creadorNuevo(req) }, { transaction: t });
      await guardarDivisiones(nuevo, categorias, dv.generosDe(nuevo), t);
      await guardarNombres(nuevo, validarNombres(req.body, categorias), t);
      return nuevo;
    });
    console.log(`[torneos] torneo ${torneo.id} creado por ${torneo.creado_por_tipo} ${torneo.creado_por_id} (${torneo.creado_por_nombre}) · liga "${liga.nombre}" · categorías ${categorias.map(rk.nombreCat).join(', ')} · géneros ${dv.generosDe(torneo).join(', ')}`);
    res.status(201).json({ ...(await conCategorias(torneo)), ...propiedad.info(req, torneo) });
  } catch (err) { send(res, err); }
}

async function update(req, res) {
  try {
    const t = req.torneo;
    const data = validarTorneo(req.body, t.toJSON());
    const { liga, categorias } = await validarLigaYCategorias(req.clubId, req.body, t);
    // La liga define el ranking: no se cambia una vez asignados puntos
    if (liga && liga.id !== t.liga_id && t.puntos_asignados) return res.status(409).json({ message: 'El torneo ya asignó puntos en su liga: no se puede cambiar de liga.' });
    // Con fixture armado:
    //  - fijos: deporte, género, fechas, duración y liga (determinan inscriptos y programación)
    //  - tipo de torneo: editable mientras no se hayan asignado los puntos del ranking
    //  - modalidad, 3er set, parejas por zona y clasificados: editables mientras no haya resultados
    //    cargados ni llave armada; si ya hay zonas, se avisa que hay que rearmarlas
    let aviso = null;
    if (!['borrador', 'inscripcion'].includes(t.estado)) {
      const cambia = (k) => data[k] !== undefined && String(data[k]) !== String(t[k] ?? '');
      if (liga && liga.id !== t.liga_id) return res.status(409).json({ message: 'No se puede cambiar la liga con el fixture armado.' });
      for (const k of ['deporte', 'fecha_inicio', 'fecha_fin']) {
        if (cambia(k)) return res.status(409).json({ message: `No se puede cambiar "${CAMPO_LABEL[k] || k}" con el fixture armado.` });
      }
      // Duración con fixture armado: se cambia desde "Duración de los partidos" (revisa y reprograma los horarios)
      if (cambia('duracion_partido')) return res.status(409).json({ message: 'Con el fixture armado la duración se cambia desde "Duración de los partidos": revisa y ajusta los horarios antes de guardar.', codigo: 'USAR_CAMBIO_DURACION' });
      if (cambia('tipo')) {
        const asignados = t.puntos_asignados || await TorneoCategoria.count({ where: { torneo_id: t.id, puntos_asignados: true } });
        if (asignados) return res.status(409).json({ message: 'No se puede cambiar el tipo de torneo: ya se asignaron los puntos del ranking.' });
      }
      // Reglas de clasificación: no generan pérdida de datos mientras ninguna llave esté armada
      const cambiaClasif = data.clasificacion !== undefined && JSON.stringify(clasif.normalizar(data.clasificacion)?.modo ?? null) + (clasif.normalizar(data.clasificacion)?.extra ?? 0)
        !== JSON.stringify(clasif.normalizar(t.clasificacion)?.modo ?? null) + (clasif.normalizar(t.clasificacion)?.extra ?? 0);
      if (cambiaClasif && await TorneoCategoria.count({ where: { torneo_id: t.id, estado: ['llaves', 'finalizado'] } })) {
        return res.status(409).json({ message: 'No se pueden cambiar las reglas de clasificación: ya hay una llave armada. Las llaves existentes no se modifican.', codigo: 'LLAVE_ARMADA' });
      }
      const estructurales = ['formato', 'tercer_set', 'parejas_por_zona', 'clasifican_por_zona'].filter(cambia);
      if (estructurales.length) {
        const nombres = estructurales.map(k => CAMPO_LABEL[k]).join(', ');
        const conResultados = await TorneoPartido.count({ where: { torneo_id: t.id, es_bye: false, estado: ['jugado', 'walkover'] } });
        if (conResultados) return res.status(409).json({ message: `No se puede cambiar ${nombres}: ya hay resultados cargados.` });
        if (await TorneoCategoria.count({ where: { torneo_id: t.id, estado: ['llaves', 'finalizado'] } })) return res.status(409).json({ message: `No se puede cambiar ${nombres}: ya hay una llave armada.` });
        if (estructurales.some(k => ['formato', 'parejas_por_zona'].includes(k)) || cambia('tipo')) {
          aviso = 'Las zonas ya estaban armadas con la configuración anterior: rearmalas (Partidos → Rearmar zonas) para aplicar los cambios.';
        }
      } else if (cambia('tipo')) {
        aviso = 'El nuevo tipo se aplica a la siembra al rearmar las zonas y a la asignación de puntos al finalizar.';
      }
      // Relámpago: una fase puede reconfigurarse mientras no tenga resultados cargados
      if (data.formato_partidos && fmt.esRelampago(t)) {
        const antes = fmt.normalizarFormato(t.formato_partidos);
        const cambiadas = fmt.FASES.filter(f => JSON.stringify(antes[f]) !== JSON.stringify(data.formato_partidos[f]));
        const rondas = fx.ORDEN_RONDAS.concat('zona').filter(r => cambiadas.includes(fmt.faseDeRonda(r)));
        const conResultado = rondas.length && await TorneoPartido.count({ where: { torneo_id: t.id, ronda: rondas, estado: ['jugado', 'walkover'] } });
        if (conResultado) return res.status(409).json({ message: `No se puede cambiar el formato de ${cambiadas.map(f => fmt.FASE_LABEL[f]).join(', ')}: ya hay resultados cargados en esa fase.` });
      }
    }
    if (data.deporte && data.deporte !== t.deporte) {
      // (que haya canchas del nuevo deporte lo valida requireDeporteDisponible)
      if (await TorneoCancha.count({ where: { torneo_id: t.id } })) return res.status(409).json({ message: 'Quitá las canchas asignadas antes de cambiar el deporte.' });
    }
    delete data.categoria;   // se deriva de las categorías del torneo
    await sequelize.transaction(async (tx) => {
      const segundaAntes = t.zona4_segunda_ronda || 'cruzada';
      await t.update({ ...data, ...(liga && { liga_id: liga.id }) }, { transaction: tx });
      // Segunda ronda de zonas de 4: se aplica a las zonas generadas donde todavía es seguro (sin resultados)
      if (data.zona4_segunda_ronda && data.zona4_segunda_ronda !== segundaAntes) {
        const r = await enfr.aplicarSegundaRonda(t, data.zona4_segunda_ronda, tx);
        if (r.actualizadas.length || r.conservadas.length || r.personalizadas?.length) {
          aviso = [aviso, r.actualizadas.length && `Segunda ronda actualizada en ${r.actualizadas.join(', ')}.`, r.conservadas.length && `${r.conservadas.join(', ')} ya tienen resultados o partidos iniciados: conservan su cruce.`, r.personalizadas?.length && `${r.personalizadas.join(', ')} tienen cruces personalizados: no se modifican.`].filter(Boolean).join(' ');
        }
        console.log(`[torneos] torneo ${t.id} · segunda ronda zonas de 4: ${segundaAntes} → ${data.zona4_segunda_ronda} · actualizadas ${r.actualizadas.join(',') || '—'} · conservadas ${r.conservadas.join(',') || '—'}`);
      }
      // Divisiones = categorías × géneros (cambia si cambió cualquiera de las dos)
      if (categorias || data.generos) {
        const cats = categorias || [...new Set((await TorneoCategoria.findAll({ where: { torneo_id: t.id }, attributes: ['categoria_id'], transaction: tx })).map(c => c.categoria_id))];
        await guardarDivisiones(t, cats, dv.generosDe(t), tx);
      }
      const catsTorneo = categorias || [...new Set((await TorneoCategoria.findAll({ where: { torneo_id: t.id }, attributes: ['categoria_id'], transaction: tx })).map(c => c.categoria_id))];
      const nombres = validarNombres(req.body, catsTorneo);
      if (nombres) {
        const antes = await TorneoCategoria.findAll({ where: { torneo_id: t.id }, attributes: ['categoria_id', 'nombre_personalizado'], raw: true, transaction: tx });
        const cambios = Object.entries(nombres).filter(([c, n]) => antes.some(a => a.categoria_id === Number(c) && (a.nombre_personalizado || null) !== n));
        if (cambios.length) console.log(`[torneos] torneo ${t.id} · nombres de categoría: ${cambios.map(([c, n]) => `${rk.nombreCat(Number(c))} → ${n || '(original)'}`).join(', ')} · ${autor(req).nombre || (req.organizador ? `organizador ${req.organizador.id}` : "?")}`);
      }
      await guardarNombres(t, nombres, tx);
    });
    res.json({ ...(await conCategorias(t)), ...(aviso && { aviso }) });
  } catch (err) { send(res, err); }
}

async function remove(req, res) {
  try {
    const t = req.torneo;
    const pagadas = await TorneoPareja.count({ where: { torneo_id: t.id, estado_pago: 'pagado' } });
    if (pagadas > 0) return res.status(409).json({ message: 'Hay inscripciones pagadas: cancelá el torneo y reembolsá en lugar de eliminarlo.' });
    await svc.eliminarTorneo(t);
    res.json({ ok: true });
  } catch (err) { send(res, err); }
}

async function cambiarEstado(req, res) {
  try {
    const t = req.torneo;
    const { estado } = req.body;
    if (!(TRANSICIONES[t.estado] || []).includes(estado)) {
      return res.status(409).json({ message: `No se puede pasar de "${t.estado}" a "${estado}".` });
    }
    if (estado === 'inscripcion') {
      const canchas = await TorneoCancha.count({ where: { torneo_id: t.id } });
      if (!canchas) return res.status(400).json({ message: 'Asigná canchas y horarios antes de abrir la inscripción.' });
    }
    // Cancelar libera las canchas en la agenda; salir de 'cancelado' las vuelve a bloquear
    await svc.conTransaccion(async (tx) => {
      const eraCancelado = t.estado === 'cancelado';
      await t.update({ estado }, { transaction: tx });
      if (estado === 'cancelado' || eraCancelado) await svc.sincronizarAgenda(t, tx);
    });
    res.json(await conCategorias(t));
  } catch (err) { send(res, err); }
}

// ── Imagen del evento (se imprime en los tickets QR) ──────────
async function subirImagen(req, res) {
  try {
    if (!req.file) return res.status(400).json({ message: 'Adjuntá una imagen (campo "imagen").' });
    const t = req.torneo;
    const anterior = t.imagen_evento;
    await t.update({ imagen_evento: `/uploads/torneos/${req.file.filename}` });
    if (anterior?.startsWith('/uploads/torneos/')) {
      fs.unlink(path.join(__dirname, '..', '..', anterior), () => {});
    }
    res.json(t);
  } catch (err) { send(res, err); }
}

// ── Canchas y horarios ────────────────────────────────────────
async function getCanchas(req, res) {
  try {
    const [disponibles, asignadas] = await Promise.all([
      Field.findAll({
        where: { complex_id: req.clubId, deporte: req.torneo.deporte || 'padel' },
        attributes: ['id', 'nombre', 'identificador', 'activa', 'hora_apertura', 'hora_cierre', 'techada'],
        order: [['nombre', 'ASC']],
      }),
      TorneoCancha.findAll({ where: { torneo_id: req.torneo.id } }),
    ]);
    const slots = asignadas.length ? await svc.slotsDisponibles(req.torneo) : [];
    res.json({
      canchas_complejo: disponibles.length,
      canchas: disponibles,
      asignadas,
      slots_disponibles: slots.length,
    });
  } catch (err) { send(res, err); }
}

/**
 * PUT canchas cedidas (reemplaza el set completo).
 * body: { canchas: [{ field_id, disponibilidad_horaria: [{fecha|null, desde, hasta}] }] }
 */
async function setCanchas(req, res) {
  try {
    const t = req.torneo;
    if (['llaves', 'finalizado', 'cancelado'].includes(t.estado)) {
      return res.status(409).json({ message: 'No se pueden modificar las canchas en este estado.' });
    }
    const lista = Array.isArray(req.body?.canchas) ? req.body.canchas : [];
    const ids = lista.map(c => Number(c.field_id));
    if (new Set(ids).size !== ids.length) return res.status(400).json({ message: 'Hay canchas repetidas.' });
    const deporte = t.deporte || 'padel';
    const validas = await Field.count({ where: { id: ids, complex_id: req.clubId, deporte } });
    if (validas !== ids.length) return res.status(400).json({ message: `Alguna cancha no es de ${deporte} o no pertenece al club.` });

    const filas = lista.map(c => ({
      torneo_id: t.id,
      field_id: Number(c.field_id),
      disponibilidad_horaria: fx.validarFranjas(c.disponibilidad_horaria, {
        fechaInicio: t.fecha_inicio, fechaFin: t.fecha_fin, requerida: true,
      }),
    }));

    await Torneo.sequelize.transaction(async (tx) => {
      await TorneoCancha.destroy({ where: { torneo_id: t.id, field_id: { [Op.notIn]: ids.length ? ids : [0] } }, transaction: tx });
      for (const f of filas) {
        const [row, creado] = await TorneoCancha.findOrCreate({ where: { torneo_id: t.id, field_id: f.field_id }, defaults: f, transaction: tx });
        if (!creado) await row.update({ disponibilidad_horaria: f.disponibilidad_horaria }, { transaction: tx });
      }
    });
    req.torneo = t;
    return getCanchas(req, res);
  } catch (err) { send(res, err); }
}

/** GET slots libres (para reprogramar a mano). */
async function getSlots(req, res) {
  try {
    const slots = await svc.slotsDisponibles(req.torneo);
    const fields = await Field.findAll({ where: { id: [...new Set(slots.map(s => s.field_id))] }, attributes: ['id', 'nombre', 'identificador'] });
    const nombre = new Map(fields.map(f => [f.id, svc.canchaLabel(f)]));
    res.json(slots.map(({ field_id, fecha, hora }) => ({ field_id, fecha, hora, cancha: nombre.get(field_id) })));
  } catch (err) { send(res, err); }
}

// ── Fixture ───────────────────────────────────────────────────
async function generarZonas(req, res) {
  try {
    const r = await svc.generarZonas(req.torneo, {
      categoria_id: req.body?.categoria_id,
      firma: req.body?.firma,
      usuario: req.user ? autor(req) : { nombre: req.organizador ? `Organizador ${req.organizador.nombre || req.organizador.usuario || req.organizador.id}` : null },
      incluirPendientes: Boolean(req.body?.incluir_pendientes),
      notificar: req.body?.notificar !== false,
    });
    res.json(r);
  } catch (err) { send(res, err); }
}

/** DELETE /torneos/:torneoId/categorias/:categoriaId/llave — solo Administrador General. */
async function borrarLlave(req, res) {
  try {
    const u = req.user;
    res.json(await svc.borrarLlave(req.torneo, req.params.categoriaId, { usuario: { id: u?.id, nombre: u ? `${u.nombre} ${u.apellido || ''}`.trim() : null } }));
  } catch (err) { send(res, err); }
}

async function generarLlave(req, res) {
  try {
    const r = await svc.generarLlave(req.torneo, {
      categoria_id: req.body?.categoria_id, forzar: Boolean(req.body?.forzar), notificar: req.body?.notificar !== false,
      // Desempate manual de terceros (empate absoluto): orden de las parejas empatadas, queda registrado
      ordenTerceros: Array.isArray(req.body?.orden_terceros) ? req.body.orden_terceros : null,
      usuario: req.organizador ? { id: `org-${req.organizador.id}`, nombre: req.organizador.nombre || req.organizador.usuario } : autor(req),
    });
    res.json(r);
  } catch (err) { send(res, err); }
}

const actorNombre = (req) => (req.organizador ? { id: `org-${req.organizador.id}`, nombre: req.organizador.nombre || req.organizador.usuario } : autor(req));
async function enfrentamientosZona(req, res) {
  try { res.json(await enfr.editar(req.torneo, req.params.zonaId, req.body || {}, { usuario: actorNombre(req), aplicar: req.body?.aplicar === true })); } catch (err) { send(res, err); }
}
async function cambiarDuracion(req, res) {
  try { res.json(await duracionSvc.cambiarDuracion(req.torneo, req.body || {}, { usuario: actorNombre(req), aplicar: req.body?.aplicar === true })); } catch (err) { send(res, err); }
}

async function fixture(req, res) {
  try {
    res.json({ torneo: await conCategorias(req.torneo), ...(await svc.fixture(req.torneo, { publico: false, categoria_id: req.query.categoria_id })) });
  } catch (err) { send(res, err); }
}

async function ranking(req, res) {
  try { res.json(await svc.rankingJugadores(req.torneo, req.query.categoria_id)); } catch (err) { send(res, err); }
}

/** POST /torneos/:torneoId/zonas/preview — vista previa de la siembra en serpiente (no guarda). */
// ── Grilla de partidos (orden de juego general) ────────────────
const grillaSvc = require('../services/torneos/grillaService');
/** GET /torneos/:torneoId/grilla */
async function grilla(req, res) { try { res.json(await grillaSvc.grilla(req.torneo, { todas: req.query.todas === '1' })); } catch (err) { send(res, err); } }
/** POST /torneos/:torneoId/grilla/intercambiar { a, b, posiciones? } */
async function grillaIntercambiar(req, res) { try { res.json(await grillaSvc.intercambiar(req.torneo, req.body || {}, { usuario: autor(req) })); } catch (err) { send(res, err); } }
/** POST /torneos/:torneoId/grilla/mover { partido_id, field_id, fecha, hora, posicion } — a un slot vacío */
async function grillaMover(req, res) { try { res.json(await grillaSvc.mover(req.torneo, req.body || {}, { usuario: autor(req), puede: (p) => permisos.puede(req, p) })); } catch (err) { send(res, err); } }
/** POST /torneos/:torneoId/grilla/optimizar { aplicar } — compacta los partidos de zona (aplicar=false: vista previa) */
async function grillaOptimizar(req, res) { try { res.json(await grillaSvc.optimizar(req.torneo, { aplicar: req.body?.aplicar === true, usuario: autor(req) })); } catch (err) { send(res, err); } }
/** POST /torneos/:torneoId/zonas/intercambiar-parejas { pareja_a, pareja_b } — misma división, zonas distintas */
/** POST /torneos/:torneoId/zonas/trasladar-pareja { pareja_id, zona_destino_id, zona_origen_id?, aplicar } — aplicar=false: vista previa */
async function trasladarParejaZona(req, res) { try { res.json(await require('../services/torneos/zonasIntercambio').trasladarPareja(req.torneo, req.body || {}, { usuario: autor(req), aplicar: req.body?.aplicar === true })); } catch (err) { send(res, err); } }
/** POST /torneos/:torneoId/llave/reorganizar { version, partidos: [{ id, pareja1_id, pareja2_id }] } */
async function reorganizarLlave(req, res) { try { res.json(await require('../services/torneos/llaveIntercambio').reorganizar(req.torneo, req.body || {}, { usuario: autor(req) })); } catch (err) { send(res, err); } }
async function intercambiarParejasZona(req, res) { try { res.json(await require('../services/torneos/zonasIntercambio').intercambiarParejas(req.torneo, req.body || {}, { usuario: autor(req) })); } catch (err) { send(res, err); } }
/** POST /torneos/:torneoId/iniciar */
async function desiniciarTorneo(req, res) { try { res.json(await grillaSvc.desiniciarTorneo(req.torneo, { usuario: actorNombre(req), aplicar: req.body?.aplicar === true })); } catch (err) { send(res, err); } }
async function iniciarTorneo(req, res) { try { res.json(await grillaSvc.iniciarTorneo(req.torneo, { usuario: autor(req) })); } catch (err) { send(res, err); } }
/** POST /torneos/:torneoId/grilla/canchas/:fieldId/siguiente */
async function iniciarSiguiente(req, res) { try { res.json(await grillaSvc.iniciarSiguiente(req.torneo, req.params.fieldId, { usuario: autor(req) })); } catch (err) { send(res, err); } }

/** PUT /torneos/:torneoId/zonas/:zonaId/desempate { orden: [pareja_id…] } — Zona Única: sorteo manual del administrador. */
async function desempateZona(req, res) {
  try { res.json(await svc.definirDesempate(req.torneo, req.params.zonaId, req.body?.orden, { usuario: autor(req) })); } catch (err) { send(res, err); }
}

async function previewZonas(req, res) {
  try { res.json(await svc.previsualizarZonas(req.torneo, { categoria_id: req.body?.categoria_id, incluirPendientes: Boolean(req.body?.incluir_pendientes) })); }
  catch (err) { send(res, err); }
}

/** GET /torneos/:torneoId/zonas/historial — auditoría de armados. */
async function historialZonas(req, res) {
  try { res.json(await svc.historialZonas(req.torneo)); } catch (err) { send(res, err); }
}

/** Quién modifica (para la auditoría). */
// ── Propiedad del torneo ──────────────────────────────────────
/** POST /torneos/:torneoId/reabrir — el creador reabre un torneo FINALIZADO para corregir (acción explícita). */
async function reabrir(req, res) {
  try {
    const t = req.torneo;
    if (t.estado !== 'finalizado') return res.status(409).json({ message: 'Solo se reabre un torneo finalizado.' });
    // Vuelve a "llaves": los resultados, cuadros e inscripciones quedan intactos. Al volver a cargar el resultado
    // de una final (o cualquier sincronización de estado) el torneo se finaliza solo otra vez.
    await t.update({ estado: 'llaves' });
    const a = propiedad.actorDe(req);
    console.log(`[torneos][estado] torneo ${t.id} REABIERTO por ${a?.tipo} ${a?.id} (${a?.nombre})`);
    res.json({ ...(await conCategorias(t)), ...propiedad.info(req, t) });
  } catch (err) { send(res, err); }
}
/** PUT /torneos/:torneoId/creador { tipo, id } — asigna el creador a un torneo que no lo tiene (explícito). */
async function asignarCreador(req, res) {
  try { res.json(await propiedad.asignarCreador(req, req.torneo, req.body || {})); } catch (err) { send(res, err); }
}
/** GET /torneos/:torneoId/creador/candidatos — personal del complejo elegible como creador. */
async function candidatosCreador(req, res) {
  try { res.json(await propiedad.candidatos(req.torneo)); } catch (err) { send(res, err); }
}

const autor = (req) => (req.user ? { id: req.user.id, nombre: `${req.user.nombre || ''} ${req.user.apellido || ''}`.trim() || req.user.email } : {});

/** PUT /torneos/:torneoId/jugadores/:jugadorId/puntaje  { puntaje: number|null, motivo? } — solo admin del club. */
async function modificarPuntaje(req, res) {
  try {
    if (req.body?.puntaje === undefined) return res.status(400).json({ message: 'Indicá el puntaje nuevo.' });
    res.json(await svc.modificarPuntaje(req.torneo, req.params.jugadorId, req.body, autor(req)));
  } catch (err) { send(res, err); }
}

/** GET /torneos/:torneoId/puntajes/historial?jugador_id= */
async function historialPuntajes(req, res) {
  try { res.json(await svc.historialPuntajes(req.torneo, { jugadorId: req.query.jugador_id })); } catch (err) { send(res, err); }
}

/** PUT /torneos/:torneoId/categorias/:categoriaId/llave-inicio  { fecha, hora } (vacíos = sin inicio fijo) */
async function inicioLlave(req, res) {
  try { res.json(await svc.configurarInicioLlave(req.torneo, req.params.categoriaId, req.body || {})); } catch (err) { send(res, err); }
}

/** PUT /torneos/:torneoId/categorias/:categoriaId/llave-prevista/:clave  { field_id, fecha, hora, estado?, motivo? } */
async function programarPrevista(req, res) {
  try {
    const usuario = req.user ? autor(req) : { nombre: req.organizador ? `Organizador ${req.organizador.nombre || req.organizador.usuario}` : null };
    res.json(await svc.programarPrevista(req.torneo, req.params.categoriaId, req.params.clave, req.body || {}, { usuario, motivo: req.body?.motivo, puede: (p) => permisos.puede(req, p) }));
  } catch (err) { send(res, err); }
}

/** GET /torneos/:torneoId/partidos/:partidoId/historial — reprogramaciones del partido. */
async function historialPartido(req, res) {
  try { res.json(await svc.historialPartido(req.torneo, req.params.partidoId)); } catch (err) { send(res, err); }
}

/**
 * PATCH|PUT /torneos/:torneoId/partidos/:partidoId/programacion
 * body: { field_id, fecha, hora, estado?: 'programado'|'pendiente', motivo?, notificar? }
 */
async function reprogramar(req, res) {
  try {
    const { field_id, fecha, hora, estado, motivo, notificar } = req.body || {};
    const usuario = req.user ? autor(req) : { nombre: req.organizador ? `Organizador ${req.organizador.nombre || req.organizador.usuario}` : null };
    const r = await svc.reprogramarPartido(req.torneo, req.params.partidoId, { field_id, fecha, hora, estado }, {
      motivo, usuario, notificar: notificar !== false, puede: (p) => permisos.puede(req, p),
    });
    res.json(r);
  } catch (err) { send(res, err); }
}

module.exports = {
  conCategorias, modificarPuntaje, historialPuntajes, previewZonas, historialZonas, historialPartido, inicioLlave, programarPrevista,
  list, get, create, update, remove, cambiarEstado, subirImagen, enfrentamientosZona, cambiarDuracion, desiniciarTorneo,
  getCanchas, setCanchas, getSlots,
  generarZonas, borrarLlave, generarLlave, fixture, ranking, reprogramar, desempateZona,
  grilla, grillaIntercambiar, grillaMover, grillaOptimizar, intercambiarParejasZona, trasladarParejaZona, reorganizarLlave, reabrir, asignarCreador, candidatosCreador, iniciarTorneo, iniciarSiguiente,
};
