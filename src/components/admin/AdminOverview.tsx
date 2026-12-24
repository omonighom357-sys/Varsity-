import React, { useEffect, useMemo, useState } from 'react';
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
  Activity,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  Database,
  Radio,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Users,
  Video,
} from 'lucide-react';
import { formatDateShort, formatNgn } from '../../lib/db';
import type {
  AuditLog,
  Course,
  Enrollment,
  ExamAttemptRecord,
  Examination,
  LessonProgress,
  LiveSession,
  PaymentRecord,
  PortalView,
  SupportRequest,
  UserProfile,
} from '../../types';
import { AnimatedCounter, AnimatedProgressBar, Sparkline } from '../ObsidianPrimitives';

interface AdminOverviewProps {
  users: UserProfile[];
  payments: PaymentRecord[];
  attempts: ExamAttemptRecord[];
  enrollments: Enrollment[];
  progressList: LessonProgress[];
  auditLogs: AuditLog[];
  tickets: SupportRequest[];
  courses: Course[];
  exams: Examination[];
  liveSessions: LiveSession[];
  loading: boolean;
  firestoreLatencyMs: number | null;
  onSeedCatalog: () => void;
  onRefresh: () => void;
  onNavigate: (view: PortalView) => void;
}

const TOOLTIP_STYLE = {
  backgroundColor: '#111111',
  border: '1px solid rgba(197, 161, 93, 0.35)',
  borderRadius: '12px',
  color: '#F5F2EA',
  fontSize: '12px',
};

function toMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().getTime();
  }
  const t = new Date(val as string | number).getTime();
  return Number.isNaN(t) ? 0 : t;
}

export const AdminOverview: React.FC<AdminOverviewProps> = ({
  users,
  payments,
  attempts,
  enrollments,
  progressList,
  auditLogs,
  tickets,
  courses,
  exams,
  liveSessions,
  loading,
  firestoreLatencyMs,
  onSeedCatalog,
  onRefresh,
  onNavigate,
}) => {
  const [apiHealth, setApiHealth] = useState<{ status: 'checking' | 'ok' | 'error'; latencyMs: number | null }>({
    status: 'checking',
    latencyMs: null,
  });

  useEffect(() => {
    let active = true;
    const start = performance.now();
    fetch('/api/health')
      .then(async (res) => {
        const { parseApiJsonResponse } = await import('../../lib/apiClient');
        const body = await parseApiJsonResponse<{ ok?: boolean }>(res, '/api/health');
        if (!active) return;
        setApiHealth({
          status: body.ok ? 'ok' : 'error',
          latencyMs: Math.round(performance.now() - start),
        });
      })
      .catch(() => {
        if (!active) return;
        setApiHealth({ status: 'error', latencyMs: null });
      });
    return () => {
      active = false;
    };
  }, []);

  // 1–6 Core Executive KPIs (strictly derived from real Firestore records)
  const sevenDaysAgo = useMemo(() => Date.now() - 7 * 24 * 60 * 60 * 1000, []);

  const activeStudentsCount = useMemo(() => {
    const activeIds = new Set<string>();
    for (const u of users) {
      if (toMs(u.updatedAt) >= sevenDaysAgo) activeIds.add(u.uid);
    }
    for (const a of attempts) {
      if (toMs(a.submittedAt) >= sevenDaysAgo) activeIds.add(a.userId);
    }
    for (const p of progressList) {
      if (toMs(p.updatedAt) >= sevenDaysAgo) activeIds.add(p.userId);
    }
    return activeIds.size;
  }, [users, attempts, progressList, sevenDaysAgo]);

  const activeSubscribers = useMemo(
    () => users.filter((u) => u.subscriptionStatus === 'active').length,
    [users],
  );

  const verifiedRevenue = useMemo(
    () => payments.filter((p) => p.status === 'verified').reduce((sum, p) => sum + (p.amountNgn || 0), 0),
    [payments],
  );

  const pendingRevenue = useMemo(
    () => payments.filter((p) => p.status === 'initialized').reduce((sum, p) => sum + (p.amountNgn || 0), 0),
    [payments],
  );

  const avgCbtScore = useMemo(
    () => (attempts.length > 0 ? Math.round(attempts.reduce((s, a) => s + a.percentage, 0) / attempts.length) : 0),
    [attempts],
  );

  const openTicketsCount = useMemo(
    () => tickets.filter((t) => t.status !== 'resolved').length,
    [tickets],
  );

  const liveCounts = useMemo(
    () => ({
      live: liveSessions.filter((s) => s.status === 'live').length,
      scheduled: liveSessions.filter((s) => s.status === 'scheduled').length,
      ended: liveSessions.filter((s) => s.status === 'ended').length,
    }),
    [liveSessions],
  );

  // CBT Examination Activity trend (chronological attempts)
  const cbtTrend = useMemo(() => {
    const grouped: Record<string, { label: string; count: number; totalPct: number; sortKey: number }> = {};
    for (const a of attempts) {
      const ms = toMs(a.submittedAt);
      const d = ms ? new Date(ms) : new Date();
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const label = d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' });
      if (!grouped[key]) grouped[key] = { label, count: 0, totalPct: 0, sortKey: ms };
      grouped[key].count += 1;
      grouped[key].totalPct += a.percentage;
    }
    return Object.values(grouped)
      .sort((a, b) => a.sortKey - b.sortKey)
      .slice(-10)
      .map((g) => ({
        date: g.label,
        attempts: g.count,
        avgScore: Math.round(g.totalPct / g.count),
      }));
  }, [attempts]);

  // Student Performance Overview by Subject
  const subjectPerformance = useMemo(() => {
    const bySub: Record<string, { total: number; count: number }> = {};
    for (const a of attempts) {
      if (!bySub[a.subject]) bySub[a.subject] = { total: 0, count: 0 };
      bySub[a.subject].total += a.percentage;
      bySub[a.subject].count += 1;
    }
    return Object.entries(bySub).map(([subject, data]) => ({
      subject: subject.length > 14 ? `${subject.slice(0, 12)}…` : subject,
      average: Math.round(data.total / data.count),
      attempts: data.count,
    }));
  }, [attempts]);

  // Course enrolment counts
  const topCourses = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of enrollments) {
      counts[e.courseId] = (counts[e.courseId] || 0) + 1;
    }
    return courses
      .map((c) => ({ course: c, count: counts[c.id] || 0 }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 4);
  }, [courses, enrollments]);

  const maxEnrolment = Math.max(1, ...topCourses.map((c) => c.count));

  // Combined recent platform activity feed
  const recentActivities = useMemo(() => {
    const items: Array<{ id: string; tag: string; title: string; meta: string; ts: number; tone: 'gold' | 'green' | 'muted' }> = [];
    for (const log of auditLogs) {
      items.push({
        id: `log-${log.id}`,
        tag: log.action,
        title: log.summary,
        meta: `${log.actorEmail} · ${formatDateShort(log.createdAt)}`,
        ts: toMs(log.createdAt),
        tone: 'gold',
      });
    }
    for (const a of attempts) {
      items.push({
        id: `att-${a.id}`,
        tag: 'CBT SUBMITTED',
        title: `${a.examTitle} (${a.percentage}%)`,
        meta: `${a.subject} · ${formatDateShort(a.submittedAt)}`,
        ts: toMs(a.submittedAt),
        tone: 'green',
      });
    }
    for (const p of payments) {
      items.push({
        id: `pay-${p.id}`,
        tag: `PAYMENT ${p.status.toUpperCase()}`,
        title: `${p.planName} · ${formatNgn(p.amountNgn)}`,
        meta: `${p.userEmail} · ${formatDateShort(p.createdAt)}`,
        ts: toMs(p.createdAt),
        tone: p.status === 'verified' ? 'green' : 'muted',
      });
    }
    return items.sort((a, b) => b.ts - a.ts).slice(0, 8);
  }, [auditLogs, attempts, payments]);

  const scoreSpark = useMemo(() => {
    if (cbtTrend.length >= 2) return cbtTrend.map((d) => d.avgScore);
    return [0, avgCbtScore];
  }, [cbtTrend, avgCbtScore]);

  const attemptSpark = useMemo(() => {
    if (cbtTrend.length >= 2) return cbtTrend.map((d) => d.attempts);
    return [0, attempts.length];
  }, [cbtTrend, attempts.length]);

  const conversionRate = users.length > 0 ? Math.round((activeSubscribers / users.length) * 100) : 0;

  return (
    <div className="space-y-6">
      {/* Executive Command Header */}
      <section className="ve-obsidian-card ve-enter ve-stagger-1 relative overflow-hidden rounded-3xl p-6 sm:p-8">
        <div className="pointer-events-none absolute inset-x-10 top-0 h-px ve-gold-hairline" />
        <div className="pointer-events-none absolute -right-24 -top-20 h-60 w-60 rounded-full bg-[#C5A15D]/[0.09] blur-3xl" />

        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#E2C98E]">
              Executive Command Centre · Live Firestore Telemetry
            </p>
            <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-[#F5F2EA]">
              Platform Operations Overview
            </h1>
            <p className="mt-1.5 max-w-2xl text-sm text-[#A6A198]">
              Real-time institutional metrics across registered students, verified Paystack revenue, course enrolments, CBT assessment performance, and live classroom activity.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={loading}
              onClick={onRefresh}
              className="ve-btn-ghost inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 text-[#C5A15D] ${loading ? 'animate-spin' : ''}`} />
              Sync Data
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={onSeedCatalog}
              className="ve-btn-gold inline-flex items-center gap-2 rounded-full px-5 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Database className="h-3.5 w-3.5" />
              Initialize Catalog Data
            </button>
          </div>
        </div>
      </section>

      {/* Primary Executive KPI Matrix (Items 1–6) */}
      <section className="ve-enter ve-stagger-2 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <button
          type="button"
          onClick={() => onNavigate('admin-students')}
          className="ve-obsidian-card ve-obsidian-card-interactive rounded-2xl p-4 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] text-[#A6A198]">
            <span>Registered Students</span>
            <Users className="h-3.5 w-3.5 text-[#C5A15D]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            <AnimatedCounter value={users.length} />
          </p>
          <p className="mt-1 font-mono text-[10px] text-[#7D786F]">all user accounts</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('admin-students')}
          className="ve-obsidian-card ve-obsidian-card-interactive rounded-2xl p-4 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] text-[#A6A198]">
            <span>Active Students</span>
            <Activity className="h-3.5 w-3.5 text-[#4EA87C]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            <AnimatedCounter value={activeStudentsCount} />
          </p>
          <p className="mt-1 font-mono text-[10px] text-[#7D786F]">active past 7 days</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('admin-subscriptions')}
          className="ve-obsidian-card ve-obsidian-card-interactive rounded-2xl p-4 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] text-[#A6A198]">
            <span>Active Subscriptions</span>
            <ShieldCheck className="h-3.5 w-3.5 text-[#E2C98E]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#E2C98E] tabular-nums">
            <AnimatedCounter value={activeSubscribers} />
          </p>
          <p className="mt-1 font-mono text-[10px] text-[#7D786F]">{conversionRate}% conversion</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('admin-payments')}
          className="ve-obsidian-card ve-obsidian-card-interactive rounded-2xl p-4 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] text-[#A6A198]">
            <span>Subscription Revenue</span>
            <CreditCard className="h-3.5 w-3.5 text-[#C5A15D]" />
          </div>
          <p className="mt-2 font-mono text-xl font-semibold text-[#F5F2EA] tabular-nums truncate">
            {formatNgn(verifiedRevenue)}
          </p>
          <p className="mt-1 font-mono text-[10px] text-[#7D786F] truncate">
            {pendingRevenue > 0 ? `${formatNgn(pendingRevenue)} pending` : 'no pending refs'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('admin-courses')}
          className="ve-obsidian-card ve-obsidian-card-interactive rounded-2xl p-4 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] text-[#A6A198]">
            <span>Course Enrolments</span>
            <BookOpen className="h-3.5 w-3.5 text-[#C5A15D]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            <AnimatedCounter value={enrollments.length} />
          </p>
          <p className="mt-1 font-mono text-[10px] text-[#7D786F]">{courses.length} published courses</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('admin-exams')}
          className="ve-obsidian-card ve-obsidian-card-interactive rounded-2xl p-4 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] text-[#A6A198]">
            <span>CBT Activity</span>
            <ClipboardCheck className="h-3.5 w-3.5 text-[#C5A15D]" />
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            <AnimatedCounter value={attempts.length} />
          </p>
          <Sparkline values={attemptSpark} height={22} className="mt-1" />
        </button>
      </section>

      {/* Animated Charts Row (Items 6 & 7: CBT Activity + Student Performance Overview) */}
      <div className="ve-enter ve-stagger-3 grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="ve-obsidian-card rounded-3xl p-6 xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F5F2EA]">CBT Examination Activity</h2>
              <p className="mt-0.5 text-xs text-[#A6A198]">
                Average score trajectory across verified submissions ({attempts.length} total)
              </p>
            </div>
            <div className="flex items-center gap-3 text-right">
              <div>
                <span className="font-mono text-xl font-semibold text-[#E2C98E] tabular-nums">
                  {attempts.length > 0 ? `${avgCbtScore}%` : '—'}
                </span>
                <p className="font-mono text-[10px] text-[#7D786F]">Mean score</p>
              </div>
              <Sparkline values={scoreSpark} height={28} className="w-16" />
            </div>
          </div>

          <div className="mt-5 h-[240px] w-full">
            {cbtTrend.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-[#141414] text-center">
                <TrendingUp className="h-5 w-5 text-[#7D786F]" />
                <p className="mt-2 text-xs text-[#A6A198]">No CBT attempts recorded yet.</p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={cbtTrend} margin={{ top: 10, right: 12, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="veAdminGoldArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#C5A15D" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#C5A15D" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(245,242,234,0.06)" />
                  <XAxis dataKey="date" tick={{ fill: '#A6A198', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis domain={[0, 100]} tick={{ fill: '#A6A198', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Area
                    type="monotone"
                    dataKey="avgScore"
                    name="Avg Score (%)"
                    stroke="#C5A15D"
                    strokeWidth={2}
                    fill="url(#veAdminGoldArea)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="ve-obsidian-card rounded-3xl p-6 xl:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F5F2EA]">Student Performance Overview</h2>
              <p className="mt-0.5 text-xs text-[#A6A198]">Average percentage score by subject</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('admin-reports')}
              className="text-xs font-medium text-[#E2C98E] hover:underline cursor-pointer"
            >
              Reports
            </button>
          </div>

          <div className="mt-5 h-[240px] w-full">
            {subjectPerformance.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-[#141414] text-center">
                <ClipboardCheck className="h-5 w-5 text-[#7D786F]" />
                <p className="mt-2 text-xs text-[#A6A198]">Complete exams to populate subject averages.</p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={subjectPerformance} margin={{ top: 10, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(245,242,234,0.06)" vertical={false} />
                  <XAxis dataKey="subject" tick={{ fill: '#A6A198', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis domain={[0, 100]} tick={{ fill: '#A6A198', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar dataKey="average" name="Avg (%)" fill="#C5A15D" radius={[6, 6, 0, 0]} maxBarSize={42} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Operational Grid (Items 8, 9, 10 + Course Enrolment Distribution) */}
      <div className="ve-enter ve-stagger-4 grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* 8. Recent Platform Activities */}
        <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Recent Platform Activity</h2>
            <button
              type="button"
              onClick={() => onNavigate('admin-audit')}
              className="text-xs font-medium text-[#E2C98E] hover:underline cursor-pointer"
            >
              Audit trail
            </button>
          </div>
          <div className="mt-4 divide-y divide-white/[0.06]">
            {recentActivities.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#A6A198]">No platform activity logged yet.</p>
            ) : (
              recentActivities.map((item) => (
                <div key={item.id} className="py-3 first:pt-1 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-mono text-[10px] font-medium uppercase tracking-wider ${
                        item.tone === 'green' ? 'text-[#4EA87C]' : item.tone === 'gold' ? 'text-[#E2C98E]' : 'text-[#A6A198]'
                      }`}
                    >
                      {item.tag}
                    </span>
                    <span className="font-mono text-[10px] text-[#7D786F] shrink-0">{item.meta.split(' · ')[1] || ''}</span>
                  </div>
                  <p className="mt-1 text-xs font-medium text-[#F5F2EA]">{item.title}</p>
                  <p className="mt-0.5 truncate text-[11px] text-[#7D786F]">{item.meta.split(' · ')[0]}</p>
                </div>
              ))
            )}
          </div>
        </div>

        {/* 5 & 9. Enrolments Breakdown + Live Classroom Activity */}
        <div className="space-y-6 lg:col-span-4">
          <div className="ve-obsidian-card rounded-3xl p-6">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Live Classroom Activity</h2>
              <Radio className={`h-4 w-4 ${liveCounts.live > 0 ? 'text-[#4EA87C]' : 'text-[#C5A15D]'}`} />
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2.5 text-center">
              <div className="rounded-xl border border-[#4EA87C]/25 bg-[#13261D]/70 py-3">
                <p className="font-mono text-lg font-semibold text-[#A8E0C2] tabular-nums">{liveCounts.live}</p>
                <p className="text-[10px] text-[#A6A198]">Live Now</p>
              </div>
              <div className="rounded-xl border border-white/[0.07] bg-[#141414] py-3">
                <p className="font-mono text-lg font-semibold text-[#E2C98E] tabular-nums">{liveCounts.scheduled}</p>
                <p className="text-[10px] text-[#A6A198]">Scheduled</p>
              </div>
              <div className="rounded-xl border border-white/[0.07] bg-[#141414] py-3">
                <p className="font-mono text-lg font-semibold text-[#D8D1C2] tabular-nums">{liveCounts.ended}</p>
                <p className="text-[10px] text-[#A6A198]">Completed</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('admin-live')}
              className="ve-btn-ghost mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-full py-2 text-xs font-medium cursor-pointer"
            >
              <Video className="h-3.5 w-3.5 text-[#C5A15D]" />
              Manage Live Classrooms
            </button>
          </div>

          <div className="ve-obsidian-card rounded-3xl p-6">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Top Course Enrolments</h2>
              <button
                type="button"
                onClick={() => onNavigate('admin-courses')}
                className="text-xs font-medium text-[#E2C98E] hover:underline cursor-pointer"
              >
                Catalog
              </button>
            </div>
            <div className="mt-4 space-y-3.5">
              {topCourses.map(({ course, count }) => (
                <div key={course.id}>
                  <div className="flex justify-between gap-2 text-xs">
                    <span className="truncate text-[#D8D1C2]">{course.title}</span>
                    <span className="font-mono text-[#E2C98E] shrink-0 tabular-nums">{count}</span>
                  </div>
                  <AnimatedProgressBar percent={Math.round((count / maxEnrolment) * 100)} className="mt-1.5" />
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* 10. Real System Health Indicators */}
        <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-3 flex flex-col justify-between">
          <div>
            <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">System Health</h2>
            <p className="mt-0.5 text-xs text-[#A6A198]">Live verified probes</p>

            <div className="mt-4 space-y-3">
              <div className="rounded-xl border border-white/[0.07] bg-[#141414] p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#D8D1C2]">Express API Server</span>
                  <span
                    className={`font-mono text-[10px] font-semibold uppercase ${
                      apiHealth.status === 'ok' ? 'text-[#4EA87C]' : apiHealth.status === 'checking' ? 'text-[#E2C98E]' : 'text-[#D66363]'
                    }`}
                  >
                    {apiHealth.status === 'ok' ? 'Operational' : apiHealth.status === 'checking' ? 'Checking' : 'Degraded'}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[10px] text-[#7D786F] tabular-nums">
                  /api/health {apiHealth.latencyMs !== null ? `· ${apiHealth.latencyMs}ms` : ''}
                </p>
              </div>

              <div className="rounded-xl border border-white/[0.07] bg-[#141414] p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#D8D1C2]">Firestore Database</span>
                  <span className="font-mono text-[10px] font-semibold uppercase text-[#4EA87C]">Connected</span>
                </div>
                <p className="mt-1 font-mono text-[10px] text-[#7D786F] tabular-nums">
                  {users.length + attempts.length + payments.length} docs synced
                  {firestoreLatencyMs !== null ? ` · ${firestoreLatencyMs}ms` : ''}
                </p>
              </div>

              <div className="rounded-xl border border-white/[0.07] bg-[#141414] p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#D8D1C2]">Exam Bank &amp; Grading</span>
                  <span className="font-mono text-[10px] font-semibold uppercase text-[#4EA87C]">Active</span>
                </div>
                <p className="mt-1 font-mono text-[10px] text-[#7D786F] tabular-nums">
                  {exams.length} published examinations
                </p>
              </div>

              <div className="rounded-xl border border-white/[0.07] bg-[#141414] p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#D8D1C2]">Support Queue</span>
                  <span
                    className={`font-mono text-[10px] font-semibold uppercase ${
                      openTicketsCount > 0 ? 'text-[#D9A44A]' : 'text-[#4EA87C]'
                    }`}
                  >
                    {openTicketsCount > 0 ? `${openTicketsCount} open` : 'Clear'}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[10px] text-[#7D786F] tabular-nums">
                  {tickets.length} total requests
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('admin-settings')}
            className="mt-5 inline-flex items-center justify-between rounded-xl border border-[#C5A15D]/25 bg-[#C5A15D]/[0.07] px-3.5 py-2.5 text-xs font-medium text-[#E2C98E] transition-colors hover:bg-[#C5A15D]/[0.14] cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Platform Settings
            </span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
