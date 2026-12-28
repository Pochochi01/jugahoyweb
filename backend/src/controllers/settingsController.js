const { Op } = require('sequelize');
const { Complex, Field, Booking, WaTemplate } = require('../models');
const integrations = require('../services/integrations.service');
const { normalizeWaContacto, isValidWaContacto } = require('../utils/waPhone');
const { superficiesValidas } = require('../utils/canchas');

/**
 * Normaliza/valida la superficie según el deporte.
 * Devuelve { superficie } o lanza un Error con .status=400.
 * basket/squash → superficie null (no aplica).
 */
function resolveSuperficie(deporte, superficie) {
  const validas = superficiesValidas(deporte);
  if (validas.length === 0) return null;               // basket/squash → sin superficie
  if (superficie && !validas.includes(superficie)) {
    const e = new Error(`Superficie inválida para ${deporte}. Opciones: ${validas.join(', ')}.`);
    e.status = 400; throw e;
  }
  return superficie || null;
}

/**
 * Normaliza/valida el WhatsApp de una cancha. Vacío → null (usa el del complejo).
 * Devuelve el número normalizado o lanza Error con .status=400.
 */
function resolveWhatsapp(raw) {
  if (raw === undefined) return undefined;              // no vino → no tocar
  if (raw === null || String(raw).trim() === '') return null;
  const norm = normalizeWaContacto(raw);
  if (!isValidWaContacto(norm)) {
    const e = new Error('Número de WhatsApp inválido. Debe ser +549 + código de área (sin 0) + número (sin 15). Ej: +549381800459');
    e.status = 400; throw e;
  }
  return norm;
}

/** URL http/https válida. */
function isValidUrl(s) {
  try {
    const u = new URL(String(s).trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

async function getSettings(req, res) {
  try {
    const complex = await Complex.findByPk(req.params.complexId, {
      include: [{ model: Field, as: 'fields' }],
    });
    if (!complex) return res.status(404).json({ message: 'Complejo no encontrado' });

    res.json(complex.toJSON());
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function updateSettings(req, res) {
  try {
    const complex = await Complex.findByPk(req.params.complexId);
    if (!complex) return res.status(404).json({ message: 'Complejo no encontrado' });

    // El módulo "Lista de espera + Recordatorios" es un extra pago: solo el
    // administrador general puede habilitarlo/deshabilitarlo.
    if (req.user?.rol !== 'general_admin') delete req.body.modulo_lista_recordatorios;
    else if (req.body.modulo_lista_recordatorios !== undefined) {
      req.body.modulo_lista_recordatorios = !!req.body.modulo_lista_recordatorios;
    }
    // Módulo Gym: lo habilita solo el administrador general
    if (req.user?.rol !== 'general_admin') delete req.body.modulo_gym;
    else if (req.body.modulo_gym !== undefined) req.body.modulo_gym = !!req.body.modulo_gym;

    // Límite de inasistencias por mes: solo admins (general/complex), validado.
    if (req.body.max_inasistencias_mes !== undefined) {
      if (req.user?.rol === 'collaborator') {
        delete req.body.max_inasistencias_mes;
      } else {
        const n = parseInt(req.body.max_inasistencias_mes, 10);
        if (!Number.isInteger(n) || n < 1 || n > 99) {
          return res.status(400).json({ message: 'El límite de inasistencias debe ser un número entre 1 y 99.' });
        }
        req.body.max_inasistencias_mes = n;
      }
    }

    // Validar/normalizar el WhatsApp de contacto de la cancha si viene en el body.
    // Vacío/null → eliminar el número (el botón deja de mostrarse en el chatbot).
    if (req.body.whatsapp_contacto !== undefined) {
      const raw = req.body.whatsapp_contacto;
      if (raw === null || String(raw).trim() === '') {
        req.body.whatsapp_contacto = null;
      } else {
        const norm = normalizeWaContacto(raw);
        if (!isValidWaContacto(norm)) {
          return res.status(400).json({
            message: 'Número de WhatsApp inválido. Debe ser +549 + código de área (sin 0) + número (sin 15). Ej: +549381800459',
          });
        }
        req.body.whatsapp_contacto = norm;
      }
    }

    // Validar el link de invitación (botón "Ver la web" del chatbot).
    // Vacío/null → eliminar (el chatbot usará la home por defecto).
    if (req.body.link_invitacion !== undefined) {
      const raw = req.body.link_invitacion;
      if (raw === null || String(raw).trim() === '') {
        req.body.link_invitacion = null;
      } else if (!isValidUrl(raw)) {
        return res.status(400).json({
          message: 'El link de invitación debe ser una URL válida (empezando con http:// o https://).',
        });
      } else {
        req.body.link_invitacion = String(raw).trim();
      }
    }

    // Pagos online: modalidad predeterminada para todas las canchas y % de seña
    if (req.body.default_payment_option !== undefined && !['complejo', 'seña', 'total'].includes(req.body.default_payment_option)) {
      return res.status(400).json({ message: 'Modalidad de pago inválida (complejo, seña o total).' });
    }
    if (req.body.sena_porcentaje !== undefined) {
      const pct = req.body.sena_porcentaje === '' || req.body.sena_porcentaje == null ? null : Number(req.body.sena_porcentaje);
      if (pct !== null && !(pct > 0 && pct <= 100)) return res.status(400).json({ message: 'El porcentaje de seña va de 1 a 100.' });
      req.body.sena_porcentaje = pct;
    }

    if (req.body.nombre !== undefined && req.body.nombre !== complex.nombre) {
      const { nombreDisponible, MSG_DUPLICADO } = require('../utils/complejoNombre');
      const libre = await nombreDisponible(req.body.nombre, complex.id);
      if (!libre.ok) return res.status(409).json({ code: 'NOMBRE_DUPLICADO', message: libre.existente ? MSG_DUPLICADO(libre.existente.nombre) : 'El nombre es obligatorio.' });
    }
    await complex.update(req.body);

    res.json(complex);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function getFields(req, res) {
  try {
    const fields = await Field.findAll({ where: { complex_id: req.params.complexId } });
    res.json(fields);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

/** Duraciones de turno de la cancha: 60, 90 y/o 120 minutos (valores viejos en horas se convierten). */
function resolverDuraciones(body) {
  if (body.duraciones_permitidas === undefined) return;
  const disp = require('../services/disponibilidad');
  const lista = disp.normalizarDuraciones(body.duraciones_permitidas);
  if (!Array.isArray(body.duraciones_permitidas) || !body.duraciones_permitidas.length) throw Object.assign(new Error('Seleccioná al menos una duración de turno.'), { status: 400 });
  if (lista.some(d => !disp.DURACIONES.includes(d))) throw Object.assign(new Error('Las duraciones de turno pueden ser 60, 90 o 120 minutos.'), { status: 400 });
  body.duraciones_permitidas = lista;
  if (body.duracion_turno !== undefined) body.duracion_turno = Math.min(...lista);
}

async function createField(req, res) {
  try {
    const complex_id = req.params.complexId;
    const body = { ...req.body };

    // Superficie válida según deporte (basket/squash → null)
    body.superficie = resolveSuperficie(body.deporte, body.superficie);
    resolverDuraciones(body);

    // WhatsApp propio de la cancha (opcional; validado)
    const wa = resolveWhatsapp(body.whatsapp_contacto);
    if (wa !== undefined) body.whatsapp_contacto = wa;

    // Identificador incremental "C<n>" por complejo (siguiente al mayor existente)
    const existentes = await Field.findAll({ where: { complex_id }, attributes: ['identificador'] });
    let max = 0;
    for (const f of existentes) {
      const m = /^C(\d+)$/.exec(f.identificador || '');
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    body.identificador = `C${max + 1}`;
    // Nombre: el que se cargue (ej. "Cancha Central"); si no se carga, el identificador (C1, C2…)
    body.nombre = (await resolverNombreCancha(complex_id, body.nombre ? body.nombre : undefined)) || body.identificador;

    const field = await Field.create({ ...body, complex_id });
    res.status(201).json(field);
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
}

/**
 * Nombre visible de la cancha (editable). El identificador (C1, C2…) es interno y no cambia.
 * 1 a 100 caracteres, sin repetir dentro del complejo (sin distinguir mayúsculas).
 * @returns {Promise<string|undefined>} nombre limpio, o undefined si no vino en el body
 */
async function resolverNombreCancha(complexId, nombre, excluirId = null) {
  if (nombre === undefined) return undefined;
  const limpio = String(nombre ?? '').replace(/\s+/g, ' ').trim();
  if (!limpio) throw Object.assign(new Error('El nombre de la cancha no puede quedar vacío.'), { status: 400 });
  if (limpio.length > 100) throw Object.assign(new Error('El nombre de la cancha admite hasta 100 caracteres.'), { status: 400 });
  const otras = await Field.findAll({ where: { complex_id: complexId, ...(excluirId && { id: { [Op.ne]: excluirId } }) }, attributes: ['nombre'] });
  if (otras.some(f => String(f.nombre).trim().toLowerCase() === limpio.toLowerCase())) {
    throw Object.assign(new Error(`Ya hay una cancha llamada "${limpio}" en este complejo.`), { status: 409 });
  }
  return limpio;
}

async function updateField(req, res) {
  try {
    const field = await Field.findOne({ where: { id: req.params.fieldId, complex_id: req.params.complexId } });
    if (!field) return res.status(404).json({ message: 'Cancha no encontrada' });

    const body = { ...req.body };
    // Nombre editable (el identificador C1, C2… no cambia)
    const nombre = await resolverNombreCancha(field.complex_id, body.nombre, field.id);
    if (nombre === undefined) delete body.nombre; else body.nombre = nombre;
    delete body.complex_id;
    // Validar superficie según el deporte (el actual o el que venga en el body)
    const deporte = body.deporte || field.deporte;
    body.superficie = resolveSuperficie(deporte, body.superficie ?? field.superficie);
    resolverDuraciones(body);
    // WhatsApp propio de la cancha (opcional; validado). Vacío → null.
    const wa = resolveWhatsapp(body.whatsapp_contacto);
    if (wa !== undefined) body.whatsapp_contacto = wa;
    // El identificador se asigna al crear y no se cambia desde la edición
    delete body.identificador;

    await field.update(body);
    res.json(field);
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
}

async function toggleField(req, res) {
  try {
    const field = await Field.findByPk(req.params.fieldId);
    if (!field) return res.status(404).json({ message: 'Cancha no encontrada' });
    await field.update({ activa: !field.activa });
    res.json(field);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

async function deleteField(req, res) {
  try {
    const field = await Field.findByPk(req.params.fieldId);
    if (!field) return res.status(404).json({ message: 'Cancha no encontrada' });

    // Verificar que no tenga reservas activas futuras
    const upcoming = await Booking.count({
      where: {
        field_id: field.id,
        estado: 'confirmado',
        fecha: { [Op.gte]: require('../utils/time').todayAR() },
      },
    });
    if (upcoming > 0) {
      return res.status(409).json({
        message: `La cancha tiene ${upcoming} reserva(s) activa(s). Cancelá las reservas antes de eliminarla.`,
      });
    }

    await field.destroy();
    res.json({ message: 'Cancha eliminada definitivamente' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

// ─────────────────────────────────────────────────────────────
//  Plantillas de Meta (ventana de 24 h) — SOLO administrador general
// ─────────────────────────────────────────────────────────────
const WA_TEMPLATE_TIPOS = ['recordatorio_turno', 'lista_espera', 'confirmacion', 'torneo'];

async function getWaTemplates(req, res) {
  try {
    const { complexId } = req.params;
    const existentes = await WaTemplate.findAll({ where: { complex_id: complexId } });
    const byTipo = Object.fromEntries(existentes.map(t => [t.tipo, t]));
    // Devuelve las 3 filas (con defaults si no están configuradas).
    const data = WA_TEMPLATE_TIPOS.map(tipo => {
      const t = byTipo[tipo];
      return {
        tipo,
        nombre: t?.nombre || '',
        idioma: t?.idioma || 'es_AR',
        activo: t ? !!t.activo : false,
      };
    });
    res.json(data);
  } catch (err) { res.status(500).json({ message: err.message }); }
}

async function updateWaTemplates(req, res) {
  try {
    const { complexId } = req.params;
    const items = Array.isArray(req.body?.templates) ? req.body.templates : [];
    for (const it of items) {
      if (!WA_TEMPLATE_TIPOS.includes(it.tipo)) continue;
      const nombre = String(it.nombre || '').trim();
      const idioma = String(it.idioma || 'es_AR').trim() || 'es_AR';
      const activo = !!it.activo && !!nombre;   // sin nombre no puede estar activa
      const existente = await WaTemplate.findOne({ where: { complex_id: complexId, tipo: it.tipo } });
      if (existente) {
        await existente.update({ nombre, idioma, activo });
      } else if (nombre) {
        await WaTemplate.create({ complex_id: complexId, tipo: it.tipo, nombre, idioma, activo });
      }
    }
    return getWaTemplates(req, res);
  } catch (err) { res.status(500).json({ message: err.message }); }
}

module.exports = { getSettings, updateSettings, getFields, createField, updateField, toggleField, deleteField, getWaTemplates, updateWaTemplates };
