const express = require('express');
const router = express.Router();
const groupController = require('../controllers/groupController');
const { requireTeacher } = require('../middlewares/auth');
const upload = require('../middlewares/upload');

// المسارات العامة (تسجيل الطالب لنفسه وجلب بيانات المجموعة بدون تسجيل دخول)
router.get('/:groupId/public-info', groupController.publicGetGroupInfo);
router.post('/:groupId/self-register', groupController.studentSelfRegister);

// المسارات المحمية للمعلم
router.use(requireTeacher);

router.get('/', groupController.getGroups);
router.post('/', groupController.createGroup);
router.get('/:id', groupController.getGroupById);
router.post('/:groupId/students', groupController.addStudent);
router.post('/:groupId/students/batch', groupController.addStudentsBatch);
router.post('/:groupId/import-excel', upload.single('file'), groupController.importStudentsExcel);
router.post('/:groupId/ai-extract-students', upload.single('paperImage'), groupController.aiExtractStudents);
router.get('/:groupId/pending-students', groupController.getPendingStudents);
router.post('/:groupId/students/:studentId/approve', groupController.approveStudent);
router.post('/:groupId/approve-all', groupController.approveAllPendingStudents);
router.delete('/:groupId/students/:studentId/reject', groupController.rejectStudent);
router.delete('/:id', groupController.deleteGroup);

module.exports = router;
