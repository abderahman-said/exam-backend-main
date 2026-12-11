const prisma = require('../prisma');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const { extractStudentsFromPaperImage } = require('../services/aiTutorService');

// جلب معلومات المجموعة العامة لصفحة تسجيل الطالب الذاتية (بدون تسجيل دخول)
exports.publicGetGroupInfo = async (req, res) => {
  try {
    const { groupId } = req.params;
    const group = await prisma.group.findUnique({
      where: { id: groupId },
      include: {
        teacher: {
          select: { name: true, centerName: true }
        }
      }
    });

    if (!group) {
      return res.status(404).json({ error: 'المجموعة غير موجودة أو تم حذفها' });
    }

    return res.json({
      group: {
        id: group.id,
        name: group.name,
        subject: group.subject
      },
      teacherName: group.teacher.name,
      centerName: group.teacher.centerName
    });
  } catch (err) {
    return res.status(500).json({ error: 'حدث خطأ أثناء جلب بيانات المجموعة' });
  }
};

// تسجيل الطالب الذاتي لنفسه عبر رابط أو QR كود المجموعة (تسجيل قيد الانتظار PENDING)
exports.studentSelfRegister = async (req, res) => {
  try {
    const { groupId } = req.params;
    const { name, parentPhone, studentPhone } = req.body;

    if (!name || !parentPhone) {
      return res.status(400).json({ error: 'اسم الطالب ورقم ولي الأمر (واتساب) مطلوبان' });
    }

    const group = await prisma.group.findUnique({
      where: { id: groupId },
      include: { teacher: true }
    });

    if (!group) {
      return res.status(404).json({ error: 'المجموعة غير موجودة' });
    }

    // تنظيف أرقام الهواتف
    let cleanParentPhone = parentPhone.trim().replace(/[^0-9]/g, '');
    let cleanStudentPhone = studentPhone ? studentPhone.trim().replace(/[^0-9]/g, '') : '';

    // التحقق من عدم وجود تسجيل مسبق بنفس الاسم ورقم ولي الأمر في نفس المجموعة
    const existing = await prisma.student.findFirst({
      where: {
        groupId,
        name: name.trim(),
        parentPhone: cleanParentPhone
      }
    });

    if (existing) {
      if (existing.status === 'APPROVED') {
        return res.status(200).json({
          message: 'أنت مسجل بالفعل في هذه المجموعة وتم اعتمادك سابقاً! يمكنك تسجيل الدخول للبدء.',
          alreadyApproved: true
        });
      }
      return res.status(200).json({
        message: 'بياناتك مسجلة بالفعل وفي قائمة الانتظار، وسيتم إشعارك فور اعتماد الأستاذ.',
        alreadyPending: true
      });
    }

    const defaultPassHash = await bcrypt.hash('123456', 10);

    const newStudent = await prisma.student.create({
      data: {
        name: name.trim(),
        parentPhone: cleanParentPhone,
        studentPhone: cleanStudentPhone,
        phone: cleanStudentPhone || cleanParentPhone,
        passwordHash: defaultPassHash,
        groupId,
        status: 'PENDING'
      }
    });

    return res.status(201).json({
      message: 'تم إرسال طلب انضمامك بنجاح! في انتظار موافقة الأستاذ بضغطة زر.',
      student: { id: newStudent.id, name: newStudent.name }
    });
  } catch (err) {
    console.error('Student self-register error:', err);
    return res.status(500).json({ error: 'فشل إرسال طلب الانضمام: ' + err.message });
  }
};

exports.getGroups = async (req, res) => {
  try {
    const groups = await prisma.group.findMany({
      where: { teacherId: req.user.id },
      include: {
        _count: {
          select: {
            students: { where: { status: { not: 'PENDING' } } },
            exams: true
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });
    return res.json({ groups });
  } catch (err) {
    return res.status(500).json({ error: 'حدث خطأ أثناء جلب المجموعات' });
  }
};

exports.createGroup = async (req, res) => {
  try {
    const { name, subject } = req.body;
    if (!name) {
      return res.status(400).json({ error: 'اسم المجموعة مطلوب' });
    }

    const group = await prisma.group.create({
      data: {
        name,
        subject: subject || '',
        teacherId: req.user.id
      }
    });

    return res.status(201).json({ group, message: 'تم إنشاء المجموعة بنجاح' });
  } catch (err) {
    return res.status(500).json({ error: 'فشل إنشاء المجموعة' });
  }
};

exports.getGroupById = async (req, res) => {
  try {
    const { id } = req.params;
    const group = await prisma.group.findFirst({
      where: { id, teacherId: req.user.id },
      include: {
        students: {
          orderBy: { name: 'asc' }
        }
      }
    });

    if (!group) {
      return res.status(404).json({ error: 'المجموعة غير موجودة' });
    }

    const approvedStudents = group.students.filter(s => s.status !== 'PENDING');
    const pendingStudents = group.students.filter(s => s.status === 'PENDING');

    return res.json({
      group: {
        ...group,
        students: approvedStudents,
        pendingStudents,
        pendingCount: pendingStudents.length
      }
    });
  } catch (err) {
    return res.status(500).json({ error: 'فشل جلب تفاصيل المجموعة' });
  }
};

exports.addStudent = async (req, res) => {
  try {
    const { groupId } = req.params;
    const { name, studentPhone, parentPhone } = req.body;

    if (!name || !parentPhone) {
      return res.status(400).json({ error: 'اسم الطالب ورقم ولي الأمر مطلوبان' });
    }

    // تأكد من أن المجموعة تخص المعلم
    const group = await prisma.group.findFirst({
      where: { id: groupId, teacherId: req.user.id }
    });
    if (!group) {
      return res.status(403).json({ error: 'غير مصرح بالإضافة لهذه المجموعة' });
    }

    // فحص رصيد سعة الطلاب المشحونة للمعلم (لضمان نسبة المنصة مقدماً)
    const teacher = await prisma.teacher.findUnique({
      where: { id: req.user.id },
      include: {
        groups: {
          include: { _count: { select: { students: true } } }
        }
      }
    });

    const activeStudentsCount = teacher.groups.reduce((acc, g) => acc + (g._count.students || 0), 0);
    const studentLimit = teacher.studentLimit || 30;

    if (activeStudentsCount >= studentLimit) {
      return res.status(403).json({
        error: `عفواً، لقد استهلكت رصيد الطلاب المشحون لديك بالكامل (${studentLimit} طالب). يرجى شحن رصيد طلاب إضافي لسداد نسبة المنصة والمتابعة.`
      });
    }

    const defaultPassHash = await bcrypt.hash('123456', 10);

    const student = await prisma.student.create({
      data: {
        name: name.trim(),
        studentPhone: studentPhone ? studentPhone.trim() : '',
        parentPhone: parentPhone.trim(),
        passwordHash: defaultPassHash,
        groupId
      }
    });

    return res.status(201).json({ student, message: 'تمت إضافة الطالب بنجاح، وكلمة مروره الافتراضية 123456' });
  } catch (err) {
    console.error('Add student error:', err);
    return res.status(500).json({ error: 'فشل إضافة الطالب' });
  }
};

// إضافة دفعة طلاب دفعة واحدة (Bulk / Excel Import)
exports.addStudentsBatch = async (req, res) => {
  try {
    const { groupId } = req.params;
    const { students = [] } = req.body;

    const group = await prisma.group.findFirst({
      where: { id: groupId, teacherId: req.user.id }
    });
    if (!group) {
      return res.status(403).json({ error: 'غير مصرح بالإضافة لهذه المجموعة' });
    }

    if (!Array.isArray(students) || students.length === 0) {
      return res.status(400).json({ error: 'يرجى إرسال قائمة طلاب صالحة' });
    }

    // فحص رصيد سعة الطلاب المشحونة للمعلم
    const teacher = await prisma.teacher.findUnique({
      where: { id: req.user.id },
      include: {
        groups: {
          include: { _count: { select: { students: true } } }
        }
      }
    });

    const activeStudentsCount = teacher.groups.reduce((acc, g) => acc + (g._count.students || 0), 0);
    const studentLimit = teacher.studentLimit || 30;
    const availableSlots = Math.max(0, studentLimit - activeStudentsCount);

    if (students.length > availableSlots) {
      return res.status(403).json({
        error: `رصيد الطلاب المتبقي في باقتك (${availableSlots} طالب) أقل من عدد الطلاب المطلوب إضافتهم (${students.length} طالب). يرجى شحن رصيد إضافي لسداد نسبة المنصة.`
      });
    }

    const defaultPassHash = await bcrypt.hash('123456', 10);
    const created = [];

    for (const s of students) {
      if (s.name && (s.parentPhone || s.studentPhone)) {
        const student = await prisma.student.create({
          data: {
            name: s.name.trim(),
            studentPhone: s.studentPhone ? s.studentPhone.trim() : '',
            parentPhone: s.parentPhone ? s.parentPhone.trim() : (s.studentPhone || ''),
            passwordHash: defaultPassHash,
            groupId
          }
        });
        created.push(student);
      }
    }

    return res.status(201).json({
      message: `تمت إضافة ${created.length} طالب بنجاح!`,
      count: created.length
    });
  } catch (err) {
    console.error('Batch add students error:', err);
    return res.status(500).json({ error: 'فشل استيراد قائمة الطلاب' });
  }
};

exports.deleteGroup = async (req, res) => {
  try {
    const { id } = req.params;
    await prisma.group.deleteMany({
      where: { id, teacherId: req.user.id }
    });
    return res.json({ message: 'تم حذف المجموعة بنجاح' });
  } catch (err) {
    return res.status(500).json({ error: 'فشل حذف المجموعة' });
  }
};

// جلب طلبات الانضمام المعلقة للمجموعة
exports.getPendingStudents = async (req, res) => {
  try {
    const { groupId } = req.params;
    const group = await prisma.group.findFirst({
      where: { id: groupId, teacherId: req.user.id }
    });

    if (!group) {
      return res.status(403).json({ error: 'غير مصرح بعرض طلاب هذه المجموعة' });
    }

    const pendingStudents = await prisma.student.findMany({
      where: { groupId, status: 'PENDING' },
      orderBy: { createdAt: 'desc' }
    });

    return res.json({ pendingStudents });
  } catch (err) {
    return res.status(500).json({ error: 'فشل جلب طلبات الانضمام المعلقة' });
  }
};

// موافقة المدرس على انضمام طالب بضغطة واحدة
exports.approveStudent = async (req, res) => {
  try {
    const { groupId, studentId } = req.params;

    const group = await prisma.group.findFirst({
      where: { id: groupId, teacherId: req.user.id }
    });

    if (!group) {
      return res.status(403).json({ error: 'غير مصرح' });
    }

    // فحص رصيد سعة الطلاب المشحونة للمعلم
    const teacher = await prisma.teacher.findUnique({
      where: { id: req.user.id },
      include: {
        groups: {
          include: {
            students: { where: { status: 'APPROVED' } }
          }
        }
      }
    });

    const activeApprovedCount = teacher.groups.reduce((acc, g) => acc + (g.students?.length || 0), 0);
    const studentLimit = teacher.studentLimit || 30;

    if (activeApprovedCount >= studentLimit) {
      return res.status(403).json({
        error: `عفواً، لقد استهلكت رصيد الطلاب بالكامل (${studentLimit} طالب). يرجى شحن رصيد إضافي لاعتماد الطالب الجديد.`
      });
    }

    const student = await prisma.student.update({
      where: { id: studentId },
      data: { status: 'APPROVED' }
    });

    return res.json({ message: `تمت الموافقة على الطالب "${student.name}" بنجاح!`, student });
  } catch (err) {
    console.error('Approve student error:', err);
    return res.status(500).json({ error: 'فشل قبول الطالب' });
  }
};

// موافقة المدرس على جميع الطلاب المعلقين دفعة واحدة
exports.approveAllPendingStudents = async (req, res) => {
  try {
    const { groupId } = req.params;

    const group = await prisma.group.findFirst({
      where: { id: groupId, teacherId: req.user.id }
    });

    if (!group) {
      return res.status(403).json({ error: 'غير مصرح' });
    }

    const pendingStudents = await prisma.student.findMany({
      where: { groupId, status: 'PENDING' }
    });

    if (pendingStudents.length === 0) {
      return res.json({ message: 'لا توجد طلبات معلقة للاعتماد حالياً', count: 0 });
    }

    // فحص الرصيد المتبقي
    const teacher = await prisma.teacher.findUnique({
      where: { id: req.user.id },
      include: {
        groups: {
          include: {
            students: { where: { status: 'APPROVED' } }
          }
        }
      }
    });

    const activeApprovedCount = teacher.groups.reduce((acc, g) => acc + (g.students?.length || 0), 0);
    const studentLimit = teacher.studentLimit || 30;
    const availableSlots = Math.max(0, studentLimit - activeApprovedCount);

    if (pendingStudents.length > availableSlots) {
      return res.status(403).json({
        error: `الرصيد المتبقي لديك (${availableSlots} طالب) أقل من عدد الطلبات المعلقة (${pendingStudents.length} طالب). يرجى شحن رصيد إضافي لاعتماد الجميع.`
      });
    }

    const updated = await prisma.student.updateMany({
      where: { groupId, status: 'PENDING' },
      data: { status: 'APPROVED' }
    });

    return res.json({
      message: `تمت الموافقة على جميع الطلاب وعددهم (${updated.count}) بنجاح بضغطة زر!`,
      count: updated.count
    });
  } catch (err) {
    console.error('Approve all students error:', err);
    return res.status(500).json({ error: 'فشل اعتماد جميع الطلبات' });
  }
};

// رفض طلب انضمام طالب
exports.rejectStudent = async (req, res) => {
  try {
    const { groupId, studentId } = req.params;

    const group = await prisma.group.findFirst({
      where: { id: groupId, teacherId: req.user.id }
    });

    if (!group) {
      return res.status(403).json({ error: 'غير مصرح' });
    }

    await prisma.student.deleteMany({
      where: { id: studentId, groupId }
    });

    return res.json({ message: 'تم رفض وحذف طلب الانضمام بنجاح' });
  } catch (err) {
    return res.status(500).json({ error: 'فشل رفض الطالب' });
  }
};

// استيراد الطلاب من ملف Excel
exports.importStudentsExcel = async (req, res) => {
  try {
    const { groupId } = req.params;
    if (!req.file) {
      return res.status(400).json({ error: 'يرجى رفع ملف إكسل (.xlsx أو .csv)' });
    }

    const group = await prisma.group.findFirst({
      where: { id: groupId, teacherId: req.user.id }
    });
    if (!group) {
      return res.status(403).json({ error: 'غير مصرح بالإضافة لهذه المجموعة' });
    }

    const workbook = new ExcelJS.Workbook();
    if (req.file.originalname.toLowerCase().endsWith('.csv')) {
      await workbook.csv.readFile(req.file.path);
    } else {
      await workbook.xlsx.readFile(req.file.path);
    }

    const worksheet = workbook.worksheets[0];
    if (!worksheet) {
      return res.status(400).json({ error: 'الملف فارغ أو لا يحتوي على أوراق عمل' });
    }

    const students = [];
    let nameColIndex = 1;
    let parentPhoneColIndex = 2;
    let studentPhoneColIndex = 3;

    // فحص الترويسة في أول صفين
    const checkRowForHeaders = (row) => {
      row.eachCell((cell, colNumber) => {
        const val = String(cell.value || '').toLowerCase().trim();
        if (/اسم|طالب|name/i.test(val)) nameColIndex = colNumber;
        if (/ولي|parent|موبايل|هاتف|phone/i.test(val)) parentPhoneColIndex = colNumber;
        if (/طالب.*هاتف|هاتف.*طالب|student.*phone/i.test(val)) studentPhoneColIndex = colNumber;
      });
    };

    checkRowForHeaders(worksheet.getRow(1));

    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return; // تخطي الترويسة
      const nameVal = row.getCell(nameColIndex)?.value;
      const parentPhoneVal = row.getCell(parentPhoneColIndex)?.value;
      const studentPhoneVal = row.getCell(studentPhoneColIndex)?.value;

      const name = nameVal ? String(nameVal).trim() : '';
      let parentPhone = parentPhoneVal ? String(parentPhoneVal).trim() : '';
      let studentPhone = studentPhoneVal ? String(studentPhoneVal).trim() : '';

      parentPhone = parentPhone.replace(/[^0-9]/g, '');
      studentPhone = studentPhone.replace(/[^0-9]/g, '');

      if (name && (parentPhone || studentPhone)) {
        students.push({
          name,
          parentPhone: parentPhone || studentPhone,
          studentPhone: studentPhone || ''
        });
      }
    });

    try { fs.unlinkSync(req.file.path); } catch (e) {}

    if (students.length === 0) {
      return res.status(400).json({
        error: 'لم يتم العثور على بيانات طلاب صالحة في ملف الإكسل. يرجى التأكد من احتواء الملف على أعمدة الاسم ورقم الهاتف.'
      });
    }

    // فحص الرصيد المتبقي
    const teacher = await prisma.teacher.findUnique({
      where: { id: req.user.id },
      include: {
        groups: {
          include: {
            students: { where: { status: 'APPROVED' } }
          }
        }
      }
    });

    const activeStudentsCount = teacher.groups.reduce((acc, g) => acc + (g.students?.length || 0), 0);
    const studentLimit = teacher.studentLimit || 30;
    const availableSlots = Math.max(0, studentLimit - activeStudentsCount);

    if (students.length > availableSlots) {
      return res.status(403).json({
        error: `الرصيد المتبقي لديك (${availableSlots} طالب) أقل من عدد الطلاب في ملف الإكسل (${students.length} طالب). يرجى شحن رصيد إضافي.`
      });
    }

    const defaultPassHash = await bcrypt.hash('123456', 10);
    const created = [];

    for (const s of students) {
      const student = await prisma.student.create({
        data: {
          name: s.name,
          parentPhone: s.parentPhone,
          studentPhone: s.studentPhone,
          phone: s.studentPhone || s.parentPhone,
          passwordHash: defaultPassHash,
          groupId,
          status: 'APPROVED'
        }
      });
      created.push(student);
    }

    return res.status(201).json({
      message: `تم استيراد ${created.length} طالب بنجاح من ملف الإكسل!`,
      count: created.length,
      students: created
    });
  } catch (err) {
    console.error('Import excel error:', err);
    return res.status(500).json({ error: 'فشل استيراد ملف الإكسل: ' + err.message });
  }
};

// تصوير كشف ورقي واستخراج قائمة الطلاب بواسطة الذكاء الاصطناعي (AI OCR)
exports.aiExtractStudents = async (req, res) => {
  try {
    const { groupId } = req.params;
    if (!req.file) {
      return res.status(400).json({ error: 'يرجى إرفاق صورة كشف الطلاب' });
    }

    const group = await prisma.group.findFirst({
      where: { id: groupId, teacherId: req.user.id }
    });
    if (!group) {
      return res.status(403).json({ error: 'غير مصرح' });
    }

    const imageBuffer = fs.readFileSync(req.file.path);
    const imageBase64 = imageBuffer.toString('base64');
    const imageMimeType = req.file.mimetype || 'image/jpeg';

    try { fs.unlinkSync(req.file.path); } catch (e) {}

    const result = await extractStudentsFromPaperImage({ imageBase64, imageMimeType });

    return res.json({
      success: true,
      message: `تم استخراج ${result.detectedCount} طالب من صورة الكشف بواسطة الذكاء الاصطناعي!`,
      students: result.students,
      detectedCount: result.detectedCount
    });
  } catch (err) {
    console.error('AI Extract students error:', err);
    return res.status(500).json({ error: err.message || 'فشل استخراج الطلاب بالذكاء الاصطناعي' });
  }
};
