import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import {
  fetchAllAnnouncementsAdmin,
  fetchAllEnrollments,
  fetchAllExamAttempts,
  fetchAllExamsAdmin,
  fetchAllLessonProgress,
  fetchAllLessonsAdmin,
  fetchAllPayments,
  fetchAllSubscriptions,
  fetchAllSupportRequests,
  fetchAllUsers,
  fetchAuditLogs,
  fetchPlatformSettings,
  fetchQuestions,
  formatDateShort,
  logAudit,
  savePlatformSettings,
  seedInitialCatalog,
} from '../lib/db';
import type {
  Announcement,
  AuditLog,
  Course,
  Enrollment,
  ExamAttemptRecord,
  Examination,
  InstructorProfile,
  Lesson,
  LessonProgress,
  LiveSession,
  PaymentRecord,
  PlatformSetting,
  PortalView,
  Programme,
  QuestionBankItem,
  SubscriptionPlan,
  SubscriptionRecord,
  SupportRequest,
  UserProfile,
} from '../types';
import {
  AITutorAnalyticsView,
  NotificationsHubView,
  ReportsAnalyticsView,
} from './admin/AdminAnalyticsViews';
import {
  CBTManagementView,
  CoursesProgrammesView,
  InstructorsAdminView,
  StudentsDirectoryView,
  SubscriptionsPaymentsView,
  VideoLibraryView,
} from './admin/AdminCatalogViews';
import { LiveClassroomManager } from './admin/LiveClassroomManager';
import { AdminOverview } from './admin/AdminOverview';

interface AdminConsoleProps {
  view: PortalView;
  actor: UserProfile;
  programmes: Programme[];
  courses: Course[];
  lessons?: Lesson[];
  exams: Examination[];
  plans: SubscriptionPlan[];
  instructors?: InstructorProfile[];
  liveSessions: LiveSession[];
  onRefreshCatalog: () => void;
  onNavigate?: (view: PortalView) => void;
}

export const AdminConsole: React.FC<AdminConsoleProps> = ({
  view,
  actor,
  programmes,
  courses,
  lessons = [],
  exams,
  plans,
  instructors = [],
  liveSessions,
  onRefreshCatalog,
  onNavigate,
}) => {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [subs, setSubs] = useState<SubscriptionRecord[]>([]);
  const [attempts, setAttempts] = useState<ExamAttemptRecord[]>([]);
  const [enrollments, setEnrollments] = useState<Enrollment[]>([]);
  const [progressList, setProgressList] = useState<LessonProgress[]>([]);
  const [tickets, setTickets] = useState<SupportRequest[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [questions, setQuestions] = useState<QuestionBankItem[]>([]);
  const [adminLessons, setAdminLessons] = useState<Lesson[]>(lessons);
  const [adminExams, setAdminExams] = useState<Examination[]>(exams);
  const [settings, setSettings] = useState<PlatformSetting>({
    id: 'global',
    platformName: 'VARSITY EDGE',
    supportEmail: 'support@varsityedge.ng',
    supportPhone: '+234 800 000 0000',
    activeExamCycle: '2027 UTME / WAEC',
  });
  const [toast, setToast] = useState('');
  const [loading, setLoading] = useState(false);
  const [firestoreLatencyMs, setFirestoreLatencyMs] = useState<number | null>(null);
  const [settingsTab, setSettingsTab] = useState<'settings' | 'audit'>(
    view === 'admin-audit' ? 'audit' : 'settings',
  );

  useEffect(() => {
    if (view === 'admin-audit') setSettingsTab('audit');
    if (view === 'admin-settings') setSettingsTab('settings');
  }, [view]);

  const flash = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3400);
  };

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    const start = performance.now();
    try {
      const [u, p, s, a, en, lp, t, an, l, q, st, al, ae] = await Promise.all([
        fetchAllUsers().catch(() => []),
        fetchAllPayments().catch(() => []),
        fetchAllSubscriptions().catch(() => []),
        fetchAllExamAttempts().catch(() => []),
        fetchAllEnrollments().catch(() => []),
        fetchAllLessonProgress().catch(() => []),
        fetchAllSupportRequests().catch(() => []),
        fetchAllAnnouncementsAdmin().catch(() => []),
        fetchAuditLogs().catch(() => []),
        fetchQuestions().catch(() => []),
        fetchPlatformSettings().catch(() => null),
        fetchAllLessonsAdmin().catch(() => []),
        fetchAllExamsAdmin().catch(() => []),
      ]);
      setFirestoreLatencyMs(Math.round(performance.now() - start));
      setUsers(u);
      setPayments(p);
      setSubs(s);
      setAttempts(a);
      setEnrollments(en);
      setProgressList(lp);
      setTickets(t);
      setAnnouncements(an);
      setAuditLogs(l);
      setQuestions(q);
      if (al.length > 0) setAdminLessons(al);
      if (ae.length > 0) setAdminExams(ae);
      if (st) setSettings(st);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData, view]);

  const handleSeed = async () => {
    setLoading(true);
    try {
      await seedInitialCatalog(actor.uid, actor.email);
      flash('Default Nigerian JAMB/WAEC/NECO catalog initialized in Firestore.');
      onRefreshCatalog();
      await loadAdminData();
    } catch {
      flash('Could not initialize catalog. Confirm admin privileges.');
    } finally {
      setLoading(false);
    }
  };

  const nav = (next: PortalView) => onNavigate?.(next);

  return (
    <div className="space-y-6">
      {toast && (
        <div className="ve-view-enter flex items-center gap-2 rounded-2xl border border-[#4EA87C]/35 bg-[#13261D] px-4 py-3 text-sm font-medium text-[#A8E0C2]">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {view === 'admin-overview' && (
        <AdminOverview
          users={users}
          payments={payments}
          attempts={attempts}
          enrollments={enrollments}
          progressList={progressList}
          auditLogs={auditLogs}
          tickets={tickets}
          courses={courses}
          exams={exams}
          liveSessions={liveSessions}
          loading={loading}
          firestoreLatencyMs={firestoreLatencyMs}
          onSeedCatalog={() => void handleSeed()}
          onRefresh={() => void loadAdminData()}
          onNavigate={nav}
        />
      )}

      {view === 'admin-students' && (
        <StudentsDirectoryView
          actor={actor}
          users={users}
          enrollments={enrollments}
          attempts={attempts}
          onFlash={flash}
          onRefresh={() => void loadAdminData()}
        />
      )}

      {(view === 'admin-courses' || view === 'admin-programmes') && (
        <CoursesProgrammesView
          actor={actor}
          programmes={programmes}
          courses={courses}
          enrollments={enrollments}
          defaultTab={view === 'admin-programmes' ? 'programmes' : 'courses'}
          onFlash={flash}
          onRefreshCatalog={onRefreshCatalog}
        />
      )}

      {view === 'admin-videos' && (
        <VideoLibraryView
          actor={actor}
          courses={courses}
          lessons={adminLessons.length > 0 ? adminLessons : lessons}
          onFlash={flash}
          onRefreshCatalog={() => {
            onRefreshCatalog();
            void loadAdminData();
          }}
        />
      )}

      {(view === 'admin-exams' || view === 'admin-questions') && (
        <CBTManagementView
          actor={actor}
          programmes={programmes}
          exams={adminExams.length > 0 ? adminExams : exams}
          questions={questions}
          defaultTab={view === 'admin-questions' ? 'questions' : 'exams'}
          onFlash={flash}
          onRefresh={() => void loadAdminData()}
          onRefreshCatalog={() => {
            onRefreshCatalog();
            void loadAdminData();
          }}
        />
      )}

      {view === 'admin-live' && (
        <LiveClassroomManager
          actor={actor}
          programmes={programmes}
          courses={courses}
          liveSessions={liveSessions}
          onFlash={flash}
          onRefreshCatalog={onRefreshCatalog}
        />
      )}

      {view === 'admin-instructors' && (
        <InstructorsAdminView
          actor={actor}
          instructors={instructors}
          onFlash={flash}
          onRefreshCatalog={onRefreshCatalog}
        />
      )}

      {(view === 'admin-subscriptions' || view === 'admin-payments') && (
        <SubscriptionsPaymentsView
          actor={actor}
          plans={plans}
          payments={payments}
          subs={subs}
          defaultTab={view === 'admin-subscriptions' ? 'packages' : 'payments'}
          onFlash={flash}
          onRefresh={() => void loadAdminData()}
          onRefreshCatalog={onRefreshCatalog}
        />
      )}

      {view === 'admin-ai-analytics' && (
        <AITutorAnalyticsView users={users} plans={plans} />
      )}

      {(view === 'admin-notifications' || view === 'admin-announcements' || view === 'admin-support') && (
        <NotificationsHubView
          actor={actor}
          users={users}
          announcements={announcements}
          tickets={tickets}
          defaultTab={view === 'admin-support' ? 'support' : 'announcements'}
          onFlash={flash}
          onRefresh={() => void loadAdminData()}
        />
      )}

      {view === 'admin-reports' && (
        <ReportsAnalyticsView
          users={users}
          payments={payments}
          attempts={attempts}
          enrollments={enrollments}
          courses={courses}
        />
      )}

      {(view === 'admin-settings' || view === 'admin-audit') && (
        <div className="space-y-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Platform Settings &amp; Audit</h1>
              <p className="mt-1 text-sm text-[#A6A198]">Manage institutional identity, active exam cycle, and immutable administrative logs.</p>
            </div>
            <div className="inline-flex rounded-full border border-white/[0.09] bg-[#141414] p-1">
              <button
                type="button"
                onClick={() => setSettingsTab('settings')}
                className={`rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${settingsTab === 'settings' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'}`}
              >
                Settings
              </button>
              <button
                type="button"
                onClick={() => setSettingsTab('audit')}
                className={`rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${settingsTab === 'audit' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'}`}
              >
                Audit Logs ({auditLogs.length})
              </button>
            </div>
          </div>

          {settingsTab === 'settings' ? (
            <div className="ve-obsidian-card max-w-xl rounded-3xl p-6 sm:p-8">
              <form
                className="space-y-4"
                onSubmit={async (e) => {
                  e.preventDefault();
                  await savePlatformSettings({ ...settings, id: 'global' });
                  await logAudit({
                    actorId: actor.uid,
                    actorEmail: actor.email,
                    action: 'SETTINGS_UPDATED',
                    targetType: 'platform_settings',
                    targetId: 'global',
                    summary: `Updated platform settings (${settings.activeExamCycle})`,
                  });
                  flash('Platform settings saved.');
                  await loadAdminData();
                }}
              >
                <div>
                  <label className="block text-xs font-medium text-[#D8D1C2]">Platform Name</label>
                  <input value={settings.platformName} onChange={(e) => setSettings({ ...settings, platformName: e.target.value })} className="mt-1.5 w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#D8D1C2]">Support Email</label>
                  <input value={settings.supportEmail} onChange={(e) => setSettings({ ...settings, supportEmail: e.target.value })} className="mt-1.5 w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#D8D1C2]">Support Phone</label>
                  <input value={settings.supportPhone || ''} onChange={(e) => setSettings({ ...settings, supportPhone: e.target.value })} className="mt-1.5 w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#D8D1C2]">Active Examination Cycle</label>
                  <input value={settings.activeExamCycle} onChange={(e) => setSettings({ ...settings, activeExamCycle: e.target.value })} className="mt-1.5 w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
                </div>
                <button type="submit" className="ve-btn-gold rounded-full px-6 py-2.5 text-sm font-semibold cursor-pointer">
                  Save Settings
                </button>
              </form>
            </div>
          ) : (
            <div className="ve-obsidian-card overflow-x-auto rounded-2xl">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-white/[0.08] bg-[#141414] font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
                  <tr>
                    <th className="px-5 py-3.5 font-medium">Action</th>
                    <th className="px-5 py-3.5 font-medium">Actor</th>
                    <th className="px-5 py-3.5 font-medium">Summary</th>
                    <th className="px-5 py-3.5 font-medium">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {auditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-[#202020]/40">
                      <td className="px-5 py-3.5 font-mono text-xs font-medium text-[#E2C98E]">{log.action}</td>
                      <td className="px-5 py-3.5 text-xs text-[#A6A198]">{log.actorEmail}</td>
                      <td className="px-5 py-3.5 text-xs text-[#D8D1C2]">{log.summary}</td>
                      <td className="px-5 py-3.5 font-mono text-xs text-[#A6A198] tabular-nums">{formatDateShort(log.createdAt)}</td>
                    </tr>
                  ))}
                  {auditLogs.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-5 py-10 text-center text-xs text-[#A6A198]">
                        No administrative actions recorded yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
