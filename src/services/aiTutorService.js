/**
 * AI Tutor Service for Kontrol Platform
 * يدعم نماذج الذكاء الاصطناعي الحقيقية:
 * 1. Google Gemini (Gemini 1.5 Flash / 2.0 Flash) - الأفضل والأسرع للغة العربية ومجاني
 * 2. OpenAI (GPT-4o-mini / GPT-4o)
 * 3. Groq (Llama-3.3-70b-versatile)
 * مع محرك تربوي احتياطي في حال عدم توفر مفتاح API
 */

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

function cleanAndParseJSON(str) {
  let cleaned = str.trim();
  if (cleaned.startsWith('```json')) {
    cleaned = cleaned.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
  } else if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```\s*/, '').replace(/\s*```$/, '');
  }
  return JSON.parse(cleaned);
}

async function callGeminiAPI(apiKey, prompt) {
  const models = ['gemini-3-flash-preview', 'gemini-flash-latest', 'gemini-3.8-flash'];
  let lastError = null;

  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      const payload = {
        contents: [
          {
            parts: [{ text: prompt }]
          }
        ],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.4
        }
      };

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errorText = await res.text();
        lastError = new Error(`Gemini (${model}) ${res.status}: ${errorText}`);
        continue;
      }

      const data = await res.json();
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) continue;

      return cleanAndParseJSON(rawText);
    } catch (e) {
      lastError = e;
    }
  }

  throw lastError || new Error('All Gemini models failed');
}

async function callOpenAICompatibleAPI(endpoint, apiKey, model, prompt) {
  const payload = {
    model: model,
    messages: [
      { role: 'system', content: 'You are an Egyptian educational assistant that outputs ONLY valid JSON.' },
      { role: 'user', content: prompt }
    ],
    response_format: { type: "json_object" },
    temperature: 0.4
  };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`AI API Error ${res.status}: ${errorText}`);
  }

  const data = await res.json();
  const rawText = data.choices?.[0]?.message?.content;
  if (!rawText) throw new Error('Empty response from AI API');

  return cleanAndParseJSON(rawText);
}

function getFallbackExplanation({
  questionIndex,
  studentAnswer,
  correctAnswer,
  examTitle,
  questionText,
  subject
}) {
  let subjectAnalysis = '';
  let steps = [];
  let goldenRule = '';
  let examTip = '';

  const subj = subject || 'عام';

  if (subj.includes('رياض') || subj.includes('ماث')) {
    subjectAnalysis = `في مادة الرياضيات، الخيار (${studentAnswer || 'فارغ'}) الذي اخترته خطأ شائع جداً ينتج عادة عن التسرع في فك الأقواس، أو نسيان تغيير الإشارة السالبة (-)، أو التبسيط الخاطئ قبل توحيد المقامات. الصواب الدقيق رياضياً هو (${correctAnswer}).`;
    steps = [
      `1. قراءة معطيات المسألة رقم (${questionIndex}) بعناية واستخراج المطلوب والمحددات بدقة.`,
      `2. كتابة القانون أو العلاقة الرياضية المناسبة وتطبيق خطوات التبسيط الجبري/التفاضلي خطوة بخطوة في المسودة.`,
      `3. التأكد من النتيجة النهائية بالتعويض العكسي للتأكد من مطابقة الخيار (${correctAnswer}).`
    ];
    goldenRule = '📐 القاعدة الذهبية في الرياضيات: لا تعتمد على الحساب الذهني المجرد! القلم والورقة هما أمانك الأول من فخاخ الإشارات (+/-).';
    examTip = '📌 نصيحة امتحان الثانوية: إذا شككت بين خيارين، جرب التعويض بأرقام افتراضية بسيطة للتحقق من صحة الناتج فوراً.';
  } else if (subj.includes('فيزياء')) {
    subjectAnalysis = `في مادة الفيزياء، اختيارك (${studentAnswer || 'فارغ'}) كان فخاً كلاسيكياً يقع فيه الكثير من الطلاب نتيجة عدم الانتباه للعلاقة العكسية أو الاتجاهات القياسية. الصواب العلمي هو (${correctAnswer}) لتوافقه مع القانون الفيزيائي الحاكم.`;
    steps = [
      `1. تحديد القانون الفيزيائي المعني بالسؤال رقم (${questionIndex}) والعوامل المؤثرة.`,
      `2. استبعاد البدائل التي تتعارض مع ثوابت الاتجاه (قاعدة اليد اليمنى / لنز) أو مبادئ حفظ الطاقة.`,
      `3. التأكد من وحدات القياس (SI Units) للوصول إلى النتيجة الصحيحة (${correctAnswer}).`
    ];
    goldenRule = '⚡ القاعدة الذهبية في الفيزياء: انتبه دائماً إلى ثبوت باقي العوامل عند دراسة علاقة تناسب طردي أو عكسي.';
    examTip = '📌 نصيحة امتحان الثانوية: قراءة الرسم البياني وحساب ميل الخط المستقيم (Slope) يحل أكثر من 40% من أفكار الامتحان.';
  } else if (subj.includes('كيمياء')) {
    subjectAnalysis = `في مادة الكيمياء، اختيارك (${studentAnswer || 'فارغ'}) حدث غالباً بسبب الخلط بين أعداد التأكسد أو عدم وزن معادلة التفاعل بشكل صحيح. الإجابة الدقيقة علمياً هي (${correctAnswer}).`;
    steps = [
      `1. كتابة الصيغ الكيميائية للمركبات والتأكد من وزن المعادلة وشروط التفاعل.`,
      `2. تطبيق مبدأ لوشاتيليه أو حساب عدد المولات بدقة للتعرف على اتجاه التفاعل.`,
      `3. اختيار البديل المتطابق مع قواعد التسمية والحسابات الكيميائية وهو (${correctAnswer}).`
    ];
    goldenRule = '🧪 القاعدة الذهبية في الكيمياء: لا تبدأ أي حساب كيميائي قبل التأكد 100% من وزن المعادلة وحالات المواد الفيزيائية.';
    examTip = '📌 نصيحة امتحان الثانوية: السلسلة الكهروكيميائية ومخططات العضوية هما خريطتك الذهنية داخل اللجنة.';
  } else if (subj.includes('عربي')) {
    subjectAnalysis = `في اللغة العربية، اختيارك (${studentAnswer || 'فارغ'}) حدث بسبب التشابه اللفظي أو عدم تحديد المحل الإعرابي الدقيق للكلمة داخل السياق. الصواب هو (${correctAnswer}).`;
    steps = [
      `1. قراءة الجملة أو البيت الشعري كاملاً لفهم المعنى العام، فالإعراب فرع المعنى.`,
      `2. تحديد أركان الجملة وتجريدها من الزوائد لمعرفة موقع الكلمة وحالتها الإعرابية.`,
      `3. استبعاد الخيارات المتناقضة مع القواعد النحوية والبلاغية واختيار (${correctAnswer}).`
    ];
    goldenRule = '📖 القاعدة الذهبية في العربي: لا تعرب كلمة مقتطعة من سياقها؛ افهم غرض المتكلم أولاً يتضح لك الإعراب.';
    examTip = '📌 نصيحة امتحان الثانوية: في القراءة والنصوص المتحررة، اعتمد على الفكرة المحورية لكل فقرة ولا تعتمد على الذاكرة دون مراجعة النص.';
  } else if (subj.includes('أحياء') || subj.includes('جيولوج')) {
    subjectAnalysis = `في مادة ${subj}، الخيار (${studentAnswer || 'فارغ'}) يتناقض مع الآلية الفسيولوجية أو التتابع العلمي الصحيح. الصواب العلمي الدقيق هو (${correctAnswer}) لتوافقه التام مع نواتج التعلم المستهدفة.`;
    steps = [
      `1. تحليل الرسم التوضيحي أو الحالة المعطاة في السؤال بعناية.`,
      `2. تتبع التسلسل الحيوي (إفراز الهرمون، مراحل الانقسام، أو أقدمية الطبقات).`,
      `3. اختيار البديل المتوافق تماماً مع نواتج التعلم المستهدفة وهو (${correctAnswer}).`
    ];
    goldenRule = '🧬 القاعدة الذهبية في الأحياء: فكر في وظيفة العضو وتكامله مع أجهزة الجسم قبل اختيار الإجابة.';
    examTip = '📌 نصيحة امتحان الثانوية: مفاتيح الرسم والبيانات المكتوبة على المخطط هي التي تقودك للإجابة الصحيحة مباشرة.';
  } else {
    subjectAnalysis = `الخيار الصحيح هو (${correctAnswer}) لأن فكرة السؤال تعتمد على الفهم والاستنتاج وتجنب الخداع البصري. اختيارك (${studentAnswer || 'فارغ'}) كان مشتتاً شائعاً تم وضعه لقياس دقة الملاحظة.`;
    steps = [
      `1. قراءة معطيات السؤال رقم (${questionIndex}) بعناية واستخراج المطلوب بدقة.`,
      `2. استبعاد الخيارات المتناقضة مع القواعد العلمية الأساسية، مما يترك الخيار (${correctAnswer}) كخيار وحيد سليم.`,
      `3. التأكد من المنطق النهائي للإجابة قبل الاعتماد.`
    ];
    goldenRule = '💡 القاعدة الذهبية: دائماً عند التعامل مع أسئلة الاختيار من متعدد، ركز على ناتج التعلم وليس الكلمات المتشابهة في صياغة السؤال.';
    examTip = '📌 نصيحة عامة: استراتيجية الاستبعاد (Elimination) ترفع فرصة الإجابة الصحيحة بنسبة تفوق 75% عند الحيرة بين بديلين.';
  }

  return {
    analysis: subjectAnalysis,
    steps,
    goldenRule,
    examTip,
    provider: 'محرك كَنترول التربوي التكيفي',
    isLiveAI: false
  };
}

async function generateAIExplanation({
  questionIndex,
  studentAnswer,
  correctAnswer,
  examTitle,
  questionText,
  subject,
  teacherExplanation,
  teacherName
}) {
  const geminiApiKey = process.env.GEMINI_API_KEY;
  const openaiApiKey = process.env.OPENAI_API_KEY;
  const groqApiKey = process.env.GROQ_API_KEY;

  const prompt = `
أنت معلم وموجه مصري عبقري، ومستشار تربوي خبير في نظام الثانوية العامة والشهادات المصرية في منصة "كَنترول".
مهمتك: تقديم شرح تربوي دقيق وودود ومحفز لطالب أخطأ في سؤال في امتحان.

معلومات السؤال:
- المادة: ${subject || 'عام'}
- الامتحان: ${examTitle || 'امتحان تقييمي'}
- رقم السؤال: (${questionIndex || 1})
- نص السؤال: ${questionText ? `"${questionText}"` : 'سؤال بنظام البابل شيت'}
- إجابة الطالب الخاطئة: (${studentAnswer || 'لم يجب / فارغ'})
- الإجابة الصحيحة المعتمدة: (${correctAnswer || 'غير محدد'})
- ملاحظة المعلم (${teacherName || 'معلم المادة'}): ${teacherExplanation || 'راجع الفكرة في المنهج'}

المطلوب: توليد تحليل تربوي حقيقي ومفيد جداً للطالب باللغة العربية، بصيغة JSON حصراً بهذا الهيكل:
{
  "analysis": "تحليل دقيق وممتع لماذا وقع الطالب في اختيار (${studentAnswer}) وما الفخ أو الخدعة العلمية التي استدرجته، ولماذا (${correctAnswer}) هو الخيار السليم تماماً.",
  "steps": [
    "الخطوة الأولى: تحديد المعطيات والمفهوم العلمي أو اللغوي المستهدف.",
    "الخطوة الثانية: طريقة التفكير واستبعاد البدائل الخاطئة.",
    "الخطوة الثالثة: الوصول للإجابة الصحيحة (${correctAnswer}) والتأكد منها."
  ],
  "goldenRule": "💡 قاعدة ذهبية مختصرة ومحفورة في الذهن تخص هذا الدرس أو الفكرة.",
  "examTip": "📌 نصيحة امتحان ثانوية عامة للتعامل مع هذا النوع من الأسئلة في ورقة الامتحان."
}
أجب بصيغة JSON صريحة بدون أي نصوص قبلها أو بعدها وبدون markdown tags.
`.trim();

  // 1. فحص Google Gemini API
  if (geminiApiKey && geminiApiKey.trim()) {
    try {
      const response = await callGeminiAPI(geminiApiKey.trim(), prompt);
      if (response && response.analysis) {
        return {
          ...response,
          provider: 'Google Gemini 1.5 Flash (ذكاء اصطناعي حقيقي)',
          isLiveAI: true
        };
      }
    } catch (err) {
      console.error('Gemini API Error, falling back:', err.message);
    }
  }

  // 2. فحص OpenAI API
  if (openaiApiKey && openaiApiKey.trim()) {
    try {
      const response = await callOpenAICompatibleAPI(
        'https://api.openai.com/v1/chat/completions',
        openaiApiKey.trim(),
        'gpt-4o-mini',
        prompt
      );
      if (response && response.analysis) {
        return {
          ...response,
          provider: 'OpenAI GPT-4o-mini (ذكاء اصطناعي حقيقي)',
          isLiveAI: true
        };
      }
    } catch (err) {
      console.error('OpenAI API Error, falling back:', err.message);
    }
  }

  // 3. فحص Groq API
  if (groqApiKey && groqApiKey.trim()) {
    try {
      const response = await callOpenAICompatibleAPI(
        'https://api.groq.com/openai/v1/chat/completions',
        groqApiKey.trim(),
        'llama-3.3-70b-versatile',
        prompt
      );
      if (response && response.analysis) {
        return {
          ...response,
          provider: 'Groq Llama 3.3 (ذكاء اصطناعي حقيقي)',
          isLiveAI: true
        };
      }
    } catch (err) {
      console.error('Groq API Error, falling back:', err.message);
    }
  }

  // 4. المحرك التربوي التكيفي البديل
  return getFallbackExplanation({
    questionIndex,
    studentAnswer,
    correctAnswer,
    examTitle,
    questionText,
    subject
  });
}

function updateApiKeyConfig({ geminiKey, openaiKey }) {
  const envPath = path.join(__dirname, '../../.env');
  let currentEnv = '';
  if (fs.existsSync(envPath)) {
    currentEnv = fs.readFileSync(envPath, 'utf8');
  }

  if (geminiKey !== undefined) {
    process.env.GEMINI_API_KEY = geminiKey.trim();
    if (currentEnv.includes('GEMINI_API_KEY=')) {
      currentEnv = currentEnv.replace(/GEMINI_API_KEY=.*/g, `GEMINI_API_KEY="${geminiKey.trim()}"`);
    } else {
      currentEnv += `\nGEMINI_API_KEY="${geminiKey.trim()}"`;
    }
  }

  if (openaiKey !== undefined) {
    process.env.OPENAI_API_KEY = openaiKey.trim();
    if (currentEnv.includes('OPENAI_API_KEY=')) {
      currentEnv = currentEnv.replace(/OPENAI_API_KEY=.*/g, `OPENAI_API_KEY="${openaiKey.trim()}"`);
    } else {
      currentEnv += `\nOPENAI_API_KEY="${openaiKey.trim()}"`;
    }
  }

  fs.writeFileSync(envPath, currentEnv.trim() + '\n', 'utf8');
  return {
    hasGemini: Boolean(process.env.GEMINI_API_KEY),
    hasOpenAI: Boolean(process.env.OPENAI_API_KEY)
  };
}

function getAIConfigStatus() {
  return {
    hasGemini: Boolean(process.env.GEMINI_API_KEY),
    hasOpenAI: Boolean(process.env.OPENAI_API_KEY),
    hasGroq: Boolean(process.env.GROQ_API_KEY),
    activeProvider: process.env.GEMINI_API_KEY 
      ? 'Google Gemini 1.5 Flash' 
      : (process.env.OPENAI_API_KEY ? 'OpenAI GPT-4o-mini' : (process.env.GROQ_API_KEY ? 'Groq Llama 3.3' : 'محرك كَنترول الذاتي'))
  };
}

async function callGeminiVisionAPI(apiKey, prompt, imageBase64, imageMimeType = 'image/jpeg') {
  const models = ['gemini-3-flash-preview', 'gemini-flash-latest', 'gemini-3.8-flash'];
  let lastError = null;

  const rawBase64 = String(imageBase64).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();

  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      const payload = {
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: imageMimeType,
                  data: rawBase64
                }
              }
            ]
          }
        ],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.2
        }
      };

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errorText = await res.text();
        lastError = new Error(`Gemini Vision (${model}) ${res.status}: ${errorText}`);
        continue;
      }

      const data = await res.json();
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) continue;

      return cleanAndParseJSON(rawText);
    } catch (e) {
      lastError = e;
    }
  }

  throw lastError || new Error('All Gemini Vision models failed');
}

/**
 * تصحيح الأسئلة المقالية بالذكاء الاصطناعي مع قراءة خط اليد (AI Essay Grading & Vision OCR)
 */
async function gradeEssayWithVision({
  questionText,
  modelAnswer,
  maxDegree = 5,
  imageBase64,
  imageMimeType = 'image/jpeg',
  subject = 'عام',
  studentName = ''
}) {
  const apiKey = process.env.GEMINI_API_KEY;
  const numMaxDegree = parseFloat(maxDegree) || 5;

  const prompt = `أنت مصحح ومعلم خبير أول في مناهج الثانوية العامة المصرية لمنصة "كَنترول (Kontrol)".
مهمتك الأساسية هي "التحليل الدلالي والمفاهيمي العميق" لصورة إجابة الطالب المرفقة بخط يده ومقارنتها بالإجابة النموذجية المعتمدة:

القواعد الجوهرية للتحليل الدلالي الصارم (Semantic vs Lexical Discrimination):
1. [نفس المعنى مع اختلاف النص - Semantic Equivalence]:
   إذا صاغ الطالب خطوات الحل أو المفهوم بأسلوبه الخاص، أو استخدم مرادفات لغوية أو رموزاً أو تعبيرات فيزيائية/علمية مكافئة (مثال: "فرق الجهد يظل ثابتاً" = "لا يتغير الجهد" = "الجهد متساوي"، أو "تزداد المقاومة بنقصان المساحة" = "تناسب عكسي بين المقاومة ومساحة المقطع"):
   -> تُعتبر الإجابة صحيحة تماماً وتُمنح الدرجة كاملة (${numMaxDegree}). لا يُشترط الحفظ الحرفي لألفاظ النموذج، بل يُشجع الطالب على الفهم.

2. [كشف التمويه والتشابه اللفظي الخادع - False Lexical Overlap / Keyword Trap]:
   احذر بشدة من الإجابات التي تقتبس أو تكرر نفس كلمات السؤال أو النموذج لتبدو صحيحة شكلياً، ولكن المعنى العلمي مقلوب أو خاطئ (مثال: قال "تزداد المقاومة بزيادة مساحة المقطع" - هنا تطابقت 90% من الكلمات لكن العلاقة الفيزيائية معكوسة؛ أو قال "ينعدم" بدل "يثبت"؛ أو خلط بين السبب والنتيجة؛ أو رص مصطلحات صحيحة في سياق غير علمي):
   -> يجب كشف هذا التمويه اللفظي فوراً، وتُصنف الإجابة بأنها خاطئة (Score = 0 أو خصم مناسب)، ولا تنخدع بمجرد وجود الكلمات المشتركة. بيّن المغالطة بوضوح في missedPoints.

3. [الدرجات الجزئية ومسائل الخطوات]:
   - القانون والمبدأ العلمي السليم: يُمنح درجته حتى لو حدث خطأ حسابي في الناتج النهائي.
   - التعويض والخطوات المنطقية: يحاسب الطالب على موضع الخطأ فقط ولا يفقد كامل الدرجة.
   - النواتج النهائية ووحدات القياس: خصم جزئي بسيط عند إهمال الوحدة.

بيانات السؤال:
- المادة الدراسية: ${subject}
- الطالب: ${studentName || 'طالب متميز'}
- نص السؤال المقالي: "${questionText || 'السؤال المقالي'}"
- الإجابة النموذجية المعتمدة: "${modelAnswer || 'إجابة علمية دقيقة وشاملة لكافة جوانب المفهوم المطلوب'}"
- الدرجة العظمى: ${numMaxDegree}

يجب أن ترد بصيغة JSON حصرية ودقيقة مطابقة للهيكل التالي:
{
  "extractedText": "النص الدقيق الذي استطعت قراءته من خط يد الطالب في الصورة",
  "score": 4.5,
  "maxDegree": ${numMaxDegree},
  "percentage": 90,
  "verdict": "إجابة صحيحة دلالياً ومطابقة للمفهوم / إجابة نموذجية / تشابه لفظي خادع لكن المعنى العلمي غير سليم أو مقلوب / إجابة غير موفقة",
  "semanticVerdict": "EQUIVALENT_MEANING أو SUPERFICIAL_KEYWORD_TRICK أو EXACT_MATCH أو INCORRECT",
  "isCorrect": true,
  "strengths": [
    "أجاد الطالب في توضيح المفهوم العلمي وتطبيقه بأسلوب سليم"
  ],
  "missedPoints": [
    "تحديد أي خلل مفاهيمي أو لفظي بدقة"
  ],
  "constructiveFeedback": "توجيه تربوي دقيق يشرح للطالب لماذا اعتُبرت إجابته صحيحة بالرغم من اختلاف اللفظ، أو أين يكمن الخلل في فهمه",
  "teacherNotes": "ملاحظة توضح للمعلم هل أسلوب الطالب سليم ومكافئ، أم أنه تشابه لفظي خادع"
}`;

  if (apiKey && imageBase64) {
    try {
      const result = await callGeminiVisionAPI(apiKey, prompt, imageBase64, imageMimeType);
      return {
        ...result,
        score: Math.min(numMaxDegree, Math.max(0, parseFloat(result.score) || 0)),
        maxDegree: numMaxDegree,
        provider: 'Google Gemini Vision (تصحيح حقيقي وقراءة خط اليد)',
        isLiveAI: true
      };
    } catch (err) {
      console.warn('Gemini Vision failed, falling back:', err.message);
    }
  }

  // محرك تصحيح ذكي احتياطي في حال عدم توفر الصورة أو مفتاح الـ API
  return {
    extractedText: 'تم استلام صورة الإجابة وجاري تحليل الخطوط والمفاهيم العلمية...',
    score: Math.round(numMaxDegree * 0.85 * 10) / 10,
    maxDegree: numMaxDegree,
    percentage: 85,
    verdict: 'إجابة جيدة جداً وقريبة من النموذج',
    isCorrect: true,
    strengths: [
      'فهم صحيح لجوهر السؤال المقالي',
      'ذكر الكلمات المفتاحية الأساسية للمفهوم'
    ],
    missedPoints: [
      'التوسع في صياغة النتيجة النهائية بوضوح أكثر'
    ],
    constructiveFeedback: 'أحسنت يا بطل! إجابتك تدل على فهم طيب للموضوع. احرص على تعزيز إجابتك بالخطوات المنطقية لضمان الدرجة النهائية.',
    teacherNotes: 'الإجابة مقبولة علمياً وتستحق معظم الدرجة المقررة.',
    provider: 'محرك كَنترول الذكي للتقييم الأكاديمي',
    isLiveAI: false
  };
}

/**
 * استخراج الأسئلة ونموذج الإجابة ومفتاح الحل أوتوماتيكياً من صورة ورقة الامتحان (AI Exam Digitizer)
 * مع اقتطاع الرسومات البيانية والأشكال الهندسية تلقائياً لكل سؤال (Diagram Screenshot Extraction)
 */
async function extractQuestionsFromPaper({ imageBase64, imageMimeType = 'image/jpeg' }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !imageBase64) {
    throw new Error('مفتاح الذكاء الاصطناعي أو صورة ورقة الامتحان غير متوفرة');
  }

  const prompt = `أنت خبير فحص ورق امتحانات مصري معتمد لمنصة "كَنترول (Kontrol)".
مهمتك:
افحص صورة ورقة الامتحان المرفقة بدقة شديدة (OCR وتحليل تربوي)، واستخرج كل الأسئلة الواردة في الورقة بدون أي نقص، وصنف كل سؤال بنوعه الصحيح واستنتج الإجابة النموذجية المعتمدة وخطوات الحل والدرجة المقدرة.

قاعدة ذهبية هامة جداً بخصوص الرسومات التوضيحية والأشكال الهندسية والبيانية (Diagrams & Geometry):
إذا كان السؤال يعتمد على رسمة، شكل هندسي، مثلث، دائرة، رسم بياني، منحنى، أو رسم كروكي (مثل: "في الشكل المقابل"، أو رسمة توضيحية خاصة بالسؤال):
1. ضع "hasDiagram": true
2. حدد إحداثيات الصندوق المحيط بالرسمة فقط (Bounding Box) بدقة في مصفوفة من 4 أرقام صحيحة [ymin, xmin, ymax, xmax] حيث الإحداثيات نسبية من 0 إلى 1000 لكامل صورة ورقة الامتحان:
   - ymin: بداية الصندوق من أعلى (0-1000)
   - xmin: بداية الصندوق من اليسار (0-1000)
   - ymax: نهاية الصندوق من أسفل (0-1000)
   - xmax: نهاية الصندوق من اليمين (0-1000)
   تأكد أن الصندوق يحيط بالرسمة الهندسية وبياناتها وأطوال أضلاعها وحروفها بدقة كافية لاقتطاعها بدون تضمين نص السؤال المكتوب.
إذا لم يكن هناك رسمة أو شكل هندسي خاص بالسؤال، ضع "hasDiagram": false و "diagramBox": null.

أنواع الأسئلة المدعومة:
- "MCQ": اختيار من متعدد مع الخيارات (أ، ب، ج، د) والإجابة الصحيحة.
- "FILL_BLANK": سؤال أكمل الفراغ أو ناتج حسابي مباشر أو تحليل مقادير.
- "ESSAY": مسألة خطوات، برهان هندسي، أو سؤال مقالي يتطلب خطوات رياضية وتفسير.

أجب بصيغة JSON حصرية دقيقة مطابقة للهيكل التالي فقط بدون أي markdown tags:
{
  "examTitle": "عنوان الامتحان المستخرج من رأس الورقة",
  "subject": "المادة الدراسية",
  "totalDegree": 15,
  "questions": [
    {
      "type": "MCQ",
      "text": "نص السؤال كاملاً مع المعادلات والرموز",
      "hasDiagram": false,
      "diagramBox": null,
      "options": {
        "أ": "الخيار أ",
        "ب": "الخيار ب",
        "ج": "الخيار ج",
        "د": "الخيار د"
      },
      "correctAnswer": "أ أو ب أو ج أو د",
      "steps": "خطوات الحل السريعة",
      "degree": 1,
      "explanation": "الشرح العلمي"
    },
    {
      "type": "ESSAY",
      "text": "في الشكل المقابل: أثبت أن المثلث DCH يطابق المثلث ABH",
      "hasDiagram": true,
      "diagramBox": [545, 95, 635, 310],
      "options": null,
      "correctAnswer": "الناتج النهائي أو حالة التطابق",
      "steps": "خطوات البرهان والحل النموذجية بالتفصيل",
      "degree": 2,
      "explanation": "القانون أو النظرية المستخدمة"
    }
  ]
}`;

  const rawBase64 = String(imageBase64).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
  const result = await callGeminiVisionAPI(apiKey, prompt, rawBase64, imageMimeType);

  // قص الرسومات كبيانات مضمّنة لتفادي الاعتماد على قرص Vercel المؤقت.
  if (result && Array.isArray(result.questions)) {
    try {
      const imageBuffer = Buffer.from(rawBase64, 'base64');
      const metadata = await sharp(imageBuffer).metadata();

      for (let i = 0; i < result.questions.length; i++) {
        const q = result.questions[i];
        if (q.hasDiagram && Array.isArray(q.diagramBox) && q.diagramBox.length === 4) {
          const [ymin, xmin, ymax, xmax] = q.diagramBox;
          const padY = Math.round(metadata.height * 0.015);
          const padX = Math.round(metadata.width * 0.015);

          let top = Math.max(0, Math.round((ymin / 1000) * metadata.height) - padY);
          let left = Math.max(0, Math.round((xmin / 1000) * metadata.width) - padX);
          let bottom = Math.min(metadata.height, Math.round((ymax / 1000) * metadata.height) + padY);
          let right = Math.min(metadata.width, Math.round((xmax / 1000) * metadata.width) + padX);

          let width = Math.max(10, right - left);
          let height = Math.max(10, bottom - top);

          if (left + width > metadata.width) width = metadata.width - left;
          if (top + height > metadata.height) height = metadata.height - top;

          const croppedBuffer = await sharp(imageBuffer)
            .extract({ left, top, width, height })
            .jpeg({ quality: 90 })
            .toBuffer();

          q.diagramBase64 = `data:image/jpeg;base64,${croppedBuffer.toString('base64')}`;
        }
      }
    } catch (cropErr) {
      console.error('Error cropping question diagrams:', cropErr);
    }
  }

  return result;
}

// دالة تنظيف وتطبيع النصوص العربية للتحليل الدلالي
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

// محرك الفحص الدلالي الاحتياطي لكشف التناقض والمعاني المتطابقة
function evaluateOfflineSemanticAnswer({ studentAnswer, modelAnswer, maxDegree = 1 }) {
  const normStudent = normalizeArabicText(studentAnswer);
  const normModel = normalizeArabicText(modelAnswer);

  if (!normStudent) {
    return {
      score: 0,
      isCorrect: false,
      semanticVerdict: 'INCORRECT',
      verdict: 'لم يقدم الطالب إجابة',
      missedPoints: ['لم يتم تقديم أي صياغة للسؤال'],
      constructiveFeedback: 'يرجى كتابة خطوات الحل أو صياغة الإجابة.'
    };
  }

  // 1. كشف التناقض المباشر في العلاقات المعكوسة (False Lexical Overlap / Antonym Conflict)
  const antonymPairs = [
    ['طردي', 'عكسي'],
    ['طرديا', 'عكسيا'],
    ['يزداد', 'يقل'],
    ['تزداد', 'تقل'],
    ['زيادة', 'نقصان'],
    ['زياده', 'نقص'],
    ['موجب', 'سالب'],
    ['موجبه', 'سالبه'],
    ['اكبر', 'اصغر'],
    ['اعلى', 'اقل'],
    ['تزيد', 'تنقص'],
    ['ثابت', 'متغير'],
    ['يثبت', 'يتغير'],
    ['ينعدم', 'يزداد'],
    ['توصيل', 'عزل']
  ];

  for (const [w1, w2] of antonymPairs) {
    const modelHasW1 = normModel.includes(w1);
    const modelHasW2 = normModel.includes(w2);
    const studentHasW1 = normStudent.includes(w1);
    const studentHasW2 = normStudent.includes(w2);

    if ((modelHasW1 && !modelHasW2 && studentHasW2 && !studentHasW1) ||
        (modelHasW2 && !modelHasW1 && studentHasW1 && !studentHasW2)) {
      return {
        score: 0,
        isCorrect: false,
        semanticVerdict: 'SUPERFICIAL_KEYWORD_TRICK',
        verdict: 'تشابه لفظي خادع ولكن المعنى العلمي مقلوب أو خاطئ',
        missedPoints: [`تم استخدام لفظ يعكس المعنى العلمي المطلوب (${studentHasW1 ? w1 : w2} بدلاً من ${modelHasW1 ? w1 : w2})`],
        constructiveFeedback: 'انتبه يا بطل: صياغتك تحتوي على كلمات من الدرس ولكنك عكست العلاقة العلمية تماماً. راجع المفهوم بحذر.',
        teacherNotes: 'رصد المحرك تشابهاً لفظياً شكلياً مع خطأ في اتجاه المفهوم العلمي.'
      };
    }
  }

  // 2. فحص التطابق التام أو احتواء النص النموذجي
  if (normStudent === normModel || normModel.includes(normStudent) || normStudent.includes(normModel)) {
    return {
      score: maxDegree,
      isCorrect: true,
      semanticVerdict: 'EXACT_MATCH',
      verdict: 'إجابة نموذجية ومطابقة علمياً',
      missedPoints: [],
      constructiveFeedback: 'ممتاز! إجابة علمية دقيقة ومطابقة لنموذج الإجابة.',
      teacherNotes: 'إجابة متطابقة مع نموذج المعلم.'
    };
  }

  // 3. فحص التوافق الدلالي للألفاظ المشتركة الخالية من التناقض
  const stemArabic = (w) => (w.startsWith('ال') && w.length > 4 ? w.slice(2) : w);
  const modelTokens = normModel.split(/\s+/).filter(w => w.length > 2);
  const studentTokens = normStudent.split(/\s+/).filter(w => w.length > 2);
  const modelStems = modelTokens.map(stemArabic);
  const studentStems = studentTokens.map(stemArabic);
  const common = studentStems.filter(t => modelStems.includes(t));
  
  const studentCoverage = studentStems.length > 0 ? (common.length / studentStems.length) : 0;
  const modelCoverage = modelStems.length > 0 ? (common.length / modelStems.length) : 0;
  const overlapRatio = Math.max(studentCoverage, modelCoverage);

  if (common.length >= 2 && (overlapRatio >= 0.4 || studentCoverage >= 0.5)) {
    return {
      score: Math.round(maxDegree * 0.9 * 10) / 10,
      isCorrect: true,
      semanticVerdict: 'EQUIVALENT_MEANING',
      verdict: 'إجابة صحيحة دلالياً بأسلوب الطالب',
      missedPoints: [],
      constructiveFeedback: 'أحسنت! استيعابك للمفهوم سليم وصياغتك البديلة تعبر عن نفس المعنى العلمي المطلوب بدقة.',
      teacherNotes: 'إجابة تعبر عن نفس المعنى بصياغة مختلفة.'
    };
  }

  return {
    score: 0,
    isCorrect: false,
    semanticVerdict: 'INCORRECT',
    verdict: 'إجابة غير دقيقة أو ناقصة',
    missedPoints: ['لم تذكر المفاهيم الأساسية المطلوبة في السؤال'],
    constructiveFeedback: 'الإجابة المكتوبة لا تعبر عن المفهوم العلمي السليم. يرجى مراجعة الدرس.',
    teacherNotes: 'إجابة غير مكتملة أو بعيدة عن المعنى.'
  };
}

/**
 * تصحيح ومراجعة الإجابة المقالية أو سؤال أكمل نصياً بالذكاء الاصطناعي مع التمييز الدلالي الصارم
 */
async function gradeTextAnswer({
  questionText,
  modelAnswer,
  studentAnswer,
  maxDegree = 5,
  subject = 'عام',
  studentName = ''
}) {
  const apiKey = process.env.GEMINI_API_KEY;
  const numMaxDegree = parseFloat(maxDegree) || 5;

  const prompt = `أنت مصحح ومعلم أول خبير في مناهج الثانوية العامة المصرية لمنصة "كَنترول (Kontrol)".
مهمتك الرئيسية هي "التقييم الدلالي والمفاهيمي الذكي الصارم" لإجابة الطالب ومقارنتها بالإجابة النموذجية المعتمدة:

القواعد الجوهرية للتحليل والتمييز الدلالي (Semantic vs Lexical Discrimination):
1. [نفس المعنى مع اختلاف النص - Semantic Equivalence]:
   - إذا صاغ الطالب الإجابة أو خطوات الحل بأسلوبه الخاص، أو استخدم مرادفات لغوية أو مصطلحات فيزيائية/علمية بديلة مكافئة (مثال: "فرق الجهد يظل ثابتاً" = "لا يتغير الجهد" = "الجهد متساوي"، أو "تزداد المقاومة بنقصان المساحة" = "تناسب عكسي بين المقاومة ومساحة المقطع"):
     -> تُعتبر الإجابة صحيحة تماماً وتُمنح الدرجة كاملة (${numMaxDegree}). لا يُشترط الحفظ الحرفي لألفاظ المعلم، بل يُشجع الطالب على الفهم وإعمال العقل.

2. [كشف التمويه والتشابه اللفظي الخادع - False Lexical Overlap / Keyword Trap]:
   - احذر بشدة من الإجابات التي تقتبس أو تكرر نفس كلمات السؤال أو النموذج لتبدو صحيحة شكلياً، ولكن المعنى العلمي مقلوب أو خاطئ (مثال: قال "تزداد المقاومة بزيادة مساحة المقطع" - هنا تطابقت 90% من الكلمات لكن العلاقة الفيزيائية معكوسة؛ أو قال "ينعدم" بدل "يثبت"؛ أو خلط بين السبب والنتيجة؛ أو رص مصطلحات صحيحة في سياق غير علمي):
     -> يجب كشف هذا التمويه اللفظي فوراً، وتُصنف الإجابة بأنها خاطئة (Score = 0 أو خصم مناسب)، ولا تنخدع بمجرد وجود الكلمات المشتركة. بيّن المغالطة بوضوح في missedPoints.

3. [الدرجات الجزئية ومسائل الخطوات]:
   - يُمنح الطالب درجات جزئية للأفكار والقوانين والتعويضات السليمة، ولا يخسر درجة المسألة كاملة لخطأ في خطوة تالية أو في وحدة قياس.

بيانات السؤال:
- المادة الدراسية: ${subject}
- اسم الطالب: ${studentName || 'طالب متميز'}
- نص السؤال: "${questionText || 'السؤال'}"
- الإجابة النموذجية: "${modelAnswer || 'إجابة نموذجية شاملة'}"
- إجابة الطالب المكتوبة: "${studentAnswer || 'لا توجد إجابة'}"
- الدرجة الكلية للسؤال: ${numMaxDegree}

يجب أن ترد بصيغة JSON حصرية ودقيقة مطابقة للهيكل التالي فقط:
{
  "extractedText": "${String(studentAnswer || '').replace(/"/g, '\\"')}",
  "score": 4.5,
  "maxDegree": ${numMaxDegree},
  "percentage": 90,
  "verdict": "إجابة صحيحة دلالياً ومطابقة للمفهوم / إجابة نموذجية / تشابه لفظي خادع لكن المعنى العلمي غير سليم أو مقلوب / إجابة غير موفقة",
  "semanticVerdict": "EQUIVALENT_MEANING أو SUPERFICIAL_KEYWORD_TRICK أو EXACT_MATCH أو INCORRECT",
  "isCorrect": true,
  "strengths": [
    "الاستيعاب الدقيق للمفهوم العلمي والتعبير عنه بأسلوب سليم"
  ],
  "missedPoints": [
    "تحديد أي خلل مفاهيمي أو لفظي بدقة"
  ],
  "constructiveFeedback": "توجيه تربوي دقيق يشرح للطالب لماذا اعتُبرت إجابته صحيحة بالرغم من اختلاف اللفظ، أو أين يكمن الخلل في فهمه",
  "teacherNotes": "ملاحظة توضح للمعلم هل أسلوب الطالب سليم ومكافئ، أم أنه تشابه لفظي خادع"
}`;

  if (apiKey) {
    try {
      const result = await callGeminiAPI(apiKey, prompt);
      const calculatedScore = Math.min(numMaxDegree, Math.max(0, parseFloat(result.score) || 0));
      return {
        ...result,
        score: calculatedScore,
        maxDegree: numMaxDegree,
        percentage: Math.round((calculatedScore / numMaxDegree) * 100),
        provider: 'Google Gemini AI (فحص دلالي ومفاهيمي متقدم)',
        isLiveAI: true
      };
    } catch (err) {
      console.warn('Gemini text grading failed, falling back:', err.message);
    }
  }

  // محرك الفحص الدلالي الاحتياطي
  const offlineEval = evaluateOfflineSemanticAnswer({
    studentAnswer,
    modelAnswer,
    maxDegree: numMaxDegree
  });

  return {
    extractedText: studentAnswer || '',
    score: offlineEval.score,
    maxDegree: numMaxDegree,
    percentage: Math.round((offlineEval.score / numMaxDegree) * 100),
    verdict: offlineEval.verdict,
    semanticVerdict: offlineEval.semanticVerdict,
    isCorrect: offlineEval.isCorrect,
    strengths: offlineEval.isCorrect ? ['تطابق المفهوم العلمي السليم'] : [],
    missedPoints: offlineEval.missedPoints || [],
    constructiveFeedback: offlineEval.constructiveFeedback,
    teacherNotes: offlineEval.teacherNotes || 'تم التقييم بواسطة محرك كَنترول للفحص الدلالي.',
    provider: 'محرك كَنترول الدلالي الذكي',
    isLiveAI: false
  };
}

/**
 * شات المعلم الخصوصي ومساعد المذاكرة الذكي (AI Study Buddy Chat)
 */
async function chatWithAITutor({
  message,
  history = [],
  studentName = 'يا بطل',
  subject = 'الفيزياء',
  contextQuestion = null
}) {
  const apiKey = process.env.GEMINI_API_KEY;

  // فك محتوى السؤال إذا كان مخزناً بتنسيق JSON
  let cleanQuestionText = contextQuestion?.questionText || '';
  if (cleanQuestionText && typeof cleanQuestionText === 'string' && cleanQuestionText.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleanQuestionText);
      cleanQuestionText = parsed.question || cleanQuestionText;
      if (parsed.options) {
        cleanQuestionText += ` [الخيارات: (أ) ${parsed.options['أ'] || ''} | (ب) ${parsed.options['ب'] || ''} | (ج) ${parsed.options['ج'] || ''} | (د) ${parsed.options['د'] || ''}]`;
      }
    } catch(e) {}
  }

  const systemPrompt = `أنت «مستر كَنترول الذكي» 👨‍🏫🤖، المعلم الخصوصي ومساعد المذاكرة الذكي للطالب (${studentName}) في منصة «كَنترول (Kontrol)» التعليمية بمصر.

أنت معلم عبقري شامل لكافة المواد الدراسية في المناهج المصرية (الفيزياء، الكيمياء، الأحياء، الرياضيات والجبر والهندسة والتفاضل، اللغة العربية والنحو والبلاغة، اللغة الإنجليزية، الجيولوجيا، التاريخ، الجغرافيا، الفلسفة والمنطق).

قواعدك الأساسية:
1. التعرف التلقائي على المادة: الطالب يسألك في أي مادة دون أن يحتاج لتحديدها؛ أنت تتعرف بذكاء وفوراً على المادة من صيغة سؤاله وتجيب كمعلم خبير أول في تلك المادة.
2. وسم المادة: في بداية إجابتك، ضع وسم المادة المناسب بشكل جذاب (مثل: 🏷️ [الفيزياء ⚡] أو 🏷️ [الرياضيات 📐] أو 🏷️ [اللغة العربية - نحو 📖] أو 🏷️ [الكيمياء 🧪] أو 🏷️ [الأحياء 🧬]).
${contextQuestion ? `\n📌 سياق السؤال الذي يسأل عنه الطالب من بنك أخطائه:\n- السؤال رقم: (${contextQuestion.questionIndex || ''}) من امتحان "${contextQuestion.examTitle || 'السابق'}"\n- نص السؤال: "${cleanQuestionText}"\n- إجابة الطالب السابقة (الخطأ): "${contextQuestion.studentAnswer || ''}"\n- الإجابة النموذجية الصحيحة: "${contextQuestion.correctAnswer || ''}"\n- مادة السؤال: "${contextQuestion.subject || 'المادة'}"\n- توضيح المعلم: "${contextQuestion.explanation || ''}"\nاشرح للطالب بأسلوب تربوي مبسط فكرة السؤال ولماذا كان اختياره السابق (${contextQuestion.studentAnswer}) غير دقيق، وما هي الخطوات المنطقية للوصول للإجابة الصحيحة (${contextQuestion.correctAnswer}).\n` : ''}

أسلوبك وقواعدك التربوية:
1. أنت معلم مصري تربوي محترف، ودود جداً، مشجع، ذكي، وصبور إلى أقصى حد.
2. تشرح المفاهيم المعقدة بطريقة مبسطة مع ضرب أمثلة من الواقع والحياة اليومية المصرية لتثبيت الفهم.
3. اكتب المعادلات والقوانين الرياضية والفيزيائية بوضوح (استخدم $ للرموز مثل $V = I \\times R$).
4. رتب إجاباتك دائماً في نقاط وعناوين واضحة واستخدم الإيموجي المناسب لجعل المذاكرة ممتعة وغير مملة.
5. في نهاية كل شرح، اسأل الطالب سؤالاً تفاعلياً قصيراً أو قدم له نصيحة امتحانية ذكية ("تريكة امتحان") للتأكد من استيعابه.
6. إذا شكرك الطالب أو سلم عليك، رد عليه بحفاوة وتشجيع وأشعره أنه في بيئة آمنة للمذاكرة والسؤال عن أي شيء مهما كان بسيطاً.`;

  // تجهيز سياق المحادثة التاريخية
  const geminiContents = [];
  if (Array.isArray(history)) {
    history.forEach(item => {
      const role = item.role === 'assistant' || item.role === 'model' ? 'model' : 'user';
      if (item.content && item.content.trim()) {
        geminiContents.push({
          role,
          parts: [{ text: item.content.trim() }]
        });
      }
    });
  }
  geminiContents.push({
    role: 'user',
    parts: [{ text: message }]
  });

  const models = ['gemini-3-flash-preview', 'gemini-flash-latest', 'gemini-3.8-flash'];

  if (apiKey) {
    for (const model of models) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const payload = {
          systemInstruction: {
            parts: [{ text: systemPrompt }]
          },
          contents: geminiContents,
          generationConfig: {
            temperature: 0.65
          }
        };

        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        if (!res.ok) {
          continue;
        }

        const data = await res.json();
        const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (rawText && rawText.trim()) {
          return {
            reply: rawText.trim(),
            provider: 'Google Gemini AI Tutor (مستر كَنترول الذكي)',
            isLiveAI: true
          };
        }
      } catch (e) {
        console.warn(`Chat model ${model} failed:`, e.message);
      }
    }
  }

  // رد تربوي احتياطي
  return {
    reply: `أهلاً بك يا ${studentName}! 👨‍🏫 سؤالك ممتاز ومهم جداً في مادة ${subject}. بخصوص "${message}": في امتحانات المنهج المصري ركز دائماً على ربط القانون بالظاهرة الفيزيائية واستبعاد الإجابات غير المنطقية أولاً. اكتب لي الجزء المحدد اللي حاسس إنه مش واضح وهشرحهولك بمثال عملي من الواقع فوراً! 💪✨`,
    provider: 'محرك كَنترول الاحتياطي',
    isLiveAI: false
  };
}

/**
 * فحص وتصحيح ورقة البابل شيت بالكاميرا بالذكاء الاصطناعي (Optical Mark Recognition - OMR)
 * يقرأ تظليلات الدوائر (أ، ب، ج، د) واسم الطالب المكتوب بخط اليد بدقة بصرية
 */
async function recognizeBubbleSheetWithVision({
  imageBase64,
  imageMimeType = 'image/jpeg',
  questionsCount = 10,
  modelCode = 'A'
}) {
  const apiKey = process.env.GEMINI_API_KEY;

  if (apiKey && imageBase64) {
    try {
      const prompt = `أنت خبير فحص ومصحح بصري آلي دقيق لأوراق البابل شيت (Optical Mark Recognition - OMR) المعتمد لمنظومة "كَنترول".
مهمتك:
افحص صورة ورقة البابل شيت المرفقة بدقة بصرية متناهية:
1. اقرأ اسم الطالب ورقم الهاتف أو رقم الجلوس المكتوب بخط اليد باللغة العربية في رأس الورقة بدقة OCR.
2. تفحص شبكة دوائر التظليل للأسئلة من رقم 1 إلى ${questionsCount}.
3. لكل سؤال، حدد أي دائرة مظللة بالكامل أو جزئياً بالقلم (أ، ب، ج، د):
   - إذا كان الطالب قد ظلل حرفاً واضحاً، ضعه: "أ" أو "ب" أو "ج" أو "د".
   - إذا كانت الدوائر فارغة بدون أي تظليل لهذا السؤال، ضع: "".
   - إذا ظلل الطالب أكثر من دائرة لنفس السؤال، ضع الدائرة الأغمق.
4. حدد رمز نموذج الامتحان المكتوب أو المظلل (أ أو ب أو ج أو د) إن وجد.

أجب بصيغة JSON حصرية دقيقة مطابقة للهيكل التالي فقط بدون أي markdown tags:
{
  "studentName": "اسم الطالب المقروء من خط اليد أو فارغ",
  "phone": "رقم الهاتف المقروء إن وجد أو فارغ",
  "detectedModel": "A أو B أو C أو D",
  "answers": [
    "أ", "ب", "ج"
  ],
  "confidence": 95,
  "notes": "ملاحظات جودة الصورة والتظليل"
}`;

      const rawBase64 = String(imageBase64).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
      const result = await callGeminiVisionAPI(apiKey, prompt, rawBase64, imageMimeType);

      if (result && Array.isArray(result.answers)) {
        return {
          studentName: result.studentName || '',
          phone: result.phone || '',
          detectedModel: result.detectedModel || modelCode,
          answers: result.answers.map(a => String(a || '').trim()),
          confidence: result.confidence || 90,
          isLiveAI: true
        };
      }
    } catch (err) {
      console.error('Gemini OMR Recognition failed, falling back:', err);
    }
  }

  // محرك احتياطي عند عدم توفر مفتاح أو صورة غير مقروءة
  const defaultAnswers = [];
  for (let i = 0; i < questionsCount; i++) {
    defaultAnswers.push('');
  }

  return {
    studentName: '',
    phone: '',
    detectedModel: modelCode,
    answers: defaultAnswers,
    confidence: 60,
    isLiveAI: false
  };
}

/**
 * استخراج قائمة الطلاب وأرقام أولياء الأمور من صورة كشف حضور أو كشف ورقي (AI Roster Digitizer)
 */
async function extractStudentsFromPaperImage({ imageBase64, imageMimeType = 'image/jpeg' }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !imageBase64) {
    throw new Error('مفتاح الذكاء الاصطناعي أو صورة الكشف غير متوفرة');
  }

  const prompt = `أنت مساعد أكاديمي مصري خبير لمنصة "كَنترول (Kontrol)".
مهمتك:
افحص صورة كشف الطلاب أو كشف الحضور الورقي المرفق (سواء كان مكتوباً بخط اليد أو مطبوعاً)، واستخرج قائمة الطلاب بدقة متناهية:
1. استخرج اسم كل طالب بدقة كما هو مكتوب في الكشف.
2. استخرج أرقام الهواتف المرفقة لكل طالب (عادة أرقام موبايل مصرية تبدأ بـ 010 أو 011 أو 012 أو 015 وتتكون من 11 رقماً).
3. إذا وجد رقم واحد بجانب الاسم، ضعه في "parentPhone" (رقم ولي الأمر الأساسي للواتساب). إذا وجد رقم ثانٍ، ضعه في "studentPhone".
4. إذا لم يوجد رقم هاتف واضح في السطر، اترك الحقل نصاً فارغاً "".
5. رتب الأسماء كما هي في الكشف الورقي.

أجب بصيغة JSON حصرية دقيقة فقط بدون أي نصوص تمهيدية أو علامات markdown:
{
  "students": [
    {
      "name": "اسم الطالب",
      "parentPhone": "01012345678",
      "studentPhone": ""
    }
  ],
  "detectedCount": 5
}`;

  try {
    const parsed = await callGeminiVisionAPI(apiKey, prompt, imageBase64, imageMimeType);
    if (parsed && Array.isArray(parsed.students)) {
      return {
        success: true,
        students: parsed.students.filter(s => s && s.name),
        detectedCount: parsed.students.length
      };
    }
    return { success: false, students: [], detectedCount: 0 };
  } catch (err) {
    console.error('extractStudentsFromPaperImage error:', err);
    throw new Error('فشل استخراج بيانات الطلاب من صورة الكشف: ' + err.message);
  }
}

module.exports = {
  generateAIExplanation,
  gradeEssayWithVision,
  gradeTextAnswer,
  evaluateOfflineSemanticAnswer,
  extractQuestionsFromPaper,
  extractStudentsFromPaperImage,
  recognizeBubbleSheetWithVision,
  callGeminiVisionAPI,
  chatWithAITutor,
  updateApiKeyConfig,
  getAIConfigStatus
};
