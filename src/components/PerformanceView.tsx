import React, { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  BarChart3,
  BookOpen,
  ClipboardCheck,
  Flame,
  Info,
  Lightbulb,
  MessageSquare,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  MIN_QUESTIONS_FOR_MASTERY,
  computeStudentIntelligence,
  toDateSafe,
  type MasteryStatus,
} from '../lib/studentIntelligence';
import type { Course, ExamAttemptRecord, Examination, Lesson, LessonProgress } from '../types';
import {
  AnimatedCounter,
  EmptyState,
  RadialProgressRing,
  ReadinessArcGauge,
} from './ObsidianPrimitives';

interface PerformanceViewProps {
  attempts: ExamAttemptRecord[];
  progressList: LessonProgress[];
  lessons: Lesson[];
  courses: Course[];
  exams: Examination[];
  totalLessons: number;
  targetScore?: number;
  onStartExam: (examId: string) => void;
  onOpenLesson?: (courseId: string, lessonId: string) => void;
  onOpenResults?: () => void;
  onGoToLessons: () => void;
  onOpenTutor?: () => void;
}

const TOOLTIP_STYLE = {
  backgroundColor: '#121212',
  border: '1px solid rgba(197, 161, 93, 0.35)',
  borderRadius: '12px',
  color: '#F5F2EA',
  fontSize: '12px',
};

const MASTERY_STYLES: Record<MasteryStatus, { label: string; className: string }> = {
  mastered: { label: 'Mastered', className: 'text-[#4EA87C]' },
  developing: { label: 'Developing', className: 'text-[#E2C98E]' },
  weak: { label: 'Weak Area', className: 'text-[#F08C8C]' },
  insufficient_data: { label: 'Insufficient Data', className: 'text-[#A6A198]' },
};

export const PerformanceView: React.FC<PerformanceViewProps> = ({
  attempts,
  progressList,
  lessons,
  courses,
  exams,
  totalLessons,
  targetScore = 300,
  onStartExam,
  onOpenLesson,
  onOpenResults,
  onGoToLessons,
  onOpenTutor,
}) => {
  const [topicFilter, setTopicFilter] = useState<'all' | MasteryStatus>('all');
  const [selectedBoard, setSelectedBoard] = useState<'ALL' | 'JAMB' | 'WAEC' | 'NECO'>('ALL');

  const intel = useMemo(
    () =>
      computeStudentIntelligence({
        attempts,
        progressList,
        lessons: lessons.length > 0 ? lessons : [],
        courses,
        exams,
        targetScore,
      }),
    [attempts, progressList, lessons, courses, exams, targetScore],
  );

  // Use explicit totalLessons fallback for syllabus percentage if caller passed filtered list
  const lessonPct =
    totalLessons > 0
      ? Math.min(100, Math.round((intel.summary.totalLessonsCompleted / totalLessons) * 100))
      : 0;

  const verifiedChrono = useMemo(
    () =>
      attempts
        .filter((a) => a.isServerVerified === true)
        .sort((a, b) => (toDateSafe(a.submittedAt)?.getTime() ?? 0) - (toDateSafe(b.submittedAt)?.getTime() ?? 0)),
    [attempts],
  );

  const trendChart = useMemo(
    () =>
      verifiedChrono.map((a, idx) => ({
        attempt: `#${idx + 1}`,
        score: a.percentage,
        title: a.examTitle,
      })),
    [verifiedChrono],
  );

  const filteredTopics = useMemo(() => {
    if (topicFilter === 'all') return intel.topicMastery;
    return intel.topicMastery.filter((t) => t.status === topicFilter);
  }, [intel.topicMastery, topicFilter]);

  const boardExamSuggestions = useMemo(() => {
    if (selectedBoard === 'ALL') return exams.filter((e) => e.isPublished !== false).slice(0, 4);
    const key = selectedBoard.toLowerCase();
    return exams
      .filter(
        (e) =>
          e.isPublished !== false &&
          `${e.programmeId} ${e.title}`.toLowerCase().includes(key),
      )
      .slice(0, 4);
  }, [exams, selectedBoard]);

  const { summary, subjectIntelligence, weaknesses, consistency, recommendations } = intel;

  return (
    <div className="space-y-6 ve-enter ve-stagger-1">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-[#E2C98E]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#C5A15D]" />
            Server-Authoritative Student Intelligence
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-[#F5F2EA] sm:text-3xl">
            Academic Performance Centre
          </h1>
          <p className="mt-1 text-sm text-[#A6A198]">
            Verified scores, subject intelligence, topic mastery, weakness detection, and study consistency computed strictly from your real records.
          </p>
        </div>

        {/* Exam Board Focus Filter (for JAMB / WAEC / NECO navigation) */}
        <div className="inline-flex rounded-full border border-white/[0.09] bg-[#141414] p-1 self-start lg:self-auto">
          {(['ALL', 'JAMB', 'WAEC', 'NECO'] as const).map((board) => (
            <button
              key={board}
              type="button"
              onClick={() => setSelectedBoard(board)}
              className={`rounded-full px-3.5 py-1.5 text-[11px] font-semibold cursor-pointer transition-colors ${
                selectedBoard === board
                  ? 'bg-[#C5A15D] text-[#080808]'
                  : 'text-[#A6A198] hover:text-[#F5F2EA]'
              }`}
            >
              {board}
            </button>
          ))}
        </div>
      </div>

      {/* Honest provenance notice when unverified client records exist */}
      {intel.unverifiedExcludedCount > 0 && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-[#D9A44A]/35 bg-[#241C0F] px-4 py-3 text-xs text-[#F2D399]">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#D9A44A]" />
          <span>
            <strong className="font-semibold">{intel.unverifiedExcludedCount}</strong> unverified or legacy client-created examination record
            {intel.unverifiedExcludedCount > 1 ? 's are' : ' is'} preserved in your archive but excluded from official averages, mastery calculations, and readiness indicators.
          </span>
        </div>
      )}

      {/* Primary KPI Strip (6 Real Tiles) */}
      <div className="grid grid-cols-2 gap-3.5 md:grid-cols-3 xl:grid-cols-6">
        <div className="ve-obsidian-card rounded-2xl p-4">
          <div className="text-[11px] text-[#A6A198]">Overall Average</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-[#E2C98E] tabular-nums">
            {summary.overallAveragePct !== null ? (
              <AnimatedCounter value={summary.overallAveragePct} suffix="%" />
            ) : (
              '—'
            )}
          </div>
          <div className="mt-1 font-mono text-[10px] text-[#7D786F]">verified papers</div>
        </div>

        <div className="ve-obsidian-card rounded-2xl p-4">
          <div className="text-[11px] text-[#A6A198]">Completed Exams</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            <AnimatedCounter value={summary.totalExamsCompleted} />
          </div>
          <div className="mt-1 font-mono text-[10px] text-[#7D786F]">
            {summary.totalQuestionsAttempted} Qs graded
          </div>
        </div>

        <div className="ve-obsidian-card rounded-2xl p-4">
          <div className="text-[11px] text-[#A6A198]">Best Score</div>
          <div className="mt-1.5 flex items-center gap-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            {summary.bestScorePct !== null ? (
              <>
                <Award className="h-4 w-4 text-[#C5A15D]" />
                <AnimatedCounter value={summary.bestScorePct} suffix="%" />
              </>
            ) : (
              '—'
            )}
          </div>
          <div className="mt-1 font-mono text-[10px] text-[#7D786F]">peak percentage</div>
        </div>

        <div className="ve-obsidian-card rounded-2xl p-4">
          <div className="text-[11px] text-[#A6A198]">Score Trend</div>
          <div className="mt-1.5 flex items-center gap-1 font-mono text-2xl font-semibold tabular-nums">
            {summary.overallImprovementPct !== null ? (
              <span
                className={
                  summary.overallImprovementPct >= 0 ? 'text-[#4EA87C]' : 'text-[#F08C8C]'
                }
              >
                {summary.overallImprovementPct >= 0 ? '+' : ''}
                {summary.overallImprovementPct}%
              </span>
            ) : (
              <span className="text-[#7D786F]">—</span>
            )}
          </div>
          <div className="mt-1 font-mono text-[10px] text-[#7D786F]">
            {summary.totalExamsCompleted >= 2 ? 'first to latest' : 'need 2+ exams'}
          </div>
        </div>

        <div className="ve-obsidian-card rounded-2xl p-4">
          <div className="text-[11px] text-[#A6A198]">Lessons Completed</div>
          <div className="mt-1.5 flex items-baseline gap-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            <AnimatedCounter value={summary.totalLessonsCompleted} />
            <span className="text-xs font-normal text-[#A6A198]">/ {totalLessons}</span>
          </div>
          <div className="mt-1 font-mono text-[10px] text-[#C5A15D]">{lessonPct}% syllabus</div>
        </div>

        <div className="ve-obsidian-card rounded-2xl p-4">
          <div className="flex items-center gap-1 text-[11px] text-[#A6A198]">
            <Flame
              className={`h-3 w-3 ${
                consistency.currentStreakDays > 0 ? 'text-[#E2C98E]' : 'text-[#7D786F]'
              }`}
            />
            Study Streak
          </div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            <AnimatedCounter value={consistency.currentStreakDays} />
            <span className="ml-1 text-xs font-normal text-[#A6A198]">d</span>
          </div>
          <div className="mt-1 font-mono text-[10px] text-[#7D786F]">
            best: {consistency.longestStreakDays}d
          </div>
        </div>
      </div>

      {/* Empty State for Zero Verified Exams — still shows Study Consistency! */}
      {summary.totalExamsCompleted === 0 ? (
        <EmptyState
          icon={<BarChart3 className="h-5 w-5" />}
          title="No verified examination records yet"
          description="Sit your first server-graded JAMB, WAEC, or NECO CBT examination to unlock score trajectory charts, subject intelligence, topic mastery, and personalised weakness detection."
          actionLabel={boardExamSuggestions[0] ? `Start ${boardExamSuggestions[0].subject} CBT` : 'Start Mathematics Mock'}
          onAction={() => onStartExam(boardExamSuggestions[0]?.id || 'exam-jamb-math-mock')}
        />
      ) : (
        <>
          {/* Score Trajectory + UTME Readiness Arc */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="ve-obsidian-card relative overflow-hidden rounded-3xl p-6 lg:col-span-8">
              <div className="pointer-events-none absolute inset-x-10 top-0 h-px ve-gold-hairline" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-semibold text-[#F5F2EA]">
                    Score Progression
                  </h2>
                  <p className="text-xs text-[#A6A198]">
                    Server-verified percentages across your chronological examination history
                  </p>
                </div>
                {summary.recentDeltaPct !== null && (
                  <span
                    className={`inline-flex items-center gap-1 font-mono text-xs ${
                      summary.recentDeltaPct >= 0 ? 'text-[#4EA87C]' : 'text-[#F08C8C]'
                    }`}
                  >
                    {summary.recentDeltaPct >= 0 ? (
                      <TrendingUp className="h-3.5 w-3.5" />
                    ) : (
                      <TrendingDown className="h-3.5 w-3.5" />
                    )}
                    {summary.recentDeltaPct >= 0 ? '+' : ''}
                    {summary.recentDeltaPct}% vs previous
                  </span>
                )}
              </div>
              <div className="mt-5 h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={trendChart}>
                    <defs>
                      <linearGradient id="vePerfAreaGold" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#C5A15D" stopOpacity={0.34} />
                        <stop offset="100%" stopColor="#C5A15D" stopOpacity={0.01} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(245,242,234,0.06)" vertical={false} />
                    <XAxis dataKey="attempt" tick={{ fontSize: 11, fill: '#A6A198' }} axisLine={false} tickLine={false} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#A6A198' }} axisLine={false} tickLine={false} />
                    <Tooltip
                      contentStyle={TOOLTIP_STYLE}
                      formatter={(val: unknown) => [`${val}%`, 'Score']}
                      labelFormatter={(_label, payload) => {
                        const row = payload?.[0]?.payload as { title?: string } | undefined;
                        return row?.title || '';
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="score"
                      stroke="#E2C98E"
                      strokeWidth={2.2}
                      fill="url(#vePerfAreaGold)"
                      dot={{ r: 4, fill: '#080808', stroke: '#E2C98E', strokeWidth: 2 }}
                      activeDot={{ r: 6, fill: '#E2C98E', stroke: '#080808', strokeWidth: 2 }}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="ve-obsidian-card flex flex-col justify-between rounded-3xl p-6 lg:col-span-4">
              <div>
                <h2 className="font-display text-base font-semibold text-[#F5F2EA]">
                  UTME Readiness Pace
                </h2>
                <p className="mt-0.5 text-xs text-[#A6A198]">
                  Projected pace from verified CBT average (not a guaranteed exam score)
                </p>
              </div>
              <div className="my-4">
                <ReadinessArcGauge
                  avgPercent={summary.overallAveragePct ?? 0}
                  targetScore={targetScore}
                  attemptsCount={summary.totalExamsCompleted}
                />
              </div>
              <div className="flex items-center justify-between border-t border-white/[0.07] pt-3 text-xs">
                <span className="text-[#A6A198]">Accuracy</span>
                <span className="font-mono text-[#F5F2EA] tabular-nums">
                  {summary.totalCorrect} right · {summary.totalIncorrect} wrong · {summary.totalUnanswered} skipped
                </span>
              </div>
            </div>
          </div>

          {/* Subject Intelligence */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-7">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-semibold text-[#F5F2EA]">
                    Subject Intelligence
                  </h2>
                  <p className="text-xs text-[#A6A198]">
                    Aggregated across single-subject drills and multi-subject mock breakdowns
                  </p>
                </div>
              </div>
              {subjectIntelligence.items.length > 0 ? (
                <div className="mt-5 h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={subjectIntelligence.items}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(245,242,234,0.06)" vertical={false} />
                      <XAxis dataKey="subject" tick={{ fontSize: 11, fill: '#A6A198' }} axisLine={false} tickLine={false} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#A6A198' }} axisLine={false} tickLine={false} />
                      <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(val: unknown) => [`${val}%`, 'Average']} />
                      <Bar dataKey="averagePercent" fill="#C5A15D" radius={[8, 8, 0, 0]} maxBarSize={48} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="mt-4 text-xs text-[#A6A198]">
                  Complete a subject-specific exam or multi-subject mock to populate subject charts.
                </p>
              )}
            </div>

            <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5">
              <h2 className="font-display text-base font-semibold text-[#F5F2EA]">
                Subject Readiness &amp; Trends
              </h2>
              <div className="mt-4 max-h-72 space-y-2.5 overflow-y-auto pr-1">
                {subjectIntelligence.items.map((sub) => {
                  const badge = MASTERY_STYLES[sub.status];
                  return (
                    <div
                      key={sub.subject}
                      className="ve-obsidian-panel flex items-center justify-between gap-3 rounded-2xl px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-[#F5F2EA]">{sub.subject}</p>
                        <p className="mt-0.5 font-mono text-[10px] text-[#A6A198]">
                          {sub.attemptsCount} attempt{sub.attemptsCount !== 1 ? 's' : ''} · {sub.correctCount}/{sub.questionsAttempted} Qs
                          {sub.trend === 'improving' && (
                            <span className="ml-1.5 text-[#4EA87C]">+{sub.trendDelta}%</span>
                          )}
                          {sub.trend === 'declining' && (
                            <span className="ml-1.5 text-[#F08C8C]">{sub.trendDelta}%</span>
                          )}
                        </p>
                        <p className={`mt-0.5 font-mono text-[10px] uppercase ${badge.className}`}>
                          {badge.label}
                        </p>
                      </div>
                      <RadialProgressRing percent={sub.averagePercent} size={46} strokeWidth={3.5} />
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Topic-Level Mastery Engine */}
          <div className="ve-obsidian-card rounded-3xl p-6 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-[#F5F2EA]">
                  Topic-Level Mastery Matrix
                </h2>
                <p className="text-xs text-[#A6A198]">
                  Topics with fewer than {MIN_QUESTIONS_FOR_MASTERY} graded questions are labeled{' '}
                  <span className="text-[#F5F2EA]">Insufficient Data</span> instead of guessing mastery.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(['all', 'weak', 'developing', 'mastered', 'insufficient_data'] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTopicFilter(key)}
                    className={`rounded-full border px-3 py-1 font-mono text-[10px] uppercase cursor-pointer ${
                      topicFilter === key
                        ? 'border-[#C5A15D] bg-[#C5A15D]/15 text-[#E2C98E]'
                        : 'border-white/[0.08] bg-[#141414] text-[#A6A198] hover:text-[#F5F2EA]'
                    }`}
                  >
                    {key === 'insufficient_data' ? 'Needs Data' : key}
                  </button>
                ))}
              </div>
            </div>

            {filteredTopics.length === 0 ? (
              <p className="rounded-2xl border border-white/[0.06] bg-[#121212] p-6 text-center text-xs text-[#A6A198]">
                No topics match this mastery filter yet.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-white/[0.07]">
                <table className="w-full min-w-[680px] text-left text-xs">
                  <thead className="border-b border-white/[0.07] bg-[#141414] font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
                    <tr>
                      <th className="px-4 py-2.5">Topic &amp; Subject</th>
                      <th className="px-4 py-2.5">Questions</th>
                      <th className="px-4 py-2.5">Mastery</th>
                      <th className="px-4 py-2.5">Progression</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Linked Lesson</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05] bg-[#0F0F0F]">
                    {filteredTopics.map((t) => {
                      const style = MASTERY_STYLES[t.status];
                      const primaryLesson = t.linkedLessons[0];
                      return (
                        <tr key={t.key} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-3">
                            <p className="font-medium text-[#F5F2EA]">{t.topic}</p>
                            <p className="text-[11px] text-[#7D786F]">{t.subject}</p>
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums text-[#D8D1C2]">
                            {t.correctCount} right / {t.incorrectCount} missed{' '}
                            <span className="text-[#7D786F]">({t.questionsAttempted} total)</span>
                          </td>
                          <td className="px-4 py-3 font-mono font-semibold tabular-nums text-[#E2C98E]">
                            {t.status === 'insufficient_data' || t.percentage === null
                              ? `${t.percentage ?? 0}%*`
                              : `${t.percentage}%`}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px]">
                            {t.improvementDelta !== null ? (
                              <span
                                className={
                                  t.improvementDelta >= 0 ? 'text-[#4EA87C]' : 'text-[#F08C8C]'
                                }
                              >
                                {t.improvementDelta >= 0 ? '+' : ''}
                                {t.improvementDelta}% ({t.attemptsCount}x)
                              </span>
                            ) : (
                              <span className="text-[#7D786F]">1st record</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <span className={`font-mono text-[10px] uppercase ${style.className}`}>
                              {style.label}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {primaryLesson && onOpenLesson ? (
                              <button
                                type="button"
                                onClick={() => onOpenLesson(primaryLesson.courseId, primaryLesson.lessonId)}
                                className="inline-flex items-center gap-1 text-xs text-[#E2C98E] hover:underline cursor-pointer"
                              >
                                <BookOpen className="h-3.5 w-3.5" />
                                <span className="max-w-[160px] truncate">{primaryLesson.title}</span>
                              </button>
                            ) : (
                              <span className="text-[11px] text-[#7D786F]">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* Study Consistency (Real Timestamps — Shown Even Before First Exam!) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-7 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F5F2EA]">
                7-Day Study Consistency
              </h2>
              <p className="text-xs text-[#A6A198]">{consistency.studyDayDefinition}</p>
            </div>
            <span className="font-mono text-xs text-[#E2C98E] tabular-nums">
              {consistency.consistencyRatePct}% active week
            </span>
          </div>

          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={consistency.sevenDayActivity}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(245,242,234,0.06)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#A6A198' }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#7D786F' }} axisLine={false} tickLine={false} width={24} />
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Bar dataKey="lessonsCount" name="Lessons" stackId="a" fill="#C5A15D" radius={[0, 0, 0, 0]} />
                <Bar dataKey="examsCount" name="Exams" stackId="a" fill="#4EA87C" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="grid grid-cols-3 gap-3 border-t border-white/[0.07] pt-3.5 text-xs">
            <div>
              <p className="text-[#7D786F]">Active days (7d)</p>
              <p className="font-mono text-sm font-semibold text-[#F5F2EA]">{consistency.activeDaysLast7} / 7</p>
            </div>
            <div>
              <p className="text-[#7D786F]">Weekly lessons</p>
              <p className="font-mono text-sm font-semibold text-[#E2C98E]">{consistency.weeklyLessonsCount}</p>
            </div>
            <div>
              <p className="text-[#7D786F]">Weekly exams</p>
              <p className="font-mono text-sm font-semibold text-[#4EA87C]">{consistency.weeklyExamsCount}</p>
            </div>
          </div>
        </div>

        {/* Personalised Learning Recommendations */}
        <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5 space-y-4">
          <div className="flex items-center gap-2">
            <Lightbulb className="h-4 w-4 text-[#C5A15D]" />
            <h2 className="font-display text-base font-semibold text-[#F5F2EA]">
              Personalised Recommendations
            </h2>
          </div>

          {recommendations.length === 0 ? (
            <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#121212] p-4 text-xs text-[#A6A198]">
              <p>Complete lessons or sit a timed examination to unlock evidence-based recommendations linked to specific courses and papers.</p>
              <button
                type="button"
                onClick={onGoToLessons}
                className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium cursor-pointer"
              >
                Explore Video Lessons
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {recommendations.map((rec) => (
                <div
                  key={rec.id}
                  className="rounded-2xl border border-white/[0.07] bg-[#121212] p-3.5 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span
                        className={`font-mono text-[9px] uppercase tracking-wider ${
                          rec.priority === 'high'
                            ? 'text-[#F08C8C]'
                            : rec.priority === 'medium'
                              ? 'text-[#E2C98E]'
                              : 'text-[#A6A198]'
                        }`}
                      >
                        {rec.priority} priority
                      </span>
                      <p className="mt-0.5 text-xs font-semibold text-[#F5F2EA]">{rec.title}</p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-[#A6A198]">{rec.reason}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (rec.targetType === 'lesson' && rec.courseId && onOpenLesson) {
                          onOpenLesson(rec.courseId, rec.targetId);
                        } else if (rec.targetType === 'exam') {
                          onStartExam(rec.targetId);
                        } else if (rec.targetType === 'review' && onOpenResults) {
                          onOpenResults();
                        } else {
                          onGoToLessons();
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#E2C98E] hover:underline cursor-pointer"
                    >
                      {rec.actionLabel}
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Intelligent Weakness Detection Summary */}
      <div className="ve-obsidian-card rounded-3xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-display text-base font-semibold text-[#F5F2EA]">
            <AlertTriangle className="h-4 w-4 text-[#D9A44A]" />
            Weakness Detection &amp; Practice Coverage
          </div>
          {onOpenTutor && (
            <button
              type="button"
              onClick={onOpenTutor}
              className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
            >
              <MessageSquare className="h-3.5 w-3.5 text-[#C5A15D]" />
              Ask AI Tutor
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-2xl border border-white/[0.07] bg-[#121212] p-4 space-y-2">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#F08C8C]">
              Repeated Mistakes &amp; Weak Topics
            </p>
            {weaknesses.frequentlyMissedTopics.length === 0 ? (
              <p className="text-xs text-[#7D786F]">
                No sufficiently-evidenced weak topics flagged yet.
              </p>
            ) : (
              <ul className="space-y-1.5 text-xs text-[#D8D1C2]">
                {weaknesses.frequentlyMissedTopics.slice(0, 5).map((t) => (
                  <li key={t.key} className="flex justify-between gap-2">
                    <span className="truncate">{t.topic}</span>
                    <span className="font-mono text-[#F08C8C]">{t.percentage}%</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-2xl border border-white/[0.07] bg-[#121212] p-4 space-y-2">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#D9A44A]">
              Declining Subjects
            </p>
            {weaknesses.decliningSubjects.length === 0 ? (
              <p className="text-xs text-[#7D786F]">
                No declining subject trajectories detected.
              </p>
            ) : (
              <ul className="space-y-1.5 text-xs text-[#D8D1C2]">
                {weaknesses.decliningSubjects.map((s) => (
                  <li key={s.subject} className="flex justify-between gap-2">
                    <span className="truncate">{s.subject}</span>
                    <span className="font-mono text-[#F08C8C]">{s.trendDelta}%</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-2xl border border-white/[0.07] bg-[#121212] p-4 space-y-2">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
              Insufficient Practice Subjects
            </p>
            {weaknesses.insufficientPracticeSubjects.length === 0 ? (
              <p className="text-xs text-[#4EA87C]">All active exam subjects have baseline coverage.</p>
            ) : (
              <div className="space-y-1.5 text-xs text-[#D8D1C2]">
                {weaknesses.insufficientPracticeSubjects.slice(0, 5).map((subj) => {
                  const matched = exams.find(
                    (e) => e.isPublished !== false && e.subject.toLowerCase() === subj.toLowerCase(),
                  );
                  return (
                    <div key={subj} className="flex items-center justify-between gap-2">
                      <span className="truncate">{subj}</span>
                      {matched && (
                        <button
                          type="button"
                          onClick={() => onStartExam(matched.id)}
                          className="inline-flex items-center gap-1 font-mono text-[10px] text-[#E2C98E] hover:underline cursor-pointer"
                        >
                          <ClipboardCheck className="h-3 w-3" /> Start
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Board-Filtered Exam Practice Shortcuts */}
      {selectedBoard !== 'ALL' && boardExamSuggestions.length > 0 && (
        <div className="ve-obsidian-card rounded-3xl p-5 space-y-3">
          <p className="font-mono text-[10px] uppercase tracking-wider text-[#C5A15D]">
            Available {selectedBoard} Examinations
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {boardExamSuggestions.map((ex) => (
              <div
                key={ex.id}
                className="flex items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#141414] px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-[#F5F2EA]">{ex.title}</p>
                  <p className="font-mono text-[10px] text-[#A6A198]">
                    {ex.subject} · {ex.questionCount} Qs · {ex.durationMinutes} min
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onStartExam(ex.id)}
                  className="ve-btn-gold shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
                >
                  Start
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
