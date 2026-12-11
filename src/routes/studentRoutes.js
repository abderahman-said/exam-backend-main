const express = require('express');
const router = express.Router();
const studentController = require('../controllers/studentController');
const { requireStudent, requireAdmin } = require('../middlewares/auth');

router.post('/login', studentController.studentLogin);
router.get('/dashboard', requireStudent, studentController.getStudentDashboard);
router.post('/ai-explain', requireStudent, studentController.aiExplainQuestion);
router.post('/ai-chat', requireStudent, studentController.aiChat);
router.post('/answers/:answerId/appeal', requireStudent, studentController.submitAnswerAppeal);
router.get('/ai-status', requireAdmin, studentController.getAIStatus);
router.post('/ai-config', requireAdmin, studentController.saveAIConfig);

module.exports = router;
