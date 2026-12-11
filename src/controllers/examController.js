const prisma = require('../prisma');
const ExcelJS = require('exceljs');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const { JWT_SECRET } = require('../middlewares/auth');
const { gradeEssayWithVision, gradeTextAnswer, extractQuestionsFromPaper, recognizeBubbleSheetWithVision } = require('../services/aiTutorService');

// دالة ذكية لتحليل مفتاح الحل السريع كما في صور ClassA
// تدعم كتابة: "ب أ ب ج د" أو "1-ب 2-أ 3-ج" أو "A B C D"
function parseQuickKey(rawKey) {
  if (!rawKey) return [];
  
  const str = String(rawKey);
  const result = [];

  for (let ch of str) {
    if (/[أإآاAa]/.test(ch)) result.push('أ');
    else if (/[بBb]/.test(ch)) result.push('ب');
    else if (/[جCc]/.test(ch)) result.push('ج');
    else if (/[دDd]/.test(ch)) result.push('د');
  }

  return result;
}

// دالة تنظيف وتطبيع النصوص العربية لتصحيح أسئلة أكمل الفراغ بذكاء
function normalizeArabicText(text) {
  if (!text) return '';
  return String(text)
    .trim()
    .toLowerCase()
    .replace(/[أإآا]/g, 'ا')
    .replace(/[ة]/g, 'ه')
    .replace(/[ى]/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '') // إزالة التشكيل
    .replace(/[^\w\s\u0600-\u06FF]/g, '') // إزالة علامات الترقيم
    .replace(/\s+/g, ' '); // توحيد المسافات
}

// توليد جميع صيغ رقم الهاتف المحتملة لمطابقة تامة
function getPhoneVariants(phone) {
  if (!phone) return [];
  const raw = String(phone).trim();
  const digits = raw.replace(/[^0-9]/g, '');
  let standard = digits;
  if (digits.startsWith('20') && digits.length === 12) {
    standard = '0' + digits.substring(2);
  } else if (digits.startsWith('0020') && digits.length === 14) {
    standard = '0' + digits.substring(4);
  }
  const variants = new Set([raw, digits, standard]);
  if (standard.startsWith('0') && standard.length === 11) {
    variants.add(standard.substring(1));
    variants.add('20' + standard.substring(1));
    variants.add('+20' + standard.substring(1));
    variants.add('0020' + standard.substring(1));
  }
  return [...variants].filter(Boolean);
}

// دالة توليد كود عشوائي للطلاب
function generateShortCode(length = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

// إنشاء امتحان جديد
exports.createExam = async (req, res) => {
  try {
    const {
      title,
      type = 'ANSWER_SHEET',
      groupIds = [],
      durationMins = 30,
      showAnswers = 'AFTER_DEADLINE',
      quickKey = '',
      questionsData = [], // في حالة الأسئلة المكتوبة يدوياً
      startsAt,
      endsAt
    } = req.body;

    if (!title) {
      return res.status(400).json({ error: 'عنوان الامتحان مطلوب' });
    }

    let pdfUrl = null;
    if (req.file) {
      pdfUrl = `/uploads/${req.file.filename}`;
    }

    // تحليل questionsData في حال تم إرسالها كسلسلة نصية JSON من FormData
    let parsedQuestions = [];
    if (typeof questionsData === 'string' && questionsData.trim().length > 0) {
      try {
        parsedQuestions = JSON.parse(questionsData);
      } catch (e) {
        console.error('Failed to parse questionsData JSON:', e);
      }
    } else if (Array.isArray(questionsData)) {
      parsedQuestions = questionsData;
    }

    // بناء قائمة الأسئلة
    let questionsToCreate = [];

    // إذا كانت هناك أسئلة مكتوبة يدوياً (سواء اختيار من متعدد أو أكمل أو مقالي بخطوات)
    if (parsedQuestions.length > 0) {
      questionsToCreate = parsedQuestions.map((q, index) => {
        const qType = q.type || (q.options ? 'MCQ' : (q.modelAnswer || q.steps ? 'ESSAY' : 'MCQ'));
        const questionTitle = q.text || `السؤال ${index + 1}`;

        const payloadObj = {
          type: qType,
          question: questionTitle,
          options: q.options || null,
          steps: q.steps || q.modelAnswer || '',
          modelAnswer: q.modelAnswer || q.correctAnswer || '',
          explanation: q.explanation || '',
          imageUrl: q.imageUrl || q.diagramUrl || null
        };

        const textPayload = JSON.stringify(payloadObj);

        return {
          questionIndex: index + 1,
          text: textPayload,
          correctAnswer: String(q.correctAnswer || q.modelAnswer || 'أ').trim(),
          degree: parseFloat(q.degree) || 1.0,
          explanation: q.explanation || q.steps || q.modelAnswer || ''
        };
      });
    } else if (quickKey) {
      const keys = parseQuickKey(quickKey);
      if (keys.length > 0) {
        questionsToCreate = keys.map((key, index) => ({
          questionIndex: index + 1,
          correctAnswer: key,
          degree: 1.0,
          text: `السؤال ${index + 1}`
        }));
      }
    }

    if (questionsToCreate.length === 0) {
      const defaultKeys = ['أ', 'ب', 'ج', 'د', 'أ'];
      questionsToCreate = defaultKeys.map((key, index) => ({
        questionIndex: index + 1,
        correctAnswer: key,
        degree: 1.0,
        text: `السؤال ${index + 1}`
      }));
    }

    const totalDegree = questionsToCreate.reduce((sum, q) => sum + (q.degree || 1), 0);

    // إنشاء الامتحان في المعاملة (Transaction)
    const exam = await prisma.exam.create({
      data: {
        title,
        type,
        pdfUrl,
        durationMins: parseInt(durationMins) || 30,
        showAnswers,
        totalDegree,
        startsAt: startsAt ? new Date(startsAt) : null,
        endsAt: endsAt ? new Date(endsAt) : null,
        teacherId: req.user.id,
        questions: {
          create: questionsToCreate
        }
      },
      include: {
        questions: true
      }
    });

    // ربط المجموعات المختارة وتوليد أكواد للطلاب
    let groupIdsArray = Array.isArray(groupIds) ? groupIds : (groupIds ? [groupIds] : []);
    if (groupIdsArray.length === 0) {
      const allTeacherGroups = await prisma.group.findMany({ where: { teacherId: req.user.id } });
      groupIdsArray = allTeacherGroups.map(g => g.id);
    }
    for (const gid of groupIdsArray) {
      await prisma.examGroup.create({
        data: { examId: exam.id, groupId: gid }
      });

      // جلب طلاب المجموعة لتوليد أكواد لهم
      const students = await prisma.student.findMany({ where: { groupId: gid } });
      for (const st of students) {
        let uniqueCode = generateShortCode();
        await prisma.accessCode.create({
          data: {
            examId: exam.id,
            code: uniqueCode,
            studentName: st.name
          }
        });
      }
    }

    // كود عام إضافي لمشاركة رابط مباشر للمجموعة
    const generalCode = generateShortCode(6);
    await prisma.accessCode.create({
      data: {
        examId: exam.id,
        code: generalCode,
        studentName: 'عام'
      }
    });

    return res.status(201).json({
      message: 'تم إنشاء الامتحان ونشر المفتاح بنجاح',
      exam: {
        ...exam,
        generalCode
      }
    });
  } catch (err) {
    console.error('Create exam error:', err);
    return res.status(500).json({ error: 'فشل إنشاء الامتحان، تأكد من صحة البيانات والملف' });
  }
};

// قائمة امتحانات المدرس
exports.getTeacherExams = async (req, res) => {
  try {
    const exams = await prisma.exam.findMany({
      where: { teacherId: req.user.id },
      include: {
        groups: {
          include: { group: true }
        },
        _count: {
          select: { questions: true, attempts: true, accessCodes: true }
        }
      },
      orderBy: { createdAt: 'desc' }
    });
    return res.json({ exams });
  } catch (err) {
    return res.status(500).json({ error: 'فشل جلب قائمة الامتحانات' });
  }
};

// تفاصيل امتحان للمدرس مع الطلاب والنتائج
exports.getExamDetails = async (req, res) => {
  try {
    const { id } = req.params;
    const exam = await prisma.exam.findFirst({
      where: { id, teacherId: req.user.id },
      include: {
        questions: { orderBy: { questionIndex: 'asc' } },
        groups: { include: { group: true } },
        accessCodes: true,
        attempts: {
          orderBy: { score: 'desc' },
          include: {
            answers: {
              include: { question: true }
            }
          }
        }
      }
    });

    if (!exam) {
      return res.status(404).json({ error: 'الامتحان غير موجود' });
    }

    // حساب إحصائيات ذكية
    const attempts = exam.attempts || [];
    const totalAttempts = attempts.length;
    let avgScore = 0;
    let maxScore = 0;
    let minScore = 0;
    let passCount = 0;

    if (totalAttempts > 0) {
      const scores = attempts.map(a => a.score);
      avgScore = (scores.reduce((a, b) => a + b, 0) / totalAttempts).toFixed(1);
      maxScore = Math.max(...scores);
      minScore = Math.min(...scores);
      passCount = attempts.filter(a => a.score >= (exam.totalDegree / 2)).length;
    }

    // تحليل الأسئلة الأكثر خطأً (أهم ميزة للمدرس لمعرفة ما يحتاج إعادة شرح)
    const questionStats = exam.questions.map(q => {
      let totalAnswers = 0;
      let wrongAnswers = 0;
      attempts.forEach(att => {
        const ans = att.answers.find(a => a.questionId === q.id);
        if (ans) {
          totalAnswers++;
          if (!ans.isCorrect) wrongAnswers++;
        }
      });
      return {
        id: q.id,
        index: q.questionIndex,
        correctAnswer: q.correctAnswer,
        degree: q.degree,
        wrongCount: wrongAnswers,
        wrongRate: totalAnswers > 0 ? Math.round((wrongAnswers / totalAnswers) * 100) : 0
      };
    }).sort((a, b) => b.wrongRate - a.wrongRate);

    // توليد النماذج الأربعة (أ، ب، ج، د) ومفاتيح حلها تلقائياً لمنع الغش في السناتر
    const baseQuestions = exam.questions || [];
    const n = baseQuestions.length;
    const models = {
      modelA: {
        label: 'نموذج (أ)',
        code: 'A',
        key: baseQuestions.map(q => q.correctAnswer).join(' '),
        items: baseQuestions.map((q, i) => ({ originalIndex: q.questionIndex, modelIndex: i + 1, answer: q.correctAnswer }))
      },
      modelB: {
        label: 'نموذج (ب)',
        code: 'B',
        items: baseQuestions.map((q, i) => {
          const newIdx = n > 0 ? (i + Math.floor(n / 2)) % n : 0;
          return { originalIndex: baseQuestions[newIdx].questionIndex, modelIndex: i + 1, answer: baseQuestions[newIdx].correctAnswer };
        })
      },
      modelC: {
        label: 'نموذج (ج)',
        code: 'C',
        items: baseQuestions.map((q, i) => {
          const newIdx = i % 2 === 0 ? Math.min(i + 1, n - 1) : i - 1;
          const target = baseQuestions[newIdx] || q;
          return { originalIndex: target.questionIndex, modelIndex: i + 1, answer: target.correctAnswer };
        })
      },
      modelD: {
        label: 'نموذج (د)',
        code: 'D',
        items: [...baseQuestions].reverse().map((q, i) => ({
          originalIndex: q.questionIndex,
          modelIndex: i + 1,
          answer: q.correctAnswer
        }))
      }
    };
    models.modelB.key = models.modelB.items.map(it => it.answer).join(' ');
    models.modelC.key = models.modelC.items.map(it => it.answer).join(' ');
    models.modelD.key = models.modelD.items.map(it => it.answer).join(' ');

    // 1. رصد الشذوذ الإحصائي للأسئلة (Exam Anomaly Detection)
    const examAnomalies = questionStats
      .filter(q => q.wrongRate >= 70 && totalAttempts >= 3)
      .map(q => ({
        questionId: q.id,
        questionIndex: q.index,
        wrongRate: q.wrongRate,
        degree: q.degree,
        title: `شذوذ إحصائي في السؤال (${q.index})`,
        description: `أكثر من ${q.wrongRate}% من الطلاب لم يوفقوا في هذا السؤال! قد يتطلب مراجعة الصياغة أو توزيع الدرجة.`
      }));

    // 2. تجميع طابور الحالات الحرجة والتظلمات التي تتطلب قرار المعلم (Triage Review Queue)
    const triageQueue = [];
    attempts.forEach(att => {
      att.answers.forEach(ans => {
        if (ans.needsReview || ans.appealStatus === 'PENDING') {
          triageQueue.push({
            answerId: ans.id,
            attemptId: att.id,
            studentName: att.studentName,
            studentId: att.studentId,
            questionId: ans.questionId,
            questionIndex: ans.question?.questionIndex,
            questionText: ans.question?.text,
            correctAnswer: ans.question?.correctAnswer,
            answerGiven: ans.answerGiven,
            answerImageUrl: ans.answerImageUrl,
            degreeEarned: ans.degreeEarned,
            maxDegree: ans.question?.degree || 1,
            aiFeedback: ans.aiFeedback,
            teacherFeedback: ans.teacherFeedback,
            reviewReason: ans.reviewReason || 'يحتاج تدقيق المعلم',
            appealStatus: ans.appealStatus,
            appealNote: ans.appealNote,
            appealRequestedAt: ans.appealRequestedAt
          });
        }
      });
    });

    return res.json({
      exam,
      models,
      triageQueue,
      examAnomalies,
      analytics: {
        totalAttempts,
        avgScore,
        maxScore,
        minScore,
        passRate: totalAttempts > 0 ? Math.round((passCount / totalAttempts) * 100) : 0,
        hardestQuestions: questionStats.slice(0, 5) // أهم 5 أسئلة أخطأ فيها الطلاب
      }
    });
  } catch (err) {
    console.error('Exam details error:', err);
    return res.status(500).json({ error: 'فشل جلب تفاصيل الامتحان' });
  }
};

// دخول الطالب للامتحان عبر الكود
exports.studentJoinExam = async (req, res) => {
  try {
    const { code, studentName, parentPhone } = req.body;
    if (!code) {
      return res.status(400).json({ error: 'يرجى إدخال كود الامتحان' });
    }

    const cleanCode = code.trim().toUpperCase();
    const accessCode = await prisma.accessCode.findUnique({
      where: { code: cleanCode },
      include: {
        exam: {
          include: {
            questions: {
              select: {
                id: true,
                questionIndex: true,
                degree: true,
                text: true
                // لا نرسل correctAnswer للطالب لحماية الامتحان من فحص الشبكة / DevTools!
              },
              orderBy: { questionIndex: 'asc' }
            }
          }
        }
      }
    });

    if (!accessCode) {
      return res.status(404).json({ error: 'كود الامتحان غير صالح، تأكد من كتابة الكود بشكل صحيح' });
    }

    const exam = accessCode.exam;

    // فحص موعد الامتحان
    const now = new Date();
    if (exam.startsAt && now < new Date(exam.startsAt)) {
      return res.status(400).json({ error: `الامتحان لم يبدأ بعد، موعد البدء: ${new Date(exam.startsAt).toLocaleString('ar-EG')}` });
    }
    if (exam.endsAt && now > new Date(exam.endsAt)) {
      return res.status(400).json({ error: 'عفواً، انتهى الموعد المحدد لاستقبال إجابات هذا الامتحان' });
    }

    // استخراج معرف الطالب المسجل (سواء من التوكن أو البودي أو المطابقة برقم الهاتف)
    let studentId = req.body.studentId || null;
    const authHeader = req.headers.authorization;
    if (!studentId && authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const decoded = jwt.verify(authHeader.split(' ')[1], JWT_SECRET);
        if (decoded && decoded.role === 'STUDENT') {
          studentId = decoded.id;
        }
      } catch (e) {}
    }

    if (!studentId && (studentName || parentPhone)) {
      const phoneVariants = parentPhone ? getPhoneVariants(parentPhone) : [];
      const match = await prisma.student.findFirst({
        where: {
          OR: [
            ...(studentName ? [{ name: { equals: studentName.trim(), mode: 'insensitive' } }] : []),
            ...(phoneVariants.length > 0 ? [
              { parentPhone: { in: phoneVariants } },
              { studentPhone: { in: phoneVariants } },
              { phone: { in: phoneVariants } }
            ] : [])
          ]
        }
      });
      if (match) {
        studentId = match.id;
      }
    }

    let finalStudentName = studentName;
    let finalParentPhone = parentPhone || '';

    if (studentId) {
      const studentRecord = await prisma.student.findUnique({ where: { id: studentId } });
      if (studentRecord) {
        if (!finalStudentName || finalStudentName === 'طالب') {
          finalStudentName = studentRecord.name;
        }
        if (!finalParentPhone) {
          finalParentPhone = studentRecord.parentPhone;
        }
      }
    }

    if (!finalStudentName) {
      finalStudentName = accessCode.studentName || 'طالب';
    }

    // 🔒 التحقق الصارم لمنع مشاركة الكود: هل الكود مستخدم بالفعل من قِبل طالب آخر؟
    if (accessCode.isUsed && accessCode.studentName && accessCode.studentName !== 'عام') {
      if (finalStudentName && accessCode.studentName.trim() !== finalStudentName.trim()) {
        return res.status(403).json({
          error: `عفواً، هذا الكود تم تفعيله واستخدامه مسبقاً بواسطة الطالب (${accessCode.studentName})! لا يمكن لطالبين استخدام نفس الكود.`
        });
      }
    }

    // إنشاء محاولة جديدة للطالب وربطها بمعرف الطالب
    const attempt = await prisma.examAttempt.create({
      data: {
        examId: exam.id,
        studentId: studentId || null,
        studentName: finalStudentName,
        parentPhone: finalParentPhone,
        totalDegree: exam.totalDegree,
        startedAt: new Date()
      }
    });

    // حرق الكود وتسجيل استخدامه وتثبيته باسم الطالب لمنع تكراره نهائياً
    await prisma.accessCode.update({
      where: { id: accessCode.id },
      data: {
        isUsed: true,
        usedAt: accessCode.usedAt || new Date(),
        studentName: finalStudentName
      }
    });

    return res.json({
      attemptId: attempt.id,
      exam: {
        id: exam.id,
        title: exam.title,
        type: exam.type,
        pdfUrl: exam.pdfUrl,
        durationMins: exam.durationMins,
        totalDegree: exam.totalDegree,
        questions: exam.questions
      },
      studentName: finalStudentName
    });
  } catch (err) {
    console.error('Join exam error:', err);
    return res.status(500).json({ error: 'فشل الدخول للامتحان' });
  }
};

// تسجيل محاولة غش (خروج من التاب أو تصغير الشاشة)
exports.logCheatEvent = async (req, res) => {
  try {
    const { attemptId } = req.params;
    const { reason } = req.body;

    const attempt = await prisma.examAttempt.update({
      where: { id: attemptId },
      data: {
        tabSwitchCount: { increment: 1 }
      }
    });

    const shouldAutoSubmit = attempt.tabSwitchCount >= 3;

    return res.json({ 
      success: true, 
      count: attempt.tabSwitchCount,
      shouldAutoSubmit,
      warning: shouldAutoSubmit ? 'تجاوزت الحد الأقصى المسموح لمغادرة الامتحان (3 مرات)!' : null
    });
  } catch (err) {
    return res.status(500).json({ error: 'فشل تسجيل الحدث' });
  }
};

// رفع صورة ورقة الحل باليد للطالب للأسئلة المقالية
exports.uploadAnswerImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'لم يتم استلام أي صورة' });
    }
    const imageUrl = `/uploads/${req.file.filename}`;
    return res.json({ success: true, imageUrl });
  } catch (err) {
    console.error('Upload answer image error:', err);
    return res.status(500).json({ error: 'فشل رفع صورة ورقة الإجابة' });
  }
};

// تسليم الامتحان وتصحيحه تلقائياً فوراً
exports.submitExam = async (req, res) => {
  try {
    const { attemptId } = req.params;
    const { answers = [] } = req.body; // [{ questionId, answerGiven, answerImageUrl }]

    const attempt = await prisma.examAttempt.findUnique({
      where: { id: attemptId },
      include: {
        exam: {
          include: {
            questions: true
          }
        }
      }
    });

    if (!attempt) {
      return res.status(404).json({ error: 'المحاولة غير موجودة' });
    }

    if (attempt.isCompleted) {
      return res.status(400).json({ error: 'تم تسليم هذا الامتحان مسبقاً' });
    }

    const questionsMap = new Map();
    attempt.exam.questions.forEach(q => questionsMap.set(q.id, q));

    let finalScore = 0;
    const answersToCreate = [];

    for (const ans of answers) {
      const q = questionsMap.get(ans.questionId);
      if (q) {
        let isCorrect = false;
        let qType = 'MCQ';
        let parsed = null;
        try {
          if (q.text && q.text.startsWith('{')) {
            parsed = JSON.parse(q.text);
            if (parsed.type) qType = parsed.type;
          }
        } catch (e) {}

        const studentAns = (ans.answerGiven || '').trim();
        const answerImageUrl = ans.answerImageUrl || null;
        let aiFeedback = null;
        let earned = 0;

        if (qType === 'FILL_BLANK') {
          // تصحيح سؤال أكمل الفراغ بمرونة
          const normCorrect = normalizeArabicText(q.correctAnswer);
          const normStudent = normalizeArabicText(studentAns);
          if (normCorrect && normStudent) {
            const possibleAnswers = String(q.correctAnswer).split(/[,/،]/).map(s => normalizeArabicText(s));
            isCorrect = (normCorrect === normStudent) || possibleAnswers.includes(normStudent);
          }

          // إذا لم يتطابق النص حرفياً وكان الطالب قد كتب إجابة، نستعين بالتحليل الدلالي الذكي
          // للتفرقة بين الإجابة التي تؤدي نفس المعنى بألفاظ بديلة وبين الإجابة ذات النص المشابه لكنها خاطئة
          if (!isCorrect && studentAns.length > 0) {
            try {
              const grading = await gradeTextAnswer({
                questionText: parsed?.question || q.text,
                modelAnswer: q.correctAnswer || '',
                studentAnswer: studentAns,
                maxDegree: q.degree,
                subject: attempt.exam.title,
                studentName: attempt.studentName
              });

              if (grading) {
                earned = Math.min(q.degree, Math.max(0, parseFloat(grading.score) || 0));
                isCorrect = earned >= (q.degree * 0.7);
                aiFeedback = grading.constructiveFeedback || grading.verdict || '';
              } else {
                earned = 0;
                isCorrect = false;
              }
            } catch (err) {
              console.error('Semantic evaluation error for fill-in-blank:', err);
              earned = 0;
              isCorrect = false;
            }
          } else {
            earned = isCorrect ? q.degree : 0;
            if (isCorrect) {
              aiFeedback = 'إجابة مطابقة لنموذج الحل ✓';
            }
          }
        } else if (qType === 'ESSAY') {
          // سؤال مقالي / مسألة رياضيات بخطوات
          // تقييم بالذكاء الاصطناعي بناءً على صورة الورقة أو خطوات الحل المكتوبة
          if (answerImageUrl || studentAns.length > 0) {
            try {
              let grading = null;
              if (answerImageUrl) {
                const fullImgPath = path.join(__dirname, '../../uploads', path.basename(answerImageUrl));
                if (fs.existsSync(fullImgPath)) {
                  const fileBuffer = fs.readFileSync(fullImgPath);
                  const imageBase64 = fileBuffer.toString('base64');
                  const ext = path.extname(fullImgPath).toLowerCase();
                  const mimeType = ext === '.png' ? 'image/png' : 'image/jpeg';
                  grading = await gradeEssayWithVision({
                    questionText: parsed?.question || q.text,
                    modelAnswer: q.correctAnswer || parsed?.steps || '',
                    maxDegree: q.degree,
                    imageBase64,
                    imageMimeType: mimeType,
                    subject: attempt.exam.title,
                    studentName: attempt.studentName
                  });
                }
              }

              if (!grading && studentAns.length > 0) {
                grading = await gradeTextAnswer({
                  questionText: parsed?.question || q.text,
                  modelAnswer: q.correctAnswer || parsed?.steps || '',
                  studentAnswer: studentAns,
                  maxDegree: q.degree,
                  subject: attempt.exam.title,
                  studentName: attempt.studentName
                });
              }

              if (grading) {
                earned = Math.min(q.degree, Math.max(0, parseFloat(grading.score) || 0));
                isCorrect = earned >= (q.degree * 0.5);
                aiFeedback = grading.constructiveFeedback || grading.verdict || '';
              } else {
                earned = 0;
                isCorrect = false;
                aiFeedback = 'في انتظار اعتماد ومراجعة المعلم';
              }
            } catch (aiErr) {
              console.error('Error auto-grading essay:', aiErr);
              earned = 0;
              isCorrect = false;
              aiFeedback = 'في انتظار اعتماد ومراجعة المعلم';
            }
          } else {
            earned = 0;
            isCorrect = false;
            aiFeedback = 'لم يقدم الطالب إجابة أو خطوات للمسألة';
          }
        } else {
          // MCQ
          isCorrect = (q.correctAnswer.trim().toLowerCase() === studentAns.toLowerCase());
          earned = isCorrect ? q.degree : 0;
        }

        finalScore += earned;

        answersToCreate.push({
          attemptId: attempt.id,
          questionId: q.id,
          answerGiven: studentAns,
          answerImageUrl,
          aiFeedback,
          isCorrect,
          degreeEarned: earned
        });
      }
    }

    finalScore = Math.round(finalScore * 10) / 10;

    // حفظ كل الإجابات وتحديث نتيجة المحاولة
    await prisma.$transaction([
      prisma.studentAnswer.createMany({
        data: answersToCreate
      }),
      prisma.examAttempt.update({
        where: { id: attemptId },
        data: {
          score: finalScore,
          isCompleted: true,
          submittedAt: new Date()
        }
      })
    ]);

    return res.json({
      message: 'تم تسليم الامتحان وتصحيحه بنجاح! 🎯',
      score: finalScore,
      totalDegree: attempt.exam.totalDegree,
      showAnswers: attempt.exam.showAnswers,
      tabSwitchCount: attempt.tabSwitchCount,
      attemptId: attempt.id,
      examId: attempt.exam.id,
      examTitle: attempt.exam.title
    });
  } catch (err) {
    console.error('Submit exam error:', err);
    return res.status(500).json({ error: 'حدث خطأ أثناء تسليم الامتحان' });
  }
};

// تصدير النتائج إلى Excel شيك للمدرس
exports.exportToExcel = async (req, res) => {
  try {
    const { id } = req.params;
    const exam = await prisma.exam.findFirst({
      where: { id, teacherId: req.user.id },
      include: {
        attempts: {
          orderBy: { score: 'desc' }
        }
      }
    });

    if (!exam) {
      return res.status(404).json({ error: 'الامتحان غير موجود' });
    }

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('كشف درجات الامتحان', {
      views: [{ rightToLeft: true }]
    });

    // العناوين
    sheet.columns = [
      { header: 'م', key: 'index', width: 6 },
      { header: 'اسم الطالب', key: 'name', width: 25 },
      { header: 'رقم ولي الأمر', key: 'parentPhone', width: 16 },
      { header: 'الدرجة', key: 'score', width: 12 },
      { header: 'الدرجة الكلية', key: 'total', width: 12 },
      { header: 'النسبة المئوية', key: 'percentage', width: 14 },
      { header: 'مرات مغادرة الامتحان (شبهة غش)', key: 'cheat', width: 28 },
      { header: 'تاريخ ووقت التسليم', key: 'submittedAt', width: 22 }
    ];

    // تنسيق صف العناوين
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF10B981' } // Emerald green
    };

    exam.attempts.forEach((att, idx) => {
      const percentage = exam.totalDegree > 0 ? Math.round((att.score / exam.totalDegree) * 100) : 0;
      sheet.addRow({
        index: idx + 1,
        name: att.studentName,
        parentPhone: att.parentPhone || '-',
        score: att.score,
        total: exam.totalDegree,
        percentage: `${percentage}%`,
        cheat: att.tabSwitchCount > 0 ? `${att.tabSwitchCount} مرة` : 'التزام تام',
        submittedAt: att.submittedAt ? new Date(att.submittedAt).toLocaleString('ar-EG') : '-'
      });
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=exam-${exam.id}-results.xlsx`);

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('Export Excel error:', err);
    return res.status(500).json({ error: 'فشل تصدير ملف الإكسيل' });
  }
};

// تقرير ولي الأمر المباشر (رابط آمن بدون تسجيل دخول)
exports.getParentReport = async (req, res) => {
  try {
    const { attemptId } = req.params;
    const attempt = await prisma.examAttempt.findUnique({
      where: { id: attemptId },
      include: {
        exam: {
          include: {
            teacher: {
              select: { name: true, centerName: true, phone: true }
            }
          }
        },
        answers: {
          include: {
            question: {
              select: {
                questionIndex: true,
                correctAnswer: true,
                degree: true,
                explanation: true,
                text: true
              }
            }
          },
          orderBy: { question: { questionIndex: 'asc' } }
        }
      }
    });

    if (!attempt || !attempt.isCompleted) {
      return res.status(404).json({ error: 'تقرير الامتحان غير متاح أو لم يتم تسليمه بعد' });
    }

    const percentage = attempt.totalDegree > 0 ? Math.round((attempt.score / attempt.totalDegree) * 100) : 0;
    const isHonored = percentage >= 85;

    return res.json({
      report: {
        attemptId: attempt.id,
        studentName: attempt.studentName,
        examTitle: attempt.exam.title,
        teacherName: attempt.exam.teacher.name,
        centerName: attempt.exam.teacher.centerName || 'سنتر تعليمي',
        score: attempt.score,
        totalDegree: attempt.totalDegree,
        percentage,
        tabSwitchCount: attempt.tabSwitchCount,
        submittedAt: attempt.submittedAt,
        isHonored,
        answers: attempt.answers.map(ans => {
          let qDetails = null;
          try {
            if (ans.question?.text && ans.question.text.startsWith('{')) {
              qDetails = JSON.parse(ans.question.text);
            }
          } catch (e) {}

          return {
            questionIndex: ans.question?.questionIndex || 1,
            questionText: qDetails?.question || ans.question?.text || `السؤال ${ans.question?.questionIndex}`,
            questionType: qDetails?.type || 'MCQ',
            options: qDetails?.options || null,
            modelSteps: qDetails?.steps || qDetails?.modelAnswer || '',
            studentAnswer: ans.answerGiven,
            correctAnswer: ans.question?.correctAnswer,
            isCorrect: ans.isCorrect,
            degreeEarned: ans.degreeEarned,
            explanation: ans.question?.explanation || ''
          };
        })
      }
    });
  } catch (err) {
    console.error('Parent report error:', err);
    return res.status(500).json({ error: 'فشل جلب تقرير ولي الأمر' });
  }
};

// رصد ورقة بابل شيت ورقية تم تصحيحها بالكاميرا أو المسح الضوئي (OMR Scanner API)
exports.omrScanSubmit = async (req, res) => {
  try {
    const { id } = req.params;
    let { studentName, parentPhone, answers = [], modelCode = 'A', imageBase64, imageMimeType = 'image/jpeg' } = req.body;

    if (req.file) {
      const fileBuffer = fs.readFileSync(req.file.path);
      imageBase64 = fileBuffer.toString('base64');
      imageMimeType = req.file.mimetype || 'image/jpeg';
    }

    const exam = await prisma.exam.findFirst({
      where: { id, teacherId: req.user.id },
      include: {
        questions: { orderBy: { questionIndex: 'asc' } }
      }
    });

    if (!exam) {
      return res.status(404).json({ error: 'الامتحان غير موجود' });
    }

    const questions = exam.questions;
    let visionResult = null;

    // فحص بصري حقيقي بالذكاء الاصطناعي إذا كانت هناك صورة من الكاميرا
    if (imageBase64) {
      if (imageBase64.includes('base64,')) {
        const parts = imageBase64.split('base64,');
        imageBase64 = parts[1];
        const match = parts[0].match(/data:(.*?);/);
        if (match) imageMimeType = match[1];
      }

      visionResult = await recognizeBubbleSheetWithVision({
        imageBase64,
        imageMimeType,
        questionsCount: questions.length,
        modelCode
      });

      if (visionResult && Array.isArray(visionResult.answers) && visionResult.answers.length > 0) {
        answers = visionResult.answers;
        if ((!studentName || !studentName.trim()) && visionResult.studentName) {
          studentName = visionResult.studentName;
        }
        if ((!parentPhone || !parentPhone.trim()) && visionResult.phone) {
          parentPhone = visionResult.phone;
        }
        if (visionResult.detectedModel) {
          modelCode = visionResult.detectedModel;
        }
      }
    }

    const name = (studentName && studentName.trim()) 
      ? studentName.trim() 
      : (visionResult?.studentName || `طالب بابل شيت #${Math.floor(1000 + Math.random() * 9000)}`);
    const phone = (parentPhone && parentPhone.trim()) ? parentPhone.trim() : (visionResult?.phone || '');

    let score = 0;
    const answersToCreate = [];
    const answersBreakdown = [];

    questions.forEach((q, idx) => {
      const studentAns = (answers[idx] || '').trim();
      const normStudent = normalizeArabicText(studentAns);
      const normCorrect = normalizeArabicText(q.correctAnswer);
      const isCorrect = Boolean(normStudent && normCorrect && (normStudent === normCorrect));
      const earned = isCorrect ? q.degree : 0;
      score += earned;

      answersToCreate.push({
        questionId: q.id,
        answerGiven: studentAns || 'فارغ',
        isCorrect,
        degreeEarned: earned
      });

      answersBreakdown.push({
        questionIndex: q.questionIndex,
        studentAnswer: studentAns || 'فارغ',
        correctAnswer: q.correctAnswer,
        isCorrect,
        degreeEarned: earned,
        degree: q.degree
      });
    });

    score = Math.round(score * 10) / 10;

    const attempt = await prisma.examAttempt.create({
      data: {
        examId: exam.id,
        studentName: name,
        parentPhone: phone,
        score,
        totalDegree: exam.totalDegree,
        isCompleted: true,
        submittedAt: new Date(),
        tabSwitchCount: 0 // ورقي
      }
    });

    if (answersToCreate.length > 0) {
      await prisma.studentAnswer.createMany({
        data: answersToCreate.map(a => ({ ...a, attemptId: attempt.id }))
      });
    }

    const percentage = exam.totalDegree > 0 ? Math.round((score / exam.totalDegree) * 100) : 0;

    return res.status(201).json({
      message: `تم رصد وتصحيح ورقة (${name}) بنجاح! الدرجة: ${score} من ${exam.totalDegree} (${percentage}%) 🎯`,
      attempt: {
        id: attempt.id,
        studentName: name,
        parentPhone: phone,
        score,
        totalDegree: exam.totalDegree,
        percentage
      },
      answersBreakdown,
      modelCode,
      isLiveAI: visionResult?.isLiveAI || false
    });
  } catch (err) {
    console.error('OMR scan submit error:', err);
    return res.status(500).json({ error: 'فشل رصد ورقة البابل شيت' });
  }
};

// ==========================================================
// تصحيح الأسئلة المقالية بالذكاء الاصطناعي (AI Essay Grader & OCR)
// ==========================================================

exports.aiGradeEssay = async (req, res) => {
  try {
    const {
      questionText,
      modelAnswer,
      maxDegree = 5,
      subject = 'عام',
      studentName = '',
      studentAnswer = ''
    } = req.body;

    let imageBase64 = req.body.imageBase64 || null;
    let imageMimeType = req.body.imageMimeType || 'image/jpeg';

    if (req.file) {
      const fileBuffer = fs.readFileSync(req.file.path);
      imageBase64 = fileBuffer.toString('base64');
      imageMimeType = req.file.mimetype || 'image/jpeg';
    }

    if (!imageBase64 && (!studentAnswer || !studentAnswer.trim())) {
      return res.status(400).json({ error: 'يرجى إدخال إجابة الطالب (نصياً أو صورة ورقة الإجابة) للتقييم' });
    }

    let grading;
    if (imageBase64) {
      // تنظيف بادئة data:image/...;base64, إن وُجدت
      if (imageBase64.includes('base64,')) {
        const parts = imageBase64.split('base64,');
        imageBase64 = parts[1];
        const match = parts[0].match(/data:(.*?);/);
        if (match) imageMimeType = match[1];
      }

      grading = await gradeEssayWithVision({
        questionText,
        modelAnswer,
        maxDegree,
        imageBase64,
        imageMimeType,
        subject,
        studentName
      });
    } else {
      grading = await gradeTextAnswer({
        questionText,
        modelAnswer,
        studentAnswer: studentAnswer.trim(),
        maxDegree,
        subject,
        studentName
      });
    }

    return res.json({
      success: true,
      message: 'تم تصحيح الإجابة بالذكاء الاصطناعي بنجاح! 🎓',
      grading
    });
  } catch (err) {
    console.error('AI Essay Grading Error:', err);
    return res.status(500).json({ error: 'تعذر تصحيح الإجابة بالذكاء الاصطناعي حالياً، يرجى المحاولة مرة أخرى.' });
  }
};

// ==========================================================
// استخراج الأسئلة ومفاتيح الحل من ورقة الامتحان بالذكاء الاصطناعي (AI Paper Digitizer)
// ==========================================================
exports.aiExtractQuestions = async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY?.trim()) {
      return res.status(503).json({ error: 'خدمة استخراج الأسئلة غير مهيأة على الخادم. أضف GEMINI_API_KEY إلى إعدادات Vercel.' });
    }

    let imageBase64 = req.body.imageBase64 || null;
    let imageMimeType = req.body.imageMimeType || 'image/jpeg';

    if (req.file) {
      const fileBuffer = fs.readFileSync(req.file.path);
      imageBase64 = fileBuffer.toString('base64');
      imageMimeType = req.file.mimetype || 'image/jpeg';
    }

    if (!imageBase64) {
      return res.status(400).json({ error: 'يرجى رفع أو تصوير ورقة الامتحان أولاً' });
    }

    if (imageBase64.includes('base64,')) {
      const parts = imageBase64.split('base64,');
      imageBase64 = parts[1];
      const match = parts[0].match(/data:(.*?);/);
      if (match) imageMimeType = match[1];
    }

    const result = await extractQuestionsFromPaper({ imageBase64, imageMimeType });
    return res.json({
      success: true,
      message: 'تم استخراج وتوليد أسئلة الامتحان بنجاح بالذكاء الاصطناعي! ⚡',
      data: result
    });
  } catch (err) {
    console.error('AI Extract Questions Error:', err);
    return res.status(500).json({ error: 'تعذر استخراج الأسئلة من الورقة حالياً، تأكد من وضوح الصورة.' });
  }
};

// ==========================================================
// اعتماد وتعديل درجة إجابة الطالب وسؤاله المقالي بواسطة المعلم
// ==========================================================
exports.updateStudentAnswerGrade = async (req, res) => {
  try {
    const { attemptId, answerId } = req.params;
    const { degreeEarned, teacherFeedback, isCorrect } = req.body;

    const attempt = await prisma.examAttempt.findUnique({
      where: { id: attemptId },
      include: {
        exam: true,
        answers: true
      }
    });

    if (!attempt) {
      return res.status(404).json({ error: 'المحاولة غير موجودة' });
    }

    if (attempt.exam.teacherId !== req.user.id && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'غير مصرح بتعديل درجات هذا الامتحان' });
    }

    const targetAnswer = attempt.answers.find(a => a.id === answerId);
    if (!targetAnswer) {
      return res.status(404).json({ error: 'إجابة السؤال غير موجودة' });
    }

    const newDegree = Math.max(0, parseFloat(degreeEarned) || 0);
    const updatedIsCorrect = isCorrect !== undefined ? isCorrect : (newDegree > 0);

    const updatedAnswer = await prisma.studentAnswer.update({
      where: { id: answerId },
      data: {
        degreeEarned: newDegree,
        isCorrect: updatedIsCorrect,
        teacherFeedback: teacherFeedback !== undefined ? teacherFeedback : targetAnswer.teacherFeedback,
        needsReview: false,
        appealStatus: req.body.appealStatus || (targetAnswer.appealStatus === 'PENDING' ? 'APPROVED' : targetAnswer.appealStatus),
        appealResolvedAt: new Date()
      }
    });

    const allAnswers = await prisma.studentAnswer.findMany({
      where: { attemptId }
    });
    const newTotalScore = Math.round(allAnswers.reduce((sum, a) => sum + (a.degreeEarned || 0), 0) * 10) / 10;

    await prisma.examAttempt.update({
      where: { id: attemptId },
      data: { score: newTotalScore }
    });

    return res.json({
      success: true,
      message: 'تم اعتماد وتحديث درجة السؤال ومجموع الامتحان بنجاح! 🎓',
      updatedAnswer,
      newTotalScore
    });
  } catch (err) {
    console.error('Update student answer grade error:', err);
    return res.status(500).json({ error: 'فشل تحديث درجة الإجابة' });
  }
};

// ==========================================================
// معالجة الشذوذ الإحصائي: منح درجة سؤال كاملة لجميع الطلاب بضغطة واحدة
// ==========================================================
exports.distributeQuestionFullDegree = async (req, res) => {
  try {
    const { id, questionId } = req.params;
    const exam = await prisma.exam.findFirst({
      where: { id, teacherId: req.user.id },
      include: { attempts: true }
    });

    if (!exam) {
      return res.status(404).json({ error: 'الامتحان غير موجود' });
    }

    const question = await prisma.question.findUnique({
      where: { id: questionId }
    });

    if (!question) {
      return res.status(404).json({ error: 'السؤال غير موجود' });
    }

    // منح الدرجة كاملة لجميع إجابات الطلاب لهذا السؤال
    await prisma.studentAnswer.updateMany({
      where: {
        questionId,
        attempt: { examId: id }
      },
      data: {
        degreeEarned: question.degree,
        isCorrect: true,
        teacherFeedback: 'تم احتساب درجة السؤال كاملة لجميع الطلاب بقرار من المعلم لمعالجة شذوذ السؤال الإحصائي.'
      }
    });

    // تحديث المجموع الكلي لكافة محاولات الامتحان
    const attempts = await prisma.examAttempt.findMany({
      where: { examId: id },
      include: { answers: true }
    });

    for (const att of attempts) {
      const newScore = Math.round(att.answers.reduce((sum, a) => sum + (a.degreeEarned || 0), 0) * 10) / 10;
      await prisma.examAttempt.update({
        where: { id: att.id },
        data: { score: newScore }
      });
    }

    return res.json({
      success: true,
      message: `تم منح درجة السؤال رقم (${question.questionIndex}) كاملة لجميع الطلاب بنجاح! تم تحديث كشوف الدرجات فوراً. 🎉`
    });
  } catch (err) {
    console.error('Distribute question degree error:', err);
    return res.status(500).json({ error: 'فشل توزيع درجة السؤال' });
  }
};

// ==========================================================
// تكرار الامتحان (Duplicate / Clone Exam) وإسناده لمجموعات بمواعيد مختلفة
// ==========================================================
exports.duplicateExam = async (req, res) => {
  try {
    const { id } = req.params;
    const { title, groupIds, startsAt, endsAt, durationMins } = req.body;

    const sourceExam = await prisma.exam.findFirst({
      where: { id, teacherId: req.user.id },
      include: {
        questions: {
          orderBy: { questionIndex: 'asc' }
        },
        groups: true
      }
    });

    if (!sourceExam) {
      return res.status(404).json({ error: 'الامتحان الأصلي المراد نسخه غير موجود' });
    }

    // تحديد المجموعات المستهدفة
    let targetGroupIds = [];
    if (Array.isArray(groupIds) && groupIds.length > 0) {
      targetGroupIds = groupIds;
    } else {
      targetGroupIds = sourceExam.groups.map(g => g.groupId);
    }

    const newTitle = (title && title.trim()) ? title.trim() : `${sourceExam.title} (نسخة)`;
    const newDuration = durationMins ? parseInt(durationMins) : sourceExam.durationMins;

    // توليد كود دخول فريد جديد
    let newCode;
    let codeExists = true;
    while (codeExists) {
      newCode = 'EXAM-' + Math.floor(100000 + Math.random() * 900000);
      const found = await prisma.accessCode.findUnique({ where: { code: newCode } });
      if (!found) codeExists = false;
    }

    // إنشاء الامتحان المنسوخ
    const duplicatedExam = await prisma.exam.create({
      data: {
        teacherId: req.user.id,
        title: newTitle,
        type: sourceExam.type,
        pdfUrl: sourceExam.pdfUrl,
        durationMins: newDuration,
        startsAt: startsAt ? new Date(startsAt) : sourceExam.startsAt,
        endsAt: endsAt ? new Date(endsAt) : sourceExam.endsAt,
        showAnswers: sourceExam.showAnswers,
        totalDegree: sourceExam.totalDegree,
        passScore: sourceExam.passScore,
        groups: {
          create: targetGroupIds.map(gId => ({ groupId: gId }))
        },
        accessCodes: {
          create: [{ code: newCode }]
        },
        questions: {
          create: sourceExam.questions.map(q => ({
            questionIndex: q.questionIndex,
            text: q.text,
            correctAnswer: q.correctAnswer,
            degree: q.degree,
            explanation: q.explanation
          }))
        }
      },
      include: {
        groups: { include: { group: true } },
        accessCodes: true,
        _count: { select: { questions: true, attempts: true } }
      }
    });

    return res.status(201).json({
      success: true,
      message: `تم تكرار الامتحان بنجاح بعنوان "${duplicatedExam.title}" وتوليد كود دخول جديد: ${newCode}`,
      exam: duplicatedExam,
      code: newCode
    });
  } catch (err) {
    console.error('Duplicate exam error:', err);
    return res.status(500).json({ error: 'فشل تكرار الامتحان: ' + err.message });
  }
};

