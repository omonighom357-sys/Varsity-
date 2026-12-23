import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_QUESTIONS_FOR_MASTERY,
  STUDY_DAY_DEFINITION,
  computeAcademicSummary,
  computeStudentIntelligence,
  computeStudyConsistency,
  computeSubjectIntelligence,
  computeTopicMastery,
  detectWeaknesses,
  filterAuthoritativeAttempts,
  generateRecommendations,
} from '../src/lib/studentIntelligence.ts';
import type { Course, ExamAttemptRecord, Examination, Lesson, LessonProgress } from '../src/types.ts';

function makeAttempt(overrides: Partial<ExamAttemptRecord> = {}): ExamAttemptRecord {
  return {
    id: overrides.id || 'att-1',
    userId: overrides.userId || 'student-1',
    examId: overrides.examId || 'exam-math-1',
    examTitle: overrides.examTitle || 'JAMB Mathematics Mock 1',
    subject: overrides.subject || 'Mathematics',
    score: overrides.score ?? 12,
    maxScore: overrides.maxScore ?? 20,
    percentage: overrides.percentage ?? 60,
    correctCount: overrides.correctCount ?? 6,
    incorrectCount: overrides.incorrectCount ?? 4,
    unansweredCount: overrides.unansweredCount ?? 0,
    weakTopics: overrides.weakTopics ?? [],
    subjectBreakdown: overrides.subjectBreakdown ?? [],
    topicBreakdown: overrides.topicBreakdown ?? [],
    submittedAt: overrides.submittedAt || '2026-12-20T10:00:00.000Z',
    status: overrides.status || 'completed',
    isServerVerified: 'isServerVerified' in overrides ? overrides.isServerVerified : true,
  };
}

const SAMPLE_COURSES: Course[] = [
  {
    id: 'course-math',
    programmeId: 'prog-jamb',
    subject: 'Mathematics',
    title: 'UTME Mathematics Mastery',
    description: 'Full UTME Mathematics syllabus.',
    instructorName: 'Dr. Adeyemi',
    requiredPlan: 'free',
    isPublished: true,
    lessonCount: 2,
    thumbnailUrl: '',
  },
  {
    id: 'course-phys',
    programmeId: 'prog-jamb',
    subject: 'Physics',
    title: 'UTME Physics Mastery',
    description: 'Full UTME Physics syllabus.',
    instructorName: 'Engr. Okafor',
    requiredPlan: 'free',
    isPublished: true,
    lessonCount: 1,
    thumbnailUrl: '',
  },
];

const SAMPLE_LESSONS: Lesson[] = [
  {
    id: 'lesson-quad',
    courseId: 'course-math',
    topicTitle: 'Quadratic Equations',
    chapterTitle: 'Algebraic Foundations',
    title: 'Solving Quadratic Equations by Formula',
    description: 'Master discriminant and roots.',
    videoUrl: 'https://example.com/quad.mp4',
    durationSeconds: 600,
    orderIndex: 1,
    isFreePreview: true,
    isPublished: true,
  },
  {
    id: 'lesson-diff',
    courseId: 'course-math',
    topicTitle: 'Differentiation',
    chapterTitle: 'Calculus I',
    title: 'Chain Rule & Turning Points',
    description: 'Learn derivatives and stationary points.',
    videoUrl: 'https://example.com/diff.mp4',
    durationSeconds: 720,
    orderIndex: 2,
    isFreePreview: false,
    isPublished: true,
  },
  {
    id: 'lesson-opt',
    courseId: 'course-phys',
    topicTitle: 'Optics',
    chapterTitle: 'Light Waves',
    title: 'Mirrors and Refraction Laws',
    description: 'Snell law and lenses.',
    videoUrl: 'https://example.com/opt.mp4',
    durationSeconds: 600,
    orderIndex: 1,
    isFreePreview: true,
    isPublished: true,
  },
];

const SAMPLE_EXAMS: Examination[] = [
  {
    id: 'exam-math-1',
    programmeId: 'prog-jamb',
    title: 'JAMB Mathematics Mock 1',
    subject: 'Mathematics',
    examType: 'mock',
    durationMinutes: 40,
    questionCount: 20,
    marksPerQuestion: 2,
    requiredPlan: 'free',
    isPublished: true,
    randomize: true,
    negativeMarking: false,
    showExplanations: true,
  },
  {
    id: 'exam-phys-1',
    programmeId: 'prog-jamb',
    title: 'JAMB Physics Practice 1',
    subject: 'Physics',
    examType: 'practice',
    durationMinutes: 30,
    questionCount: 15,
    marksPerQuestion: 2,
    requiredPlan: 'free',
    isPublished: true,
    randomize: true,
    negativeMarking: false,
    showExplanations: true,
  },
  {
    id: 'exam-chem-1',
    programmeId: 'prog-waec',
    title: 'WAEC Chemistry Mock 1',
    subject: 'Chemistry',
    examType: 'mock',
    durationMinutes: 45,
    questionCount: 25,
    marksPerQuestion: 2,
    requiredPlan: 'free',
    isPublished: true,
    randomize: false,
    negativeMarking: false,
    showExplanations: true,
  },
];

test('Phase 4: empty-data state returns null/zero metrics without fabrication', () => {
  const report = computeStudentIntelligence({
    attempts: [],
    progressList: [],
    lessons: SAMPLE_LESSONS,
    courses: SAMPLE_COURSES,
    exams: SAMPLE_EXAMS,
    targetScore: 300,
    nowDate: new Date('2026-12-23T12:00:00.000Z'),
  });

  assert.equal(report.summary.overallAveragePct, null);
  assert.equal(report.summary.bestScorePct, null);
  assert.equal(report.summary.latestScorePct, null);
  assert.equal(report.summary.estimatedUtmePace, null);
  assert.equal(report.summary.totalExamsCompleted, 0);
  assert.equal(report.summary.totalLessonsCompleted, 0);
  assert.equal(report.consistency.currentStreakDays, 0);
  assert.equal(report.consistency.longestStreakDays, 0);
  assert.equal(report.consistency.totalActiveDays, 0);
  assert.equal(report.consistency.activeDaysLast7, 0);
  assert.equal(report.consistency.consistencyRatePct, 0);
  assert.equal(report.topicMastery.length, 0);
  assert.equal(report.unverifiedExcludedCount, 0);
  // Only catalog-based exploration recommendation is valid, or zero if none practiced — verify any emitted ID is real
  const examIds = new Set(SAMPLE_EXAMS.map((e) => e.id));
  for (const r of report.recommendations) {
    assert.equal(r.targetType, 'exam');
    assert.ok(examIds.has(r.targetId), `Unexpected nonexistent exam ID: ${r.targetId}`);
  }
});

test('Phase 4: untrusted client-created attempts are strictly excluded from official intelligence', () => {
  const verified = makeAttempt({
    id: 'srv-1',
    percentage: 60,
    correctCount: 6,
    incorrectCount: 4,
    isServerVerified: true,
    subjectBreakdown: [{ subject: 'Mathematics', correct: 6, total: 10, percentage: 60 }],
    topicBreakdown: [{ subject: 'Mathematics', topic: 'Quadratic Equations', correct: 2, total: 4, percentage: 50 }],
  });
  const untrusted = makeAttempt({
    id: 'legacy-fake-1',
    percentage: 100,
    correctCount: 20,
    incorrectCount: 0,
    isServerVerified: false,
    subjectBreakdown: [{ subject: 'Mathematics', correct: 20, total: 20, percentage: 100 }],
    topicBreakdown: [{ subject: 'Mathematics', topic: 'Quadratic Equations', correct: 10, total: 10, percentage: 100 }],
  });
  const implicitUnverified = makeAttempt({
    id: 'legacy-undef-1',
    percentage: 98,
    isServerVerified: undefined,
  });

  const filtered = filterAuthoritativeAttempts([verified, untrusted, implicitUnverified]);
  assert.equal(filtered.verified.length, 1);
  assert.equal(filtered.unverified.length, 2);

  const report = computeStudentIntelligence({
    attempts: [verified, untrusted, implicitUnverified],
    progressList: [],
    lessons: SAMPLE_LESSONS,
    courses: SAMPLE_COURSES,
    exams: SAMPLE_EXAMS,
  });

  assert.equal(report.summary.totalExamsCompleted, 1);
  assert.equal(report.summary.overallAveragePct, 60);
  assert.equal(report.summary.bestScorePct, 60);
  assert.equal(report.unverifiedExcludedCount, 2);
  assert.equal(report.subjectIntelligence.items[0].averagePercent, 60);
  assert.equal(report.topicMastery[0].percentage, 50);
  assert.equal(report.topicMastery[0].status, 'weak');
});

test('Phase 4: subject intelligence handles multi-subject mocks, single-subject drills, declining trends, and insufficient practice', () => {
  const attempts: ExamAttemptRecord[] = [
    makeAttempt({
      id: 'a1',
      submittedAt: '2026-12-10T10:00:00.000Z',
      subject: 'Multi-Subject',
      percentage: 75,
      subjectBreakdown: [
        { subject: 'Mathematics', correct: 8, total: 10, percentage: 80 },
        { subject: 'Physics', correct: 7, total: 10, percentage: 70 },
      ],
    }),
    makeAttempt({
      id: 'a2',
      submittedAt: '2026-12-15T10:00:00.000Z',
      subject: 'Physics',
      percentage: 50,
      correctCount: 5,
      incorrectCount: 5,
      unansweredCount: 0,
      subjectBreakdown: [],
    }),
    makeAttempt({
      id: 'a3',
      submittedAt: '2026-12-18T10:00:00.000Z',
      subject: 'Mathematics',
      percentage: 90,
      correctCount: 9,
      incorrectCount: 1,
      unansweredCount: 0,
      subjectBreakdown: [],
    }),
  ];

  const intel = computeSubjectIntelligence(attempts, SAMPLE_EXAMS);
  const math = intel.items.find((i) => i.subject === 'Mathematics');
  const phys = intel.items.find((i) => i.subject === 'Physics');

  assert.ok(math && phys);
  assert.equal(math.attemptsCount, 2);
  assert.equal(math.trend, 'improving');
  assert.equal(math.trendDelta, 10);
  assert.equal(math.averagePercent, 85);

  assert.equal(phys.attemptsCount, 2);
  assert.equal(phys.trend, 'declining');
  assert.equal(phys.trendDelta, -20);
  assert.equal(phys.averagePercent, 60);

  assert.ok(intel.strongestSubjects.some((s) => s.subject === 'Mathematics'));
  assert.ok(intel.weakestSubjects.some((s) => s.subject === 'Physics'));
  assert.ok(intel.decliningSubjects.some((s) => s.subject === 'Physics'));
  assert.ok(intel.insufficientPracticeSubjects.includes('Chemistry'));
});

test('Phase 4: topic mastery enforces insufficient-data guard and links only to real published lessons', () => {
  const attempts: ExamAttemptRecord[] = [
    makeAttempt({
      id: 't1',
      submittedAt: '2026-12-10T10:00:00.000Z',
      topicBreakdown: [
        { subject: 'Mathematics', topic: 'Vectors', correct: 1, total: 2, percentage: 50 }, // < 3 -> insufficient_data
        { subject: 'Mathematics', topic: 'Quadratic Equations', correct: 1, total: 4, percentage: 25 },
        { subject: 'Mathematics', topic: 'Differentiation', correct: 4, total: 5, percentage: 80 },
      ],
      weakTopics: ['Quadratic Equations'],
    }),
    makeAttempt({
      id: 't2',
      submittedAt: '2026-12-18T10:00:00.000Z',
      topicBreakdown: [
        { subject: 'Mathematics', topic: 'Quadratic Equations', correct: 2, total: 4, percentage: 50 },
        { subject: 'Physics', topic: 'Optics', correct: 2, total: 3, percentage: 67 },
      ],
      weakTopics: ['Quadratic Equations'],
    }),
  ];

  const mastery = computeTopicMastery(attempts, SAMPLE_LESSONS, SAMPLE_COURSES);
  const vectors = mastery.find((t) => t.topic === 'Vectors');
  const quad = mastery.find((t) => t.topic === 'Quadratic Equations');
  const diff = mastery.find((t) => t.topic === 'Differentiation');
  const optics = mastery.find((t) => t.topic === 'Optics');

  assert.ok(vectors && quad && diff && optics);
  assert.equal(vectors.questionsAttempted < MIN_QUESTIONS_FOR_MASTERY, true);
  assert.equal(vectors.status, 'insufficient_data');

  assert.equal(quad.status, 'weak');
  assert.equal(quad.improvementDelta, 25); // 25% -> 50%
  assert.equal(quad.missedInAttempts, 2);
  assert.ok(quad.linkedLessons.some((l) => l.lessonId === 'lesson-quad'));

  assert.equal(diff.status, 'mastered');
  assert.equal(optics.status, 'developing');
  assert.ok(optics.linkedLessons.some((l) => l.lessonId === 'lesson-opt'));

  const subjectIntel = computeSubjectIntelligence(attempts, SAMPLE_EXAMS);
  const weaknesses = detectWeaknesses(subjectIntel, mastery, attempts);
  assert.ok(weaknesses.repeatedMistakeTopics.some((t) => t.topic === 'Quadratic Equations' && t.flaggedCount === 2));
  assert.ok(weaknesses.insufficientDataTopics.some((t) => t.topic === 'Vectors'));
  assert.ok(weaknesses.insufficientPracticeSubjects.includes('Chemistry'));
});

test('Phase 4: study streak and 7-day consistency track consecutive days, gaps, and exact bucket counts', () => {
  const now = new Date('2026-12-23T12:00:00.000Z');
  const progressList: LessonProgress[] = [
    // Old 3-day streak (Dec 10, 11, 12) -> longestStreakDays = 3
    { id: 'p1', userId: 'u1', lessonId: 'l1', courseId: 'c1', lastPositionSeconds: 100, durationSeconds: 100, percentComplete: 100, completed: true, updatedAt: '2026-12-10T09:00:00.000Z' },
    { id: 'p2', userId: 'u1', lessonId: 'l2', courseId: 'c1', lastPositionSeconds: 100, durationSeconds: 100, percentComplete: 100, completed: true, updatedAt: '2026-12-11T09:00:00.000Z' },
    { id: 'p3', userId: 'u1', lessonId: 'l3', courseId: 'c1', lastPositionSeconds: 100, durationSeconds: 100, percentComplete: 100, completed: true, updatedAt: '2026-12-12T09:00:00.000Z' },
    // Current 2-day streak ending yesterday (Dec 21, Dec 22)
    { id: 'p4', userId: 'u1', lessonId: 'l4', courseId: 'c1', lastPositionSeconds: 50, durationSeconds: 100, percentComplete: 50, completed: false, updatedAt: '2026-12-21T09:00:00.000Z' },
    { id: 'p5', userId: 'u1', lessonId: 'l5', courseId: 'c1', lastPositionSeconds: 100, durationSeconds: 100, percentComplete: 100, completed: true, updatedAt: '2026-12-22T09:00:00.000Z' },
  ];
  const attempts: ExamAttemptRecord[] = [
    makeAttempt({ id: 'ex-dec-22', submittedAt: '2026-12-22T11:00:00.000Z' }),
  ];

  const c = computeStudyConsistency(progressList, attempts, now);
  assert.equal(c.studyDayDefinition, STUDY_DAY_DEFINITION);
  assert.equal(c.currentStreakDays, 2);
  assert.equal(c.longestStreakDays, 3);
  assert.equal(c.totalActiveDays, 5);
  assert.equal(c.activeDaysLast7, 2);
  assert.equal(c.consistencyRatePct, Math.round((2 / 7) * 100));
  assert.equal(c.weeklyLessonsCount, 2);
  assert.equal(c.weeklyExamsCount, 1);
  assert.equal(c.sevenDayActivity.length, 7);
});

test('Phase 4: recommendations strictly reference existing lessons, exams, and verified attempts', () => {
  const attempts: ExamAttemptRecord[] = [
    makeAttempt({
      id: 'att-real-1',
      subject: 'Mathematics',
      percentage: 40,
      incorrectCount: 6,
      unansweredCount: 0,
      topicBreakdown: [
        { subject: 'Mathematics', topic: 'Quadratic Equations', correct: 1, total: 5, percentage: 20 },
      ],
    }),
  ];
  const subjectIntel = computeSubjectIntelligence(attempts, SAMPLE_EXAMS);
  const topicMastery = computeTopicMastery(attempts, SAMPLE_LESSONS, SAMPLE_COURSES);
  const recs = generateRecommendations({
    topicMastery,
    subjectIntel,
    verifiedAttempts: attempts,
    exams: SAMPLE_EXAMS,
    lessons: SAMPLE_LESSONS,
    courses: SAMPLE_COURSES,
  });

  assert.ok(recs.length >= 2);
  const lessonIds = new Set(SAMPLE_LESSONS.map((l) => l.id));
  const examIds = new Set(SAMPLE_EXAMS.map((e) => e.id));
  const attemptIds = new Set(attempts.map((a) => a.id));

  for (const r of recs) {
    if (r.targetType === 'lesson') {
      assert.ok(lessonIds.has(r.targetId), `Missing lesson ${r.targetId}`);
      assert.ok(Boolean(r.courseId));
    } else if (r.targetType === 'exam') {
      assert.ok(examIds.has(r.targetId), `Missing exam ${r.targetId}`);
    } else if (r.targetType === 'review') {
      assert.ok(attemptIds.has(r.targetId), `Missing attempt ${r.targetId}`);
    }
  }
});

test('Phase 4: GET /api/student/intelligence enforces authentication and rejects forged tokens', async () => {
  const unauthRes = await fetch('http://127.0.0.1:3000/api/student/intelligence');
  assert.equal(unauthRes.status, 401);

  const forgedRes = await fetch('http://127.0.0.1:3000/api/student/intelligence?userId=someone-else', {
    headers: { Authorization: 'Bearer not-a-real-firebase-jwt' },
  });
  assert.equal(forgedRes.status, 401);

  const summary = computeAcademicSummary({
    verifiedAttempts: [],
    progressList: [],
    totalLessons: 3,
  });
  assert.equal(summary.overallAveragePct, null);
});
