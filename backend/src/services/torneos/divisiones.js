'use strict';
/**
 * services/torneos/divisiones.js — Divisiones de un torneo = categoría × género.
 *
 * Cada fila de torneo_categorias es una división (categoria_id + genero) con su estado, llave y puntos.
 * Las parejas, zonas, partidos y la llave llevan categoria_id + genero: las divisiones no se mezclan.
 *
 * Clave de división (API y pantallas): "5:femenino". Por compatibilidad también se acepta solo "5"
 * (o el número 5): si la categoría tiene una sola división, es esa.
 */
const GENEROS = ['masculino', 'femenino', 'mixto'];
const GENERO_LABEL = { masculino: 'Masculino', femenino: 'Femenino', mixto: 'Mixto' };
const NOMBRE_CAT = { 1: '1ra', 2: '2da', 3: '3ra', 4: '4ta', 5: '5ta', 6: '6ta', 7: '7ma', 8: '8va' };

const parse = (v) => {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } }
  return null;
};

/** Géneros habilitados del torneo (torneos antiguos: el único `genero`). */
function generosDe(torneo) {
  const g = parse(torneo?.generos);
  const lista = Array.isArray(g) ? g.filter(x => GENEROS.includes(x)) : [];
  return lista.length ? GENEROS.filter(x => lista.includes(x)) : (torneo?.genero ? [torneo.genero] : []);
}

/** Valida la selección de géneros (al menos uno, sin repetir, valores conocidos). */
function normalizarGeneros(v) {
  const lista = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  const limpios = [...new Set(lista.map(x => String(x).trim().toLowerCase()).filter(Boolean))];
  if (!limpios.length) throw Object.assign(new Error('Seleccioná al menos un género (Masculino, Femenino o Mixto).'), { status: 400 });
  const malos = limpios.filter(x => !GENEROS.includes(x));
  if (malos.length) throw Object.assign(new Error(`Género inválido: ${malos.join(', ')}.`), { status: 400 });
  return GENEROS.filter(x => limpios.includes(x));
}

const clave = (categoriaId, genero) => `${Number(categoriaId)}:${genero}`;
const claveDe = (x) => (x ? clave(x.categoria_id, x.genero) : null);

/** "5:femenino" | "5" | 5 | { categoria_id, genero } → { categoria_id, genero|null } */
function parseClave(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'object') return { categoria_id: Number(v.categoria_id), genero: v.genero || null };
  const [c, g] = String(v).split(':');
  return { categoria_id: Number(c), genero: g && GENEROS.includes(g) ? g : null };
}

/** Filtro Sequelize de la división: { categoria_id, genero } */
const div = (tc) => ({ categoria_id: tc.categoria_id, genero: tc.genero });

const nombreCatalogo = (categoriaId) => NOMBRE_CAT[categoriaId] || `${categoriaId}ª`;
/** "8va Masculino" o, con nombre personalizado del torneo, "SUMA 15 Masculino". */
const nombreDivision = (categoriaId, genero, personalizado = null) => `${personalizado || nombreCatalogo(categoriaId)} ${GENERO_LABEL[genero] || genero}`;
/** Nombre de una fila de torneo_categorias (respeta el nombre personalizado del torneo). */
const nombreDe = (tc) => nombreDivision(tc.categoria_id, tc.genero, tc.nombre_personalizado);
/** Nombre de la categoría (sin género) dentro del torneo. */
const categoriaNombreDe = (tc) => tc.nombre_personalizado || nombreCatalogo(tc.categoria_id);

/**
 * Nombre personalizado por categoría (solo modalidades relámpago). Solo visual: no cambia categoria_id.
 * Recorta y colapsa espacios; vacío = restaurar el nombre original. Máx. 30 caracteres; sin < > ni controles.
 */
const NOMBRE_MAX = 30;
const NOMBRE_OK = /^[\p{L}\p{N} .,:;'"()+\-#/&ºª°!?]+$/u;
function normalizarNombre(v, categoriaId) {
  if (v == null) return null;
  if (typeof v !== 'string') throw Object.assign(new Error('Nombre de categoría inválido.'), { status: 400 });
  const s = v.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s.length > NOMBRE_MAX) throw Object.assign(new Error(`El nombre de ${nombreCatalogo(categoriaId)} admite hasta ${NOMBRE_MAX} caracteres.`), { status: 400 });
  if (!NOMBRE_OK.test(s)) throw Object.assign(new Error(`El nombre de ${nombreCatalogo(categoriaId)} tiene caracteres no permitidos (usá letras, números y signos básicos).`), { status: 400 });
  return s.toLowerCase() === nombreCatalogo(categoriaId).toLowerCase() ? null : s;
}

/** ¿Los géneros de los dos jugadores sirven para la división? (mixto = un hombre y una mujer) */
function generoParejaOk(generoDivision, generos) {
  if (generoDivision === 'mixto') return generos.includes('masculino') && generos.includes('femenino');
  return generos.every(g => g === generoDivision);
}
const mensajeGenero = (generoDivision) => (generoDivision === 'mixto'
  ? 'En la división Mixto la pareja debe ser un hombre y una mujer.'
  : `En la división ${GENERO_LABEL[generoDivision]} los dos jugadores deben ser de género ${generoDivision}.`);

module.exports = { NOMBRE_MAX, nombreCatalogo, nombreDe, categoriaNombreDe, normalizarNombre, GENEROS, GENERO_LABEL, generosDe, normalizarGeneros, clave, claveDe, parseClave, div, nombreDivision, generoParejaOk, mensajeGenero };
