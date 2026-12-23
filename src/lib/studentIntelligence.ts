import type { Course, ExamAttemptRecord, Examination, Lesson, LessonProgress } from '../types';

export const MIN_QUESTIONS_FOR_MASTERY = 3;
export const MIN_ATTEMPTS_FOR_SUBJECT_TREND = 2;
export const WEAK_TOPIC_THRESHOLD_PCT = 60;
export const STRONG_TOPIC_THRESHOLD_PCT = 80;
export const DECLINE_DELTA_PCT = -5;
export const IMPROVE_DELTA_PCT = 5;

export const STUDY_DAY_DEFINITION =
  'A study day is any calendar day on which you record at least one lesson progress update or submit a server-verified CBT examination.';

export type TrendDirection = 'improving' | 'declining' | 'stable' | 'insufficient_data';
export type MasteryStatus = 'mastered' | 'developing' | 'weak' | 'insufficient_data';

export function toDateSafe(value: unknown): Date | null {
  if (!value) return null;
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    const d = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(value as string | number);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function sortChronologicalAsc(attempts: ExamAttemptRecord[]): ExamAttemptRecord[] {
  return [...attempts].sort((a, b) => {
    const ta = toDateSafe(a.submittedAt)?.getTime() ?? 0;
    const tb = toDateSafe(b.submittedAt)?.getTime() ?? 0;
    return ta - tb;
  });
}

export function filterAuthoritativeAttempts(attempts: ExamAttemptRecord[]): {
  verified: ExamAttemptRecord[];
  unverified: ExamAttemptRecord[];
} {
  const verified: ExamAttemptRecord[] = [];
  const unverified: ExamAttemptRecord[] = [];
  for (const a of attempts) {
    if (a.isServerVerified === true) verified.push(a);
    else unverified.push(a);
  }
  return { verified, unverified };
}

export interface AcademicSummary {
  overallAveragePct: number | null;
  totalExamsCompleted: number;
  bestScorePct: number | null;
  latestScorePct: number | null;
  recentDeltaPct: number | null;
  overallImprovementPct: number | null;
  totalQuestionsAttempted: number;
  totalCorrect: number;
  totalIncorrect: number;
  totalUnanswered: number;
  totalLessonsCompleted: number;
  totalLessonsAvailable: number;
  overallLearningProgressPct: number;
  estimatedUtmePace: number | null;
  targetScore: number;
}

export function computeAcademicSummary(params: {
  verifiedAttempts: ExamAttemptRecord[];
  progressList: LessonProgress[];
  totalLessons: number;
  targetScore?: number;
}): AcademicSummary {
  const { verifiedAttempts, progressList, totalLessons, targetScore = 300 } = params;
  const chrono = sortChronologicalAsc(verifiedAttempts);
  const completedLessons = progressList.filter((p) => p.completed).length;
  const overallLearningProgressPct =
    totalLessons > 0 ? Math.min(100, Math.round((completedLessons / totalLessons) * 100)) : 0;

  if (chrono.length === 0) {
    return {
      overallAveragePct: null,
      totalExamsCompleted: 0,
      bestScorePct: null,
      latestScorePct: null,
      recentDeltaPct: null,
      overallImprovementPct: null,
      totalQuestionsAttempted: 0,
      totalCorrect: 0,
      totalIncorrect: 0,
      totalUnanswered: 0,
      totalLessonsCompleted: completedLessons,
      totalLessonsAvailable: totalLessons,
      overallLearningProgressPct,
      estimatedUtmePace: null,
      targetScore,
    };
  }

  const totalPct = chrono.reduce((sum, a) => sum + (Number.isFinite(a.percentage) ? a.percentage : 0), 0);
  const overallAveragePct = Math.round(totalPct / chrono.length);
  const bestScorePct = Math.max(...chrono.map((a) => a.percentage));
  const latestScorePct = chrono[chrono.length - 1].percentage;
  const recentDeltaPct =
    chrono.length >= 2 ? chrono[chrono.length - 1].percentage - chrono[chrono.length - 2].percentage : null;
  const overallImprovementPct =
    chrono.length >= 2 ? chrono[chrono.length - 1].percentage - chrono[0].percentage : null;

  let totalCorrect = 0;
  let totalIncorrect = 0;
  let totalUnanswered = 0;
  for (const a of chrono) {
    totalCorrect += Number(a.correctCount) || 0;
    totalIncorrect += Number(a.incorrectCount) || 0;
    totalUnanswered += Number(a.unansweredCount) || 0;
  }

  return {
    overallAveragePct,
    totalExamsCompleted: chrono.length,
    bestScorePct,
    latestScorePct,
    recentDeltaPct,
    overallImprovementPct,
    totalQuestionsAttempted: totalCorrect + totalIncorrect + totalUnanswered,
    totalCorrect,
    totalIncorrect,
    totalUnanswered,
    totalLessonsCompleted: completedLessons,
    totalLessonsAvailable: totalLessons,
    overallLearningProgressPct,
    estimatedUtmePace: Math.round((overallAveragePct / 100) * 400),
    targetScore,
  };
}

export interface SubjectIntelligenceItem {
  subject: string;
  averagePercent: number;
  bestPercent: number;
  latestPercent: number;
  attemptsCount: number;
  questionsAttempted: number;
  correctCount: number;
  incorrectCount: number;
  trend: TrendDirection;
  trendDelta: number | null;
  status: MasteryStatus;
  history: Array<{ attemptId: string; percentage: number; dateMs: number; examTitle: string }>;
}

export interface SubjectIntelligenceResult {
  items: SubjectIntelligenceItem[];
  strongestSubjects: SubjectIntelligenceItem[];
  weakestSubjects: SubjectIntelligenceItem[];
  decliningSubjects: SubjectIntelligenceItem[];
  insufficientPracticeSubjects: string[];
}

export function computeSubjectIntelligence(
  verifiedAttempts: ExamAttemptRecord[],
  exams: Examination[] = [],
): SubjectIntelligenceResult {
  const chrono = sortChronologicalAsc(verifiedAttempts);
  const buckets = new Map<
    string,
    {
      subject: string;
      correct: number;
      total: number;
      history: Array<{ attemptId: string; percentage: number; dateMs: number; examTitle: string }>;
    }
  >();

  const ensureBucket = (subjectRaw: string) => {
    const clean = (subjectRaw || 'General').trim();
    const key = clean.toLowerCase();
    if (!buckets.has(key)) {
      buckets.set(key, { subject: clean, correct: 0, total: 0, history: [] });
    }
    return buckets.get(key)!;
  };

  for (const attempt of chrono) {
    const dateMs = toDateSafe(attempt.submittedAt)?.getTime() ?? 0;
    if (Array.isArray(attempt.subjectBreakdown) && attempt.subjectBreakdown.length > 0) {
      for (const sub of attempt.subjectBreakdown) {
        const b = ensureBucket(sub.subject);
        b.correct += Number(sub.correct) || 0;
        b.total += Number(sub.total) || 0;
        b.history.push({
          attemptId: attempt.id,
          percentage: Number.isFinite(sub.percentage) ? sub.percentage : 0,
          dateMs,
          examTitle: attempt.examTitle,
        });
      }
    } else if (attempt.subject && attempt.subject.toLowerCase() !== 'multi-subject') {
      const b = ensureBucket(attempt.subject);
      const totalQ = (Number(attempt.correctCount) || 0) + (Number(attempt.incorrectCount) || 0) + (Number(attempt.unansweredCount) || 0);
      b.correct += Number(attempt.correctCount) || 0;
      b.total += totalQ;
      b.history.push({
        attemptId: attempt.id,
        percentage: Number.isFinite(attempt.percentage) ? attempt.percentage : 0,
        dateMs,
        examTitle: attempt.examTitle,
      });
    }
  }

  const items: SubjectIntelligenceItem[] = Array.from(buckets.values())
    .map((b) => {
      const attemptsCount = b.history.length;
      const avg =
        b.total > 0
          ? Math.round((b.correct / b.total) * 100)
          : Math.round(b.history.reduce((s, h) => s + h.percentage, 0) / Math.max(1, attemptsCount));
      const bestPercent = Math.max(...b.history.map((h) => h.percentage));
      const latestPercent = b.history[b.history.length - 1].percentage;

      let trend: TrendDirection = 'insufficient_data';
      let trendDelta: number | null = null;
      if (attemptsCount >= MIN_ATTEMPTS_FOR_SUBJECT_TREND) {
        trendDelta = b.history[attemptsCount - 1].percentage - b.history[attemptsCount - 2].percentage;
        if (trendDelta <= DECLINE_DELTA_PCT) trend = 'declining';
        else if (trendDelta >= IMPROVE_DELTA_PCT) trend = 'improving';
        else trend = 'stable';
      }

      let status: MasteryStatus = 'insufficient_data';
      if (b.total >= MIN_QUESTIONS_FOR_MASTERY) {
        if (avg >= STRONG_TOPIC_THRESHOLD_PCT) status = 'mastered';
        else if (avg >= WEAK_TOPIC_THRESHOLD_PCT) status = 'developing';
        else status = 'weak';
      }

      return {
        subject: b.subject,
        averagePercent: avg,
        bestPercent,
        latestPercent,
        attemptsCount,
        questionsAttempted: b.total,
        correctCount: b.correct,
        incorrectCount: Math.max(0, b.total - b.correct),
        trend,
        trendDelta,
        status,
        history: b.history,
      };
    })
    .sort((a, b) => b.averagePercent - a.averagePercent);

  const sufficient = items.filter((i) => i.status !== 'insufficient_data');
  const strongestSubjects = sufficient.filter((i) => i.averagePercent >= 70).slice(0, 3);
  const weakestSubjects = [...sufficient]
    .filter((i) => i.averagePercent < 70)
    .sort((a, b) => a.averagePercent - b.averagePercent)
    .slice(0, 3);
  const decliningSubjects = items.filter((i) => i.trend === 'declining');

  // Identify published exam subjects with 0 or < 2 attempts
  const practicedMap = new Map(items.map((i) => [i.subject.toLowerCase(), i.attemptsCount]));
  const catalogSubjects = new Set<string>();
  for (const ex of exams) {
    if (ex.isPublished === false) continue;
    const subj = (ex.subject || '').trim();
    if (!subj || subj.toLowerCase() === 'multi-subject' || subj.toLowerCase() === 'general') continue;
    catalogSubjects.add(subj);
  }
  const insufficientPracticeSubjects = Array.from(catalogSubjects).filter(
    (subj) => (practicedMap.get(subj.toLowerCase()) || 0) < MIN_ATTEMPTS_FOR_SUBJECT_TREND,
  );

  return {
    items,
    strongestSubjects,
    weakestSubjects,
    decliningSubjects,
    insufficientPracticeSubjects,
  };
}

export interface LinkedLessonRef {
  lessonId: string;
  courseId: string;
  title: string;
  courseTitle: string;
}

export interface TopicMasteryItem {
  key: string;
  topic: string;
  subject: string;
  questionsAttempted: number;
  correctCount: number;
  incorrectCount: number;
  percentage: number | null;
  attemptsCount: number;
  missedInAttempts: number;
  firstPercentage: number | null;
  latestPercentage: number | null;
  improvementDelta: number | null;
  status: MasteryStatus;
  linkedLessons: LinkedLessonRef[];
}

function findRelevantLessons(
  subject: string,
  topic: string,
  lessons: Lesson[],
  courses: Course[],
): LinkedLessonRef[] {
  const publishedCourses = new Map(
    courses.filter((c) => c.isPublished !== false).map((c) => [c.id, c]),
  );
  const topicWords = topic
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);
  const subjLower = subject.toLowerCase();

  const matches: Array<{ ref: LinkedLessonRef; score: number }> = [];
  for (const lesson of lessons) {
    if (lesson.isPublished === false) continue;
    const course = publishedCourses.get(lesson.courseId);
    if (!course) continue;

    const courseSubj = (course.subject || '').toLowerCase();
    const hay = `${lesson.topicTitle} ${lesson.chapterTitle} ${lesson.title}`.toLowerCase();

    let score = 0;
    if (hay.includes(topic.toLowerCase())) score += 5;
    for (const w of topicWords) {
      if (hay.includes(w)) score += 2;
    }
    if (courseSubj === subjLower || courseSubj.includes(subjLower) || subjLower.includes(courseSubj)) {
      score += 1;
    }

    if (score >= 2 || (score >= 1 && courseSubj === subjLower && topicWords.length === 0)) {
      matches.push({
        ref: {
          lessonId: lesson.id,
          courseId: course.id,
          title: lesson.title,
          courseTitle: course.title,
        },
        score,
      });
    }
  }

  return matches
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((m) => m.ref);
}

export function computeTopicMastery(
  verifiedAttempts: ExamAttemptRecord[],
  lessons: Lesson[] = [],
  courses: Course[] = [],
): TopicMasteryItem[] {
  const chrono = sortChronologicalAsc(verifiedAttempts);
  const map = new Map<
    string,
    {
      topic: string;
      subject: string;
      correct: number;
      total: number;
      attempts: Array<number>;
      missedInAttempts: number;
    }
  >();

  for (const attempt of chrono) {
    if (!Array.isArray(attempt.topicBreakdown) || attempt.topicBreakdown.length === 0) continue;
    for (const tb of attempt.topicBreakdown) {
      const topic = (tb.topic || 'General').trim();
      const subject = (tb.subject || attempt.subject || 'General').trim();
      const key = `${subject.toLowerCase()}::${topic.toLowerCase()}`;
      if (!map.has(key)) {
        map.set(key, { topic, subject, correct: 0, total: 0, attempts: [], missedInAttempts: 0 });
      }
      const bucket = map.get(key)!;
      const tot = Number(tb.total) || 0;
      const cor = Number(tb.correct) || 0;
      bucket.total += tot;
      bucket.correct += cor;
      const pct = Number.isFinite(tb.percentage) ? tb.percentage : tot > 0 ? Math.round((cor / tot) * 100) : 0;
      bucket.attempts.push(pct);
      if (cor < tot) bucket.missedInAttempts += 1;
    }
  }

  return Array.from(map.entries())
    .map(([key, b]) => {
      const percentage = b.total > 0 ? Math.round((b.correct / b.total) * 100) : null;
      const firstPercentage = b.attempts.length > 0 ? b.attempts[0] : null;
      const latestPercentage = b.attempts.length > 0 ? b.attempts[b.attempts.length - 1] : null;
      const improvementDelta =
        b.attempts.length >= 2 && firstPercentage !== null && latestPercentage !== null
          ? latestPercentage - firstPercentage
          : null;

      let status: MasteryStatus = 'insufficient_data';
      if (b.total >= MIN_QUESTIONS_FOR_MASTERY && percentage !== null) {
        if (percentage >= STRONG_TOPIC_THRESHOLD_PCT) status = 'mastered';
        else if (percentage >= WEAK_TOPIC_THRESHOLD_PCT) status = 'developing';
        else status = 'weak';
      }

      return {
        key,
        topic: b.topic,
        subject: b.subject,
        questionsAttempted: b.total,
        correctCount: b.correct,
        incorrectCount: Math.max(0, b.total - b.correct),
        percentage,
        attemptsCount: b.attempts.length,
        missedInAttempts: b.missedInAttempts,
        firstPercentage,
        latestPercentage,
        improvementDelta,
        status,
        linkedLessons: findRelevantLessons(b.subject, b.topic, lessons, courses),
      };
    })
    .sort((a, b) => {
      // Weakest sufficiently-evidenced topics first, then developing, mastered, insufficient
      const rank: Record<MasteryStatus, number> = {
        weak: 0,
        developing: 1,
        insufficient_data: 2,
        mastered: 3,
      };
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      return (a.percentage ?? 999) - (b.percentage ?? 999);
    });
}

export interface WeaknessReport {
  frequentlyMissedTopics: TopicMasteryItem[];
  repeatedMistakeTopics: Array<{ topic: string; flaggedCount: number }>;
  decliningSubjects: SubjectIntelligenceItem[];
  revisionTopics: TopicMasteryItem[];
  insufficientDataTopics: TopicMasteryItem[];
  insufficientPracticeSubjects: string[];
}

export function detectWeaknesses(
  subjectIntel: SubjectIntelligenceResult,
  topicMastery: TopicMasteryItem[],
  verifiedAttempts: ExamAttemptRecord[],
): WeaknessReport {
  const weakFlagCounts = new Map<string, number>();
  for (const a of verifiedAttempts) {
    for (const wt of a.weakTopics || []) {
      const clean = wt.trim();
      if (clean) weakFlagCounts.set(clean, (weakFlagCounts.get(clean) || 0) + 1);
    }
  }
  const repeatedMistakeTopics = Array.from(weakFlagCounts.entries())
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([topic, flaggedCount]) => ({ topic, flaggedCount }));

  const frequentlyMissedTopics = topicMastery.filter(
    (t) => (t.status === 'weak' && t.questionsAttempted >= MIN_QUESTIONS_FOR_MASTERY) || t.missedInAttempts >= 2,
  );
  const revisionTopics = topicMastery.filter((t) => t.status === 'weak' || t.status === 'developing');
  const insufficientDataTopics = topicMastery.filter((t) => t.status === 'insufficient_data');

  return {
    frequentlyMissedTopics,
    repeatedMistakeTopics,
    decliningSubjects: subjectIntel.decliningSubjects,
    revisionTopics,
    insufficientDataTopics,
    insufficientPracticeSubjects: subjectIntel.insufficientPracticeSubjects,
  };
}

export interface DayActivityBucket {
  dayKey: string;
  label: string;
  lessonsCount: number;
  examsCount: number;
  totalActivities: number;
  active: boolean;
}

export interface StudyConsistencyResult {
  studyDayDefinition: string;
  currentStreakDays: number;
  longestStreakDays: number;
  totalActiveDays: number;
  activeDaysLast7: number;
  consistencyRatePct: number;
  weeklyExamsCount: number;
  weeklyLessonsCount: number;
  sevenDayActivity: DayActivityBucket[];
}

export function computeStudyConsistency(
  progressList: LessonProgress[],
  verifiedAttempts: ExamAttemptRecord[],
  nowDate: Date = new Date(),
): StudyConsistencyResult {
  const lessonByDay = new Map<string, number>();
  const examByDay = new Map<string, number>();
  const activeDaySet = new Set<string>();

  for (const p of progressList) {
    const d = toDateSafe(p.updatedAt);
    if (!d) continue;
    const key = formatDayKey(d);
    activeDaySet.add(key);
    lessonByDay.set(key, (lessonByDay.get(key) || 0) + 1);
  }
  for (const a of verifiedAttempts) {
    const d = toDateSafe(a.submittedAt);
    if (!d) continue;
    const key = formatDayKey(d);
    activeDaySet.add(key);
    examByDay.set(key, (examByDay.get(key) || 0) + 1);
  }

  // Current streak: count backwards from today (or yesterday if today hasn't had activity yet)
  let currentStreakDays = 0;
  if (activeDaySet.size > 0) {
    const cursor = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
    if (!activeDaySet.has(formatDayKey(cursor))) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (activeDaySet.has(formatDayKey(cursor))) {
      currentStreakDays += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
  }

  // Longest historical consecutive day streak from sorted day keys
  const sortedKeys = Array.from(activeDaySet).sort();
  let longestStreakDays = 0;
  let running = 0;
  let prevTime: number | null = null;
  for (const key of sortedKeys) {
    const [y, m, day] = key.split('-').map(Number);
    const ms = Date.UTC(y, m - 1, day);
    if (prevTime !== null && Math.round((ms - prevTime) / 86_400_000) === 1) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreakDays) longestStreakDays = running;
    prevTime = ms;
  }

  // Last 7 days ending today
  const sevenDayActivity: DayActivityBucket[] = [];
  let weeklyExamsCount = 0;
  let weeklyLessonsCount = 0;
  let activeDaysLast7 = 0;
  const weekdayFmt = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - offset);
    const key = formatDayKey(d);
    const lessonsCount = lessonByDay.get(key) || 0;
    const examsCount = examByDay.get(key) || 0;
    const totalActivities = lessonsCount + examsCount;
    const active = totalActivities > 0;
    if (active) activeDaysLast7 += 1;
    weeklyLessonsCount += lessonsCount;
    weeklyExamsCount += examsCount;

    sevenDayActivity.push({
      dayKey: key,
      label: offset === 0 ? 'Today' : weekdayFmt[d.getDay()],
      lessonsCount,
      examsCount,
      totalActivities,
      active,
    });
  }

  return {
    studyDayDefinition: STUDY_DAY_DEFINITION,
    currentStreakDays,
    longestStreakDays,
    totalActiveDays: activeDaySet.size,
    activeDaysLast7,
    consistencyRatePct: Math.round((activeDaysLast7 / 7) * 100),
    weeklyExamsCount,
    weeklyLessonsCount,
    sevenDayActivity,
  };
}

export interface LearningRecommendation {
  id: string;
  kind: 'revisit_lesson' | 'practice_exam' | 'review_mistakes' | 'explore_subject';
  priority: 'high' | 'medium' | 'low';
  title: string;
  reason: string;
  actionLabel: string;
  targetType: 'lesson' | 'exam' | 'review';
  targetId: string;
  courseId?: string;
}

export function generateRecommendations(params: {
  topicMastery: TopicMasteryItem[];
  subjectIntel: SubjectIntelligenceResult;
  verifiedAttempts: ExamAttemptRecord[];
  exams: Examination[];
  lessons: Lesson[];
  courses: Course[];
}): LearningRecommendation[] {
  const { topicMastery, subjectIntel, verifiedAttempts, exams, lessons } = params;
  const recs: LearningRecommendation[] = [];
  const usedIds = new Set<string>();
  const publishedExams = exams.filter((e) => e.isPublished !== false);
  const lessonIds = new Set(lessons.filter((l) => l.isPublished !== false).map((l) => l.id));

  // 1. Revisit real video lessons linked to weak or developing topics
  for (const tm of topicMastery) {
    if (tm.status !== 'weak' && tm.status !== 'developing') continue;
    const link = tm.linkedLessons.find((l) => lessonIds.has(l.lessonId));
    if (link && !usedIds.has(`lesson:${link.lessonId}`)) {
      usedIds.add(`lesson:${link.lessonId}`);
      recs.push({
        id: `rec-lesson-${link.lessonId}`,
        kind: 'revisit_lesson',
        priority: tm.status === 'weak' ? 'high' : 'medium',
        title: `Revise: ${link.title}`,
        reason: `You scored ${tm.percentage ?? 0}% (${tm.correctCount}/${tm.questionsAttempted}) in ${tm.topic}.`,
        actionLabel: 'Open Lesson',
        targetType: 'lesson',
        targetId: link.lessonId,
        courseId: link.courseId,
      });
    }
    if (recs.length >= 2) break;
  }

  // 2. Review explanations from most recent verified attempt containing mistakes
  const chronoDesc = [...sortChronologicalAsc(verifiedAttempts)].reverse();
  const mistakeAttempt = chronoDesc.find(
    (a) => (Number(a.incorrectCount) || 0) > 0 || (Number(a.unansweredCount) || 0) > 0,
  );
  if (mistakeAttempt) {
    recs.push({
      id: `rec-review-${mistakeAttempt.id}`,
      kind: 'review_mistakes',
      priority: 'high',
      title: `Review mistakes in ${mistakeAttempt.examTitle}`,
      reason: `${mistakeAttempt.incorrectCount} incorrect and ${mistakeAttempt.unansweredCount} skipped question(s) in your recent server-marked paper.`,
      actionLabel: 'Review Paper',
      targetType: 'review',
      targetId: mistakeAttempt.id,
    });
  }

  // 3. Practice existing exam for weakest or declining subject
  const prioritySubjects = [
    ...subjectIntel.decliningSubjects,
    ...subjectIntel.weakestSubjects,
  ];
  for (const sub of prioritySubjects) {
    const matchedExam = publishedExams.find(
      (e) => e.subject.trim().toLowerCase() === sub.subject.toLowerCase(),
    );
    if (matchedExam && !usedIds.has(`exam:${matchedExam.id}`)) {
      usedIds.add(`exam:${matchedExam.id}`);
      recs.push({
        id: `rec-exam-${matchedExam.id}`,
        kind: 'practice_exam',
        priority: sub.trend === 'declining' ? 'high' : 'medium',
        title: `Practice ${matchedExam.title}`,
        reason:
          sub.trend === 'declining'
            ? `${sub.subject} dipped ${sub.trendDelta ?? 0}% in your latest attempt.`
            : `${sub.subject} averages ${sub.averagePercent}% across ${sub.attemptsCount} attempt(s).`,
        actionLabel: 'Start Exam',
        targetType: 'exam',
        targetId: matchedExam.id,
      });
      break;
    }
  }

  // 4. Explore unpractised subject examination (existing exams only)
  for (const subj of subjectIntel.insufficientPracticeSubjects) {
    const exam = publishedExams.find(
      (e) => e.subject.trim().toLowerCase() === subj.toLowerCase(),
    );
    if (exam && !usedIds.has(`exam:${exam.id}`)) {
      usedIds.add(`exam:${exam.id}`);
      recs.push({
        id: `rec-explore-${exam.id}`,
        kind: 'explore_subject',
        priority: 'low',
        title: `Build baseline in ${exam.subject}`,
        reason: `Insufficient practice data recorded for ${exam.subject} so far.`,
        actionLabel: 'Attempt Exam',
        targetType: 'exam',
        targetId: exam.id,
      });
      break;
    }
  }

  return recs.slice(0, 5);
}

export interface StudentIntelligenceReport {
  summary: AcademicSummary;
  subjectIntelligence: SubjectIntelligenceResult;
  topicMastery: TopicMasteryItem[];
  weaknesses: WeaknessReport;
  consistency: StudyConsistencyResult;
  recommendations: LearningRecommendation[];
  unverifiedExcludedCount: number;
}

export function computeStudentIntelligence(params: {
  attempts: ExamAttemptRecord[];
  progressList: LessonProgress[];
  lessons: Lesson[];
  courses: Course[];
  exams: Examination[];
  targetScore?: number;
  nowDate?: Date;
}): StudentIntelligenceReport {
  const { verified, unverified } = filterAuthoritativeAttempts(params.attempts);
  const summary = computeAcademicSummary({
    verifiedAttempts: verified,
    progressList: params.progressList,
    totalLessons: params.lessons.length,
    targetScore: params.targetScore,
  });
  const subjectIntelligence = computeSubjectIntelligence(verified, params.exams);
  const topicMastery = computeTopicMastery(verified, params.lessons, params.courses);
  const weaknesses = detectWeaknesses(subjectIntelligence, topicMastery, verified);
  const consistency = computeStudyConsistency(params.progressList, verified, params.nowDate);
  const recommendations = generateRecommendations({
    topicMastery,
    subjectIntel: subjectIntelligence,
    verifiedAttempts: verified,
    exams: params.exams,
    lessons: params.lessons,
    courses: params.courses,
  });

  return {
    summary,
    subjectIntelligence,
    topicMastery,
    weaknesses,
    consistency,
    recommendations,
    unverifiedExcludedCount: unverified.length,
  };
}
