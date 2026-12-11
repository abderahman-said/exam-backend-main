const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../prisma');
const { JWT_SECRET } = require('../middlewares/auth');

// دالة تنظيف وتوحيد أرقام الهواتف (تحويل الأرقام العربية، إزالة الرموز الاتجاهية، المسافات، والبادئات الدولية)
function normalizePhone(input) {
  if (input === null || input === undefined) return '';
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  let str = String(input)
    .replace(/[٠-٩]/g, d => arabicDigits.indexOf(d))
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F]/g, '')
    .trim()
    .replace(/[\s\-\(\)]/g, '');

  if (str.startsWith('+20')) str = '0' + str.slice(3);
  else if (str.startsWith('0020')) str = '0' + str.slice(4);
  else if (str.startsWith('20') && str.length === 12) str = '0' + str.slice(2);
  else if (str.length === 10 && str.startsWith('1')) str = '0' + str;

  return str;
}

// ==================== 1. المعلم والسنتر ====================
exports.teacherRegister = async (req, res) => {
  try {
    const rawName = req.body?.name;
    const rawPhone = req.body?.phone;
    const rawPassword = req.body?.password;
    const centerName = req.body?.centerName || '';

    if (!rawName || !rawPhone || !rawPassword) {
      return res.status(400).json({ error: 'يرجى إدخال الاسم ورقم الموبايل وكلمة المرور' });
    }

    const name = String(rawName).trim();
    const phone = normalizePhone(rawPhone);
    const password = String(rawPassword).trim();

    if (!phone || !password) {
      return res.status(400).json({ error: 'يرجى إدخال رقم هاتف وكلمة مرور صالحين' });
    }

    const existing = await prisma.teacher.findFirst({
      where: {
        OR: [
          { phone },
          { phone: { contains: phone } }
        ]
      }
    });

    if (existing) {
      return res.status(400).json({ error: 'رقم الموبايل مسجل مسبقاً، يرجى تسجيل الدخول بدلاً من التسجيل' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const oneMonthLater = new Date();
    oneMonthLater.setMonth(oneMonthLater.getMonth() + 1);

    const teacher = await prisma.teacher.create({
      data: {
        name,
        phone,
        passwordHash,
        centerName: String(centerName).trim(),
        role: 'TEACHER',
        subscriptionStatus: 'ACTIVE',
        subscriptionExpiresAt: oneMonthLater
      }
    });

    const token = jwt.sign(
      { id: teacher.id, name: teacher.name, phone: teacher.phone, role: 'TEACHER' },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    return res.status(201).json({
      message: 'تم إنشاء حساب المعلم بنجاح',
      token,
      user: { id: teacher.id, name: teacher.name, phone: teacher.phone, centerName: teacher.centerName, role: 'TEACHER' }
    });
  } catch (err) {
    console.error('Teacher register error:', err);
    return res.status(500).json({ error: 'حدث خطأ في الخادم أثناء تسجيل المعلم: ' + (err.message || '') });
  }
};

exports.teacherLogin = async (req, res) => {
  try {
    const rawPhone = req.body?.phone;
    const rawPass = req.body?.password;

    if (!rawPhone || rawPass === undefined || rawPass === null || rawPass === '') {
      return res.status(400).json({ error: 'يرجى إدخال رقم الموبايل وكلمة المرور' });
    }

    const phone = normalizePhone(rawPhone);
    const password = String(rawPass).trim();

    if (!phone || !password) {
      return res.status(400).json({ error: 'يرجى إدخال رقم الموبايل وكلمة المرور بشكل صحيح' });
    }

    // البحث عن المعلم بالرقم النظيف أو باحتواء الرقم
    let teacher = await prisma.teacher.findFirst({
      where: {
        OR: [
          { phone: phone },
          { phone: { contains: phone } }
        ]
      }
    });

    if (!teacher) {
      return res.status(400).json({ error: 'بيانات الدخول غير صحيحة، تأكد من رقم الموبايل أو أنشئ حساباً جديداً' });
    }

    if (!teacher.passwordHash) {
      return res.status(400).json({ error: 'الحساب غير مهيأ بكلمة مرور، يرجى التواصل مع الدعم الفني' });
    }

    const isMatch = await bcrypt.compare(password, String(teacher.passwordHash));
    if (!isMatch) {
      return res.status(400).json({ error: 'كلمة المرور غير صحيحة، يرجى التأكد والمحاولة مرة أخرى' });
    }

    const token = jwt.sign(
      { id: teacher.id, name: teacher.name, phone: teacher.phone, role: 'TEACHER' },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    return res.json({
      message: 'تم تسجيل دخول المعلم بنجاح',
      token,
      user: {
        id: teacher.id,
        name: teacher.name,
        phone: teacher.phone,
        centerName: teacher.centerName,
        subscriptionStatus: teacher.subscriptionStatus,
        role: 'TEACHER'
      }
    });
  } catch (err) {
    console.error('Teacher login error:', err);
    return res.status(500).json({ error: 'حدث خطأ في الخادم أثناء تسجيل دخول المعلم: ' + (err.message || '') });
  }
};

// ==================== 2. مدير المنصة (Super Admin) ====================
exports.adminLogin = async (req, res) => {
  try {
    const rawEmail = req.body?.email;
    const rawPass = req.body?.password;
    if (!rawEmail || rawPass === undefined || rawPass === null || rawPass === '') {
      return res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور' });
    }

    const email = String(rawEmail).trim().toLowerCase();
    const password = String(rawPass).trim();

    const admin = await prisma.admin.findUnique({ where: { email } });
    if (!admin || !admin.passwordHash) {
      return res.status(400).json({ error: 'بيانات دخول الأدمن غير صحيحة' });
    }

    const isMatch = await bcrypt.compare(password, String(admin.passwordHash));
    if (!isMatch) {
      return res.status(400).json({ error: 'بيانات دخول الأدمن غير صحيحة' });
    }

    const token = jwt.sign(
      { id: admin.id, name: admin.name, email: admin.email, role: 'SUPER_ADMIN' },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    return res.json({
      message: 'تم تسجيل دخول مدير المنصة بنجاح 👑',
      token,
      user: { id: admin.id, name: admin.name, email: admin.email, role: 'SUPER_ADMIN' }
    });
  } catch (err) {
    console.error('Admin login error:', err);
    return res.status(500).json({ error: 'فشل تسجيل دخول الأدمن: ' + (err.message || '') });
  }
};

// ==================== 3. حساب الطالب ====================
exports.studentLogin = async (req, res) => {
  try {
    const rawPhone = req.body?.phone;
    const rawPass = req.body?.password;
    if (!rawPhone) {
      return res.status(400).json({ error: 'يرجى إدخال رقم الهاتف المسجل' });
    }

    const phone = normalizePhone(rawPhone);

    const student = await prisma.student.findFirst({
      where: {
        OR: [
          { phone },
          { studentPhone: phone },
          { parentPhone: phone },
          { phone: { contains: phone } },
          { studentPhone: { contains: phone } },
          { parentPhone: { contains: phone } }
        ]
      },
      include: {
        group: {
          include: {
            teacher: { select: { name: true, centerName: true } }
          }
        }
      }
    });

    if (!student) {
      return res.status(404).json({ error: 'لم يتم العثور على طالب مسجل بهذا الرقم. تأكد من إضافتك بواسطة المعلم أولاً.' });
    }

    if (rawPass !== undefined && rawPass !== null && rawPass !== '' && student.passwordHash) {
      const isMatch = await bcrypt.compare(String(rawPass).trim(), String(student.passwordHash));
      if (!isMatch) {
        return res.status(400).json({ error: 'كلمة المرور غير صحيحة' });
      }
    }

    const token = jwt.sign(
      { id: student.id, name: student.name, role: 'STUDENT', groupId: student.groupId },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    return res.json({
      message: 'تم تسجيل دخول الطالب بنجاح! 🎓',
      token,
      user: {
        id: student.id,
        name: student.name,
        role: 'STUDENT',
        groupName: student.group.name,
        subject: student.group.subject,
        teacherName: student.group.teacher.name,
        centerName: student.group.teacher.centerName
      }
    });
  } catch (err) {
    console.error('Student login error:', err);
    return res.status(500).json({ error: 'فشل تسجيل دخول الطالب' });
  }
};

// ==================== 4. فحص الجلسة الحالية ====================
exports.getMe = async (req, res) => {
  try {
    const { id, role } = req.user;

    if (role === 'SUPER_ADMIN') {
      const admin = await prisma.admin.findUnique({ where: { id }, select: { id: true, name: true, email: true, role: true } });
      return res.json({ user: admin });
    }

    if (role === 'TEACHER') {
      const teacher = await prisma.teacher.findUnique({
        where: { id },
        select: { id: true, name: true, phone: true, centerName: true, subscriptionStatus: true, role: true }
      });
      return res.json({ user: teacher });
    }

    if (role === 'STUDENT') {
      const student = await prisma.student.findUnique({
        where: { id },
        include: { group: { include: { teacher: { select: { name: true, centerName: true } } } } }
      });
      return res.json({
        user: {
          id: student.id,
          name: student.name,
          role: 'STUDENT',
          groupName: student.group.name,
          teacherName: student.group.teacher.name,
          centerName: student.group.teacher.centerName
        }
      });
    }

    return res.status(400).json({ error: 'نوع الحساب غير معروف' });
  } catch (err) {
    return res.status(500).json({ error: 'فشل التحقق من الجلسة' });
  }
};
