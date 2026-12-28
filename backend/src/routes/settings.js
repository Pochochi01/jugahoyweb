const router = require('express').Router();
const ctrl = require('../controllers/settingsController');
const integrationsCtrl = require('../controllers/integrationsController');
const waModulosCtrl = require('../controllers/whatsappModulosController');
const { authenticate } = require('../middlewares/auth');
const { requireComplexAccess, requirePermission, requireRole } = require('../middlewares/roles');
const { resolveTenant } = require('../middlewares/tenant');

router.use(authenticate);
router.use(resolveTenant);   // deja req.clubId + req.getIntegrations() disponibles

// Leer la config completa del complejo — requiere 'configuracion'
router.get('/:complexId', requireComplexAccess, requirePermission('configuracion'), ctrl.getSettings);
router.put('/:complexId', requireComplexAccess, requirePermission('configuracion'), ctrl.updateSettings);

// ── Integraciones por club (WhatsApp/Meta): SOLO el administrador general ──
// Tokens enmascarados al leer; se escriben pero no se leen completos.
router.get ('/:complexId/integrations',            requireComplexAccess, requireRole('general_admin'), integrationsCtrl.getIntegrations);
router.put ('/:complexId/integrations',            requireComplexAccess, requireRole('general_admin'), integrationsCtrl.updateIntegrations);
router.post('/:complexId/integrations/renew-meta', requireComplexAccess, requireRole('general_admin'), integrationsCtrl.renewMeta);
// Baileys (WhatsApp Web): estado + QR de vinculación, conectar, desvincular
// Configuración de Chatbot (Meta API o Baileys): administrador del complejo y admin general
// Módulos autorizados del número de WhatsApp del club (agenda, reservas, torneos, …)
router.get ('/:complexId/whatsapp-modulos', requireComplexAccess, requireRole('general_admin', 'complex_admin'), waModulosCtrl.listar);
router.put ('/:complexId/whatsapp-modulos', requireComplexAccess, requireRole('general_admin', 'complex_admin'), waModulosCtrl.guardar);
// Notificaciones push del complejo (anticipación de recordatorios, cancelaciones, lista de espera)
router.get ('/:complexId/notificaciones-push', requireComplexAccess, requirePermission('configuracion'), async (req, res) => {
  try { const pt = require('../services/notifications/pushTurnos'); res.json({ ...(await pt.configDe(req.params.complexId)), anticipaciones: pt.ANTICIPACIONES, push_disponible: require('../services/notification.service').isConfigured() }); }
  catch (e) { res.status(500).json({ message: e.message }); }
});
router.put ('/:complexId/notificaciones-push', requireComplexAccess, requirePermission('configuracion'), async (req, res) => {
  try { res.json(await require('../services/notifications/pushTurnos').setConfig(req.params.complexId, req.body || {})); }
  catch (e) { res.status(e.status || 500).json({ message: e.message }); }
});
router.get ('/:complexId/chatbot',          requireComplexAccess, requireRole('general_admin', 'complex_admin'), integrationsCtrl.getChatbot);
router.put ('/:complexId/chatbot',          requireComplexAccess, requireRole('general_admin', 'complex_admin'), integrationsCtrl.updateChatbot);
router.get   ('/:complexId/chatbot/baileys', requireComplexAccess, requireRole('general_admin', 'complex_admin'), integrationsCtrl.baileysEstado);
router.post  ('/:complexId/chatbot/baileys', requireComplexAccess, requireRole('general_admin', 'complex_admin'), integrationsCtrl.baileysConectar);
router.delete('/:complexId/chatbot/baileys', requireComplexAccess, requireRole('general_admin', 'complex_admin'), integrationsCtrl.baileysDesconectar);
router.get   ('/:complexId/integrations/baileys', requireComplexAccess, requireRole('general_admin'), integrationsCtrl.baileysEstado);
router.post  ('/:complexId/integrations/baileys', requireComplexAccess, requireRole('general_admin'), integrationsCtrl.baileysConectar);
router.delete('/:complexId/integrations/baileys', requireComplexAccess, requireRole('general_admin'), integrationsCtrl.baileysDesconectar);

// ── Plantillas de Meta (ventana de 24 h): SOLO el administrador general ──
router.get('/:complexId/wa-templates', requireComplexAccess, requireRole('general_admin'), ctrl.getWaTemplates);
router.put('/:complexId/wa-templates', requireComplexAccess, requireRole('general_admin'), ctrl.updateWaTemplates);

// Leer canchas — NO requiere permiso específico: cualquier colaborador con acceso
// al complejo necesita conocer las canchas (Agenda, etc.)
router.get('/:complexId/fields', requireComplexAccess, ctrl.getFields);

// Modificar canchas — sí requiere 'configuracion'
router.post('/:complexId/fields',                  requireComplexAccess, requirePermission('configuracion'), ctrl.createField);
router.put('/:complexId/fields/:fieldId',          requireComplexAccess, requirePermission('configuracion'), ctrl.updateField);
router.patch('/:complexId/fields/:fieldId/toggle', requireComplexAccess, requirePermission('configuracion'), ctrl.toggleField);
router.delete('/:complexId/fields/:fieldId',       requireComplexAccess, requirePermission('configuracion'), ctrl.deleteField);

module.exports = router;
