import { GoogleGenAI } from '@google/genai';
import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  getCombinedQuestionBank,
  gradeExamSubmission,
  removeSyncedQuestion,
  resolveExamConfig,
  selectQuestionsForExam,
  syncDynamicQuestions,
  toPublicQuestion,
  type DynamicExamConfig,
  type ServerQuestion,
} from './server/examBank.ts';
import { evaluateExamAccess } from './server/examAccess.ts';
import {
  generateAuthoritativeAttemptId,
  getAuthorizedAttemptReview,
  listAuthoritativeAttemptSummariesForUser,
  persistAuthoritativeAttempt,
  syncAttemptSummaryToFirestore,
} from './server/examResultsStore.ts';
import {
  createOrResumeExamSession,
  validateAndConsumeSession,
} from './server/examSession.ts';
import { getPersistenceStatus } from './server/durableStore.ts';
import {
  assertProductionConfigOrThrow,
  parseAllowedOrigins,
} from './server/productionConfig.ts';
import { createRateLimiter } from './server/rateLimiter.ts';
import {
  recordPaymentInitialized,
  recordWebhookEvent,
  settleVerifiedPayment,
  verifyPaymentSignatureRaw,
} from './server/paymentLedger.ts';
import {
  addSseSubscriber,
  createLiveSessionRecord,
  deleteClassroomMessage,
  deleteLiveSessionRecord,
  getAuthorizedPlaybackInfo,
  getAuthorizedRecording,
  getInternalLiveSession,
  getProviderConfigurationStatus,
  getPublicLiveSession,
  getSessionAttendanceReport,
  listLiveMessagesForCaller,
  listLiveSessions,
  mintStreamToken,
  moderateClassroomMessage,
  postClassroomMessage,
  recordAttendanceHeartbeat,
  recordAttendanceJoin,
  recordAttendanceLeave,
  toggleQuestionUpvote,
  transitionSessionStatus,
  updateLiveSessionRecord,
  verifyStreamToken,
} from './server/liveClassroom.ts';
import {
  extractBearerToken,
  fetchFirestoreDocAsUser,
  loadCallerEntitlementContext,
  verifyFirebaseIdToken,
  type CallerEntitlementContext,
} from './server/auth.ts';
import {
  INITIAL_COURSES,
  INITIAL_EXAMINATIONS,
  INITIAL_LESSONS,
  INITIAL_LIVE_SESSIONS,
  INITIAL_PLANS,
} from './src/lib/catalog.ts';
import {
  canAccessAiTutor,
  canAccessExam,
  canAccessLesson,
  canAccessLiveSession,
  getEntitlementSnapshot,
} from './src/lib/entitlements.ts';
import {
  computeQuestionBankAnalytics,
  parseAndValidateQuestionImport,
} from './src/lib/questionBankUtils.ts';
import {
  computeAcademicSummary,
  computeSubjectIntelligence,
  computeTopicMastery,
  detectWeaknesses,
} from './src/lib/studentIntelligence.ts';
import type { Course, ExamAttemptRecord, Examination, Lesson, LiveSession, SubscriptionPlan } from './src/types.ts';

dotenv.config();

const productionConfig = assertProductionConfigOrThrow(process.env);
const allowedOrigins = new Set(parseAllowedOrigins(process.env.ALLOWED_ORIGINS));

const geminiClient = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
app.disable('x-powered-by');
app.set('trust proxy', 1);

interface RawBodyRequest extends express.Request {
  rawBody?: Buffer;
}

// Baseline iframe-safe HTTP security headers (never sets X-Frame-Options: DENY)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (productionConfig.isProduction || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Explicit allowlisted CORS only (never Access-Control-Allow-Origin: * on authenticated routes)
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && allowedOrigins.has(origin.replace(/\/+$/, ''))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
  }
  return next();
});

// Single-instance sliding-window rate limits (swap backing store to Redis for multi-replica scale)
app.use('/api', createRateLimiter({ name: 'api_global', windowMs: 60_000, maxRequests: 240 }));
app.use('/api/payments/initialize', createRateLimiter({ name: 'pay_init', windowMs: 60_000, maxRequests: 15 }));
app.use('/api/payments/verify', createRateLimiter({ name: 'pay_verify', windowMs: 60_000, maxRequests: 15 }));
app.use('/api/payments/webhook', createRateLimiter({ name: 'pay_webhook', windowMs: 60_000, maxRequests: 60 }));
app.use('/api/exams/submit', createRateLimiter({ name: 'cbt_submit', windowMs: 60_000, maxRequests: 30 }));
app.use('/api/ai-tutor', createRateLimiter({ name: 'ai_tutor', windowMs: 60_000, maxRequests: 15 }));

app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      (req as RawBodyRequest).rawBody = Buffer.from(buf);
    },
  }),
);

// Staff role helper allowing exam managers and instructors on CBT CMS routes
const STAFF_ROLES = new Set(['super_admin', 'admin', 'exam_manager', 'instructor']);
async function requireStaff(
  req: express.Request,
  res: express.Response,
): Promise<CallerEntitlementContext | null> {
  const ctx = await requireAuth(req, res);
  if (!ctx) return null;
  if (ctx.isAdmin) return ctx;
  const adminDoc = await fetchFirestoreDocAsUser<{ role?: string }>('admins', ctx.token.uid, ctx.idToken);
  if (adminDoc?.role && STAFF_ROLES.has(adminDoc.role)) return ctx;
  res.status(403).json({ error: 'Staff permissions are required to manage the question bank.' });
  return null;
}

async function resolveOptionalAuth(req: express.Request): Promise<CallerEntitlementContext | null> {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) return null;
  const verified = await verifyFirebaseIdToken(token);
  return loadCallerEntitlementContext(token, verified);
}

async function requireAuth(
  req: express.Request,
  res: express.Response,
): Promise<CallerEntitlementContext | null> {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in to continue.' });
    return null;
  }
  try {
    const verified = await verifyFirebaseIdToken(token);
    if (!verified.emailVerified) {
      res.status(403).json({ error: 'A verified email address is required to access this resource.' });
      return null;
    }
    return await loadCallerEntitlementContext(token, verified);
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Invalid or expired authentication token.',
    });
    return null;
  }
}

async function lookupExamConfig(
  examId: string,
  idToken: string | null,
): Promise<DynamicExamConfig | null> {
  const fsExam = await fetchFirestoreDocAsUser<Examination>('examinations', examId, idToken);
  if (fsExam) {
    return resolveExamConfig(examId, { ...fsExam, id: fsExam.id || examId });
  }
  const seedExam = INITIAL_EXAMINATIONS.find((e) => e.id === examId);
  if (seedExam) {
    return resolveExamConfig(examId, seedExam);
  }
  return resolveExamConfig(examId);
}

function sanitizeMediaUrl(raw: unknown, allowHash = false): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (allowHash && /^#[a-zA-Z0-9_\-]+$/.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    storage: getPersistenceStatus(),
    config: {
      nodeEnv: productionConfig.nodeEnv,
      sessionSecretValid: productionConfig.sessionSecretValid,
      paystackMode: productionConfig.paystackMode,
      paystackCurrency: productionConfig.paystackCurrency,
      firebaseAdminConfigured: productionConfig.firebaseAdminConfigured,
      streamingAnyConfigured: productionConfig.streamingProviders.anyConfigured,
      cbtRequireSessionToken: productionConfig.cbtRequireSessionToken,
      readyForMultiInstanceProduction: productionConfig.readyForMultiInstanceProduction,
    },
  });
});

// Server-verified lesson access & media delivery (never exposes restricted videoUrl/resourceUrl)
app.get('/api/lessons/:lessonId/access', async (req, res) => {
  const { lessonId } = req.params;
  if (!lessonId || !/^[a-zA-Z0-9_\-]+$/.test(lessonId)) {
    return res.status(400).json({ error: 'Invalid lesson identifier.' });
  }

  let ctx: CallerEntitlementContext | null = null;
  if (extractBearerToken(req.headers.authorization)) {
    try {
      ctx = await resolveOptionalAuth(req);
    } catch (err) {
      return res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid or expired authentication token.',
      });
    }
  }

  const fsLesson = await fetchFirestoreDocAsUser<Lesson>('lessons', lessonId, ctx?.idToken ?? null);
  const seedLesson = INITIAL_LESSONS.find((l) => l.id === lessonId);
  const lesson = fsLesson || seedLesson;
  if (!lesson) {
    return res.status(404).json({ error: 'Lesson not found.' });
  }

  const fsCourse = await fetchFirestoreDocAsUser<Course>('courses', lesson.courseId, ctx?.idToken ?? null);
  const seedCourse = INITIAL_COURSES.find((c) => c.id === lesson.courseId);
  const course = fsCourse || seedCourse;
  if (!course) {
    return res.status(404).json({ error: 'Parent course not found.' });
  }

  const entitlements = ctx?.entitlements ?? getEntitlementSnapshot({ profile: null });
  if ((!lesson.isPublished || !course.isPublished) && !entitlements.isAdmin) {
    return res.status(404).json({ error: 'This lesson is not currently published.' });
  }

  const allowed = canAccessLesson(lesson, course, entitlements);
  if (!allowed) {
    if (!ctx) {
      return res.status(401).json({
        authorized: false,
        lessonId: lesson.id,
        courseId: course.id,
        requiredPlan: course.requiredPlan,
        isFreePreview: false,
        code: 'AUTH_REQUIRED',
        error: `Sign in with an active ${course.requiredPlan} plan to watch this lesson.`,
      });
    }
    return res.status(403).json({
      authorized: false,
      lessonId: lesson.id,
      courseId: course.id,
      requiredPlan: course.requiredPlan,
      isFreePreview: false,
      code: entitlements.isExpired ? 'SUBSCRIPTION_EXPIRED' : 'ENTITLEMENT_REQUIRED',
      error: entitlements.isExpired
        ? 'Your subscription has expired. Renew your plan to unlock this lesson.'
        : `This lesson requires an active ${course.requiredPlan} subscription plan.`,
    });
  }

  return res.json({
    authorized: true,
    lessonId: lesson.id,
    courseId: course.id,
    requiredPlan: course.requiredPlan,
    isFreePreview: Boolean(lesson.isFreePreview),
    isPublished: lesson.isPublished !== false,
    videoUrl: sanitizeMediaUrl(lesson.videoUrl, false),
    resourceTitle: lesson.resourceTitle || '',
    resourceUrl: sanitizeMediaUrl(lesson.resourceUrl, true),
    learningObjectives: Array.isArray(lesson.learningObjectives) ? lesson.learningObjectives.slice(0, 10) : [],
  });
});

// Sanitized course lesson index (strips restricted videoUrl/resourceUrl server-side)
app.get('/api/courses/:courseId/lessons', async (req, res) => {
  const { courseId } = req.params;
  if (!courseId || !/^[a-zA-Z0-9_\-]+$/.test(courseId)) {
    return res.status(400).json({ error: 'Invalid course identifier.' });
  }

  let ctx: CallerEntitlementContext | null = null;
  if (extractBearerToken(req.headers.authorization)) {
    try {
      ctx = await resolveOptionalAuth(req);
    } catch (err) {
      return res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid or expired authentication token.',
      });
    }
  }

  const fsCourse = await fetchFirestoreDocAsUser<Course>('courses', courseId, ctx?.idToken ?? null);
  const seedCourse = INITIAL_COURSES.find((c) => c.id === courseId);
  const course = fsCourse || seedCourse;
  if (!course) {
    return res.status(404).json({ error: 'Course not found.' });
  }

  const entitlements = ctx?.entitlements ?? getEntitlementSnapshot({ profile: null });
  if (!course.isPublished && !entitlements.isAdmin) {
    return res.status(404).json({ error: 'Course is not currently published.' });
  }

  const sourceLessons = INITIAL_LESSONS.filter((l) => l.courseId === courseId).sort(
    (a, b) => a.orderIndex - b.orderIndex,
  );
  const visible = entitlements.isAdmin
    ? sourceLessons
    : sourceLessons.filter((l) => l.isPublished !== false);

  const lessons = visible.map((lesson) => {
    const allowed = canAccessLesson(lesson, course, entitlements);
    return {
      id: lesson.id,
      courseId: lesson.courseId,
      topicTitle: lesson.topicTitle,
      chapterTitle: lesson.chapterTitle,
      title: lesson.title,
      description: lesson.description || '',
      learningObjectives: allowed && Array.isArray(lesson.learningObjectives) ? lesson.learningObjectives : [],
      durationSeconds: lesson.durationSeconds,
      orderIndex: lesson.orderIndex,
      isFreePreview: Boolean(lesson.isFreePreview),
      isPublished: lesson.isPublished !== false,
      locked: !allowed,
      videoUrl: allowed ? sanitizeMediaUrl(lesson.videoUrl, false) : '',
      resourceTitle: allowed ? lesson.resourceTitle || '' : '',
      resourceUrl: allowed ? sanitizeMediaUrl(lesson.resourceUrl, true) : '',
    };
  });

  return res.json({
    courseId: course.id,
    requiredPlan: course.requiredPlan,
    lessons,
  });
});

// Authoritative server-computed entitlement check for signed-in users
app.get('/api/entitlements', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;
  return res.json({
    uid: ctx.token.uid,
    email: ctx.token.email,
    entitlements: ctx.entitlements,
  });
});

// Staff-protected endpoint to sync admin-created Firestore questions into the server grading bank.
// Defaults to full snapshot replacement so deleted Firestore questions are immediately pruned.
app.post('/api/admin/questions/sync', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;

  const { questions, replace } = req.body ?? {};
  if (!Array.isArray(questions)) {
    return res.status(400).json({ error: 'Expected a questions array.' });
  }
  const { syncedCount, removedCount } = syncDynamicQuestions(
    questions.slice(0, 500) as ServerQuestion[],
    { replace: replace !== false },
  );
  return res.json({ ok: true, syncedCount, removedCount });
});

// Staff-protected single question removal from server grading bank
app.delete('/api/admin/questions/:questionId', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;

  const { questionId } = req.params;
  if (!questionId || !/^[a-zA-Z0-9_\-]+$/.test(questionId)) {
    return res.status(400).json({ error: 'Invalid question identifier.' });
  }
  const removed = removeSyncedQuestion(questionId);
  return res.json({ ok: true, removed });
});

// Staff-protected summary of available server question IDs/topics for exam set builder picker
// (correctIndex and explanation are strictly omitted even in catalog listings)
app.get('/api/admin/questions/catalog', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;

  const bank = getCombinedQuestionBank();
  return res.json({
    total: bank.length,
    items: bank.map((q) => ({
      id: q.id,
      examBoard: q.examBoard || 'JAMB',
      ...(q.programmeId ? { programmeId: q.programmeId } : {}),
      subject: q.subject,
      topic: q.topic,
      difficulty: q.difficulty,
      questionType: q.questionType || (q.passage ? 'comprehension' : 'multiple_choice'),
      ...(q.year ? { year: q.year } : {}),
      reviewStatus: q.reviewStatus || (q.isPublished === false ? 'draft' : 'approved'),
      isPublished: q.isPublished !== false,
      stemPreview: q.stem.slice(0, 140),
      marks: q.marks,
    })),
  });
});

// Staff-protected genuine analytics from the live combined question bank
app.get('/api/admin/questions/analytics', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;

  const bank = getCombinedQuestionBank();
  return res.json(computeQuestionBankAnalytics(bank));
});

// Staff-protected server-side validation & duplicate detection for CSV/JSON bulk imports
app.post('/api/admin/questions/validate-import', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;

  const { format, content, existingQuestions } = req.body ?? {};
  if (format !== 'csv' && format !== 'json') {
    return res.status(400).json({ error: 'Import format must be "csv" or "json".' });
  }
  if (typeof content !== 'string') {
    return res.status(400).json({ error: 'Import content must be a string.' });
  }

  const combinedExisting = [
    ...getCombinedQuestionBank().map((q) => ({ id: q.id, subject: q.subject, stem: q.stem })),
    ...(Array.isArray(existingQuestions)
      ? existingQuestions
          .slice(0, 1000)
          .filter(
            (q): q is { id: string; subject: string; stem: string } =>
              Boolean(q && typeof q.id === 'string' && typeof q.subject === 'string' && typeof q.stem === 'string'),
          )
      : []),
  ];

  const report = parseAndValidateQuestionImport({
    format,
    content: content.slice(0, 900_000),
    existingQuestions: combinedExisting,
  });
  return res.json(report);
});

// Staff-protected Examination Set Builder paper preview (omits correct answers from student view payload)
app.post('/api/admin/questions/preview-paper', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;

  const body = req.body ?? {};
  const questionIds = Array.isArray(body.questionIds)
    ? body.questionIds.filter((id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_\-]+$/.test(id))
    : undefined;

  const config: DynamicExamConfig = {
    id: typeof body.id === 'string' && body.id.trim() ? body.id.trim() : 'preview-set',
    title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'Examination Paper Preview',
    subject: typeof body.subject === 'string' && body.subject.trim() ? body.subject.trim() : 'General',
    examType: body.examType === 'practice' ? 'practice' : 'mock',
    questionCount: Math.max(1, Math.min(200, Number(body.questionCount) || questionIds?.length || 10)),
    durationMinutes: Math.max(1, Math.min(360, Number(body.durationMinutes) || 20)),
    marksPerQuestion: Math.max(0.5, Math.min(20, Number(body.marksPerQuestion) || 2)),
    negativeMarking: Boolean(body.negativeMarking),
    randomize: Boolean(body.randomize),
    showExplanations: body.showExplanations !== false,
    questionIds,
    isPublished: true,
  };

  const bank = getCombinedQuestionBank();
  const bankIds = new Set(bank.map((q) => q.id));
  const missingQuestionIds = (questionIds || []).filter((id: string) => !bankIds.has(id));
  const selected = selectQuestionsForExam(config);

  return res.json({
    examId: config.id,
    title: config.title,
    subject: config.subject,
    durationMinutes: config.durationMinutes,
    questionCount: selected.length,
    configuredQuestionCount: config.questionCount,
    totalMarks: Number((selected.length * config.marksPerQuestion).toFixed(2)),
    negativeMarking: config.negativeMarking,
    randomize: config.randomize,
    showExplanations: config.showExplanations,
    missingQuestionIds,
    questions: selected.map((q) => ({
      ...toPublicQuestion(q, config.marksPerQuestion),
      examBoard: q.examBoard || 'JAMB',
      ...(q.year ? { year: q.year } : {}),
    })),
  });
});

// Protected list of server-authoritative attempt summaries (details/answers strictly omitted)
app.get('/api/exams/attempts', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;

  let targetUserId = ctx.token.uid;
  const requestedUserId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
  if (requestedUserId && requestedUserId !== ctx.token.uid) {
    const adminDoc = ctx.isAdmin
      ? { role: 'admin' }
      : await fetchFirestoreDocAsUser<{ role?: string }>('admins', ctx.token.uid, ctx.idToken);
    if (!ctx.isAdmin && (!adminDoc?.role || !STAFF_ROLES.has(adminDoc.role))) {
      return res.status(403).json({ error: 'You are not authorized to view another student\'s attempts.' });
    }
    targetUserId = requestedUserId;
  }

  const attempts = listAuthoritativeAttemptSummariesForUser(targetUserId).map((a) => ({
    ...a,
    id: a.attemptId,
    isServerVerified: true,
  }));
  return res.json({ attempts });
});

// Server-computed Student Intelligence analytics strictly for the authenticated caller's own verified attempts
app.get('/api/student/intelligence', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;

  // Never allow querying another student's intelligence payload
  const requestedUserId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
  if (requestedUserId && requestedUserId !== ctx.token.uid) {
    return res.status(403).json({ error: 'You may only access your own academic intelligence records.' });
  }

  const verifiedAttempts: ExamAttemptRecord[] = listAuthoritativeAttemptSummariesForUser(
    ctx.token.uid,
  ).map((a) => ({
    ...a,
    id: a.attemptId,
    isServerVerified: true,
  }));

  const summary = computeAcademicSummary({
    verifiedAttempts,
    progressList: [],
    totalLessons: INITIAL_LESSONS.length,
  });
  const subjectIntelligence = computeSubjectIntelligence(verifiedAttempts, INITIAL_EXAMINATIONS);
  const topicMastery = computeTopicMastery(verifiedAttempts, INITIAL_LESSONS, INITIAL_COURSES);
  const weaknesses = detectWeaknesses(subjectIntelligence, topicMastery, verifiedAttempts);

  return res.json({
    uid: ctx.token.uid,
    source: 'server-authoritative',
    attemptsCount: verifiedAttempts.length,
    summary,
    subjectIntelligence,
    topicMastery,
    weaknesses,
  });
});

// Protected retrieval of persisted examination explanations & graded question details (owner or staff only)
app.get('/api/exams/attempts/:attemptId/review', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;

  const { attemptId } = req.params;
  if (!attemptId || !/^[a-zA-Z0-9_\-]+$/.test(attemptId)) {
    return res.status(400).json({ error: 'Invalid attempt identifier.' });
  }

  let isStaff = ctx.isAdmin;
  if (!isStaff) {
    const adminDoc = await fetchFirestoreDocAsUser<{ role?: string }>('admins', ctx.token.uid, ctx.idToken);
    isStaff = Boolean(adminDoc?.role && STAFF_ROLES.has(adminDoc.role));
  }

  const lookup = getAuthorizedAttemptReview({
    attemptId,
    callerUserId: ctx.token.uid,
    isStaff,
  });

  if (!lookup.ok) {
    return res.status(lookup.status).json({ error: lookup.error });
  }

  return res.json(lookup.review);
});

// Start or resume an authoritative timed CBT examination session (never exposes answers/explanations)
app.post('/api/exams/:examId/start', async (req, res) => {
  const { examId } = req.params;
  if (!examId || !/^[a-zA-Z0-9_\-]+$/.test(examId)) {
    return res.status(400).json({ error: 'Invalid exam identifier.' });
  }

  let ctx: CallerEntitlementContext | null = null;
  if (extractBearerToken(req.headers.authorization)) {
    try {
      ctx = await resolveOptionalAuth(req);
    } catch (err) {
      return res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid or expired authentication token.',
      });
    }
  }

  const config = await lookupExamConfig(examId, ctx?.idToken ?? null);
  const access = evaluateExamAccess(
    config,
    ctx ? { isAuthenticated: true, entitlements: ctx.entitlements } : null,
    'begin',
  );
  if (!access.allowed) {
    return res.status(access.status).json({
      error: access.error,
      code: access.code,
      ...(access.requiredPlan ? { requiredPlan: access.requiredPlan } : {}),
    });
  }

  const resolvedConfig = config as DynamicExamConfig;
  const selected = selectQuestionsForExam(resolvedConfig);
  if (selected.length === 0) {
    return res.status(422).json({
      error: 'No questions are currently available in the question bank for this examination.',
    });
  }

  const forceNew = Boolean(req.body?.forceNew);
  const { session, sessionToken, resumed } = createOrResumeExamSession({
    examId: resolvedConfig.id,
    examTitle: resolvedConfig.title,
    subject: resolvedConfig.subject,
    userId: ctx?.token.uid || 'guest',
    questionIds: selected.map((q) => q.id),
    durationMinutes: resolvedConfig.durationMinutes,
    marksPerQuestion: resolvedConfig.marksPerQuestion,
    negativeMarking: Boolean(resolvedConfig.negativeMarking),
    showExplanations: resolvedConfig.showExplanations !== false,
    randomize: Boolean(resolvedConfig.randomize),
    forceNew,
  });

  // On resume, reconstruct the exact question order from the active session snapshot
  const bankById = new Map(getCombinedQuestionBank().map((q) => [q.id, q]));
  const orderedQuestions = session.questionIds
    .map((id) => bankById.get(id))
    .filter((q): q is ServerQuestion => Boolean(q));

  return res.json({
    examId: session.examId,
    title: session.examTitle,
    subject: session.subject,
    durationMinutes: session.durationMinutes,
    marksPerQuestion: session.marksPerQuestion,
    negativeMarking: session.negativeMarking,
    randomize: session.randomize,
    showExplanations: session.showExplanations,
    sessionId: session.sessionId,
    sessionToken,
    startedAtMs: session.startedAtMs,
    expiresAtMs: session.expiresAtMs,
    resumed,
    questions: orderedQuestions.map((q) => toPublicQuestion(q, session.marksPerQuestion)),
  });
});

// CBT paper fetch (answers & explanations strictly stripped; paid exams enforce server auth & plan tier)
app.get('/api/exams/:examId/paper', async (req, res) => {
  const { examId } = req.params;
  if (!examId || !/^[a-zA-Z0-9_\-]+$/.test(examId)) {
    return res.status(400).json({ error: 'Invalid exam identifier.' });
  }

  let ctx: CallerEntitlementContext | null = null;
  if (extractBearerToken(req.headers.authorization)) {
    try {
      ctx = await resolveOptionalAuth(req);
    } catch (err) {
      return res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid or expired authentication token.',
      });
    }
  }

  const config = await lookupExamConfig(examId, ctx?.idToken ?? null);
  const access = evaluateExamAccess(
    config,
    ctx ? { isAuthenticated: true, entitlements: ctx.entitlements } : null,
    'open',
  );
  if (!access.allowed) {
    return res.status(access.status).json({
      error: access.error,
      code: access.code,
      ...(access.requiredPlan ? { requiredPlan: access.requiredPlan } : {}),
    });
  }

  const resolvedConfig = config as DynamicExamConfig;
  const pool = selectQuestionsForExam(resolvedConfig);
  return res.json({
    examId: resolvedConfig.id,
    title: resolvedConfig.title,
    subject: resolvedConfig.subject,
    durationMinutes: resolvedConfig.durationMinutes,
    marksPerQuestion: resolvedConfig.marksPerQuestion,
    negativeMarking: Boolean(resolvedConfig.negativeMarking),
    randomize: Boolean(resolvedConfig.randomize),
    showExplanations: resolvedConfig.showExplanations !== false,
    questions: pool.map((q) => toPublicQuestion(q, resolvedConfig.marksPerQuestion)),
  });
});

// Authoritative server-side CBT submission grading, session locking & immutable result persistence
app.post('/api/exams/submit', async (req, res) => {
  const { examId, answers, durationUsedSeconds, questionIds, submissionKey, sessionToken } = req.body ?? {};
  if (typeof examId !== 'string' || !/^[a-zA-Z0-9_\-]+$/.test(examId)) {
    return res.status(400).json({ error: 'Invalid examId.' });
  }

  let ctx: CallerEntitlementContext | null = null;
  if (extractBearerToken(req.headers.authorization)) {
    try {
      ctx = await resolveOptionalAuth(req);
    } catch (err) {
      return res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid or expired authentication token.',
      });
    }
  }

  const config = await lookupExamConfig(examId, ctx?.idToken ?? null);
  const access = evaluateExamAccess(
    config,
    ctx ? { isAuthenticated: true, entitlements: ctx.entitlements } : null,
    'submit',
  );
  if (!access.allowed) {
    return res.status(access.status).json({
      error: access.error,
      code: access.code,
      ...(access.requiredPlan ? { requiredPlan: access.requiredPlan } : {}),
    });
  }

  const resolvedConfig = config as DynamicExamConfig;
  const sessionCheck = validateAndConsumeSession({
    sessionToken: typeof sessionToken === 'string' ? sessionToken : undefined,
    submissionKey: typeof submissionKey === 'string' ? submissionKey : undefined,
    callerUserId: ctx?.token.uid || 'guest',
    examId,
    requireSessionToken: productionConfig.cbtRequireSessionToken,
  });

  if (!sessionCheck.ok) {
    return res.status(sessionCheck.status || 400).json({ error: sessionCheck.error || 'Invalid examination session.' });
  }

  const safeAnswers: Record<string, number> = {};
  if (answers && typeof answers === 'object') {
    for (const [k, v] of Object.entries(answers)) {
      if (typeof k === 'string' && typeof v === 'number' && Number.isFinite(v)) {
        safeAnswers[k] = v;
      }
    }
  }

  // Lock question IDs, duration, and scoring rules to the signed session snapshot when present
  const authoritativeIds = sessionCheck.session
    ? sessionCheck.session.questionIds
    : Array.isArray(questionIds)
      ? questionIds.filter((q): q is string => typeof q === 'string')
      : undefined;

  const authoritativeConfig: DynamicExamConfig = sessionCheck.session
    ? {
        ...resolvedConfig,
        durationMinutes: sessionCheck.session.durationMinutes,
        marksPerQuestion: sessionCheck.session.marksPerQuestion,
        negativeMarking: sessionCheck.session.negativeMarking,
        showExplanations: sessionCheck.session.showExplanations,
      }
    : resolvedConfig;

  const authoritativeElapsed =
    typeof sessionCheck.elapsedSeconds === 'number'
      ? sessionCheck.elapsedSeconds
      : typeof durationUsedSeconds === 'number'
        ? Math.min(authoritativeConfig.durationMinutes * 60, Math.max(0, durationUsedSeconds))
        : 0;

  const result = gradeExamSubmission(
    examId,
    safeAnswers,
    authoritativeElapsed,
    authoritativeIds,
    authoritativeConfig,
  );

  // Persist authoritative result & graded review details server-side for authenticated candidates
  let attemptId: string | undefined;
  let firestorePersisted = false;
  if (ctx) {
    attemptId = generateAuthoritativeAttemptId();
    const persisted = persistAuthoritativeAttempt({
      attemptId,
      userId: ctx.token.uid,
      examId: result.examId,
      examTitle: result.examTitle,
      subject: result.subject,
      score: result.score,
      maxScore: result.maxScore,
      percentage: result.percentage,
      correctCount: result.correctCount,
      incorrectCount: result.incorrectCount,
      unansweredCount: result.unansweredCount,
      durationUsedSeconds: result.durationUsedSeconds,
      negativeMarking: Boolean(result.negativeMarking),
      showExplanations: result.showExplanations !== false,
      subjectBreakdown: result.subjectBreakdown,
      topicBreakdown: result.topicBreakdown,
      weakTopics: result.weakTopics,
      details: result.details,
      submittedAt: new Date().toISOString(),
      status: 'completed',
      sessionId: sessionCheck.session?.sessionId,
    });
    firestorePersisted = await syncAttemptSummaryToFirestore(persisted, ctx.idToken);
  }

  return res.json({
    ...result,
    ...(attemptId ? { attemptId, firestorePersisted } : {}),
    wasExpired: Boolean(sessionCheck.wasExpired),
    sessionId: sessionCheck.session?.sessionId,
  });
});

// Paystack payment initialization (auth required; price derived authoritatively from plan catalog)
app.post('/api/payments/initialize', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;

  const { planId, planName } = req.body ?? {};
  if (typeof planId !== 'string' || !/^[a-zA-Z0-9_\-]+$/.test(planId)) {
    return res.status(400).json({ error: 'A valid subscription planId is required.' });
  }

  const fsPlan = await fetchFirestoreDocAsUser<SubscriptionPlan>('subscription_plans', planId, ctx.idToken);
  const seedPlan = INITIAL_PLANS.find((p) => p.id === planId);
  const authoritativePlan = fsPlan || seedPlan;
  if (!authoritativePlan || !authoritativePlan.isActive || authoritativePlan.priceNgn <= 0) {
    return res.status(404).json({ error: 'Selected subscription package is not available.' });
  }

  const email = ctx.token.email;
  const amountNgn = authoritativePlan.priceNgn;
  const resolvedName = authoritativePlan.name || (typeof planName === 'string' ? planName.slice(0, 100) : 'Subscription');
  const reference = `VE-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const secretKey = process.env.PAYSTACK_SECRET_KEY;

  recordPaymentInitialized({
    reference,
    userId: ctx.token.uid,
    userEmail: email,
    planId: authoritativePlan.id,
    planName: resolvedName,
    expectedAmountNgn: amountNgn,
    expectedCurrency: productionConfig.paystackCurrency,
    durationDays: authoritativePlan.durationDays || 30,
  });

  if (!secretKey) {
    return res.json({
      configured: false,
      mode: productionConfig.paystackMode,
      reference,
      amountNgn,
      currency: productionConfig.paystackCurrency,
      planId: authoritativePlan.id,
      planName: resolvedName,
      message: 'Paystack secret key is not yet configured on the server. Checkout intent recorded as pending for administrative review.',
    });
  }

  try {
    const response = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email,
        amount: Math.round(amountNgn * 100),
        currency: productionConfig.paystackCurrency,
        reference,
        metadata: {
          uid: ctx.token.uid,
          planId: authoritativePlan.id,
          planName: resolvedName,
          durationDays: authoritativePlan.durationDays,
        },
        callback_url: process.env.APP_URL ? `${process.env.APP_URL}/?payment_ref=${reference}` : undefined,
      }),
    });
    const data = (await response.json()) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; reference?: string };
    };
    if (!response.ok || !data.status) {
      return res.status(502).json({ error: data.message || 'Unable to initialize Paystack transaction.' });
    }
    return res.json({
      configured: true,
      mode: productionConfig.paystackMode,
      reference: data.data?.reference || reference,
      authorizationUrl: data.data?.authorization_url,
      amountNgn,
      currency: productionConfig.paystackCurrency,
    });
  } catch {
    return res.status(502).json({ error: 'Network error contacting payment provider.' });
  }
});

// Paystack server-side verification (auth required + amount & currency check + duplicate prevention)
app.post('/api/payments/verify', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;

  const { reference } = req.body ?? {};
  if (typeof reference !== 'string' || !/^[a-zA-Z0-9_\-]+$/.test(reference)) {
    return res.status(400).json({ error: 'Invalid transaction reference.' });
  }
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey) {
    return res.status(503).json({
      configured: false,
      verified: false,
      error: 'Paystack verification requires PAYSTACK_SECRET_KEY on the server.',
    });
  }
  try {
    const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${secretKey}` },
    });
    const data = (await response.json()) as {
      status?: boolean;
      data?: {
        status?: string;
        amount?: number;
        currency?: string;
        channel?: string;
        paid_at?: string;
        customer?: { email?: string };
      };
    };
    const paidAmountNgn = data.data?.amount ? data.data.amount / 100 : 0;
    const paidCurrency = typeof data.data?.currency === 'string' ? data.data.currency : productionConfig.paystackCurrency;
    const settled = settleVerifiedPayment({
      reference,
      callerUserId: ctx.token.uid,
      callerEmail: ctx.token.email,
      isAdmin: ctx.isAdmin,
      providerStatus: response.ok && data.status === true ? data.data?.status || 'failed' : 'failed',
      paidAmountNgn,
      paidCurrency,
      channel: data.data?.channel || 'card',
      paidAt: data.data?.paid_at || null,
      customerEmail: data.data?.customer?.email,
    });
    if (!settled.ok) {
      return res.status(settled.httpStatus).json({ error: settled.error, verified: false });
    }
    return res.json({
      configured: true,
      mode: productionConfig.paystackMode,
      verified: settled.verified,
      alreadyProcessed: settled.alreadyProcessed,
      status: settled.status,
      amountNgn: paidAmountNgn,
      currency: paidCurrency,
      channel: data.data?.channel || 'card',
      paidAt: data.data?.paid_at || null,
    });
  } catch {
    return res.status(502).json({ error: 'Unable to verify payment with Paystack.' });
  }
});

// Paystack webhook signature verification (HMAC-SHA512 over EXACT raw request bytes + idempotent replay guard)
app.post('/api/payments/webhook', (req, res) => {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey) {
    return res.status(503).json({ error: 'Webhook secret not configured.' });
  }
  const signature = req.headers['x-paystack-signature'];
  const rawBody = (req as RawBodyRequest).rawBody;
  if (!rawBody || !Buffer.isBuffer(rawBody)) {
    return res.status(400).json({ error: 'Raw request body required for signature verification.' });
  }
  if (!verifyPaymentSignatureRaw(rawBody, signature, secretKey)) {
    return res.status(401).json({ error: 'Invalid webhook signature.' });
  }
  const evt = req.body as {
    event?: string;
    data?: {
      id?: number | string;
      reference?: string;
      status?: string;
      amount?: number;
      currency?: string;
      channel?: string;
    };
  };
  const reference = typeof evt?.data?.reference === 'string' ? evt.data.reference : '';
  if (reference && /^[a-zA-Z0-9_\-]+$/.test(reference)) {
    const eventKey = `${evt.event || 'unknown'}:${evt.data?.id ?? reference}`;
    const result = recordWebhookEvent({
      reference,
      event: String(evt.event || ''),
      eventKey,
      providerStatus: String(evt.data?.status || '').toLowerCase(),
      paidAmountNgn: evt.data?.amount ? evt.data.amount / 100 : 0,
      paidCurrency: typeof evt.data?.currency === 'string' ? evt.data.currency : undefined,
      channel: evt.data?.channel,
    });
    return res.status(200).json({ received: true, duplicate: result.duplicate, status: result.status });
  }
  return res.status(200).json({ received: true });
});

// ============================================================
// PHASE 5: LIVE CLASSROOM INFRASTRUCTURE (ONE-TO-MANY CONTROL PLANE)
// ============================================================

async function resolveCallerRole(ctx: CallerEntitlementContext): Promise<'admin' | 'instructor' | 'student'> {
  if (ctx.isAdmin) return 'admin';
  const adminDoc = await fetchFirestoreDocAsUser<{ role?: string }>('admins', ctx.token.uid, ctx.idToken);
  if (adminDoc?.role === 'super_admin' || adminDoc?.role === 'admin') return 'admin';
  if (adminDoc?.role === 'instructor' || adminDoc?.role === 'exam_manager') return 'instructor';
  return 'student';
}

// Public-safe catalog of live sessions (NEVER leaks private playback or recording URLs)
app.get('/api/live/sessions', (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const examBoard = typeof req.query.examBoard === 'string' ? req.query.examBoard : undefined;
  return res.json({
    sessions: listLiveSessions({ status, examBoard }),
    providerStatus: getProviderConfigurationStatus(),
  });
});

// Staff: Create / schedule live session
app.post('/api/live/sessions', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;
  const result = createLiveSessionRecord(req.body ?? {}, {
    uid: ctx.token.uid,
    displayName: ctx.profile?.displayName || ctx.token.email || 'Instructor',
  });
  if (!result.ok) return res.status(400).json({ error: result.error });
  return res.status(201).json({ session: result.session });
});

// Staff: Edit live session details, participation controls, broadcast/recording config
app.patch('/api/live/sessions/:id', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;
  const result = updateLiveSessionRecord(req.params.id, req.body ?? {});
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ session: result.session });
});

// Staff: Start session lifecycle (scheduled -> live)
app.post('/api/live/sessions/:id/start', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;
  const result = transitionSessionStatus(req.params.id, 'live');
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ session: result.session });
});

// Staff: End session lifecycle (closes open attendance segments + optional recording metadata)
app.post('/api/live/sessions/:id/end', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;
  const { recordingUrl, recordingTitle, recordingDurationSeconds } = req.body ?? {};
  const result = transitionSessionStatus(req.params.id, 'ended', {
    recordingUrl,
    recordingTitle,
    recordingDurationSeconds,
  });
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ session: result.session });
});

// Staff: Delete live session
app.delete('/api/live/sessions/:id', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;
  const removed = deleteLiveSessionRecord(req.params.id);
  if (!removed) return res.status(404).json({ error: 'Live classroom session not found.' });
  return res.json({ deleted: true, id: req.params.id });
});

// Authenticated: Join classroom (entitlement check + server-authoritative attendance + stream token)
app.post('/api/live/sessions/:id/join', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;

  const session = getInternalLiveSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Live classroom session not found.' });

  const role = await resolveCallerRole(ctx);
  const isStaff = role === 'admin' || role === 'instructor';

  if (!isStaff && !canAccessLiveSession(session, ctx.entitlements)) {
    return res.status(403).json({
      error: ctx.entitlements.isExpired
        ? 'Your subscription has expired. Renew your plan to join live classrooms.'
        : `This live classroom requires an active ${session.requiredPlan || 'standard'} subscription with live class access.`,
      code: ctx.entitlements.isExpired ? 'SUBSCRIPTION_EXPIRED' : 'ENTITLEMENT_REQUIRED',
      requiredPlan: session.requiredPlan || 'standard',
    });
  }

  const displayName = ctx.profile?.displayName || ctx.token.email?.split('@')[0] || 'Scholar';
  // Server-authoritative join (never trusts client userId or client duration)
  const { attendance } = recordAttendanceJoin(session.id, ctx.token.uid, displayName);
  const streamToken = mintStreamToken(session.id, ctx.token.uid, isStaff);
  const playback = getAuthorizedPlaybackInfo(session);
  const messages = listLiveMessagesForCaller(session.id, { userId: ctx.token.uid, isStaff });

  return res.json({
    session: getPublicLiveSession(session.id),
    playback,
    streamToken,
    attendance,
    messages,
    role,
    providerStatus: getProviderConfigurationStatus(),
  });
});

// Authenticated: Attendance heartbeat (ignores any client-supplied duration/timestamps)
app.post('/api/live/sessions/:id/heartbeat', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;
  const session = getInternalLiveSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Live classroom session not found.' });
  const attendance = recordAttendanceHeartbeat(session.id, ctx.token.uid);
  if (!attendance) {
    return res.status(404).json({ error: 'No active attendance record found for this session.' });
  }
  return res.json({ attendance });
});

// Authenticated: Attendance leave event (server-authoritative timestamp)
app.post('/api/live/sessions/:id/leave', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;
  const attendance = recordAttendanceLeave(req.params.id, ctx.token.uid);
  return res.json({ ok: true, attendance });
});

// Short-lived HMAC stream-token authenticated SSE room channel
app.get('/api/live/sessions/:id/events', (req, res) => {
  const token = typeof req.query.streamToken === 'string' ? req.query.streamToken : '';
  const payload = verifyStreamToken(token, req.params.id);
  if (!payload) {
    return res.status(401).json({ error: 'Valid classroom stream token is required.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ sessionId: req.params.id, ts: Date.now() })}\n\n`);
  const unsubscribe = addSseSubscriber(req.params.id, res);
  const keepAlive = setInterval(() => {
    try {
      res.write(`: ping\n\n`);
    } catch {
      clearInterval(keepAlive);
      unsubscribe();
    }
  }, 25_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

// Authenticated: List visible classroom messages / Q&A / announcements
app.get('/api/live/sessions/:id/messages', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;
  const session = getInternalLiveSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Live classroom session not found.' });
  const role = await resolveCallerRole(ctx);
  const isStaff = role === 'admin' || role === 'instructor';
  if (!isStaff && !canAccessLiveSession(session, ctx.entitlements)) {
    return res.status(403).json({ error: 'Subscription required to view messages in this classroom.' });
  }
  return res.json({ messages: listLiveMessagesForCaller(session.id, { userId: ctx.token.uid, isStaff }) });
});

// Authenticated: Post chat / question / announcement (rate-limited & moderated)
app.post('/api/live/sessions/:id/messages', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;
  const session = getInternalLiveSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Live classroom session not found.' });
  const role = await resolveCallerRole(ctx);
  const isStaff = role === 'admin' || role === 'instructor';
  if (!isStaff && !canAccessLiveSession(session, ctx.entitlements)) {
    return res.status(403).json({ error: 'Subscription required to participate in this classroom.' });
  }
  const result = postClassroomMessage({
    sessionId: session.id,
    userId: ctx.token.uid,
    userName: ctx.profile?.displayName || ctx.token.email?.split('@')[0] || 'Scholar',
    role,
    text: req.body?.text,
    kind: req.body?.kind ?? (req.body?.isQuestion ? 'question' : 'chat'),
  });
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.status(201).json({ message: result.message });
});

// Staff: Moderate message (approve, hide, pin, mark answered)
app.patch('/api/live/sessions/:id/messages/:messageId', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;
  const { moderationStatus, isAnswered, isPinned } = req.body ?? {};
  const result = moderateClassroomMessage(req.params.id, req.params.messageId, {
    moderationStatus,
    isAnswered,
    isPinned,
  });
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ message: result.message });
});

// Authenticated: Toggle question upvote
app.post('/api/live/sessions/:id/messages/:messageId/upvote', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;
  const result = toggleQuestionUpvote(req.params.id, req.params.messageId, ctx.token.uid);
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ message: result.message });
});

// Owner or Staff: Delete message
app.delete('/api/live/sessions/:id/messages/:messageId', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;
  const role = await resolveCallerRole(ctx);
  const isStaff = role === 'admin' || role === 'instructor';
  const result = deleteClassroomMessage(req.params.id, req.params.messageId, {
    userId: ctx.token.uid,
    isStaff,
  });
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  return res.json({ deleted: true });
});

// Staff ONLY: Attendance records & summary metrics
app.get('/api/live/sessions/:id/attendance', async (req, res) => {
  const ctx = await requireStaff(req, res);
  if (!ctx) return;
  const session = getInternalLiveSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Live classroom session not found.' });
  return res.json({
    sessionId: session.id,
    ...getSessionAttendanceReport(session.id),
  });
});

// Authenticated + Entitled: Completed recording playback authorization
app.get('/api/live/sessions/:id/recording', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;
  const result = getAuthorizedRecording(req.params.id, ctx.entitlements);
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error, code: result.code });
  }
  return res.json({ recording: result.recording });
});

// Backward-compatible LiveKit room authorization check (auth + live-class entitlement enforced server-side)
app.post('/api/live/token', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;

  const { sessionId, roomName, participantName } = req.body ?? {};
  if (typeof roomName !== 'string' || !roomName.trim() || typeof participantName !== 'string' || !participantName.trim()) {
    return res.status(400).json({ error: 'Room name and participant name are required.' });
  }

  let sessionMeta: Pick<LiveSession, 'requiredPlan' | 'status'> | null = null;
  if (typeof sessionId === 'string' && /^[a-zA-Z0-9_\-]+$/.test(sessionId)) {
    const serverSess = getInternalLiveSession(sessionId);
    if (serverSess) {
      sessionMeta = serverSess;
    } else {
      const fsSess = await fetchFirestoreDocAsUser<LiveSession>('live_sessions', sessionId, ctx.idToken);
      if (fsSess) {
        sessionMeta = fsSess;
      } else {
        sessionMeta = INITIAL_LIVE_SESSIONS.find((s) => s.id === sessionId) ?? null;
      }
    }
  } else {
    sessionMeta = INITIAL_LIVE_SESSIONS.find((s) => s.roomName === roomName.trim()) ?? null;
  }

  if (sessionMeta && !canAccessLiveSession(sessionMeta, ctx.entitlements)) {
    return res.status(403).json({
      error: `This live classroom requires an active ${sessionMeta.requiredPlan || 'standard'} subscription with live class access.`,
      requiredPlan: sessionMeta.requiredPlan || 'standard',
    });
  }

  const providerStatus = getProviderConfigurationStatus();
  const configured = providerStatus.livekitConfigured;
  return res.json({
    configured,
    providerStatus,
    roomName: roomName.trim(),
    url: configured ? process.env.LIVEKIT_URL : null,
    authorized: true,
    message: configured
      ? 'Classroom access verified. LiveKit token channel ready.'
      : 'Classroom access verified. Interactive whiteboard and Q&A room active (LiveKit video transport not yet configured).',
  });
});

// Server-side AI Tutor powered by @google/genai Interactions API (auth + aiTutorAccess enforced server-side)
app.post('/api/ai-tutor', async (req, res) => {
  const ctx = await requireAuth(req, res);
  if (!ctx) return;

  if (!canAccessAiTutor(ctx.entitlements)) {
    return res.status(403).json({
      error: ctx.entitlements.isExpired
        ? 'Your subscription has expired. Renew your Complete UTME or Distinction Annual plan to continue using the AI Tutor.'
        : 'AI Academic Tutor requires an active Complete UTME or Distinction Annual subscription.',
      code: ctx.entitlements.isExpired ? 'SUBSCRIPTION_EXPIRED' : 'ENTITLEMENT_REQUIRED',
    });
  }

  const { subject, messages, studentName, targetScore } = req.body ?? {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'Please enter a study question.' });
  }
  const safeSubject = typeof subject === 'string' ? subject.slice(0, 80) : 'General UTME';
  const safeName = typeof studentName === 'string' ? studentName.slice(0, 80) : ctx.profile?.displayName || 'Candidate';
  const safeTarget = typeof targetScore === 'number' && Number.isFinite(targetScore) ? Math.round(targetScore) : 300;

  const trimmedHistory = messages
    .slice(-10)
    .filter((m): m is { role: string; text: string } => Boolean(m && typeof m.text === 'string' && typeof m.role === 'string'))
    .map((m) => `${m.role === 'assistant' ? 'Tutor' : safeName}: ${m.text.slice(0, 1800)}`)
    .join('\n\n');

  if (!trimmedHistory.trim()) {
    return res.status(400).json({ error: 'Message content cannot be empty.' });
  }

  if (!geminiClient) {
    return res.status(503).json({
      configured: false,
      error: 'The AI Tutor service is currently unavailable. Please contact support or try again shortly.',
    });
  }

  try {
    const interaction = await geminiClient.interactions.create({
      model: 'gemini-helium',
      system_instruction: `You are the VARSITY EDGE AI Academic Tutor for Nigerian JAMB UTME, WAEC, and NECO candidates. Current subject focus: ${safeSubject}. Student name: ${safeName}. Target UTME score: ${safeTarget}/400. Explain concepts clearly, concisely, and step-by-step using plain text and simple formulas. Show worked examples where helpful, highlight common exam traps, and end with one short follow-up practice check question when appropriate. Never use markdown tables or excessive emojis.`,
      input: trimmedHistory,
      store: false,
    });
    const reply = interaction.output_text?.trim();
    if (!reply) {
      return res.status(502).json({ error: 'No response returned by the tutor. Please rephrase your question.' });
    }
    return res.json({ reply });
  } catch (err) {
    console.error('AI Tutor error:', err instanceof Error ? err.message : err);
    return res.status(502).json({ error: 'Unable to generate a tutor response right now. Please try again.' });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) return next();
        const patched = result.code
          .replace('transport.connect(createHMRHandler(handleMessage));', '/* HMR WebSocket disabled */')
          .replace('setupForwardConsoleHandler(transport, forwardConsole);', '/* console forward disabled */')
          .replace('else throw new SendBeforeConnectError("send was called before connect");', 'else return;')
          .replace('else throw new SendBeforeConnectError("invoke was called before connect");', 'else return;');
        res.type('application/javascript').send(patched);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Global error handler — never leak stack traces, internal paths, or secrets
  app.use((err: Error & { status?: number; type?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = typeof err.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Malformed JSON request body.' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload exceeds the 1 MB limit.' });
    }
    console.error('[server-error]', status, err.name || 'Error');
    return res.status(status).json({
      error: status >= 500 ? 'An internal server error occurred.' : 'Request could not be processed.',
    });
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VarsityEdge server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err instanceof Error ? err.message : 'Startup error');
  process.exit(1);
});
