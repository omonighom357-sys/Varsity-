import React, { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  RotateCcw,
  Search,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ApiHttpError, ApiResponseParseError, parseApiJsonResponse } from '../lib/apiClient';
import { formatDateShort, formatDuration } from '../lib/db';
import { getAuthHeaders } from '../lib/firebase';
import type { ExamAttemptRecord, Examination, GradedQuestionDetail } from '../types';

interface ExamHistoryViewProps {
  attempts: ExamAttemptRecord[];
  exams: Examination[];
  onStartExam: (examId: string) => void;
  onGoToLessons: () => void;
}

interface ServerReviewPayload {
  attemptId: string;
  negativeMarking?: boolean;
  showExplanations?: boolean;
  details: GradedQuestionDetail[];
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E'];

export const ExamHistoryView: React.FC<ExamHistoryViewProps> = ({
  attempts,
  exams,
  onStartExam,
  onGoToLessons,
}) => {
  const [search, setSearch] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('All');
  const [expandedAttemptId, setExpandedAttemptId] = useState<string | null>(
    attempts[0]?.id ?? null,
  );
  const [showReviewFor, setShowReviewFor] = useState<Record<string, boolean>>({});
  const [reviewData, setReviewData] = useState<Record<string, ServerReviewPayload>>({});
  const [reviewLoading, setReviewLoading] = useState<Record<string, boolean>>({});
  const [reviewErrors, setReviewErrors] = useState<Record<string, string>>({});

  const loadServerReview = useCallback(async (attemptId: string) => {
    setReviewLoading((prev) => ({ ...prev, [attemptId]: true }));
    setReviewErrors((prev) => ({ ...prev, [attemptId]: '' }));
    try {
      const headers = await getAuthHeaders();
      const endpoint = `/api/exams/attempts/${encodeURIComponent(attemptId)}/review`;
      const res = await fetch(endpoint, { headers });
      const data = await parseApiJsonResponse<ServerReviewPayload>(res, endpoint);
      if (Array.isArray(data?.details)) {
        setReviewData((prev) => ({ ...prev, [attemptId]: data }));
      }
    } catch (err) {
      let msg = 'Network error retrieving review details from the server.';
      if (err instanceof ApiHttpError) {
        msg =
          err.status === 404
            ? 'Detailed review is unavailable for this legacy attempt. Summary diagnostics remain preserved above.'
            : err.message || 'Unable to load examination review from the server.';
      } else if (err instanceof ApiResponseParseError) {
        msg = err.message;
      }
      setReviewErrors((prev) => ({
        ...prev,
        [attemptId]: msg,
      }));
    } finally {
      setReviewLoading((prev) => ({ ...prev, [attemptId]: false }));
    }
  }, []);

  const toggleReview = useCallback(
    (attemptId: string) => {
      setShowReviewFor((prev) => {
        const nextOpen = !prev[attemptId];
        if (nextOpen && !reviewData[attemptId] && !reviewLoading[attemptId]) {
          void loadServerReview(attemptId);
        }
        return { ...prev, [attemptId]: nextOpen };
      });
    },
    [reviewData, reviewLoading, loadServerReview],
  );

  const subjects = useMemo(() => {
    const set = new Set<string>(['All']);
    attempts.forEach((a) => {
      if (a.subject) set.add(a.subject);
    });
    return Array.from(set);
  }, [attempts]);

  const filteredAttempts = useMemo(() => {
    return attempts.filter((a) => {
      const matchSubject = subjectFilter === 'All' || a.subject === subjectFilter;
      const q = search.trim().toLowerCase();
      const matchSearch =
        !q || `${a.examTitle} ${a.subject}`.toLowerCase().includes(q);
      return matchSubject && matchSearch;
    });
  }, [attempts, search, subjectFilter]);

  const verifiedAttempts = useMemo(
    () => attempts.filter((a) => a.isServerVerified === true),
    [attempts],
  );
  const unverifiedCount = attempts.length - verifiedAttempts.length;

  // Map each verified attempt ID to score delta vs its immediately preceding verified attempt
  const attemptDeltaMap = useMemo(() => {
    const map = new Map<string, number | null>();
    for (let i = 0; i < verifiedAttempts.length; i += 1) {
      const curr = verifiedAttempts[i];
      const prev = verifiedAttempts[i + 1]; // list is newest-first
      map.set(curr.id, prev ? curr.percentage - prev.percentage : null);
    }
    return map;
  }, [verifiedAttempts]);

  const stats = useMemo(() => {
    if (verifiedAttempts.length === 0) {
      return { best: 0, avg: 0, delta: 0, recurringWeak: [] as Array<{ topic: string; count: number }> };
    }
    const best = Math.max(...verifiedAttempts.map((a) => a.percentage));
    const avg = Math.round(
      verifiedAttempts.reduce((sum, a) => sum + a.percentage, 0) / verifiedAttempts.length,
    );
    const delta =
      verifiedAttempts.length >= 2 ? verifiedAttempts[0].percentage - verifiedAttempts[1].percentage : 0;

    const weakCount: Record<string, number> = {};
    verifiedAttempts.forEach((a) => {
      (a.weakTopics || []).forEach((t) => {
        weakCount[t] = (weakCount[t] || 0) + 1;
      });
    });
    const recurringWeak = Object.entries(weakCount)
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);

    return { best, avg, delta, recurringWeak };
  }, [verifiedAttempts]);

  const chartData = useMemo(() => {
    return [...verifiedAttempts]
      .reverse()
      .slice(-12)
      .map((a, idx) => ({
        name: `#${idx + 1}`,
        label: a.examTitle,
        percentage: a.percentage,
        date: formatDateShort(a.submittedAt),
      }));
  }, [verifiedAttempts]);

  const examExists = useMemo(() => new Set(exams.map((e) => e.id)), [exams]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#E2C98E]">
            Examination Archive
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold text-[#F5F2EA]">
            Examination History &amp; Review
          </h1>
          <p className="mt-1 text-sm text-[#A6A198]">
            Track progress across attempts, inspect topic diagnostics, and retrieve server-marked explanations on any device.
          </p>
        </div>
      </div>

      {unverifiedCount > 0 && (
        <div className="rounded-2xl border border-[#D9A44A]/35 bg-[#241C0F] px-4 py-3 text-xs text-[#F2D399]">
          <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5 text-[#D9A44A]" />
          {unverifiedCount} legacy or unverified client-created record{unverifiedCount > 1 ? 's are' : ' is'} shown below for continuity but excluded from official averages and progression charts.
        </div>
      )}

      {/* KPI Strip (Server-Verified Only) */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="ve-obsidian-card rounded-2xl p-5">
          <div className="font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
            Verified Attempts
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            {verifiedAttempts.length}
          </div>
          <div className="mt-1 text-xs text-[#A6A198]">Authoritative papers</div>
        </div>
        <div className="ve-obsidian-card rounded-2xl p-5">
          <div className="font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
            Best Score
          </div>
          <div className="mt-2 flex items-center gap-2 font-mono text-2xl font-semibold text-[#E2C98E] tabular-nums">
            <Award className="h-5 w-5 text-[#C5A15D]" />
            {verifiedAttempts.length > 0 ? `${stats.best}%` : '—'}
          </div>
          <div className="mt-1 text-xs text-[#A6A198]">Peak verified percentage</div>
        </div>
        <div className="ve-obsidian-card rounded-2xl p-5">
          <div className="font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
            Average Score
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            {verifiedAttempts.length > 0 ? `${stats.avg}%` : '—'}
          </div>
          <div className="mt-1 flex items-center gap-1 text-xs">
            {verifiedAttempts.length >= 2 ? (
              stats.delta >= 0 ? (
                <span className="inline-flex items-center gap-1 text-[#4EA87C]">
                  <TrendingUp className="h-3.5 w-3.5" />+{stats.delta}% vs previous
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[#F08C8C]">
                  <TrendingDown className="h-3.5 w-3.5" />
                  {stats.delta}% vs previous
                </span>
              )
            ) : (
              <span className="text-[#A6A198]">Complete 2+ verified attempts</span>
            )}
          </div>
        </div>
        <div className="ve-obsidian-card rounded-2xl p-5">
          <div className="font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
            Weak Topics
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-[#D9A44A] tabular-nums">
            {stats.recurringWeak.length}
          </div>
          <div className="mt-1 text-xs text-[#A6A198]">Topics below 60% mastery</div>
        </div>
      </div>

      {/* Score Trend & Recurring Weak Topics (Verified Only) */}
      {verifiedAttempts.length > 0 && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="ve-obsidian-card rounded-2xl p-5 lg:col-span-8">
            <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">
              Score progression across attempts
            </h2>
            <div className="mt-4 h-56">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="veGoldHistoryGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#C5A15D" stopOpacity={0.4} />
                      <stop offset="95%" stopColor="#C5A15D" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                  <XAxis dataKey="name" stroke="#A6A198" fontSize={11} />
                  <YAxis domain={[0, 100]} stroke="#A6A198" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#141414',
                      border: '1px solid rgba(255,255,255,0.12)',
                      borderRadius: '12px',
                      fontSize: '12px',
                      color: '#F5F2EA',
                    }}
                    formatter={(val: unknown) => [`${val}%`, 'Score']}
                    labelFormatter={(_label, payload) => {
                      const row = payload?.[0]?.payload as { label?: string; date?: string } | undefined;
                      return row ? `${row.label} (${row.date})` : '';
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="percentage"
                    stroke="#E2C98E"
                    strokeWidth={2}
                    fill="url(#veGoldHistoryGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="ve-obsidian-card rounded-2xl p-5 lg:col-span-4">
            <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">
              Recurring weak topics
            </h2>
            {stats.recurringWeak.length > 0 ? (
              <div className="mt-4 space-y-2.5">
                {stats.recurringWeak.map((item) => (
                  <div
                    key={item.topic}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[#D9A44A]/30 bg-[#2A2112] px-3.5 py-2.5 text-xs"
                  >
                    <span className="truncate font-medium text-[#F2D399]">{item.topic}</span>
                    <span className="font-mono text-[11px] text-[#D8C299] shrink-0">
                      {item.count}×
                    </span>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={onGoToLessons}
                  className="ve-btn-ghost mt-2 w-full rounded-full py-2 text-xs font-medium cursor-pointer"
                >
                  Revise with Video Lessons
                </button>
              </div>
            ) : (
              <p className="mt-4 text-xs leading-relaxed text-[#A6A198]">
                No recurring weak topics flagged yet. Keep completing timed papers to uncover targeted revision areas.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Search & Subject Filters */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-[#A6A198]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by examination title or subject..."
            className="w-full ve-input rounded-full py-2 pl-10 pr-4 text-sm"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {subjects.map((sub) => (
            <button
              key={sub}
              type="button"
              onClick={() => setSubjectFilter(sub)}
              className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                subjectFilter === sub
                  ? 'border-[#C5A15D] bg-[#C5A15D] text-[#080808]'
                  : 'border-white/[0.08] bg-[#141414] text-[#A6A198] hover:text-[#F5F2EA]'
              }`}
            >
              {sub}
            </button>
          ))}
        </div>
      </div>

      {/* Expandable Attempts List */}
      <div className="space-y-3">
        {filteredAttempts.map((a) => {
          const isExpanded = expandedAttemptId === a.id;
          const serverReview = reviewData[a.id];
          const isLoadingReview = Boolean(reviewLoading[a.id]);
          const reviewError = reviewErrors[a.id];
          const reviewOpen = Boolean(showReviewFor[a.id]);
          return (
            <div key={a.id} className="ve-obsidian-card overflow-hidden rounded-2xl">
              <button
                type="button"
                onClick={() =>
                  setExpandedAttemptId((prev) => (prev === a.id ? null : a.id))
                }
                className="flex w-full flex-wrap items-center justify-between gap-4 p-5 text-left transition-colors hover:bg-[#191919]/60 cursor-pointer"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">
                    <span>{a.subject}</span>
                    <span className="text-[#A6A198]">· {formatDateShort(a.submittedAt)}</span>
                    {a.isServerVerified ? (
                      <span className="text-[#4EA87C]">· Server-Verified</span>
                    ) : (
                      <span className="text-[#D9A44A]">· Unverified / Legacy</span>
                    )}
                    {a.isServerVerified && attemptDeltaMap.get(a.id) !== null && attemptDeltaMap.get(a.id) !== undefined && (
                      <span
                        className={
                          (attemptDeltaMap.get(a.id) ?? 0) >= 0 ? 'text-[#4EA87C]' : 'text-[#F08C8C]'
                        }
                      >
                        · {(attemptDeltaMap.get(a.id) ?? 0) >= 0 ? '+' : ''}
                        {attemptDeltaMap.get(a.id)}% vs prev
                      </span>
                    )}
                  </div>
                  <h3 className="mt-1 font-display text-base font-semibold text-[#F5F2EA] truncate">
                    {a.examTitle}
                  </h3>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 font-mono text-xs text-[#A6A198] tabular-nums">
                    <span>
                      {a.score}/{a.maxScore} marks
                    </span>
                    <span className="text-[#4EA87C]">{a.correctCount} correct</span>
                    <span className="text-[#D66363]">{a.incorrectCount} wrong</span>
                    <span>{a.unansweredCount} skipped</span>
                    {typeof a.durationUsedSeconds === 'number' && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {formatDuration(a.durationUsedSeconds)}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <span
                    className={`font-mono text-xl font-semibold tabular-nums ${
                      a.percentage >= 70
                        ? 'text-[#4EA87C]'
                        : a.percentage >= 50
                          ? 'text-[#E2C98E]'
                          : 'text-[#F08C8C]'
                    }`}
                  >
                    {a.percentage}%
                  </span>
                  {isExpanded ? (
                    <ChevronUp className="h-4 w-4 text-[#A6A198]" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-[#A6A198]" />
                  )}
                </div>
              </button>

              {isExpanded && (
                <div className="border-t border-white/[0.08] bg-[#141414]/60 p-5 space-y-5">
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                    <div>
                      <h4 className="font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
                        Subject breakdown
                      </h4>
                      {a.subjectBreakdown && a.subjectBreakdown.length > 0 ? (
                        <div className="mt-3 space-y-2.5">
                          {a.subjectBreakdown.map((sub) => (
                            <div key={sub.subject}>
                              <div className="flex justify-between text-xs text-[#D8D1C2]">
                                <span>{sub.subject}</span>
                                <span className="font-mono text-[#E2C98E] tabular-nums">
                                  {sub.correct}/{sub.total} ({sub.percentage}%)
                                </span>
                              </div>
                              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                                <div
                                  className="h-full rounded-full bg-gradient-to-r from-[#B48F4B] to-[#E2C98E]"
                                  style={{ width: `${sub.percentage}%` }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-2 text-xs text-[#A6A198]">
                          Subject breakdown was not recorded for this earlier attempt.
                        </p>
                      )}
                    </div>

                    <div>
                      <h4 className="font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
                        Topic diagnostics
                      </h4>
                      {a.topicBreakdown && a.topicBreakdown.length > 0 ? (
                        <div className="mt-3 divide-y divide-white/[0.06]">
                          {a.topicBreakdown.map((t) => (
                            <div
                              key={`${t.subject}-${t.topic}`}
                              className="flex items-center justify-between py-2 text-xs"
                            >
                              <span className="text-[#D8D1C2]">{t.topic}</span>
                              <span
                                className={`font-mono font-medium tabular-nums ${
                                  t.percentage < 60 ? 'text-[#D9A44A]' : 'text-[#4EA87C]'
                                }`}
                              >
                                {t.correct}/{t.total} ({t.percentage}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : a.weakTopics && a.weakTopics.length > 0 ? (
                        <div className="mt-3 rounded-xl border border-[#D9A44A]/30 bg-[#2A2112] p-3 text-xs text-[#F2D399]">
                          <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5" />
                          Weak topics: {a.weakTopics.join(' · ')}
                        </div>
                      ) : (
                        <p className="mt-2 text-xs text-[#A6A198]">
                          No topic weaknesses recorded for this attempt.
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    {examExists.has(a.examId) && (
                      <button
                        type="button"
                        onClick={() => onStartExam(a.examId)}
                        className="ve-btn-gold inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Retake Examination
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => toggleReview(a.id)}
                      className="ve-btn-ghost rounded-full px-4 py-2 text-xs font-medium cursor-pointer"
                    >
                      {reviewOpen ? 'Hide Explanations' : 'Review Explanations'}
                    </button>
                  </div>

                  {reviewOpen && (
                    <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-4">
                      {isLoadingReview ? (
                        <div className="flex items-center gap-2 py-3 text-xs text-[#A6A198]">
                          <div className="h-4 w-4 animate-spin rounded-full border-2 border-white/[0.12] border-t-[#C5A15D]" />
                          Loading server-verified review details...
                        </div>
                      ) : serverReview ? (
                        <div className="space-y-4">
                          {serverReview.showExplanations === false && (
                            <p className="rounded-xl border border-[#D9A44A]/35 bg-[#2A2112] px-3 py-2 text-xs text-[#F2D399]">
                              Explanations were disabled by the examiner for this paper.
                            </p>
                          )}
                          {serverReview.details.map((d, i) => (
                            <div
                              key={d.id}
                              className="border-b border-white/[0.06] pb-4 last:border-b-0 last:pb-0"
                            >
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="font-mono text-[#E2C98E]">
                                  Q{i + 1} · {d.topic}
                                </span>
                                <span
                                  className={`inline-flex items-center gap-1 font-medium ${
                                    d.isCorrect
                                      ? 'text-[#4EA87C]'
                                      : d.selectedIndex === null
                                        ? 'text-[#A6A198]'
                                        : 'text-[#D66363]'
                                  }`}
                                >
                                  {d.isCorrect ? (
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                  ) : (
                                    <XCircle className="h-3.5 w-3.5" />
                                  )}
                                  {d.selectedIndex === null
                                    ? 'Unanswered'
                                    : d.isCorrect
                                      ? 'Correct'
                                      : 'Incorrect'}{' '}
                                  ({d.marksAwarded > 0 ? `+${d.marksAwarded}` : d.marksAwarded}/{d.maxMarks})
                                </span>
                              </div>
                              <p className="mt-1.5 text-sm font-medium text-[#F5F2EA]">
                                {d.stem}
                              </p>
                              <p className="mt-1.5 text-xs text-[#A6A198]">
                                Correct answer:{' '}
                                <span className="font-medium text-[#A8E0C2]">
                                  {OPTION_LETTERS[d.correctIndex]}. {d.options[d.correctIndex]}
                                </span>
                                {d.selectedIndex !== null && !d.isCorrect && (
                                  <span className="ml-3 text-[#F5B4B4]">
                                    Your choice: {OPTION_LETTERS[d.selectedIndex]}.{' '}
                                    {d.options[d.selectedIndex]}
                                  </span>
                                )}
                              </p>
                              <p className="mt-2 rounded-xl border border-white/[0.06] bg-[#141414] p-2.5 text-xs text-[#A6A198]">
                                <span className="font-semibold text-[#E2C98E]">Explanation: </span>
                                {d.explanation}
                              </p>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs leading-relaxed text-[#A6A198]">
                          {reviewError ||
                            'Unable to retrieve detailed review for this attempt.'}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {filteredAttempts.length === 0 && (
          <div className="ve-obsidian-card rounded-2xl p-12 text-center">
            <p className="text-sm text-[#A6A198]">
              {attempts.length === 0
                ? 'No examination attempts recorded yet. Start a timed mock or practice drill to build your academic archive.'
                : 'No attempts match your current search or subject filter.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
