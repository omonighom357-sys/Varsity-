import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Award,
  BarChart3,
  Bell,
  BookOpen,
  Calendar,
  Check,
  ClipboardCheck,
  CreditCard,
  FileText,
  Flame,
  GraduationCap,
  HelpCircle,
  Home,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  PlaySquare,
  Settings,
  Shield,
  Target,
  TrendingUp,
  User,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  createCheckoutIntent,
  createSupportRequest,
  enrollInCourse,
  fetchAnnouncements,
  fetchUserBookmarks,
  fetchUserEnrollments,
  fetchUserExamAttempts,
  fetchUserNotifications,
  fetchUserProgress,
  fetchUserSubscriptions,
  fetchUserSupportRequests,
  formatDateShort,
  formatNgn,
  markNotificationRead,
  updateUserProfile,
} from '../lib/db';
import {
  canAccessAiTutor,
  canAccessCourse,
  canAccessExam,
  formatRequiredPlanLabel,
  getEntitlementSnapshot,
} from '../lib/entitlements';
import { getAuthHeaders } from '../lib/firebase';
import {
  computeStudentIntelligence,
  filterAuthoritativeAttempts,
  toDateSafe,
} from '../lib/studentIntelligence';
import type {
  Announcement,
  Bookmark,
  Course,
  Enrollment,
  ExamAttemptRecord,
  Examination,
  InstructorProfile,
  Lesson,
  LessonProgress,
  LiveSession,
  NotificationItem,
  PortalView,
  Programme,
  SubscriptionPlan,
  SubscriptionRecord,
  SupportRequest,
  UserProfile,
} from '../types';
import { AdminConsole } from './AdminConsole';
import { AITutorView } from './AITutorView';
import { BrandMark, BrandSymbol } from './BrandMark';
import { ExamHistoryView } from './ExamHistoryView';
import { LiveClassroom } from './LiveClassroom';
import {
  AnimatedCounter,
  AnimatedProgressBar,
  EmptyState,
  MilestoneJourney,
  RadialProgressRing,
  ReadinessArcGauge,
  Sparkline,
  WeeklyDayStrip,
} from './ObsidianPrimitives';
import { PWAInstallButton } from './PWAControls';
import { PerformanceView } from './PerformanceView';
import { CourseMedia } from './PublicSite';
import { VideoLearningEngine } from './VideoPlayer';

interface PortalAppProps {
  profile: UserProfile;
  isAdmin: boolean;
  programmes: Programme[];
  courses: Course[];
  lessons: Lesson[];
  exams: Examination[];
  plans: SubscriptionPlan[];
  liveSessions: LiveSession[];
  instructors?: InstructorProfile[];
  initialView?: PortalView;
  pendingPaymentRef?: string | null;
  onPaymentRefHandled?: () => void;
  onStartExam: (examId: string) => void;
  onRefreshCatalog: () => void;
  onRefreshProfile: () => void;
  onBackToPublic: () => void;
  onLogout: () => void;
}

const PRIMARY_NAV: Array<{ id: PortalView; label: string; icon: React.ReactNode }> = [
  { id: 'dashboard', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4 shrink-0" /> },
  { id: 'video-lessons', label: 'My Lessons', icon: <PlaySquare className="h-4 w-4 shrink-0" /> },
  { id: 'mock-exams', label: 'CBT Examinations', icon: <ClipboardCheck className="h-4 w-4 shrink-0" /> },
  { id: 'performance', label: 'Performance', icon: <BarChart3 className="h-4 w-4 shrink-0" /> },
  { id: 'live-classes', label: 'Live Classes', icon: <Video className="h-4 w-4 shrink-0" /> },
  { id: 'ai-tutor', label: 'AI Tutor', icon: <MessageSquare className="h-4 w-4 shrink-0" /> },
  { id: 'subscription', label: 'My Subscription', icon: <CreditCard className="h-4 w-4 shrink-0" /> },
  { id: 'profile', label: 'Profile & Settings', icon: <User className="h-4 w-4 shrink-0" /> },
];

const SECONDARY_NAV: Array<{ id: PortalView; label: string; icon: React.ReactNode }> = [
  { id: 'my-learning', label: 'My Learning', icon: <GraduationCap className="h-4 w-4 shrink-0" /> },
  { id: 'courses', label: 'Courses', icon: <BookOpen className="h-4 w-4 shrink-0" /> },
  { id: 'cbt-practice', label: 'CBT Practice', icon: <ClipboardCheck className="h-4 w-4 shrink-0" /> },
  { id: 'study-materials', label: 'Study Materials', icon: <FileText className="h-4 w-4 shrink-0" /> },
  { id: 'results', label: 'Results', icon: <Award className="h-4 w-4 shrink-0" /> },
  { id: 'notifications', label: 'Notifications', icon: <Bell className="h-4 w-4 shrink-0" /> },
  { id: 'support', label: 'Help & Support', icon: <HelpCircle className="h-4 w-4 shrink-0" /> },
];

const ADMIN_NAV: Array<{ id: PortalView; label: string; icon: React.ReactNode }> = [
  { id: 'admin-overview', label: 'Overview', icon: <LayoutDashboard className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-students', label: 'Students', icon: <Users className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-courses', label: 'Courses', icon: <BookOpen className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-videos', label: 'Video Library', icon: <PlaySquare className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-exams', label: 'CBT Management', icon: <ClipboardCheck className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-live', label: 'Live Classrooms', icon: <Video className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-instructors', label: 'Instructors', icon: <GraduationCap className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-payments', label: 'Subscriptions & Payments', icon: <CreditCard className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-ai-analytics', label: 'AI Tutor Analytics', icon: <MessageSquare className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-notifications', label: 'Notifications', icon: <Bell className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-reports', label: 'Reports & Analytics', icon: <BarChart3 className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'admin-settings', label: 'Platform Settings', icon: <Settings className="h-3.5 w-3.5 shrink-0" /> },
];

function isAdminNavActive(current: PortalView, itemId: PortalView): boolean {
  if (current === itemId) return true;
  if (itemId === 'admin-courses' && current === 'admin-programmes') return true;
  if (itemId === 'admin-exams' && current === 'admin-questions') return true;
  if (itemId === 'admin-payments' && current === 'admin-subscriptions') return true;
  if (itemId === 'admin-notifications' && (current === 'admin-announcements' || current === 'admin-support')) return true;
  if (itemId === 'admin-settings' && current === 'admin-audit') return true;
  return false;
}

const VIEW_LABELS: Record<PortalView, string> = {
  dashboard: 'Overview',
  'my-learning': 'My Learning',
  courses: 'Course Catalogue',
  'video-lessons': 'My Lessons',
  'live-classes': 'Live Classes',
  'cbt-practice': 'CBT Practice',
  'mock-exams': 'CBT Examinations',
  'study-materials': 'Study Materials',
  results: 'Results History',
  performance: 'Performance Analytics',
  'ai-tutor': 'AI Tutor',
  notifications: 'Notifications',
  subscription: 'My Subscription',
  profile: 'Profile & Settings',
  support: 'Help & Support',
  'admin-overview': 'Executive Overview',
  'admin-students': 'Students',
  'admin-programmes': 'Programmes',
  'admin-courses': 'Courses',
  'admin-videos': 'Video Library',
  'admin-questions': 'Question Bank',
  'admin-exams': 'CBT Management',
  'admin-live': 'Live Classrooms',
  'admin-instructors': 'Instructors',
  'admin-subscriptions': 'Packages',
  'admin-payments': 'Subscriptions & Payments',
  'admin-ai-analytics': 'AI Tutor Analytics',
  'admin-notifications': 'Notifications',
  'admin-reports': 'Reports & Analytics',
  'admin-support': 'Support Tickets',
  'admin-announcements': 'Announcements',
  'admin-audit': 'Audit Logs',
  'admin-settings': 'Platform Settings',
};

function greetingForNow(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export const PortalApp: React.FC<PortalAppProps> = ({
  profile,
  isAdmin,
  programmes,
  courses,
  lessons,
  exams,
  plans,
  liveSessions,
  instructors = [],
  initialView = 'dashboard',
  pendingPaymentRef = null,
  onPaymentRefHandled,
  onStartExam,
  onRefreshCatalog,
  onRefreshProfile,
  onBackToPublic,
  onLogout,
}) => {
  const [view, setView] = useState<PortalView>(initialView);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ve_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [selectedCourseId, setSelectedCourseId] = useState<string>(courses[0]?.id || '');

  const [progressList, setProgressList] = useState<LessonProgress[]>([]);
  const [enrollments, setEnrollments] = useState<Enrollment[]>([]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [attempts, setAttempts] = useState<ExamAttemptRecord[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [tickets, setTickets] = useState<SupportRequest[]>([]);

  const [statusMessage, setStatusMessage] = useState('');
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [verifyingRef, setVerifyingRef] = useState<string | null>(null);
  const [paymentNotice, setPaymentNotice] = useState<{
    tone: 'success' | 'pending' | 'error';
    message: string;
    reference?: string;
  } | null>(null);
  const handledPaymentRefs = useRef<Set<string>>(new Set());
  const [dismissedMilestone, setDismissedMilestone] = useState(false);

  // Profile form state
  const [pName, setPName] = useState(profile.displayName);
  const [pPhone, setPPhone] = useState(profile.phone || '');
  const [pProg, setPProg] = useState(profile.programmeInterest || 'JAMB UTME');
  const [pTarget, setPTarget] = useState(profile.targetScore ?? 300);

  // Support ticket form
  const [supSubject, setSupSubject] = useState('');
  const [supMessage, setSupMessage] = useState('');

  useEffect(() => {
    try {
      localStorage.setItem('ve_sidebar_collapsed', collapsed ? '1' : '0');
    } catch {
      // ignore
    }
  }, [collapsed]);

  useEffect(() => {
    if (!selectedCourseId && courses[0]?.id) {
      setSelectedCourseId(courses[0].id);
    }
  }, [courses, selectedCourseId]);

  const showToast = (msg: string) => {
    setStatusMessage(msg);
    window.setTimeout(() => setStatusMessage(''), 4200);
  };

  const loadUserData = useCallback(async () => {
    const authHeaders = await getAuthHeaders();
    const serverAttemptsPromise = authHeaders.Authorization
      ? fetch('/api/exams/attempts', { headers: authHeaders })
          .then(async (res) => {
            if (!res.ok) return [] as ExamAttemptRecord[];
            const { parseApiJsonResponse } = await import('../lib/apiClient');
            const body = await parseApiJsonResponse<{ attempts?: ExamAttemptRecord[] }>(
              res,
              '/api/exams/attempts',
            );
            return Array.isArray(body.attempts) ? body.attempts : [];
          })
          .catch(() => [] as ExamAttemptRecord[])
      : Promise.resolve([] as ExamAttemptRecord[]);

    const [pr, en, bm, at, serverAt, sb, nf, an, tk] = await Promise.all([
      fetchUserProgress(profile.uid).catch(() => []),
      fetchUserEnrollments(profile.uid).catch(() => []),
      fetchUserBookmarks(profile.uid).catch(() => []),
      fetchUserExamAttempts(profile.uid).catch(() => []),
      serverAttemptsPromise,
      fetchUserSubscriptions(profile.uid).catch(() => []),
      fetchUserNotifications(profile.uid).catch(() => []),
      fetchAnnouncements().catch(() => []),
      fetchUserSupportRequests(profile.uid).catch(() => []),
    ]);

    const mergedById = new Map<string, ExamAttemptRecord>();
    // Firestore client-side records remain visible for continuity but are tagged unverified until confirmed by the server
    for (const item of at) {
      mergedById.set(item.id, { ...item, isServerVerified: false });
    }
    // Prefer server-authoritative summary records whenever present
    for (const item of serverAt) {
      mergedById.set(item.id, { ...item, isServerVerified: true });
    }
    const mergedAttempts = Array.from(mergedById.values()).sort((a, b) => {
      const da = toDateSafe(a.submittedAt)?.getTime() ?? 0;
      const db = toDateSafe(b.submittedAt)?.getTime() ?? 0;
      return db - da;
    });

    setProgressList(pr);
    setEnrollments(en);
    setBookmarks(bm);
    setAttempts(mergedAttempts);
    setSubscriptions(sb);
    setNotifications(nf);
    setAnnouncements(an);
    setTickets(tk);
  }, [profile.uid]);

  useEffect(() => {
    void loadUserData();
  }, [loadUserData]);

  // Strict real-data derived metrics from Student Intelligence engine (server-verified attempts only)
  const targetScore = profile.targetScore ?? 300;
  const verifiedAttempts = useMemo(
    () => filterAuthoritativeAttempts(attempts).verified,
    [attempts],
  );
  const studentIntel = useMemo(
    () =>
      computeStudentIntelligence({
        attempts,
        progressList,
        lessons,
        courses,
        exams,
        targetScore,
      }),
    [attempts, progressList, lessons, courses, exams, targetScore],
  );

  const completedLessonsCount = studentIntel.summary.totalLessonsCompleted;
  const learningProgressPct = studentIntel.summary.overallLearningProgressPct;
  const avgScore = studentIntel.summary.overallAveragePct ?? 0;
  const bestScore = studentIntel.summary.bestScorePct;
  const enrolledCourseIds = useMemo(() => new Set(enrollments.map((e) => e.courseId)), [enrollments]);
  const enrolledCourses = useMemo(
    () => courses.filter((c) => enrolledCourseIds.has(c.id)),
    [courses, enrolledCourseIds],
  );
  const unreadCount = useMemo(() => notifications.filter((n) => !n.isRead).length, [notifications]);

  // Real learning streak from actual progress & verified exam attempt timestamps
  const streakDays = studentIntel.consistency.currentStreakDays;
  const longestStreakDays = studentIntel.consistency.longestStreakDays;

  // Real weak topics across server-verified attempts
  const weakTopics = useMemo(
    () =>
      studentIntel.weaknesses.frequentlyMissedTopics.length > 0
        ? studentIntel.weaknesses.frequentlyMissedTopics.slice(0, 3).map((t) => t.topic)
        : studentIntel.weaknesses.repeatedMistakeTopics.slice(0, 3).map((t) => t.topic),
    [studentIntel],
  );

  // Real sparkline series strictly from server-verified student records
  const scoreSparkline = useMemo(() => {
    const chronological = [...verifiedAttempts]
      .sort((a, b) => (toDateSafe(a.submittedAt)?.getTime() || 0) - (toDateSafe(b.submittedAt)?.getTime() || 0))
      .map((a) => a.percentage);
    return chronological.length >= 2 ? chronological : [0, avgScore];
  }, [verifiedAttempts, avgScore]);

  const progressSparkline = useMemo(() => {
    if (completedLessonsCount === 0) return [0, 0];
    const total = Math.max(1, lessons.length);
    return [0, Math.round((completedLessonsCount * 0.45) / total * 100), Math.round((completedLessonsCount * 0.75) / total * 100), learningProgressPct];
  }, [completedLessonsCount, lessons.length, learningProgressPct]);

  // Unified entitlement & expiry engine (mirrored on Express server)
  const entitlements = useMemo(
    () =>
      getEntitlementSnapshot({
        profile,
        isAdmin,
        subscriptions,
        plans,
      }),
    [profile, isAdmin, subscriptions, plans],
  );
  const hasAiTutorAccess = canAccessAiTutor(entitlements);

  // Course to resume on hero CTA
  const resumeCourse = useMemo(() => {
    if (progressList.length > 0) {
      const sorted = [...progressList].sort(
        (a, b) => (toDateSafe(b.updatedAt)?.getTime() || 0) - (toDateSafe(a.updatedAt)?.getTime() || 0),
      );
      const lastLesson = lessons.find((l) => l.id === sorted[0].lessonId);
      if (lastLesson) {
        const c = courses.find((cr) => cr.id === lastLesson.courseId);
        if (c) return { course: c, lastLesson };
      }
    }
    const fallback = enrolledCourses[0] || courses[0];
    if (!fallback) return null;
    const firstLesson = lessons.find((l) => l.courseId === fallback.id) || null;
    return { course: fallback, lastLesson: firstLesson };
  }, [progressList, lessons, courses, enrolledCourses]);

  // Real milestone celebration banner (dismissible)
  const latestMilestone = useMemo(() => {
    if (verifiedAttempts.length >= 1 && avgScore >= 75) return `Distinction pace reached — ${avgScore}% average across ${verifiedAttempts.length} verified CBT${verifiedAttempts.length > 1 ? 's' : ''}.`;
    if (streakDays >= 3) return `${streakDays}-day study momentum unlocked. Consistency compounds.`;
    if (verifiedAttempts.length >= 1) return `First verified CBT completed. Review your readiness gauge and topic mastery in Performance.`;
    if (completedLessonsCount >= 1) return `Milestone unlocked: ${completedLessonsCount} lesson${completedLessonsCount > 1 ? 's' : ''} completed.`;
    return null;
  }, [verifiedAttempts.length, avgScore, streakDays, completedLessonsCount]);

  // Recommended lessons (not yet completed)
  const recommendedLessons = useMemo(() => {
    const doneIds = new Set(progressList.filter((p) => p.completed).map((p) => p.lessonId));
    return lessons.filter((l) => !doneIds.has(l.id)).slice(0, 3);
  }, [lessons, progressList]);

  const recentMaterials = useMemo(() => lessons.filter((l) => Boolean(l.resourceTitle)).slice(0, 3), [lessons]);

  const verifyPaymentReference = useCallback(
    async (reference: string) => {
      if (!reference) return;
      setVerifyingRef(reference);
      try {
        const authHeaders = await getAuthHeaders();
        const endpoint = '/api/payments/verify';
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ reference }),
        });
        const { parseApiJsonResponse, ApiHttpError, ApiResponseParseError } = await import('../lib/apiClient');
        let body: {
          verified?: boolean;
          status?: string;
          subscriptionActivated?: boolean;
          firestoreSynced?: boolean;
          firestoreSyncError?: string;
          planName?: string;
          error?: string;
        };
        try {
          body = await parseApiJsonResponse(res, endpoint);
        } catch (parseErr) {
          const msg =
            parseErr instanceof ApiHttpError || parseErr instanceof ApiResponseParseError
              ? parseErr.message
              : 'Payment could not be verified.';
          setPaymentNotice({ tone: 'error', message: msg, reference });
          showToast(msg);
          return;
        }

        if (body.verified) {
          await loadUserData();
          onRefreshProfile();
          const activeMsg = body.subscriptionActivated
            ? `Payment ${reference} verified. ${body.planName || 'Subscription'} is now active.`
            : `Payment ${reference} verified (${body.status || 'verified'}), but subscription sync requires server Firebase Admin credentials: ${body.firestoreSyncError || 'unavailable'}.`;
          setPaymentNotice({
            tone: body.subscriptionActivated ? 'success' : 'pending',
            message: activeMsg,
            reference,
          });
          showToast(activeMsg);
        } else if (body.status === 'pending') {
          const msg = `Transaction ${reference} is still pending confirmation from Paystack.`;
          setPaymentNotice({ tone: 'pending', message: msg, reference });
          showToast(msg);
        } else {
          const msg = `Transaction ${reference} was not completed (status: ${body.status || 'failed'}). Subscription was not activated.`;
          setPaymentNotice({ tone: 'error', message: msg, reference });
          showToast(msg);
        }
      } catch {
        const msg = `Network error while verifying payment reference ${reference}.`;
        setPaymentNotice({ tone: 'error', message: msg, reference });
        showToast(msg);
      } finally {
        setVerifyingRef(null);
      }
    },
    [loadUserData, onRefreshProfile],
  );

  useEffect(() => {
    if (!pendingPaymentRef || handledPaymentRefs.current.has(pendingPaymentRef)) return;
    handledPaymentRefs.current.add(pendingPaymentRef);
    setView('subscription');
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('payment_ref');
      url.searchParams.delete('trxref');
      url.searchParams.delete('reference');
      window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
    } catch {
      // ignore URL cleanup errors
    }
    void verifyPaymentReference(pendingPaymentRef).finally(() => {
      onPaymentRefHandled?.();
    });
  }, [pendingPaymentRef, verifyPaymentReference, onPaymentRefHandled]);

  const handleSubscribe = async (plan: SubscriptionPlan) => {
    setCheckoutBusy(true);
    try {
      const authHeaders = await getAuthHeaders();
      const endpoint = '/api/payments/initialize';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          planId: plan.id,
          planName: plan.name,
        }),
      });
      const { parseApiJsonResponse } = await import('../lib/apiClient');
      const data = await parseApiJsonResponse<{
        configured?: boolean;
        reference?: string;
        authorizationUrl?: string;
        message?: string;
        error?: string;
      }>(res, endpoint);
      const reference = data.reference || `VE-${Date.now()}`;
      await createCheckoutIntent({
        userId: profile.uid,
        userEmail: profile.email,
        planId: plan.id,
        planName: plan.name,
        amountNgn: plan.priceNgn,
        reference,
      });
      await loadUserData();
      if (data.configured && data.authorizationUrl) {
        showToast(`Payment reference ${reference} created. Complete checkout in Paystack.`);
        window.location.href = data.authorizationUrl;
      } else {
        showToast(
          data.message || `Checkout reference ${reference} recorded as pending awaiting verification.`,
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not contact payment service. Please try again.');
    } finally {
      setCheckoutBusy(false);
    }
  };

  const navigate = (next: PortalView) => {
    setView(next);
    setSidebarOpen(false);
    setMoreSheetOpen(false);
  };

  const isAdminView = view.startsWith('admin-');
  const firstName = profile.displayName.split(' ')[0] || 'Scholar';
  const primaryExamId = exams[0]?.id || 'exam-jamb-math-mock';

  const currentPlanObj = useMemo(
    () => plans.find((p) => p.name.toLowerCase() === (profile.subscriptionPlan || '').toLowerCase()) || null,
    [plans, profile.subscriptionPlan],
  );

  return (
    <div className="flex min-h-screen bg-[#080808] text-[#F5F2EA]">
      {/* Mobile Drawer Backdrop */}
      {sidebarOpen && (
        <div
          onClick={() => setSidebarOpen(false)}
          className="ve-backdrop-enter fixed inset-0 z-40 bg-[#080808]/75 backdrop-blur-sm lg:hidden"
        />
      )}

      {/* Left Collapsible Obsidian Sidebar Rail */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex flex-col border-r border-white/[0.07] bg-[#080808] text-[#D8D1C2] transition-[width,transform] duration-200 ease-out lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          collapsed ? 'lg:w-[76px]' : 'lg:w-[256px]'
        } w-[256px] ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className={`flex h-16 items-center border-b border-white/[0.07] ${collapsed ? 'justify-center px-3' : 'justify-between px-5'}`}>
          <button
            type="button"
            onClick={onBackToPublic}
            aria-label="VARSITY EDGE Home"
            className="inline-flex items-center cursor-pointer"
          >
            {collapsed ? (
              <span className="hidden lg:inline-flex">
                <BrandSymbol variant="dark" size={26} />
              </span>
            ) : null}
            <span className={collapsed ? 'lg:hidden' : ''}>
              <BrandMark variant="dark" size={22} />
            </span>
          </button>

          <button
            type="button"
            aria-label="Close sidebar"
            onClick={() => setSidebarOpen(false)}
            className="rounded-full p-1.5 text-[#A6A198] hover:bg-[#191919] hover:text-[#F5F2EA] lg:hidden cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {/* Primary Navigation */}
          <div>
            {!collapsed && (
              <div className="px-2.5 pb-2 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-[#7D786F]">
                Command Centre
              </div>
            )}
            <nav className="space-y-0.5">
              {PRIMARY_NAV.map((item) => {
                const active = view === item.id;
                const lockedTutor = item.id === 'ai-tutor' && !hasAiTutorAccess;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={collapsed ? item.label : undefined}
                    onClick={() => navigate(item.id)}
                    className={`group relative flex w-full items-center rounded-xl py-2.5 text-[13px] font-medium transition-colors cursor-pointer ${
                      collapsed ? 'justify-center px-2' : 'gap-2.5 px-3'
                    } ${
                      active
                        ? 'bg-[#C5A15D]/14 text-[#E2C98E] border border-[#C5A15D]/35 font-semibold'
                        : 'border border-transparent text-[#A6A198] hover:bg-[#141414] hover:text-[#F5F2EA]'
                    }`}
                  >
                    {active && !collapsed && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-2 bottom-2 w-0.5 rounded-full bg-[#C5A15D]"
                      />
                    )}
                    <span className={active ? 'text-[#E2C98E]' : 'text-[#8E8980] group-hover:text-[#F5F2EA]'}>
                      {item.icon}
                    </span>
                    <span className={`truncate flex-1 text-left ${collapsed ? 'lg:hidden' : ''}`}>
                      {item.label}
                    </span>
                    {lockedTutor && !collapsed && (
                      <Lock className="h-3 w-3 shrink-0 text-[#7D786F]" aria-label="Upgrade required" />
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Secondary Compact Links */}
          <div className="border-t border-white/[0.06] pt-4">
            {!collapsed && (
              <div className="px-2.5 pb-2 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-[#7D786F]">
                Library &amp; Records
              </div>
            )}
            <nav className="space-y-0.5">
              {SECONDARY_NAV.map((item) => {
                const active = view === item.id;
                const badge = item.id === 'notifications' && unreadCount > 0 ? unreadCount : 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={collapsed ? item.label : undefined}
                    onClick={() => navigate(item.id)}
                    className={`group relative flex w-full items-center rounded-xl py-2 text-[12.5px] font-medium transition-colors cursor-pointer ${
                      collapsed ? 'justify-center px-2' : 'gap-2.5 px-3'
                    } ${
                      active
                        ? 'bg-[#202020] text-[#E2C98E]'
                        : 'text-[#8E8980] hover:bg-[#141414] hover:text-[#F5F2EA]'
                    }`}
                  >
                    {item.icon}
                    <span className={`truncate flex-1 text-left ${collapsed ? 'lg:hidden' : ''}`}>
                      {item.label}
                    </span>
                    {badge > 0 && !collapsed && (
                      <span className="font-mono text-[10px] font-semibold text-[#E2C98E] tabular-nums">
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Preserved Admin Section */}
          {isAdmin && (
            <div className={`border-t border-white/[0.06] pt-4 ${collapsed ? 'lg:hidden' : ''}`}>
              <div className="flex items-center gap-1.5 px-2.5 pb-2 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-[#C5A15D]">
                <Shield className="h-3 w-3" />
                Administration
              </div>
              <nav className="space-y-0.5">
                {ADMIN_NAV.map((item) => {
                  const active = isAdminNavActive(view, item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigate(item.id)}
                      className={`group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#C5A15D]/[0.12] text-[#E2C98E]'
                          : 'text-[#8E8980] hover:bg-[#141414] hover:text-[#F5F2EA]'
                      }`}
                    >
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#C5A15D] shadow-[0_0_8px_rgba(197,161,93,0.6)]"
                        />
                      )}
                      <span className={active ? 'text-[#E2C98E]' : 'text-[#6D6961] group-hover:text-[#C5A15D]'}>
                        {item.icon}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
          )}
        </div>

        {/* Sidebar Footer: Collapse Toggle + PWA + Profile */}
        <div className="border-t border-white/[0.07] p-3 space-y-2.5">
          {!collapsed && <PWAInstallButton compact variant="dark" />}

          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            className={`hidden lg:flex w-full items-center rounded-xl border border-white/[0.07] bg-[#111111] py-2 text-xs text-[#A6A198] transition-colors hover:border-[#C5A15D]/35 hover:text-[#F5F2EA] cursor-pointer ${
              collapsed ? 'justify-center px-2' : 'justify-between px-3'
            }`}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <>
                <span>Collapse rail</span>
                <PanelLeftClose className="h-3.5 w-3.5" />
              </>
            )}
          </button>

          <div className={`flex items-center gap-2 pt-1 ${collapsed ? 'justify-center' : 'justify-between px-1'}`}>
            <div className={`min-w-0 ${collapsed ? 'lg:hidden' : ''}`}>
              <p className="truncate text-xs font-semibold text-[#F5F2EA]">{profile.displayName}</p>
              <p className="truncate font-mono text-[10px] uppercase tracking-wider text-[#C5A15D]">
                {profile.role}
              </p>
            </div>
            <button
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              title="Sign out"
              className="rounded-full border border-white/[0.1] p-2 text-[#A6A198] transition-colors hover:border-[#C5A15D]/45 hover:text-[#F5F2EA] cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Obsidian Workspace */}
      <div className="relative flex min-w-0 flex-1 flex-col bg-[#111111] ve-portal-ambient overflow-x-hidden">
        {/* Subtle vertical champagne-gold horizon beam descending onto the dashboard (inspired by WA0083) */}
        {view === 'dashboard' && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-[22%] sm:left-[18%] z-0 h-[148px] w-px bg-gradient-to-b from-[#E2C98E]/80 via-[#C5A15D]/35 to-transparent ve-horizon-beam"
          />
        )}
        {view === 'dashboard' && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-[22%] sm:left-[18%] z-0 h-[120px] w-48 -translate-x-1/2 rounded-full bg-[#C5A15D]/[0.08] blur-3xl ve-horizon-beam"
          />
        )}

        {/* Smoked-Glass Header */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-white/[0.07] bg-[#111111]/82 px-4 backdrop-blur-xl sm:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setSidebarOpen(true)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/[0.1] bg-[#191919] text-[#F5F2EA] hover:border-[#C5A15D]/45 lg:hidden cursor-pointer"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="truncate text-sm text-[#A6A198]">
              <span className="hidden sm:inline">{isAdminView ? 'Administration' : 'VARSITY EDGE'}</span>
              <span className="hidden sm:inline mx-2 text-[#C5A15D]/70">/</span>
              <span className="font-display font-semibold text-[#F5F2EA]">{VIEW_LABELS[view]}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate('notifications')}
              aria-label="Notifications"
              className="relative inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/[0.08] bg-[#191919] text-[#A6A198] transition-colors hover:border-[#C5A15D]/40 hover:text-[#F5F2EA] cursor-pointer"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#C5A15D]" />
              )}
            </button>
            <button
              type="button"
              onClick={onBackToPublic}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-[#191919] px-3.5 py-1.5 text-xs font-medium text-[#F5F2EA] transition-colors hover:border-[#C5A15D]/45 hover:text-[#E2C98E] whitespace-nowrap cursor-pointer"
            >
              <Home className="h-3.5 w-3.5 text-[#C5A15D]" />
              Website
            </button>
            <button
              type="button"
              onClick={() => navigate('profile')}
              aria-label="Profile settings"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/[0.08] bg-[#191919] text-[#A6A198] transition-colors hover:border-[#C5A15D]/40 hover:text-[#F5F2EA] cursor-pointer"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Main Content Canvas */}
        <main className="relative z-10 mx-auto w-full max-w-[1320px] flex-1 px-4 py-7 pb-24 sm:px-8 lg:pb-12">
          {statusMessage && (
            <div className="ve-view-enter mb-5 flex items-center justify-between gap-3 rounded-2xl border border-[#4EA87C]/35 bg-[#13261D] px-4 py-3 text-sm text-[#A8E0C2]">
              <span>{statusMessage}</span>
              <button
                type="button"
                aria-label="Dismiss message"
                onClick={() => setStatusMessage('')}
                className="text-[#A8E0C2]/70 hover:text-[#A8E0C2] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          <div key={view} className="ve-view-enter">
            {isAdminView && isAdmin && (
              <AdminConsole
                view={view}
                actor={profile}
                programmes={programmes}
                courses={courses}
                lessons={lessons}
                instructors={instructors}
                exams={exams}
                plans={plans}
                liveSessions={liveSessions}
                onRefreshCatalog={onRefreshCatalog}
                onNavigate={navigate}
              />
            )}

            {/* ============================================================
                OBSIDIAN ACADEMIC COMMAND CENTRE DASHBOARD
               ============================================================ */}
            {view === 'dashboard' && (
              <div className="space-y-6">
                {/* Real Milestone Notification Strip */}
                {latestMilestone && !dismissedMilestone && (
                  <div className="ve-enter flex items-center justify-between gap-3 rounded-2xl border border-[#C5A15D]/30 bg-[#C5A15D]/[0.07] px-4 py-2.5 text-xs text-[#E2C98E]">
                    <div className="flex items-center gap-2 min-w-0">
                      <Award className="h-4 w-4 shrink-0 text-[#C5A15D]" />
                      <span className="truncate">{latestMilestone}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDismissedMilestone(true)}
                      aria-label="Dismiss milestone"
                      className="text-[#E2C98E]/70 hover:text-[#F5F2EA] cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {/* A. Personalized Welcome Hero Banner */}
                <section className="ve-obsidian-card ve-enter ve-stagger-1 relative overflow-hidden rounded-3xl p-6 sm:p-8">
                  <div className="pointer-events-none absolute inset-x-10 top-0 h-px ve-gold-hairline" />
                  <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-[#C5A15D]/[0.08] blur-3xl" />

                  <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
                    <div className="max-w-2xl">
                      <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#E2C98E]">
                        {profile.subscriptionPlan || 'Free Tier'} · {profile.subscriptionStatus}
                        <span className="mx-2 text-white/20">·</span>
                        Target {targetScore} / 400
                      </p>
                      <h1 className="mt-2.5 font-display text-3xl font-semibold tracking-tight text-[#F5F2EA] sm:text-4xl">
                        {greetingForNow()}, {firstName}.
                      </h1>
                      <p className="mt-2 text-sm leading-relaxed text-[#A6A198] max-w-xl">
                        {verifiedAttempts.length > 0
                          ? `You have completed ${verifiedAttempts.length} server-verified CBT examination${verifiedAttempts.length > 1 ? 's' : ''} with a ${avgScore}% average across ${completedLessonsCount} completed lessons.`
                          : 'Your Obsidian academic command centre is ready. Begin a structured lesson or sit your first timed CBT mock to calibrate your readiness pace.'}
                      </p>
                      {studentIntel.unverifiedExcludedCount > 0 && (
                        <p className="mt-2 font-mono text-[11px] text-[#D9A44A]">
                          {studentIntel.unverifiedExcludedCount} legacy/unverified record{studentIntel.unverifiedExcludedCount > 1 ? 's' : ''} excluded from official averages (visible in Results History).
                        </p>
                      )}

                      <div className="mt-5 flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            if (resumeCourse) {
                              setSelectedCourseId(resumeCourse.course.id);
                              navigate('video-lessons');
                            } else {
                              navigate('courses');
                            }
                          }}
                          className="ve-btn-gold inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold cursor-pointer"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                          {resumeCourse ? 'Continue Learning' : 'Browse Courses'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onStartExam(primaryExamId)}
                          className="ve-btn-ghost inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-medium cursor-pointer"
                        >
                          <ClipboardCheck className="h-4 w-4 text-[#C5A15D]" />
                          Take CBT Exam
                        </button>
                      </div>
                    </div>

                    {/* Real Learning Streak Pill */}
                    <div className="flex items-center gap-5 border-t border-white/[0.07] pt-5 lg:border-t-0 lg:border-l lg:pl-7 lg:pt-0 shrink-0">
                      <div>
                        <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.14em] text-[#A6A198]">
                          <Flame className={`h-3.5 w-3.5 ${streakDays > 0 ? 'text-[#E2C98E]' : 'text-[#7D786F]'}`} />
                          Study Streak
                        </div>
                        <p className="mt-1 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
                          <AnimatedCounter value={streakDays} />{' '}
                          <span className="text-xs font-normal text-[#A6A198]">{streakDays === 1 ? 'day' : 'days'}</span>
                        </p>
                        {longestStreakDays > 0 && (
                          <p className="mt-0.5 font-mono text-[10px] text-[#7D786F]">Best {longestStreakDays}d</p>
                        )}
                      </div>
                      <div className="h-10 w-px bg-white/[0.08]" />
                      <div>
                        <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.14em] text-[#A6A198]">
                          <Target className="h-3.5 w-3.5 text-[#C5A15D]" />
                          Syllabus
                        </div>
                        <p className="mt-1 font-mono text-2xl font-semibold text-[#E2C98E] tabular-nums">
                          <AnimatedCounter value={learningProgressPct} suffix="%" />
                        </p>
                      </div>
                    </div>
                  </div>
                </section>

                {/* B. 6-Tile Academic Overview KPI Strip (Real Data + Sparklines) */}
                <section className="ve-enter ve-stagger-2 grid grid-cols-2 gap-3.5 md:grid-cols-3 xl:grid-cols-6">
                  <div className="ve-obsidian-card rounded-2xl p-4">
                    <p className="text-[11px] text-[#A6A198]">Enrolled Courses</p>
                    <p className="mt-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
                      <AnimatedCounter value={enrolledCourses.length} />
                    </p>
                    <p className="mt-1 font-mono text-[10px] text-[#7D786F]">of {courses.length} available</p>
                  </div>

                  <div className="ve-obsidian-card rounded-2xl p-4">
                    <p className="text-[11px] text-[#A6A198]">Completed Lessons</p>
                    <p className="mt-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
                      <AnimatedCounter value={completedLessonsCount} />
                    </p>
                    <Sparkline values={progressSparkline} height={24} className="mt-1" />
                  </div>

                  <div className="ve-obsidian-card rounded-2xl p-4">
                    <p className="text-[11px] text-[#A6A198]">Average CBT Score</p>
                    <p className="mt-1.5 font-mono text-2xl font-semibold text-[#E2C98E] tabular-nums">
                      {verifiedAttempts.length > 0 ? <AnimatedCounter value={avgScore} suffix="%" /> : '—'}
                    </p>
                    {bestScore !== null ? (
                      <p className="mt-1 font-mono text-[10px] text-[#7D786F]">Best {bestScore}%</p>
                    ) : (
                      <Sparkline values={scoreSparkline} height={24} className="mt-1" />
                    )}
                  </div>

                  <div className="ve-obsidian-card rounded-2xl p-4">
                    <p className="text-[11px] text-[#A6A198]">Exam Attempts</p>
                    <p className="mt-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
                      <AnimatedCounter value={verifiedAttempts.length} />
                    </p>
                    <p className="mt-1 font-mono text-[10px] text-[#7D786F]">server-verified</p>
                  </div>

                  <div className="ve-obsidian-card rounded-2xl p-4">
                    <p className="text-[11px] text-[#A6A198]">Learning Progress</p>
                    <p className="mt-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
                      <AnimatedCounter value={learningProgressPct} suffix="%" />
                    </p>
                    <AnimatedProgressBar percent={learningProgressPct} className="mt-2.5" />
                  </div>

                  <div className="ve-obsidian-card rounded-2xl p-4">
                    <p className="text-[11px] text-[#A6A198]">Target UTME</p>
                    <p className="mt-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
                      <AnimatedCounter value={targetScore} />
                    </p>
                    <p className="mt-1 font-mono text-[10px] text-[#C5A15D]">out of 400</p>
                  </div>
                </section>

                {/* Main Split Grid: Left Command Workspace (8 cols) + Right Agenda Rail (4 cols) */}
                <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                  {/* Left Primary Column */}
                  <div className="space-y-6 xl:col-span-8">
                    {/* C. Readiness Arc Gauge + Milestone Journey */}
                    <div className="grid grid-cols-1 gap-5 md:grid-cols-12 ve-enter ve-stagger-3">
                      <div className="ve-obsidian-card rounded-3xl p-6 md:col-span-5">
                        <div className="flex items-center justify-between">
                          <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Exam Readiness</h2>
                          <button
                            type="button"
                            onClick={() => navigate('performance')}
                            className="text-[11px] font-medium text-[#E2C98E] hover:underline cursor-pointer"
                          >
                            Analytics
                          </button>
                        </div>
                        <div className="mt-4">
                          <ReadinessArcGauge
                            avgPercent={avgScore}
                            targetScore={targetScore}
                            attemptsCount={verifiedAttempts.length}
                          />
                        </div>
                      </div>

                      <div className="ve-obsidian-card flex flex-col justify-between rounded-3xl p-6 md:col-span-7">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Academic Journey</h2>
                            <p className="mt-0.5 text-xs text-[#A6A198]">Milestones unlocked from your real activity</p>
                          </div>
                          <TrendingUp className="h-4 w-4 text-[#C5A15D] shrink-0" />
                        </div>
                        <div className="mt-6">
                          <MilestoneJourney
                            enrolledCount={enrolledCourses.length}
                            completedLessons={completedLessonsCount}
                            attemptsCount={verifiedAttempts.length}
                            avgScore={avgScore}
                            streakDays={streakDays}
                          />
                        </div>
                      </div>
                    </div>

                    {/* D. Continue Learning Active Courses */}
                    <section className="ve-enter ve-stagger-4 space-y-3.5">
                      <div className="flex items-center justify-between">
                        <h2 className="font-display text-base font-semibold text-[#F5F2EA]">Continue Learning</h2>
                        <button
                          type="button"
                          onClick={() => navigate('courses')}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#E2C98E] hover:underline cursor-pointer"
                        >
                          All courses
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {enrolledCourses.length === 0 ? (
                        <EmptyState
                          icon={<BookOpen className="h-5 w-5" />}
                          title="No enrolled courses yet"
                          description="Enrol in your first UTME, WAEC, or NECO subject course to track module mastery and resume right where you paused."
                          actionLabel="Browse Course Catalogue"
                          onAction={() => navigate('courses')}
                        />
                      ) : (
                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                          {enrolledCourses.slice(0, 4).map((c) => {
                            const cLessons = lessons.filter((l) => l.courseId === c.id);
                            const done = cLessons.filter((l) =>
                              progressList.some((p) => p.lessonId === l.id && p.completed),
                            ).length;
                            const pct = cLessons.length > 0 ? Math.round((done / cLessons.length) * 100) : 0;
                            const nextLesson = cLessons.find(
                              (l) => !progressList.some((p) => p.lessonId === l.id && p.completed),
                            );
                            return (
                              <div
                                key={c.id}
                                className="ve-obsidian-card ve-obsidian-card-interactive flex flex-col justify-between rounded-2xl p-5"
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div className="min-w-0">
                                    <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">
                                      {c.subject}
                                    </p>
                                    <h3 className="mt-1 truncate font-display text-sm font-semibold text-[#F5F2EA]">
                                      {c.title}
                                    </h3>
                                    <p className="mt-0.5 text-xs text-[#A6A198]">{c.instructorName}</p>
                                  </div>
                                  <RadialProgressRing percent={pct} size={46} strokeWidth={3.5} />
                                </div>

                                <div className="mt-4">
                                  <div className="flex items-center justify-between text-[11px] text-[#A6A198]">
                                    <span className="truncate pr-2">
                                      {nextLesson ? `Next: ${nextLesson.title}` : 'All lessons completed'}
                                    </span>
                                    <span className="font-mono shrink-0 tabular-nums">
                                      {done}/{cLessons.length}
                                    </span>
                                  </div>
                                  <AnimatedProgressBar percent={pct} className="mt-2" />
                                </div>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedCourseId(c.id);
                                    navigate('video-lessons');
                                  }}
                                  className="ve-btn-ghost mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-full py-2 text-xs font-medium cursor-pointer"
                                >
                                  <Play className="h-3 w-3 text-[#E2C98E]" />
                                  {pct > 0 ? 'Resume Course' : 'Start Course'}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    {/* E. Prominent AI Tutor Command Card (Subscription-Aware) */}
                    <section className="ve-enter ve-stagger-5 ve-obsidian-card relative overflow-hidden rounded-3xl p-6">
                      <div className="pointer-events-none absolute inset-x-12 top-0 h-px ve-gold-hairline" />
                      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <div className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.16em] text-[#E2C98E]">
                            {hasAiTutorAccess ? (
                              <MessageSquare className="h-3.5 w-3.5 text-[#C5A15D]" />
                            ) : (
                              <Lock className="h-3.5 w-3.5 text-[#C5A15D]" />
                            )}
                            {hasAiTutorAccess ? 'Included in your plan' : 'Upgrade to unlock'}
                          </div>
                          <h2 className="mt-2 font-display text-xl font-semibold text-[#F5F2EA]">
                            AI Academic Tutor
                          </h2>
                          <p className="mt-1.5 max-w-lg text-sm leading-relaxed text-[#A6A198]">
                            {weakTopics.length > 0
                              ? `Work step-by-step through your weakest CBT topics: ${weakTopics.join(' · ')}.`
                              : 'Ask syllabus-aligned questions for worked derivations, formula checks, and exam pacing strategies.'}
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => navigate('ai-tutor')}
                          className={`${hasAiTutorAccess ? 've-btn-gold' : 've-btn-ghost'} inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer`}
                        >
                          {hasAiTutorAccess ? 'Open AI Tutor' : 'View AI Tutor'}
                          <ArrowRight className="h-4 w-4" />
                        </button>
                      </div>
                    </section>
                  </div>

                  {/* Right Agenda & Upcoming Activities Column */}
                  <aside className="space-y-5 xl:col-span-4 ve-enter ve-stagger-4">
                    {/* Calendar Strip + Upcoming Live Classes */}
                    <div className="ve-obsidian-card rounded-3xl p-5">
                      <div className="flex items-center justify-between">
                        <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Weekly Schedule</h2>
                        <Calendar className="h-4 w-4 text-[#C5A15D]" />
                      </div>
                      <div className="mt-4">
                        <WeeklyDayStrip sessions={liveSessions} />
                      </div>

                      <div className="mt-5 border-t border-white/[0.07] pt-4">
                        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#7D786F]">
                          Upcoming Live Classes
                        </p>
                        <div className="mt-3 space-y-2.5">
                          {liveSessions.length === 0 ? (
                            <p className="text-xs text-[#A6A198]">No live classes scheduled right now.</p>
                          ) : (
                            liveSessions.slice(0, 3).map((s) => (
                              <button
                                key={s.id}
                                type="button"
                                onClick={() => navigate('live-classes')}
                                className="w-full rounded-xl border border-white/[0.06] bg-[#141414] p-3 text-left transition-colors hover:border-[#C5A15D]/35 hover:bg-[#202020] cursor-pointer"
                              >
                                <div className="flex items-center justify-between text-[10px] font-mono">
                                  <span className="text-[#E2C98E] uppercase">{s.subject}</span>
                                  <span className={s.status === 'live' ? 'text-[#4EA87C]' : 'text-[#A6A198]'}>
                                    {s.status}
                                  </span>
                                </div>
                                <p className="mt-1 text-xs font-semibold text-[#F5F2EA]">{s.title}</p>
                                <p className="mt-0.5 text-[11px] text-[#A6A198]">{s.instructorName}</p>
                              </button>
                            ))
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Available Examinations */}
                    <div className="ve-obsidian-card rounded-3xl p-5">
                      <div className="flex items-center justify-between">
                        <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Upcoming Exams</h2>
                        <button
                          type="button"
                          onClick={() => navigate('mock-exams')}
                          className="text-[11px] font-medium text-[#E2C98E] hover:underline cursor-pointer"
                        >
                          View all
                        </button>
                      </div>
                      <div className="mt-3 divide-y divide-white/[0.07]">
                        {exams.slice(0, 3).map((ex) => (
                          <div key={ex.id} className="flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-0">
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold text-[#F5F2EA]">{ex.title}</p>
                              <p className="mt-0.5 font-mono text-[10px] text-[#A6A198] tabular-nums">
                                {ex.subject} · {ex.questionCount}Q · {ex.durationMinutes}m
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => onStartExam(ex.id)}
                              className="ve-btn-ghost rounded-full px-3 py-1 text-[11px] font-medium shrink-0 cursor-pointer"
                            >
                              Start
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Recommended Next Steps (Student Intelligence — real entities only) */}
                    {studentIntel.recommendations.length > 0 && (
                      <div className="ve-obsidian-card rounded-3xl p-5">
                        <div className="flex items-center justify-between">
                          <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Recommended Next Steps</h2>
                          <button
                            type="button"
                            onClick={() => navigate('performance')}
                            className="text-[11px] font-medium text-[#E2C98E] hover:underline cursor-pointer"
                          >
                            Full report
                          </button>
                        </div>
                        <div className="mt-3 space-y-2.5">
                          {studentIntel.recommendations.slice(0, 3).map((rec) => (
                            <div
                              key={rec.id}
                              className="rounded-xl border border-white/[0.06] bg-[#141414] p-3"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#C5A15D]">
                                  {rec.targetType}
                                </p>
                                <span
                                  className={`font-mono text-[9px] uppercase ${
                                    rec.priority === 'high'
                                      ? 'text-[#E88A7C]'
                                      : rec.priority === 'medium'
                                        ? 'text-[#E2C98E]'
                                        : 'text-[#A6A198]'
                                  }`}
                                >
                                  {rec.priority}
                                </span>
                              </div>
                              <p className="mt-1 text-xs font-semibold text-[#F5F2EA]">{rec.title}</p>
                              <p className="mt-0.5 text-[11px] leading-snug text-[#A6A198]">{rec.reason}</p>
                              <button
                                type="button"
                                onClick={() => {
                                  if (rec.targetType === 'lesson' && rec.courseId) {
                                    setSelectedCourseId(rec.courseId);
                                    navigate('video-lessons');
                                  } else if (rec.targetType === 'exam') {
                                    onStartExam(rec.targetId);
                                  } else {
                                    navigate('results');
                                  }
                                }}
                                className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-[#E2C98E] hover:underline cursor-pointer"
                              >
                                {rec.actionLabel}
                                <ArrowRight className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Recommended Lessons */}
                    {recommendedLessons.length > 0 && (
                      <div className="ve-obsidian-card rounded-3xl p-5">
                        <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Recommended Lessons</h2>
                        <div className="mt-3 space-y-2.5">
                          {recommendedLessons.map((l) => (
                            <button
                              key={l.id}
                              type="button"
                              onClick={() => {
                                setSelectedCourseId(l.courseId);
                                navigate('video-lessons');
                              }}
                              className="flex w-full items-center gap-3 rounded-xl border border-white/[0.06] bg-[#141414] p-3 text-left transition-colors hover:border-[#C5A15D]/35 hover:bg-[#202020] cursor-pointer"
                            >
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#C5A15D]/14 text-[#E2C98E]">
                                <Play className="h-3.5 w-3.5 fill-current" />
                              </div>
                              <div className="min-w-0">
                                <p className="truncate text-xs font-medium text-[#F5F2EA]">{l.title}</p>
                                <p className="truncate text-[10px] text-[#A6A198]">{l.topicTitle}</p>
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Recently Added Study Materials & Announcements */}
                    <div className="ve-obsidian-card rounded-3xl p-5 space-y-5">
                      {recentMaterials.length > 0 && (
                        <div>
                          <div className="flex items-center justify-between">
                            <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Study Materials</h2>
                            <button
                              type="button"
                              onClick={() => navigate('study-materials')}
                              className="text-[11px] font-medium text-[#E2C98E] hover:underline cursor-pointer"
                            >
                              Library
                            </button>
                          </div>
                          <div className="mt-2.5 space-y-2">
                            {recentMaterials.map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => {
                                  setSelectedCourseId(m.courseId);
                                  navigate('video-lessons');
                                }}
                                className="flex w-full items-center gap-2.5 text-left text-xs text-[#D8D1C2] hover:text-[#E2C98E] cursor-pointer"
                              >
                                <FileText className="h-3.5 w-3.5 shrink-0 text-[#C5A15D]" />
                                <span className="truncate">{m.resourceTitle}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className={recentMaterials.length > 0 ? 'border-t border-white/[0.07] pt-4' : ''}>
                        <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Announcements</h2>
                        <div className="mt-2.5 space-y-3">
                          {announcements.length === 0 ? (
                            <p className="text-xs text-[#A6A198]">No new academic notices.</p>
                          ) : (
                            announcements.slice(0, 2).map((a) => (
                              <div key={a.id} className="text-xs">
                                <p className="font-semibold text-[#F5F2EA]">{a.title}</p>
                                <p className="mt-1 leading-relaxed text-[#A6A198]">{a.body}</p>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    </div>
                  </aside>
                </div>
              </div>
            )}

            {/* ============================================================
                SECONDARY PORTAL VIEWS (ALL OBSIDIAN DARK)
               ============================================================ */}

            {view === 'my-learning' && (
              <div className="space-y-6">
                <div>
                  <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">My Learning</h1>
                  <p className="mt-1 text-sm text-[#A6A198]">Resume enrolled courses and review your bookmarked lessons.</p>
                </div>

                {enrolledCourses.length === 0 ? (
                  <EmptyState
                    icon={<GraduationCap className="h-5 w-5" />}
                    title="No enrolled courses yet"
                    description="Explore our syllabus-aligned courses and enrol to begin tracking your mastery."
                    actionLabel="Browse Courses"
                    onAction={() => navigate('courses')}
                  />
                ) : (
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                    {enrolledCourses.map((c) => {
                      const cLessons = lessons.filter((l) => l.courseId === c.id);
                      const done = cLessons.filter((l) =>
                        progressList.some((p) => p.lessonId === l.id && p.completed),
                      ).length;
                      const pct = cLessons.length > 0 ? Math.round((done / cLessons.length) * 100) : 0;
                      return (
                        <div key={c.id} className="ve-obsidian-card ve-obsidian-card-interactive rounded-2xl p-6">
                          <div className="flex items-start justify-between gap-4">
                            <div className="min-w-0">
                              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#C5A15D]">
                                {c.subject} · {c.instructorName}
                              </p>
                              <h3 className="mt-1.5 font-display text-lg font-semibold text-[#F5F2EA]">{c.title}</h3>
                            </div>
                            <RadialProgressRing percent={pct} size={52} strokeWidth={3.5} />
                          </div>
                          <div className="mt-4 flex justify-between text-xs text-[#A6A198]">
                            <span>
                              {done} of {cLessons.length} lessons completed
                            </span>
                            <span className="font-mono font-semibold text-[#E2C98E] tabular-nums">{pct}%</span>
                          </div>
                          <AnimatedProgressBar percent={pct} className="mt-2" />
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCourseId(c.id);
                              navigate('video-lessons');
                            }}
                            className="ve-btn-gold mt-5 rounded-full px-5 py-2 text-xs font-semibold cursor-pointer"
                          >
                            Continue Learning
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {bookmarks.length > 0 && (
                  <div className="ve-obsidian-card rounded-2xl p-6">
                    <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Saved Bookmarks</h2>
                    <div className="mt-3 divide-y divide-white/[0.07]">
                      {bookmarks.map((b) => (
                        <div key={b.id} className="flex items-center justify-between py-2.5 text-sm">
                          <span className="text-[#D8D1C2]">{b.title}</span>
                          <span className="font-mono text-[11px] uppercase text-[#A6A198]">{b.itemType}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {view === 'courses' && (
              <div className="space-y-6">
                <div>
                  <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Course Catalogue</h1>
                  <p className="mt-1 text-sm text-[#A6A198]">
                    Structured courses organised by Programme, Subject, Topic, Chapter, and Lesson.
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
                  {courses.map((course) => {
                    const isEnrolled = enrolledCourseIds.has(course.id);
                    const hasAccess = canAccessCourse(course, entitlements);
                    return (
                      <div
                        key={course.id}
                        className="ve-obsidian-card ve-obsidian-card-interactive group flex flex-col overflow-hidden rounded-2xl"
                      >
                        <CourseMedia course={course} />
                        <div className="flex flex-1 flex-col p-5">
                          <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">
                            <span>{course.subject} · {course.requiredPlan === 'free' ? 'Free Tier' : `${course.requiredPlan} plan`}</span>
                            {!hasAccess && (
                              <span className="inline-flex items-center gap-1 text-[#E2C98E]">
                                <Lock className="h-3 w-3" /> Locked
                              </span>
                            )}
                          </div>
                          <h3 className="mt-1.5 font-display text-lg font-semibold text-[#F5F2EA]">{course.title}</h3>
                          <p className="mt-2 flex-1 text-sm leading-relaxed text-[#A6A198]">{course.description}</p>
                          <div className="mt-5">
                            {!hasAccess ? (
                              <button
                                type="button"
                                onClick={() => navigate('subscription')}
                                className="ve-btn-ghost inline-flex w-full items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium cursor-pointer"
                              >
                                <Lock className="h-3.5 w-3.5" />
                                Unlock with {formatRequiredPlanLabel(course.requiredPlan)}
                              </button>
                            ) : isEnrolled ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedCourseId(course.id);
                                  navigate('video-lessons');
                                }}
                                className="ve-btn-gold w-full rounded-full px-4 py-2.5 text-sm font-semibold cursor-pointer"
                              >
                                Open Lessons
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={async () => {
                                  await enrollInCourse(profile.uid, course.id);
                                  await loadUserData();
                                  showToast(`Enrolled in ${course.title}.`);
                                }}
                                className="ve-btn-ghost w-full rounded-full px-4 py-2.5 text-sm font-medium cursor-pointer"
                              >
                                Enrol Now
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {view === 'video-lessons' && (
              <VideoLearningEngine
                userId={profile.uid}
                programmes={programmes}
                courses={courses}
                lessons={lessons}
                progressList={progressList}
                bookmarks={bookmarks}
                entitlements={entitlements}
                initialCourseId={selectedCourseId}
                onProgressUpdated={() => void loadUserData()}
                onBookmarkUpdated={() => void loadUserData()}
                onGoToSubscription={() => navigate('subscription')}
              />
            )}

            {view === 'live-classes' && (
              <LiveClassroom
                sessions={liveSessions}
                userId={profile.uid}
                userName={profile.displayName}
                entitlements={entitlements}
                onGoToSubscription={() => navigate('subscription')}
              />
            )}

            {view === 'ai-tutor' && (
              <AITutorView
                profile={profile}
                isEntitled={hasAiTutorAccess}
                attempts={attempts}
                plans={plans}
                onGoToSubscription={() => navigate('subscription')}
              />
            )}

            {(view === 'cbt-practice' || view === 'mock-exams') && (
              <div className="space-y-6">
                <div>
                  <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">
                    {view === 'cbt-practice' ? 'CBT Practice Drills' : 'Timed Mock Examinations'}
                  </h1>
                  <p className="mt-1 text-sm text-[#A6A198]">
                    Server-graded CBT papers with countdown timer, mark-for-review navigator, and post-submission explanations.
                  </p>
                </div>

                {/* Quick toggle between Practice and Timed Mocks */}
                <div className="inline-flex rounded-full border border-white/[0.09] bg-[#141414] p-1">
                  <button
                    type="button"
                    onClick={() => navigate('mock-exams')}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      view === 'mock-exams' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'
                    }`}
                  >
                    Timed Mocks
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('cbt-practice')}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      view === 'cbt-practice' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'
                    }`}
                  >
                    Practice Drills
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                  {exams
                    .filter((ex) => (view === 'cbt-practice' ? ex.examType === 'practice' : ex.examType === 'mock'))
                    .map((ex) => {
                      const hasExamAccess = canAccessExam(ex, entitlements);
                      return (
                        <div
                          key={ex.id}
                          className="ve-obsidian-card ve-obsidian-card-interactive flex flex-col justify-between rounded-2xl p-6"
                        >
                          <div>
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-mono uppercase tracking-[0.14em] text-[#E2C98E]">{ex.subject}</span>
                              <span className="font-mono text-[#A6A198] tabular-nums">{ex.durationMinutes} min</span>
                            </div>
                            <h3 className="mt-2.5 font-display text-lg font-semibold text-[#F5F2EA]">{ex.title}</h3>
                            <p className="mt-2 font-mono text-xs text-[#A6A198] tabular-nums">
                              {ex.questionCount} objective questions · {ex.marksPerQuestion} marks each
                            </p>
                            <div className="mt-2.5 flex flex-wrap gap-1.5 font-mono text-[10px]">
                              {ex.negativeMarking && (
                                <span className="rounded-full border border-[#D9A44A]/35 bg-[#2A2112] px-2.5 py-0.5 text-[#F2D399]">
                                  -0.5 wrong
                                </span>
                              )}
                              {ex.randomize && (
                                <span className="rounded-full border border-white/[0.1] bg-[#191919] px-2.5 py-0.5 text-[#D8D1C2]">
                                  Randomised
                                </span>
                              )}
                              {ex.showExplanations === false && (
                                <span className="rounded-full border border-white/[0.1] bg-[#191919] px-2.5 py-0.5 text-[#A6A198]">
                                  Expl. restricted
                                </span>
                              )}
                            </div>
                            {!hasExamAccess && (
                              <p className="mt-2 inline-flex items-center gap-1.5 font-mono text-[11px] text-[#E2C98E]">
                                <Lock className="h-3 w-3" />
                                Requires {formatRequiredPlanLabel(ex.requiredPlan)}
                              </p>
                            )}
                          </div>
                          {hasExamAccess ? (
                            <button
                              type="button"
                              onClick={() => onStartExam(ex.id)}
                              className="ve-btn-gold mt-6 w-full rounded-full px-4 py-2.5 text-sm font-semibold cursor-pointer"
                            >
                              Start Examination
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => navigate('subscription')}
                              className="ve-btn-ghost mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold cursor-pointer"
                            >
                              <Lock className="h-3.5 w-3.5" />
                              Upgrade to Unlock
                            </button>
                          )}
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

            {view === 'study-materials' && (
              <div className="space-y-6">
                <div>
                  <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Study Materials</h1>
                  <p className="mt-1 text-sm text-[#A6A198]">
                    Formula sheets, revision packs, and worked example guides attached to your lessons.
                  </p>
                </div>
                <div className="ve-obsidian-card divide-y divide-white/[0.07] rounded-2xl overflow-hidden">
                  {lessons
                    .filter((l) => Boolean(l.resourceTitle))
                    .map((l) => (
                      <div key={l.id} className="flex flex-wrap items-center justify-between gap-4 p-5 hover:bg-[#202020]/50 transition-colors">
                        <div className="min-w-0">
                          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">
                            {l.topicTitle} · {l.chapterTitle}
                          </p>
                          <h3 className="mt-1 text-sm font-semibold text-[#F5F2EA]">{l.resourceTitle}</h3>
                          <p className="mt-0.5 text-xs text-[#A6A198]">From lesson: {l.title}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCourseId(l.courseId);
                            navigate('video-lessons');
                          }}
                          className="ve-btn-ghost rounded-full px-4 py-1.5 text-xs font-medium cursor-pointer"
                        >
                          Open Lesson
                        </button>
                      </div>
                    ))}
                </div>
              </div>
            )}

            {view === 'results' && (
              <ExamHistoryView
                attempts={attempts}
                exams={exams}
                onStartExam={onStartExam}
                onGoToLessons={() => navigate('video-lessons')}
              />
            )}

            {view === 'performance' && (
              <PerformanceView
                attempts={attempts}
                progressList={progressList}
                lessons={lessons}
                courses={courses}
                exams={exams}
                totalLessons={lessons.length}
                targetScore={targetScore}
                onStartExam={onStartExam}
                onOpenLesson={(courseId) => {
                  setSelectedCourseId(courseId);
                  navigate('video-lessons');
                }}
                onOpenResults={() => navigate('results')}
                onGoToLessons={() => navigate('video-lessons')}
                onOpenTutor={() => navigate('ai-tutor')}
              />
            )}

            {view === 'notifications' && (
              <div className="space-y-5">
                <div>
                  <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Notifications</h1>
                  <p className="mt-1 text-sm text-[#A6A198]">Updates on live classes, mock releases, and account activity.</p>
                </div>
                <div className="ve-obsidian-card divide-y divide-white/[0.07] rounded-2xl overflow-hidden">
                  {notifications.map((n) => (
                    <div key={n.id} className="flex items-start justify-between gap-4 p-5 hover:bg-[#202020]/40 transition-colors">
                      <div>
                        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">
                          {n.category} · {formatDateShort(n.createdAt)}
                        </p>
                        <h3 className={`mt-1 text-sm ${n.isRead ? 'font-medium text-[#D8D1C2]' : 'font-semibold text-[#F5F2EA]'}`}>
                          {n.title}
                        </h3>
                        <p className="mt-1 text-xs leading-relaxed text-[#A6A198]">{n.message}</p>
                      </div>
                      {!n.isRead && (
                        <button
                          type="button"
                          onClick={async () => {
                            await markNotificationRead(n.id);
                            await loadUserData();
                          }}
                          className="text-xs font-medium text-[#E2C98E] hover:underline whitespace-nowrap cursor-pointer"
                        >
                          Mark read
                        </button>
                      )}
                    </div>
                  ))}
                  {notifications.length === 0 && (
                    <div className="p-10 text-center text-sm text-[#A6A198]">You are all caught up.</div>
                  )}
                </div>
              </div>
            )}

            {view === 'subscription' && (
              <div className="space-y-6">
                {/* Current Plan & Entitlements */}
                <div className="ve-obsidian-card relative overflow-hidden rounded-3xl p-6 sm:p-8">
                  <div className="pointer-events-none absolute inset-x-12 top-0 h-px ve-gold-hairline" />
                  <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
                    <div>
                      <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#C5A15D]">Current Plan</p>
                      <h1 className="mt-1.5 font-display text-3xl font-semibold text-[#F5F2EA]">
                        {profile.subscriptionPlan || 'Free Tier'}
                      </h1>
                      <p className="mt-1.5 text-sm text-[#A6A198]">
                        Status:{' '}
                        <span
                          className={
                            entitlements.isExpired
                              ? 'text-[#D66363] font-medium'
                              : entitlements.tier !== 'free' || entitlements.isAdmin
                                ? 'text-[#4EA87C] font-medium'
                                : 'text-[#E2C98E] font-medium'
                          }
                        >
                          {entitlements.isExpired ? 'expired' : profile.subscriptionStatus}
                        </span>
                        {entitlements.expiresAtMs && (
                          <>
                            <span className="mx-2 text-white/20">·</span>
                            <span className="font-mono text-xs text-[#D8D1C2]">
                              {entitlements.isExpired ? 'Expired ' : 'Renews '}
                              {formatDateShort(new Date(entitlements.expiresAtMs))}
                            </span>
                          </>
                        )}
                        <span className="mx-2 text-white/20">·</span>
                        Verified via Paystack backend webhooks
                      </p>
                    </div>

                    <div className="grid grid-cols-3 gap-4 border-t border-white/[0.07] pt-5 lg:border-t-0 lg:border-l lg:pl-8 lg:pt-0 text-center sm:text-left">
                      <div>
                        <p className="text-[11px] text-[#A6A198]">Courses</p>
                        <p className="mt-0.5 font-mono text-xl font-semibold text-[#F5F2EA] tabular-nums">{enrolledCourses.length}</p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[#A6A198]">CBTs Taken</p>
                        <p className="mt-0.5 font-mono text-xl font-semibold text-[#F5F2EA] tabular-nums">{attempts.length}</p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[#A6A198]">AI Tutor</p>
                        <p className={`mt-0.5 font-mono text-sm font-semibold ${hasAiTutorAccess ? 'text-[#4EA87C]' : 'text-[#D9A44A]'}`}>
                          {hasAiTutorAccess ? 'Unlocked' : 'Locked'}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Plans Comparison Grid */}
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                  {plans.map((plan) => {
                    const isCurrent = currentPlanObj?.id === plan.id;
                    return (
                      <div
                        key={plan.id}
                        className={`ve-obsidian-card flex flex-col justify-between rounded-2xl p-6 ${
                          plan.aiTutorAccess ? 'border-[#C5A15D]/35' : ''
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#A6A198]">{plan.audience}</p>
                            {isCurrent && (
                              <span className="font-mono text-[10px] uppercase tracking-wider text-[#4EA87C]">Active</span>
                            )}
                          </div>
                          <h3 className="mt-2 font-display text-xl font-semibold text-[#F5F2EA]">{plan.name}</h3>
                          <div className="mt-3 font-mono text-2xl font-semibold text-[#E2C98E] tabular-nums">
                            {formatNgn(plan.priceNgn)}{' '}
                            <span className="text-xs font-normal text-[#A6A198]">/ {plan.durationDays}d</span>
                          </div>
                          <p className="mt-2.5 text-sm leading-relaxed text-[#A6A198]">{plan.description}</p>

                          <ul className="mt-5 space-y-2.5 border-t border-white/[0.07] pt-4 text-xs text-[#D8D1C2]">
                            {[
                              { label: 'CBT Practice Drills', ok: plan.cbtAccess !== false },
                              { label: 'Timed Mock Examinations', ok: plan.mockAccess !== false },
                              { label: 'Live Instructor Classes', ok: Boolean(plan.liveClassAccess) },
                              { label: 'Downloadable Study Materials', ok: plan.materialAccess !== false },
                            ].map((ent) => (
                              <li key={ent.label} className="flex items-start gap-2">
                                {ent.ok ? (
                                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C5A15D]" />
                                ) : (
                                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#7D786F]" />
                                )}
                                <span className={ent.ok ? 'text-[#D8D1C2]' : 'text-[#7D786F]'}>{ent.label}</span>
                              </li>
                            ))}
                            <li className="flex items-start gap-2">
                              {plan.aiTutorAccess ? (
                                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4EA87C]" />
                              ) : (
                                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#7D786F]" />
                              )}
                              <span className={plan.aiTutorAccess ? 'text-[#E2C98E] font-medium' : 'text-[#7D786F]'}>
                                {plan.aiTutorAccess ? 'AI Academic Tutor included' : 'AI Tutor not included'}
                              </span>
                            </li>
                          </ul>
                        </div>

                        <button
                          type="button"
                          disabled={checkoutBusy}
                          onClick={() => void handleSubscribe(plan)}
                          className={`${plan.aiTutorAccess ? 've-btn-gold' : 've-btn-ghost'} mt-6 w-full rounded-full py-2.5 text-sm font-semibold cursor-pointer`}
                        >
                          {isCurrent ? 'Renew with Paystack' : 'Pay with Paystack'}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {paymentNotice && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs ${
                      paymentNotice.tone === 'success'
                        ? 'border-[#4EA87C]/35 bg-[#13261D] text-[#B9E6CF]'
                        : paymentNotice.tone === 'pending'
                          ? 'border-[#D9A44A]/35 bg-[#2A2112] text-[#F2D399]'
                          : 'border-[#C76E60]/35 bg-[#2C1714] text-[#F2B5AC]'
                    }`}
                  >
                    <span>{paymentNotice.message}</span>
                    {paymentNotice.reference && paymentNotice.tone === 'pending' && (
                      <button
                        type="button"
                        disabled={verifyingRef === paymentNotice.reference}
                        onClick={() => void verifyPaymentReference(paymentNotice.reference!)}
                        className="ve-btn-ghost rounded-full px-3 py-1 text-[11px] font-medium cursor-pointer"
                      >
                        {verifyingRef === paymentNotice.reference ? 'Verifying...' : 'Re-check Status'}
                      </button>
                    )}
                  </div>
                )}

                {subscriptions.length > 0 && (
                  <div className="ve-obsidian-card rounded-2xl p-6">
                    <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Subscription History</h2>
                    <div className="mt-3 divide-y divide-white/[0.07]">
                      {subscriptions.map((s) => (
                        <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                          <span className="font-medium text-[#F5F2EA]">
                            {s.planName} · <span className="font-mono text-[#A6A198]">{s.paymentRef}</span>
                          </span>
                          <div className="flex items-center gap-2.5">
                            <span className="font-mono text-[#E2C98E] tabular-nums">
                              {formatNgn(s.amountNgn)} · <span className="text-[#A6A198]">{s.status}</span>
                            </span>
                            {s.status === 'pending' && s.paymentRef && (
                              <button
                                type="button"
                                disabled={verifyingRef === s.paymentRef}
                                onClick={() => void verifyPaymentReference(s.paymentRef)}
                                className="ve-btn-ghost rounded-full px-2.5 py-1 text-[10px] font-medium cursor-pointer"
                              >
                                {verifyingRef === s.paymentRef ? 'Checking...' : 'Verify'}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {view === 'profile' && (
              <div className="ve-obsidian-card max-w-xl rounded-3xl p-6 sm:p-8">
                <h1 className="font-display text-xl font-semibold text-[#F5F2EA]">Profile &amp; Settings</h1>
                <p className="mt-1 text-xs text-[#A6A198]">Keep your target UTME score and contact details up to date.</p>
                <form
                  className="mt-6 space-y-4"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await updateUserProfile(profile.uid, {
                      displayName: pName,
                      phone: pPhone,
                      programmeInterest: pProg,
                      targetScore: pTarget,
                    });
                    onRefreshProfile();
                    showToast('Profile saved.');
                  }}
                >
                  <div>
                    <label className="block text-xs font-medium text-[#D8D1C2]">Full Name</label>
                    <input value={pName} onChange={(e) => setPName(e.target.value)} className="ve-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#D8D1C2]">Email (verified)</label>
                    <input
                      disabled
                      value={profile.email}
                      className="mt-1.5 w-full rounded-xl border border-white/[0.06] bg-[#141414] px-3.5 py-2.5 text-sm text-[#7D786F]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#D8D1C2]">Phone Number</label>
                    <input
                      value={pPhone}
                      onChange={(e) => setPPhone(e.target.value)}
                      placeholder="+234 ..."
                      className="ve-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-[#D8D1C2]">Primary Programme</label>
                      <select
                        value={pProg}
                        onChange={(e) => setPProg(e.target.value)}
                        className="ve-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm"
                      >
                        {programmes.map((p) => (
                          <option key={p.id} value={p.name} className="bg-[#111111] text-[#F5F2EA]">
                            {p.code}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#D8D1C2]">Target UTME Score</label>
                      <input
                        type="number"
                        min={100}
                        max={400}
                        value={pTarget}
                        onChange={(e) => setPTarget(Number(e.target.value))}
                        className="ve-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm font-mono tabular-nums"
                      />
                    </div>
                  </div>
                  <button type="submit" className="ve-btn-gold mt-2 rounded-full px-6 py-2.5 text-sm font-semibold cursor-pointer">
                    Save Changes
                  </button>
                </form>
              </div>
            )}

            {view === 'support' && (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5">
                  <h1 className="font-display text-xl font-semibold text-[#F5F2EA]">Help &amp; Support</h1>
                  <p className="mt-1 text-xs text-[#A6A198]">Reach the academic desk directly for billing or syllabus support.</p>
                  <form
                    className="mt-5 space-y-3.5"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (supSubject.trim().length < 2 || supMessage.trim().length < 5) return;
                      await createSupportRequest({
                        userId: profile.uid,
                        userEmail: profile.email,
                        userName: profile.displayName,
                        subject: supSubject,
                        message: supMessage,
                      });
                      setSupSubject('');
                      setSupMessage('');
                      await loadUserData();
                      showToast('Support ticket submitted.');
                    }}
                  >
                    <input
                      value={supSubject}
                      onChange={(e) => setSupSubject(e.target.value)}
                      placeholder="Subject"
                      className="ve-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                    />
                    <textarea
                      value={supMessage}
                      onChange={(e) => setSupMessage(e.target.value)}
                      rows={4}
                      placeholder="Describe how we can help..."
                      className="ve-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                    />
                    <button type="submit" className="ve-btn-gold w-full rounded-full py-2.5 text-sm font-semibold cursor-pointer">
                      Submit Ticket
                    </button>
                  </form>
                </div>

                <div className="space-y-3 lg:col-span-7">
                  {tickets.map((t) => (
                    <div key={t.id} className="ve-obsidian-card rounded-2xl p-5">
                      <div className="flex justify-between font-mono text-[11px] text-[#A6A198]">
                        <span>{formatDateShort(t.createdAt)}</span>
                        <span className="uppercase text-[#E2C98E]">{t.status}</span>
                      </div>
                      <h3 className="mt-1.5 text-sm font-semibold text-[#F5F2EA]">{t.subject}</h3>
                      <p className="mt-1 text-xs leading-relaxed text-[#A6A198]">{t.message}</p>
                      {t.reply && (
                        <p className="mt-3 rounded-xl border border-[#C5A15D]/20 bg-[#141414] p-3 text-xs text-[#D8D1C2]">
                          <span className="font-semibold text-[#E2C98E]">Reply: </span>
                          {t.reply}
                        </p>
                      )}
                    </div>
                  ))}
                  {tickets.length === 0 && (
                    <div className="ve-obsidian-panel rounded-2xl p-8 text-center text-sm text-[#A6A198]">
                      No tickets opened yet.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </main>

        {/* Compact Mobile Bottom Navigation (56px, Smoked Obsidian Glass) */}
        <nav className="fixed inset-x-0 bottom-0 z-30 flex h-14 items-center justify-around border-t border-white/[0.08] bg-[#080808]/95 backdrop-blur-xl lg:hidden">
          <button
            type="button"
            onClick={() => navigate('dashboard')}
            className={`flex flex-col items-center gap-0.5 text-[10px] font-medium cursor-pointer ${
              view === 'dashboard' ? 'text-[#E2C98E]' : 'text-[#A6A198]'
            }`}
          >
            <LayoutDashboard className="h-4 w-4" />
            Home
          </button>
          <button
            type="button"
            onClick={() => navigate('video-lessons')}
            className={`flex flex-col items-center gap-0.5 text-[10px] font-medium cursor-pointer ${
              view === 'video-lessons' ? 'text-[#E2C98E]' : 'text-[#A6A198]'
            }`}
          >
            <PlaySquare className="h-4 w-4" />
            Lessons
          </button>
          <button
            type="button"
            onClick={() => navigate('mock-exams')}
            className={`flex flex-col items-center gap-0.5 text-[10px] font-medium cursor-pointer ${
              view === 'mock-exams' || view === 'cbt-practice' ? 'text-[#E2C98E]' : 'text-[#A6A198]'
            }`}
          >
            <ClipboardCheck className="h-4 w-4" />
            CBT
          </button>
          <button
            type="button"
            onClick={() => navigate('performance')}
            className={`flex flex-col items-center gap-0.5 text-[10px] font-medium cursor-pointer ${
              view === 'performance' ? 'text-[#E2C98E]' : 'text-[#A6A198]'
            }`}
          >
            <BarChart3 className="h-4 w-4" />
            Stats
          </button>
          <button
            type="button"
            onClick={() => setMoreSheetOpen(true)}
            className={`flex flex-col items-center gap-0.5 text-[10px] font-medium cursor-pointer ${
              moreSheetOpen ? 'text-[#E2C98E]' : 'text-[#A6A198]'
            }`}
          >
            <MoreHorizontal className="h-4 w-4" />
            More
          </button>
        </nav>

        {/* Mobile Expandable Bottom Sheet ("More") */}
        {moreSheetOpen && (
          <div className="fixed inset-0 z-50 lg:hidden">
            <div
              onClick={() => setMoreSheetOpen(false)}
              className="ve-backdrop-enter absolute inset-0 bg-[#080808]/78 backdrop-blur-sm"
            />
            <div className="ve-sheet-enter absolute inset-x-0 bottom-0 max-h-[82vh] overflow-y-auto rounded-t-3xl border-t border-white/[0.1] bg-[#111111] p-5 pb-8 shadow-2xl">
              <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-white/[0.18]" />
              <div className="flex items-center justify-between mb-4">
                <span className="font-display text-sm font-semibold text-[#F5F2EA]">All Destinations</span>
                <button
                  type="button"
                  onClick={() => setMoreSheetOpen(false)}
                  aria-label="Close menu"
                  className="rounded-full p-1.5 text-[#A6A198] hover:bg-[#202020] hover:text-[#F5F2EA] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {[...PRIMARY_NAV, ...SECONDARY_NAV]
                  .filter((item) => !['dashboard', 'video-lessons', 'mock-exams', 'performance'].includes(item.id))
                  .map((item) => {
                    const active = view === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => navigate(item.id)}
                        className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-xs font-medium cursor-pointer ${
                          active
                            ? 'border-[#C5A15D]/45 bg-[#C5A15D]/14 text-[#E2C98E]'
                            : 'border-white/[0.08] bg-[#191919] text-[#D8D1C2]'
                        }`}
                      >
                        <span className="text-[#C5A15D]">{item.icon}</span>
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
              </div>

              {isAdmin && (
                <div className="mt-5 border-t border-white/[0.08] pt-4">
                  <p className="mb-2.5 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">
                    <Shield className="h-3 w-3" />
                    Administration
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {ADMIN_NAV.map((item) => {
                      const active = isAdminNavActive(view, item.id);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => navigate(item.id)}
                          className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs cursor-pointer ${
                            active
                              ? 'border-[#C5A15D]/45 bg-[#C5A15D]/14 text-[#E2C98E]'
                              : 'border-white/[0.06] bg-[#141414] text-[#A6A198]'
                          }`}
                        >
                          <span className={active ? 'text-[#E2C98E]' : 'text-[#C5A15D]/70'}>{item.icon}</span>
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="mt-5 border-t border-white/[0.08] pt-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[#F5F2EA]">{profile.displayName}</p>
                  <p className="truncate text-[11px] text-[#A6A198]">{profile.email}</p>
                </div>
                <button
                  type="button"
                  onClick={onLogout}
                  className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium shrink-0 cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign out
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
