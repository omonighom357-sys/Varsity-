import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Bell,
  Download,
  Lock,
  MessageSquare,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  cleanId,
  createUserNotification,
  deleteAnnouncement,
  formatDateShort,
  formatNgn,
  logAudit,
  replySupportRequest,
  saveAnnouncement,
} from '../../lib/db';
import type {
  Announcement,
  Course,
  Enrollment,
  ExamAttemptRecord,
  NotificationItem,
  PaymentRecord,
  SubscriptionPlan,
  SupportRequest,
  UserProfile,
} from '../../types';
import { AnimatedCounter } from '../ObsidianPrimitives';

const TOOLTIP_STYLE = {
  backgroundColor: '#111111',
  border: '1px solid rgba(197, 161, 93, 0.35)',
  borderRadius: '12px',
  color: '#F5F2EA',
  fontSize: '12px',
};

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const esc = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/* ============================================================
   AI TUTOR ANALYTICS (Honest Entitlement & Readiness View)
   ============================================================ */
export const AITutorAnalyticsView: React.FC<{
  users: UserProfile[];
  plans: SubscriptionPlan[];
}> = ({ users, plans }) => {
  const eligiblePlanNames = useMemo(
    () =>
      new Set(
        plans
          .filter((p) => p.aiTutorAccess || /standard|distinction|annual|pro/i.test(p.name))
          .map((p) => p.name.trim().toLowerCase()),
      ),
    [plans],
  );

  const stats = useMemo(() => {
    let entitled = 0;
    let upgradeEligible = 0;
    let admins = 0;
    for (const u of users) {
      if (['admin', 'super_admin'].includes(u.role)) {
        admins += 1;
        entitled += 1;
        continue;
      }
      const planName = (u.subscriptionPlan || '').trim().toLowerCase();
      if (u.subscriptionStatus === 'active' && (eligiblePlanNames.has(planName) || /standard|distinction|annual|pro/i.test(planName))) {
        entitled += 1;
      } else {
        upgradeEligible += 1;
      }
    }
    return { entitled, upgradeEligible, admins };
  }, [users, eligiblePlanNames]);

  const entitlementPct = users.length > 0 ? Math.round((stats.entitled / users.length) * 100) : 0;

  return (
    <div className="space-y-6">
      <div className="ve-obsidian-card relative overflow-hidden rounded-3xl p-6 sm:p-8">
        <div className="pointer-events-none absolute inset-x-12 top-0 h-px ve-gold-hairline" />
        <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#E2C98E]">
          AI Tutor · Entitlement &amp; Privacy Architecture
        </p>
        <h1 className="mt-2 font-display text-2xl font-semibold text-[#F5F2EA]">AI Tutor Analytics</h1>
        <p className="mt-1.5 max-w-2xl text-sm text-[#A6A198]">
          Live subscription entitlement coverage across registered accounts. To protect student privacy, conversations are stored locally on the student’s device and the server calls Gemini with <span className="font-mono text-[#E2C98E]">store: false</span> — so per-message token counts and prompt logs are intentionally not persisted.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="ve-obsidian-card rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-[#A6A198]">
            <span>Entitled Accounts</span>
            <MessageSquare className="h-4 w-4 text-[#4EA87C]" />
          </div>
          <p className="mt-2 font-mono text-3xl font-semibold text-[#F5F2EA] tabular-nums">
            <AnimatedCounter value={stats.entitled} />
          </p>
          <p className="mt-1 font-mono text-[11px] text-[#4EA87C]">{entitlementPct}% of registered users</p>
        </div>

        <div className="ve-obsidian-card rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-[#A6A198]">
            <span>Upgrade-Eligible</span>
            <Lock className="h-4 w-4 text-[#D9A44A]" />
          </div>
          <p className="mt-2 font-mono text-3xl font-semibold text-[#E2C98E] tabular-nums">
            <AnimatedCounter value={stats.upgradeEligible} />
          </p>
          <p className="mt-1 font-mono text-[11px] text-[#7D786F]">free / starter / expired</p>
        </div>

        <div className="ve-obsidian-card rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-[#A6A198]">
            <span>Server Endpoint</span>
            <ShieldCheck className="h-4 w-4 text-[#C5A15D]" />
          </div>
          <p className="mt-2 font-mono text-lg font-semibold text-[#F5F2EA]">POST /api/ai-tutor</p>
          <p className="mt-1 font-mono text-[11px] text-[#7D786F]">Stateless · Key server-side only</p>
        </div>
      </div>

      <div className="ve-obsidian-card overflow-x-auto rounded-2xl">
        <div className="border-b border-white/[0.08] px-6 py-4">
          <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Plan Eligibility Matrix</h2>
        </div>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-white/[0.08] bg-[#141414] font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
            <tr>
              <th className="px-6 py-3 font-medium">Package</th>
              <th className="px-6 py-3 font-medium">Price</th>
              <th className="px-6 py-3 font-medium">AI Tutor Access</th>
              <th className="px-6 py-3 font-medium">Active Subscribers</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {plans.map((p) => {
              const unlocked = Boolean(p.aiTutorAccess || /standard|distinction|annual|pro/i.test(p.name));
              const count = users.filter(
                (u) => u.subscriptionStatus === 'active' && (u.subscriptionPlan || '').toLowerCase() === p.name.toLowerCase(),
              ).length;
              return (
                <tr key={p.id}>
                  <td className="px-6 py-3.5 font-medium text-[#F5F2EA]">{p.name}</td>
                  <td className="px-6 py-3.5 font-mono text-[#D8D1C2] tabular-nums">{formatNgn(p.priceNgn)}</td>
                  <td className="px-6 py-3.5">
                    <span className={`font-mono text-xs font-medium ${unlocked ? 'text-[#4EA87C]' : 'text-[#7D786F]'}`}>
                      {unlocked ? 'Included' : 'Locked'}
                    </span>
                  </td>
                  <td className="px-6 py-3.5 font-mono text-[#E2C98E] tabular-nums">{count}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

/* ============================================================
   REPORTS & ANALYTICS (Real Recharts + CSV Exports)
   ============================================================ */
export const ReportsAnalyticsView: React.FC<{
  users: UserProfile[];
  payments: PaymentRecord[];
  attempts: ExamAttemptRecord[];
  enrollments: Enrollment[];
  courses: Course[];
}> = ({ users, payments, attempts, enrollments, courses }) => {
  const revenueByPlan = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of payments) {
      if (p.status === 'verified') {
        map[p.planName] = (map[p.planName] || 0) + (p.amountNgn || 0);
      }
    }
    return Object.entries(map).map(([plan, revenue]) => ({ plan, revenue }));
  }, [payments]);

  const subjectStats = useMemo(() => {
    const map: Record<string, { sum: number; count: number }> = {};
    for (const a of attempts) {
      if (!map[a.subject]) map[a.subject] = { sum: 0, count: 0 };
      map[a.subject].sum += a.percentage;
      map[a.subject].count += 1;
    }
    return Object.entries(map).map(([subject, s]) => ({
      subject,
      average: Math.round(s.sum / s.count),
      attempts: s.count,
    }));
  }, [attempts]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Reports &amp; Analytics</h1>
          <p className="mt-1 text-sm text-[#A6A198]">
            Verified revenue, enrolment breakdown, and CBT score summaries with instant CSV export.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              downloadCsv(
                'varsity-edge-students.csv',
                ['Name', 'Email', 'Role', 'Programme', 'TargetScore', 'Plan', 'Status'],
                users.map((u) => [
                  u.displayName,
                  u.email,
                  u.role,
                  u.programmeInterest || '',
                  u.targetScore ?? '',
                  u.subscriptionPlan || 'Free Tier',
                  u.subscriptionStatus,
                ]),
              )
            }
            className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-[#C5A15D]" />
            Students CSV
          </button>
          <button
            type="button"
            onClick={() =>
              downloadCsv(
                'varsity-edge-payments.csv',
                ['Reference', 'Email', 'Plan', 'AmountNGN', 'Status'],
                payments.map((p) => [p.reference, p.userEmail, p.planName, p.amountNgn, p.status]),
              )
            }
            className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-[#C5A15D]" />
            Payments CSV
          </button>
          <button
            type="button"
            onClick={() =>
              downloadCsv(
                'varsity-edge-exam-attempts.csv',
                ['ExamTitle', 'Subject', 'Score', 'MaxScore', 'Percentage'],
                attempts.map((a) => [a.examTitle, a.subject, a.score, a.maxScore, a.percentage]),
              )
            }
            className="ve-btn-gold inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            CBT Results CSV
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="ve-obsidian-card rounded-3xl p-6">
          <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Verified Revenue by Package (NGN)</h2>
          <div className="mt-5 h-[260px] w-full">
            {revenueByPlan.length === 0 ? (
              <div className="flex h-full items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-[#141414] text-xs text-[#A6A198]">
                No verified Paystack revenue recorded yet.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={revenueByPlan} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(245,242,234,0.06)" vertical={false} />
                  <XAxis dataKey="plan" tick={{ fill: '#A6A198', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: '#A6A198', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar dataKey="revenue" name="Revenue (₦)" fill="#C5A15D" radius={[6, 6, 0, 0]} maxBarSize={52} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="ve-obsidian-card rounded-3xl p-6">
          <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Average CBT Score by Subject (%)</h2>
          <div className="mt-5 h-[260px] w-full">
            {subjectStats.length === 0 ? (
              <div className="flex h-full items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-[#141414] text-xs text-[#A6A198]">
                No CBT results available yet.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={subjectStats} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(245,242,234,0.06)" vertical={false} />
                  <XAxis dataKey="subject" tick={{ fill: '#A6A198', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis domain={[0, 100]} tick={{ fill: '#A6A198', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar dataKey="average" name="Avg Score (%)" fill="#E2C98E" radius={[6, 6, 0, 0]} maxBarSize={52} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      <div className="ve-obsidian-card overflow-x-auto rounded-2xl">
        <div className="border-b border-white/[0.08] px-6 py-4">
          <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Course Enrolment Summary</h2>
        </div>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-white/[0.08] bg-[#141414] font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
            <tr>
              <th className="px-6 py-3 font-medium">Course</th>
              <th className="px-6 py-3 font-medium">Subject</th>
              <th className="px-6 py-3 font-medium">Required Plan</th>
              <th className="px-6 py-3 font-medium">Enrolments</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {courses.map((c) => (
              <tr key={c.id}>
                <td className="px-6 py-3.5 font-medium text-[#F5F2EA]">{c.title}</td>
                <td className="px-6 py-3.5 text-[#A6A198]">{c.subject}</td>
                <td className="px-6 py-3.5 font-mono text-xs uppercase text-[#C5A15D]">{c.requiredPlan}</td>
                <td className="px-6 py-3.5 font-mono text-[#E2C98E] tabular-nums">
                  {enrollments.filter((e) => e.courseId === c.id).length}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

/* ============================================================
   NOTIFICATIONS, ANNOUNCEMENTS & SUPPORT HUB
   ============================================================ */
export const NotificationsHubView: React.FC<{
  actor: UserProfile;
  users: UserProfile[];
  announcements: Announcement[];
  tickets: SupportRequest[];
  defaultTab?: 'announcements' | 'direct' | 'support';
  onFlash: (msg: string) => void;
  onRefresh: () => void;
}> = ({ actor, users, announcements, tickets, defaultTab = 'announcements', onFlash, onRefresh }) => {
  const [tab, setTab] = useState<'announcements' | 'direct' | 'support'>(defaultTab);
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annAudience, setAnnAudience] = useState<'all' | 'students' | 'instructors'>('all');

  const [ntfUserId, setNtfUserId] = useState(users[0]?.uid || '');
  const [ntfTitle, setNtfTitle] = useState('');
  const [ntfMessage, setNtfMessage] = useState('');
  const [ntfCat, setNtfCat] = useState<NotificationItem['category']>('academic');

  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Notifications &amp; Support</h1>
          <p className="mt-1 text-sm text-[#A6A198]">
            Broadcast platform announcements, send targeted alerts to students, and resolve open support tickets.
          </p>
        </div>

        <div className="inline-flex rounded-full border border-white/[0.09] bg-[#141414] p-1">
          {[
            { id: 'announcements' as const, label: 'Announcements' },
            { id: 'direct' as const, label: 'Direct Alert' },
            { id: 'support' as const, label: `Support (${tickets.filter((t) => t.status !== 'resolved').length})` },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                tab === t.id ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'announcements' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5">
            <h2 className="font-display text-base font-semibold text-[#F5F2EA]">Publish Announcement</h2>
            <form
              className="mt-4 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!annTitle.trim() || !annBody.trim()) return;
                const id = cleanId('ann');
                await saveAnnouncement({
                  id,
                  title: annTitle.trim(),
                  body: annBody.trim(),
                  audience: annAudience,
                  authorId: actor.uid,
                  authorName: actor.displayName,
                });
                await logAudit({
                  actorId: actor.uid,
                  actorEmail: actor.email,
                  action: 'ANNOUNCEMENT_PUBLISHED',
                  targetType: 'announcement',
                  targetId: id,
                  summary: `Published "${annTitle}" to ${annAudience}`,
                });
                setAnnTitle('');
                setAnnBody('');
                onFlash('Announcement published.');
                onRefresh();
              }}
            >
              <input value={annTitle} onChange={(e) => setAnnTitle(e.target.value)} placeholder="Announcement title" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
              <select value={annAudience} onChange={(e) => setAnnAudience(e.target.value as 'all' | 'students' | 'instructors')} className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm">
                <option value="all" className="bg-[#111111]">All Users</option>
                <option value="students" className="bg-[#111111]">Students</option>
                <option value="instructors" className="bg-[#111111]">Instructors</option>
              </select>
              <textarea value={annBody} onChange={(e) => setAnnBody(e.target.value)} rows={4} placeholder="Write announcement..." className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
              <button type="submit" className="ve-btn-gold inline-flex w-full items-center justify-center gap-2 rounded-full py-2.5 text-sm font-semibold cursor-pointer">
                <Send className="h-3.5 w-3.5" />
                Publish Broadcast
              </button>
            </form>
          </div>

          <div className="space-y-3 lg:col-span-7">
            {announcements.length === 0 ? (
              <div className="ve-obsidian-panel rounded-2xl p-8 text-center text-sm text-[#A6A198]">No announcements published yet.</div>
            ) : (
              announcements.map((a) => (
                <div key={a.id} className="ve-obsidian-card rounded-2xl p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#E2C98E]">
                        {a.audience} · {formatDateShort(a.createdAt)}
                      </p>
                      <h3 className="mt-1 text-sm font-semibold text-[#F5F2EA]">{a.title}</h3>
                    </div>
                    <button
                      type="button"
                      aria-label="Delete announcement"
                      onClick={async () => {
                        await deleteAnnouncement(a.id);
                        onFlash('Announcement removed.');
                        onRefresh();
                      }}
                      className="rounded-lg p-1.5 text-[#7D786F] hover:text-[#D66363] cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[#A6A198]">{a.body}</p>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'direct' && (
        <div className="ve-obsidian-card max-w-xl rounded-3xl p-6">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-[#C5A15D]" />
            <h2 className="font-display text-base font-semibold text-[#F5F2EA]">Send Direct Student Notification</h2>
          </div>
          <form
            className="mt-4 space-y-3.5"
            onSubmit={async (e) => {
              e.preventDefault();
              const target = ntfUserId || users[0]?.uid;
              if (!target || !ntfTitle.trim() || !ntfMessage.trim()) return;
              await createUserNotification({
                userId: target,
                title: ntfTitle.trim(),
                message: ntfMessage.trim(),
                category: ntfCat,
              });
              setNtfTitle('');
              setNtfMessage('');
              onFlash('Notification delivered to student inbox.');
            }}
          >
            <select value={ntfUserId || users[0]?.uid || ''} onChange={(e) => setNtfUserId(e.target.value)} className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm">
              {users.map((u) => (
                <option key={u.uid} value={u.uid} className="bg-[#111111]">
                  {u.displayName} ({u.email})
                </option>
              ))}
            </select>
            <select value={ntfCat} onChange={(e) => setNtfCat(e.target.value as NotificationItem['category'])} className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm">
              <option value="academic" className="bg-[#111111]">Academic</option>
              <option value="exam" className="bg-[#111111]">Examination</option>
              <option value="class" className="bg-[#111111]">Live Class</option>
              <option value="subscription" className="bg-[#111111]">Subscription</option>
              <option value="system" className="bg-[#111111]">System</option>
            </select>
            <input value={ntfTitle} onChange={(e) => setNtfTitle(e.target.value)} placeholder="Notification headline" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
            <textarea value={ntfMessage} onChange={(e) => setNtfMessage(e.target.value)} rows={3} placeholder="Write message..." className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
            <button type="submit" className="ve-btn-gold inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold cursor-pointer">
              <Send className="h-3.5 w-3.5" />
              Send Notification
            </button>
          </form>
        </div>
      )}

      {tab === 'support' && (
        <div className="space-y-3">
          {tickets.map((t) => (
            <div key={t.id} className="ve-obsidian-card rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#A6A198]">
                <span>{t.userName} · {t.userEmail}</span>
                <span className={`font-mono uppercase ${t.status === 'resolved' ? 'text-[#4EA87C]' : 'text-[#E2C98E]'}`}>
                  {t.status}
                </span>
              </div>
              <h3 className="mt-1.5 text-base font-semibold text-[#F5F2EA]">{t.subject}</h3>
              <p className="mt-1 text-sm text-[#A6A198]">{t.message}</p>
              {t.reply && <p className="mt-3 rounded-xl border border-[#C5A15D]/20 bg-[#141414] p-3 text-xs text-[#D8D1C2]">Reply: {t.reply}</p>}
              <div className="mt-3 flex gap-2">
                <input
                  value={replyDrafts[t.id] || ''}
                  onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))}
                  placeholder="Write response to student..."
                  className="flex-1 ve-input rounded-xl px-3.5 py-2 text-xs"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const reply = (replyDrafts[t.id] || '').trim();
                    if (!reply) return;
                    await replySupportRequest(t.id, reply, 'resolved');
                    onFlash('Support ticket resolved.');
                    onRefresh();
                  }}
                  className="ve-btn-gold rounded-full px-4 py-2 text-xs font-semibold cursor-pointer"
                >
                  Resolve
                </button>
              </div>
            </div>
          ))}
          {tickets.length === 0 && (
            <div className="ve-obsidian-panel rounded-2xl p-8 text-center text-sm text-[#A6A198]">
              No support requests submitted yet.
            </div>
          )}
        </div>
      )}
    </div>
  );
};
