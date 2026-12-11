const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const studentController = require('../controllers/studentController');
const { requireAdmin } = require('../middlewares/auth');

// حماية مسارات الأدمن الصارمة
router.use(requireAdmin);

router.get('/stats', adminController.getPlatformStats);
router.get('/teachers', adminController.getAllTeachers);
router.get('/payments', adminController.getSubscriptionPayments);
router.patch('/payments/:id/status', adminController.updatePaymentStatus);
router.get('/settings', adminController.getPlatformSettings);
router.put('/settings', adminController.updatePlatformSettings);
router.get('/ai-status', studentController.getAIStatus);
router.post('/ai-config', studentController.saveAIConfig);

module.exports = router;
