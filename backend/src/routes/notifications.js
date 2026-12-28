const router = require('express').Router();
const ctrl = require('../controllers/notificationController');
const { authenticate } = require('../middlewares/auth');
const { requireRole }  = require('../middlewares/roles');

router.use(authenticate);

// ── Notificaciones in-app ─────────────────────────────────────
router.get('/',            ctrl.getAll);
router.put('/:id/leer',    ctrl.markRead);
router.put('/leer-todas',  ctrl.markAllRead);

// ── Web Push ──────────────────────────────────────────────────
router.get ('/vapid-public-key', ctrl.getVapidKey);
router.post('/subscribe',        ctrl.subscribe);
router.post('/unsubscribe',      ctrl.unsubscribe);
// Preferencias del usuario (recordatorios / cancelaciones / lista de espera) y dispositivos activos
router.get ('/preferencias', async (req, res) => {
  try {
    const { User, PushSubscription } = require('../models');
    const pt = require('../services/notifications/pushTurnos');
    const u = await User.findByPk(req.user.id, { attributes: ['id', 'notif_prefs'] });
    const dispositivos = await PushSubscription.count({ where: { user_id: req.user.id } });
    res.json({ preferencias: pt.prefsDe(u), dispositivos, push_disponible: require('../services/notification.service').isConfigured() });
  } catch (e) { res.status(500).json({ message: e.message }); }
});
router.put ('/preferencias', async (req, res) => {
  try {
    const { User } = require('../models');
    const pt = require('../services/notifications/pushTurnos');
    const u = await User.findByPk(req.user.id, { attributes: ['id', 'notif_prefs'] });
    const actual = pt.prefsDe(u);
    for (const k of Object.keys(pt.PREFS_DEF)) if (k in (req.body || {})) actual[k] = Boolean(req.body[k]);
    await User.update({ notif_prefs: actual }, { where: { id: req.user.id } });
    res.json({ preferencias: actual });
  } catch (e) { res.status(500).json({ message: e.message }); }
});
// Envío manual restringido a administradores (los automáticos son server-side)
router.post('/send', requireRole('general_admin', 'complex_admin'), ctrl.send);

module.exports = router;
