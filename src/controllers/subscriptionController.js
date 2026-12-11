const prisma = require('../prisma');

// جلب تفاصيل عمولة المنصة (10% عن كل طالب) واشتراك المعلم
exports.getTeacherSubscription = async (req, res) => {
  try {
    const teacher = await prisma.teacher.findUnique({
      where: { id: req.user.id },
      include: {
        groups: {
          include: {
            _count: { select: { students: true } }
          }
        },
        payments: {
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    if (!teacher) {
      return res.status(404).json({ error: 'المعلم غير موجود' });
    }

    // إجمالي الطلاب المسجلين
    const activeStudentsCount = teacher.groups.reduce((acc, g) => acc + (g._count.students || 0), 0);
    
    // جلب إعدادات المنصة الرسمية (حسابات التحصيل ونسبة العمولة)
    let settings = await prisma.systemSetting.findUnique({ where: { id: 'default' } });
    if (!settings) {
      settings = await prisma.systemSetting.create({
        data: {
          id: 'default',
          instapayAccount: '',
          vodafoneCashAccount: '',
          commissionRate: 10.0
        }
      });
    }

    const commissionPercent = settings.commissionRate || 10.0;
    const commissionRate = commissionPercent / 100.0;
    const studentSubscriptionFee = teacher.pricePerStudent || 50.0; // اشتراك الطالب
    const platformCommissionPerStudent = studentSubscriptionFee * commissionRate;
    
    // إجمالي دخل المعلم من الطلاب (100%)
    const totalStudentRevenue = activeStudentsCount * studentSubscriptionFee;
    
    // نصيب المعلم الصافي
    const teacherNetRevenue = totalStudentRevenue * (1 - commissionRate);
    
    // مستحقات المنصة الواجب سدادها
    const platformDueEGP = activeStudentsCount * platformCommissionPerStudent;

    const studentLimit = teacher.studentLimit || 30;
    const availableStudentQuota = Math.max(0, studentLimit - activeStudentsCount);

    // تجهيز قنوات السداد الرسمية للمنصة ديناميكياً من إعدادات الأدمن
    const paymentOptions = [];
    if (settings.instapayAccount) {
      paymentOptions.push({
        method: 'INSTAPAY',
        label: 'انستاباي (InstaPay)',
        account: settings.instapayAccount,
        instructions: 'تحويل فوري بدون أي رسوم إضافية لحساب المنصة الرسمي'
      });
    }
    if (settings.vodafoneCashAccount) {
      paymentOptions.push({
        method: 'VODAFONE_CASH',
        label: 'فودافون كاش (Vodafone Cash)',
        account: settings.vodafoneCashAccount,
        instructions: 'تحويل كاش من أي محفظة إلكترونية بمصر (فودافون/أورنج/اتصالات/وي)'
      });
    }

    return res.json({
      subscription: {
        status: teacher.subscriptionStatus, // "TRIAL", "ACTIVE", "EXPIRED"
        expiresAt: teacher.subscriptionExpiresAt,
        activeStudentsCount,
        studentLimit,
        availableStudentQuota,
        studentSubscriptionFee,
        commissionRate: commissionPercent,
        platformCommissionPerStudent,
        totalStudentRevenue,
        teacherNetRevenue,
        platformDueEGP,
        paymentOptions,
        invoices: teacher.payments,
        // حسابات المعلم الخاصة لاستلام مصاريفه من الطلاب
        teacherCollection: {
          vodafoneCash: teacher.vodafoneCash || '',
          instapayHandle: teacher.instapayHandle || '',
          paymentInstructions: teacher.paymentInstructions || ''
        }
      }
    });
  } catch (err) {
    console.error('Subscription error:', err);
    return res.status(500).json({ error: 'فشل جلب تفاصيل الاشتراك' });
  }
};

// تقديم إشعار تحويل عمولة المنصة لشحن رصيد طلاب إضافي (يدخل قيد المراجعة PENDING)
exports.submitPayment = async (req, res) => {
  try {
    const { paymentMethod = 'INSTAPAY', transactionRef, studentCount = 30 } = req.body;

    if (!transactionRef) {
      return res.status(400).json({ error: 'يرجى إدخال رقم المعاملة أو رقم الموبايل المحول منه' });
    }

    const teacher = await prisma.teacher.findUnique({
      where: { id: req.user.id }
    });

    if (!teacher) {
      return res.status(404).json({ error: 'المعلم غير موجود' });
    }

    const numStudents = Math.max(1, parseInt(studentCount) || 30);
    const studentSubscriptionFee = teacher.pricePerStudent || 50.0;

    let settings = await prisma.systemSetting.findUnique({ where: { id: 'default' } });
    const commissionPercent = (settings && settings.commissionRate) || 10.0;
    const commissionRate = commissionPercent / 100.0;
    const commissionPerStudent = studentSubscriptionFee * commissionRate;
    
    // قيمة عمولة المنصة المحولة لشحن هؤلاء الطلاب
    const amount = parseFloat((numStudents * commissionPerStudent).toFixed(2));

    const payment = await prisma.subscriptionPayment.create({
      data: {
        teacherId: teacher.id,
        amount,
        studentCount: numStudents,
        periodMonths: 1,
        paymentMethod: paymentMethod === 'VODAFONE_CASH' ? 'VODAFONE_CASH' : 'INSTAPAY',
        transactionRef: transactionRef.trim(),
        status: 'PENDING', // قيد المراجعة والاعتماد من صاحب المنصة
        approvedAt: null
      }
    });

    return res.status(201).json({
      message: `تم إرسال طلب الشحن بنجاح بإجمالي عمولة (${amount} ج.م)! الطلب الآن قيد المراجعة والتحقق بواسطة إدارة المنصة وسيتم تفعيل رصيدك فور اعتماد التحويل. ⏳`,
      payment,
      pending: true
    });
  } catch (err) {
    console.error('Submit payment error:', err);
    return res.status(500).json({ error: 'فشل تسجيل عملية الدفع' });
  }
};

// تحديث حسابات التحصيل الخاصة بالمعلم لاستلام مستحقاته من الطلاب
exports.updateTeacherCollection = async (req, res) => {
  try {
    const { vodafoneCash, instapayHandle, paymentInstructions } = req.body;

    const teacher = await prisma.teacher.update({
      where: { id: req.user.id },
      data: {
        vodafoneCash: vodafoneCash ? vodafoneCash.trim() : null,
        instapayHandle: instapayHandle ? instapayHandle.trim() : null,
        paymentInstructions: paymentInstructions ? paymentInstructions.trim() : null
      }
    });

    return res.json({
      message: 'تم حفظ بيانات استلام المدفوعات من طلابك بنجاح ✅',
      teacherCollection: {
        vodafoneCash: teacher.vodafoneCash || '',
        instapayHandle: teacher.instapayHandle || '',
        paymentInstructions: teacher.paymentInstructions || ''
      }
    });
  } catch (err) {
    console.error('Update teacher collection error:', err);
    return res.status(500).json({ error: 'فشل حفظ بيانات الدفع للمعلم' });
  }
};

// تحديث سعر اشتراك الطالب المحدد من قِبل المعلم (بحد أقصى 200 جنيه شهرياً)
exports.updateTeacherPricing = async (req, res) => {
  try {
    const { pricePerStudent } = req.body;
    const fee = parseFloat(pricePerStudent);
    if (!fee || fee < 10 || fee > 200) {
      return res.status(400).json({ error: 'يرجى إدخال اشتراك شهري للطالب بين 10 و 200 جنيه كحد أقصى' });
    }

    const teacher = await prisma.teacher.update({
      where: { id: req.user.id },
      data: { pricePerStudent: fee }
    });

    const commission = (fee * 0.10).toFixed(1);

    return res.json({
      message: `تم تحديث سعر اشتراك الطالب إلى ${fee} ج.م (عمولة المنصة 10% = ${commission} ج.م)`,
      pricePerStudent: teacher.pricePerStudent,
      platformCommissionPerStudent: fee * 0.10
    });
  } catch (err) {
    console.error('Update pricing error:', err);
    return res.status(500).json({ error: 'فشل تحديث سعر الاشتراك' });
  }
};
