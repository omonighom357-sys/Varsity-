import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  INITIAL_ANNOUNCEMENTS,
  INITIAL_COURSES,
  INITIAL_EXAMINATIONS,
  INITIAL_INSTRUCTORS,
  INITIAL_LESSONS,
  INITIAL_LIVE_SESSIONS,
  INITIAL_PLANS,
  INITIAL_PROGRAMMES,
} from './catalog';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  OperationType,
  db,
  handleFirestoreError,
  isOfflineFirestoreError,
} from './firebase';
import type {
  Announcement,
  AuditLog,
  Bookmark,
  Course,
  Enrollment,
  ExamAttemptRecord,
  Examination,
  InstructorProfile,
  Lesson,
  LessonProgress,
  LiveMessage,
  LiveSession,
  NotificationItem,
  PaymentRecord,
  PlatformSetting,
  Programme,
  QuestionBankItem,
  SubscriptionPlan,
  SubscriptionRecord,
  SupportRequest,
  UserProfile,
} from '../types';

export function cleanId(prefix = 'id'): string {
  const rand = Math.random().toString(36).slice(2, 9);
  return `${prefix}-${Date.now().toString(36)}-${rand}`.replace(/[^a-zA-Z0-9_\-]/g, '');
}

function clamp(str: string | undefined, max: number): string {
  return (str ?? '').trim().slice(0, max);
}

export function sanitizeSafeUrl(raw: string | undefined, allowHash = false): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  if (allowHash && /^#[a-zA-Z0-9_\-]+$/.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed.slice(0, 500);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 500);
    }
    return '';
  } catch {
    return '';
  }
}

export function formatNgn(amount: number): string {
  return `₦${Number(amount || 0).toLocaleString('en-NG')}`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatDateShort(value: unknown): string {
  if (!value) return '—';
  let date: Date | null = null;
  if (typeof value === 'string') {
    date = new Date(value);
  } else if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
    date = (value as { toDate: () => Date }).toDate();
  }
  if (!date || Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Users
export async function syncUserProfile(params: {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  emailVerified: boolean;
}): Promise<UserProfile> {
  const ref = doc(db, 'users', params.uid);
  const isBootstrap = params.emailVerified && params.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
  const baseProfile = {
    uid: params.uid,
    displayName: clamp(params.displayName || params.email.split('@')[0] || 'Student', 120),
    email: clamp(params.email, 200),
    photoURL: clamp(params.photoURL, 500),
    role: (isBootstrap ? 'super_admin' : 'student') as UserProfile['role'],
    programmeInterest: 'JAMB UTME',
    phone: '',
    targetScore: 300,
    subscriptionPlan: isBootstrap ? 'Distinction Annual' : 'Free Tier',
    subscriptionStatus: (isBootstrap ? 'active' : 'free') as UserProfile['subscriptionStatus'],
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        return snap.data() as UserProfile;
      }
      await setDoc(ref, {
        ...baseProfile,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return baseProfile;
    } catch (err) {
      if (isOfflineFirestoreError(err)) {
        if (attempt === 0) {
          // Give Firestore auto-detected long polling a brief moment to connect and retry once
          await new Promise((resolve) => setTimeout(resolve, 900));
          continue;
        }
        return baseProfile;
      }
      handleFirestoreError(err, OperationType.WRITE, `users/${params.uid}`);
    }
  }
  return baseProfile;
}

export async function checkAdminStatus(uid: string, email: string | null, emailVerified: boolean): Promise<boolean> {
  if (emailVerified && email && email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) {
    return true;
  }
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export async function updateUserProfile(uid: string, data: Partial<Pick<UserProfile, 'displayName' | 'programmeInterest' | 'phone' | 'targetScore'>>) {
  try {
    await updateDoc(doc(db, 'users', uid), {
      ...(data.displayName !== undefined ? { displayName: clamp(data.displayName, 120) } : {}),
      ...(data.programmeInterest !== undefined ? { programmeInterest: clamp(data.programmeInterest, 80) } : {}),
      ...(data.phone !== undefined ? { phone: clamp(data.phone, 40) } : {}),
      ...(data.targetScore !== undefined ? { targetScore: Math.min(400, Math.max(0, Number(data.targetScore))) } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }
}

export async function adminUpdateUser(uid: string, data: Partial<Pick<UserProfile, 'role' | 'subscriptionPlan' | 'subscriptionStatus'>>) {
  try {
    await updateDoc(doc(db, 'users', uid), {
      ...data,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }
}

export async function syncAdminRegistryRole(params: {
  uid: string;
  role: UserProfile['role'];
  assignedBy: string;
}): Promise<void> {
  const ref = doc(db, 'admins', params.uid);
  try {
    if (params.role === 'student') {
      await deleteDoc(ref);
      return;
    }
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        role: params.role,
        assignedBy: clamp(params.assignedBy, 128),
      });
    } else {
      await setDoc(ref, {
        uid: params.uid,
        role: params.role,
        assignedBy: clamp(params.assignedBy, 128),
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `admins/${params.uid}`);
  }
}

export async function fetchAllUsers(): Promise<UserProfile[]> {
  try {
    const snap = await getDocs(query(collection(db, 'users'), limit(100)));
    return snap.docs.map((d) => d.data() as UserProfile);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'users');
  }
}

// Public Catalog reads (with graceful fallback to INITIAL_* if not yet seeded)
export async function fetchPublicProgrammes(): Promise<Programme[]> {
  try {
    const snap = await getDocs(query(collection(db, 'programmes'), where('isActive', '==', true), limit(25)));
    if (snap.empty) return INITIAL_PROGRAMMES;
    return snap.docs.map((d) => d.data() as Programme).sort((a, b) => a.orderIndex - b.orderIndex);
  } catch {
    return INITIAL_PROGRAMMES;
  }
}

export async function fetchPublicInstructors(): Promise<InstructorProfile[]> {
  try {
    const snap = await getDocs(query(collection(db, 'instructors'), limit(25)));
    if (snap.empty) return INITIAL_INSTRUCTORS;
    return snap.docs.map((d) => d.data() as InstructorProfile);
  } catch {
    return INITIAL_INSTRUCTORS;
  }
}

export async function fetchPublicCourses(): Promise<Course[]> {
  try {
    const snap = await getDocs(query(collection(db, 'courses'), where('isPublished', '==', true), limit(50)));
    if (snap.empty) return INITIAL_COURSES;
    return snap.docs.map((d) => d.data() as Course);
  } catch {
    return INITIAL_COURSES;
  }
}

export async function fetchCourseLessons(courseId?: string): Promise<Lesson[]> {
  try {
    const q = courseId
      ? query(collection(db, 'lessons'), where('isPublished', '==', true), where('courseId', '==', courseId), limit(100))
      : query(collection(db, 'lessons'), where('isPublished', '==', true), limit(100));
    const snap = await getDocs(q);
    const items = snap.empty
      ? INITIAL_LESSONS.filter((l) => !courseId || l.courseId === courseId)
      : snap.docs.map((d) => d.data() as Lesson);
    return items.sort((a, b) => a.orderIndex - b.orderIndex);
  } catch {
    return INITIAL_LESSONS.filter((l) => !courseId || l.courseId === courseId).sort((a, b) => a.orderIndex - b.orderIndex);
  }
}

export async function fetchAllLessonsAdmin(courseId?: string): Promise<Lesson[]> {
  try {
    const q = courseId
      ? query(collection(db, 'lessons'), where('courseId', '==', courseId), limit(200))
      : query(collection(db, 'lessons'), limit(200));
    const snap = await getDocs(q);
    const items = snap.empty
      ? INITIAL_LESSONS.filter((l) => !courseId || l.courseId === courseId)
      : snap.docs.map((d) => d.data() as Lesson);
    return items.sort((a, b) => a.orderIndex - b.orderIndex);
  } catch {
    return INITIAL_LESSONS.filter((l) => !courseId || l.courseId === courseId).sort((a, b) => a.orderIndex - b.orderIndex);
  }
}

export async function fetchPublicPlans(): Promise<SubscriptionPlan[]> {
  try {
    const snap = await getDocs(query(collection(db, 'subscription_plans'), where('isActive', '==', true), limit(20)));
    if (snap.empty) return INITIAL_PLANS;
    return snap.docs.map((d) => d.data() as SubscriptionPlan).sort((a, b) => a.orderIndex - b.orderIndex);
  } catch {
    return INITIAL_PLANS;
  }
}

export async function fetchPublicExams(): Promise<Examination[]> {
  try {
    const snap = await getDocs(query(collection(db, 'examinations'), where('isPublished', '==', true), limit(50)));
    if (snap.empty) return INITIAL_EXAMINATIONS;
    return snap.docs.map((d) => d.data() as Examination);
  } catch {
    return INITIAL_EXAMINATIONS;
  }
}

export async function fetchAllExamsAdmin(): Promise<Examination[]> {
  try {
    const snap = await getDocs(query(collection(db, 'examinations'), limit(100)));
    if (snap.empty) return INITIAL_EXAMINATIONS;
    return snap.docs.map((d) => d.data() as Examination);
  } catch {
    return INITIAL_EXAMINATIONS;
  }
}

export async function fetchLiveSessions(): Promise<LiveSession[]> {
  try {
    const snap = await getDocs(query(collection(db, 'live_sessions'), where('status', 'in', ['scheduled', 'live', 'ended']), limit(30)));
    if (snap.empty) return INITIAL_LIVE_SESSIONS;
    return snap.docs.map((d) => d.data() as LiveSession);
  } catch {
    return INITIAL_LIVE_SESSIONS;
  }
}

export async function fetchAnnouncements(): Promise<Announcement[]> {
  try {
    const snap = await getDocs(query(collection(db, 'announcements'), where('audience', 'in', ['all', 'students']), limit(20)));
    if (snap.empty) return INITIAL_ANNOUNCEMENTS;
    return snap.docs.map((d) => d.data() as Announcement);
  } catch {
    return INITIAL_ANNOUNCEMENTS;
  }
}

// Student-owned records
export async function fetchUserProgress(userId: string): Promise<LessonProgress[]> {
  try {
    const snap = await getDocs(query(collection(db, 'lesson_progress'), where('userId', '==', userId), limit(100)));
    return snap.docs.map((d) => d.data() as LessonProgress);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'lesson_progress');
  }
}

export async function saveLessonProgress(params: {
  userId: string;
  courseId: string;
  lessonId: string;
  lastPositionSeconds: number;
  durationSeconds: number;
  completed?: boolean;
}): Promise<void> {
  const id = `${params.userId}_${params.lessonId}`.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 175);
  const safeDuration = Math.max(1, Math.round(params.durationSeconds));
  const safePos = Math.min(safeDuration, Math.max(0, Math.round(params.lastPositionSeconds)));
  const pct = params.completed ? 100 : Math.min(100, Math.round((safePos / safeDuration) * 100));
  const payload = {
    id,
    userId: params.userId,
    courseId: params.courseId,
    lessonId: params.lessonId,
    lastPositionSeconds: safePos,
    durationSeconds: safeDuration,
    percentComplete: pct,
    completed: Boolean(params.completed || pct >= 90),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'lesson_progress', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `lesson_progress/${id}`);
  }
}

export async function fetchUserEnrollments(userId: string): Promise<Enrollment[]> {
  try {
    const snap = await getDocs(query(collection(db, 'enrollments'), where('userId', '==', userId), limit(50)));
    return snap.docs.map((d) => d.data() as Enrollment);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'enrollments');
  }
}

export async function enrollInCourse(userId: string, courseId: string): Promise<void> {
  const id = `${userId}_${courseId}`.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 175);
  try {
    await setDoc(doc(db, 'enrollments', id), {
      id,
      userId,
      courseId,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `enrollments/${id}`);
  }
}

export async function fetchUserBookmarks(userId: string): Promise<Bookmark[]> {
  try {
    const snap = await getDocs(query(collection(db, 'bookmarks'), where('userId', '==', userId), limit(50)));
    return snap.docs.map((d) => d.data() as Bookmark);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'bookmarks');
  }
}

export async function toggleBookmark(userId: string, itemType: Bookmark['itemType'], itemId: string, title: string, exists: boolean): Promise<void> {
  const id = `${userId}_${itemType}_${itemId}`.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 175);
  try {
    if (exists) {
      await deleteDoc(doc(db, 'bookmarks', id));
    } else {
      await setDoc(doc(db, 'bookmarks', id), {
        id,
        userId,
        itemType,
        itemId,
        title: clamp(title, 160),
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, exists ? OperationType.DELETE : OperationType.CREATE, `bookmarks/${id}`);
  }
}

export async function saveExamAttempt(attempt: Omit<ExamAttemptRecord, 'submittedAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'exam_attempts', attempt.id), {
      ...attempt,
      weakTopics: (attempt.weakTopics || []).slice(0, 20),
      status: 'completed',
      submittedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `exam_attempts/${attempt.id}`);
  }
}

export async function fetchUserExamAttempts(userId: string): Promise<ExamAttemptRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'exam_attempts'), where('userId', '==', userId), orderBy('submittedAt', 'desc'), limit(50)));
    return snap.docs.map((d) => d.data() as ExamAttemptRecord);
  } catch {
    try {
      const snap = await getDocs(query(collection(db, 'exam_attempts'), where('userId', '==', userId), limit(50)));
      return snap.docs.map((d) => d.data() as ExamAttemptRecord);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'exam_attempts');
    }
  }
}

export async function fetchAllExamAttempts(): Promise<ExamAttemptRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'exam_attempts'), limit(100)));
    return snap.docs.map((d) => d.data() as ExamAttemptRecord);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'exam_attempts');
  }
}

export async function fetchUserSubscriptions(userId: string): Promise<SubscriptionRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'subscriptions'), where('userId', '==', userId), limit(25)));
    return snap.docs.map((d) => d.data() as SubscriptionRecord);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'subscriptions');
  }
}

export async function createCheckoutIntent(params: {
  userId: string;
  userEmail: string;
  planId: string;
  planName: string;
  amountNgn: number;
  reference: string;
}): Promise<void> {
  const subId = cleanId('sub');
  const payId = cleanId('pay');
  const batch = writeBatch(db);
  batch.set(doc(db, 'subscriptions', subId), {
    id: subId,
    userId: params.userId,
    planId: params.planId,
    planName: clamp(params.planName, 100),
    amountNgn: params.amountNgn,
    status: 'pending',
    paymentRef: clamp(params.reference, 160),
    provider: 'paystack',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'payments', payId), {
    id: payId,
    userId: params.userId,
    userEmail: clamp(params.userEmail, 200),
    planId: params.planId,
    planName: clamp(params.planName, 100),
    amountNgn: params.amountNgn,
    reference: clamp(params.reference, 160),
    provider: 'paystack',
    status: 'initialized',
    createdAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'subscriptions/payments');
  }
}

export async function fetchAllPayments(): Promise<PaymentRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'payments'), limit(100)));
    return snap.docs.map((d) => d.data() as PaymentRecord);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'payments');
  }
}

export async function fetchAllSubscriptions(): Promise<SubscriptionRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'subscriptions'), limit(100)));
    return snap.docs.map((d) => d.data() as SubscriptionRecord);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'subscriptions');
  }
}

export async function fetchUserNotifications(userId: string): Promise<NotificationItem[]> {
  try {
    const snap = await getDocs(query(collection(db, 'notifications'), where('userId', '==', userId), limit(50)));
    return snap.docs.map((d) => d.data() as NotificationItem);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'notifications');
  }
}

export async function markNotificationRead(id: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'notifications', id), { isRead: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `notifications/${id}`);
  }
}

export async function fetchLiveMessages(sessionId: string): Promise<LiveMessage[]> {
  try {
    const snap = await getDocs(query(collection(db, 'live_messages'), where('sessionId', '==', sessionId), limit(60)));
    return snap.docs.map((d) => d.data() as LiveMessage);
  } catch {
    return [];
  }
}

export async function postLiveMessage(params: {
  sessionId: string;
  userId: string;
  userName: string;
  text: string;
  isQuestion: boolean;
}): Promise<void> {
  const id = cleanId('msg');
  try {
    await setDoc(doc(db, 'live_messages', id), {
      id,
      sessionId: params.sessionId,
      userId: params.userId,
      userName: clamp(params.userName, 120),
      text: clamp(params.text, 500),
      isQuestion: params.isQuestion,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `live_messages/${id}`);
  }
}

export async function createSupportRequest(params: {
  userId: string;
  userEmail: string;
  userName: string;
  subject: string;
  message: string;
}): Promise<void> {
  const id = cleanId('sup');
  try {
    await setDoc(doc(db, 'support_requests', id), {
      id,
      userId: params.userId,
      userEmail: clamp(params.userEmail, 200),
      userName: clamp(params.userName, 120),
      subject: clamp(params.subject, 160),
      message: clamp(params.message, 1500),
      status: 'open',
      reply: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `support_requests/${id}`);
  }
}

export async function fetchUserSupportRequests(userId: string): Promise<SupportRequest[]> {
  try {
    const snap = await getDocs(query(collection(db, 'support_requests'), where('userId', '==', userId), limit(40)));
    return snap.docs.map((d) => d.data() as SupportRequest);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'support_requests');
  }
}

export async function fetchAllSupportRequests(): Promise<SupportRequest[]> {
  try {
    const snap = await getDocs(query(collection(db, 'support_requests'), limit(100)));
    return snap.docs.map((d) => d.data() as SupportRequest);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'support_requests');
  }
}

export async function replySupportRequest(id: string, reply: string, status: SupportRequest['status']): Promise<void> {
  try {
    await updateDoc(doc(db, 'support_requests', id), {
      reply: clamp(reply, 1500),
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `support_requests/${id}`);
  }
}

// Admin operations & Audit logs
export async function logAudit(params: {
  actorId: string;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
}): Promise<void> {
  const id = cleanId('log');
  try {
    await setDoc(doc(db, 'audit_logs', id), {
      id,
      actorId: clamp(params.actorId, 128),
      actorEmail: clamp(params.actorEmail, 200),
      action: clamp(params.action, 120),
      targetType: clamp(params.targetType, 80),
      targetId: clamp(params.targetId, 128),
      summary: clamp(params.summary, 400),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `audit_logs/${id}`);
  }
}

export async function fetchAuditLogs(): Promise<AuditLog[]> {
  try {
    const snap = await getDocs(query(collection(db, 'audit_logs'), limit(100)));
    return snap.docs.map((d) => d.data() as AuditLog);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'audit_logs');
  }
}

export async function saveProgramme(programme: Omit<Programme, 'createdAt' | 'updatedAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'programmes', programme.id), {
      ...programme,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `programmes/${programme.id}`);
  }
}

export async function saveCourse(course: Omit<Course, 'createdAt' | 'updatedAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'courses', course.id), {
      ...course,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `courses/${course.id}`);
  }
}

export async function saveSubscriptionPlan(plan: Omit<SubscriptionPlan, 'updatedAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'subscription_plans', plan.id), {
      ...plan,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `subscription_plans/${plan.id}`);
  }
}

export async function saveExamination(exam: Omit<Examination, 'createdAt' | 'updatedAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'examinations', exam.id), {
      ...exam,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `examinations/${exam.id}`);
  }
}

export async function saveLiveSession(session: Omit<LiveSession, 'createdAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'live_sessions', session.id), {
      ...session,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `live_sessions/${session.id}`);
  }
}

export async function saveAnnouncement(ann: Omit<Announcement, 'createdAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'announcements', ann.id), {
      ...ann,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `announcements/${ann.id}`);
  }
}

export async function fetchQuestions(): Promise<QuestionBankItem[]> {
  try {
    const snap = await getDocs(query(collection(db, 'questions'), limit(500)));
    return snap.docs.map((d) => d.data() as QuestionBankItem);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'questions');
  }
}

function buildQuestionPayload(q: Omit<QuestionBankItem, 'createdAt' | 'updatedAt'>): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: q.id,
    examBoard: q.examBoard || 'JAMB',
    subject: clamp(q.subject, 80),
    topic: clamp(q.topic, 120),
    difficulty: q.difficulty === 'easy' || q.difficulty === 'hard' ? q.difficulty : 'medium',
    stem: clamp(q.stem, 1600),
    options: q.options.slice(0, 5).map((opt) => String(opt).trim()),
    correctIndex: q.correctIndex,
    explanation: clamp(q.explanation || '', 1600),
    marks: Math.max(0.5, Math.min(20, Number(q.marks) || 2)),
    isPublished: q.isPublished !== false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (q.programmeId && q.programmeId.trim()) payload.programmeId = q.programmeId.trim();
  if (q.passage && q.passage.trim()) payload.passage = clamp(q.passage, 2400);
  if (q.questionType) payload.questionType = q.questionType;
  if (typeof q.year === 'number' && Number.isInteger(q.year) && q.year >= 1970 && q.year <= 2030) {
    payload.year = q.year;
  }
  if (q.reviewStatus) payload.reviewStatus = q.reviewStatus;
  return payload;
}

export async function saveQuestion(q: Omit<QuestionBankItem, 'createdAt' | 'updatedAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'questions', q.id), buildQuestionPayload(q));
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `questions/${q.id}`);
  }
}

export async function batchSaveQuestions(
  items: Array<Omit<QuestionBankItem, 'createdAt' | 'updatedAt'>>,
): Promise<number> {
  const CHUNK_SIZE = 400;
  let savedCount = 0;
  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    const chunk = items.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const q of chunk) {
      batch.set(doc(db, 'questions', q.id), buildQuestionPayload(q));
    }
    try {
      await batch.commit();
      savedCount += chunk.length;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `questions/batch_${i}`);
    }
  }
  return savedCount;
}

export async function deleteQuestion(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'questions', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `questions/${id}`);
  }
}

export async function adminReconcilePayment(params: {
  paymentId: string;
  userId: string;
  planName: string;
  status: 'verified' | 'failed';
  subscriptionId?: string;
  durationDays?: number;
}): Promise<void> {
  try {
    await updateDoc(doc(db, 'payments', params.paymentId), { status: params.status });
    if (params.status === 'verified') {
      const safeDays = Math.max(1, Math.min(1825, Math.round(params.durationDays ?? 90)));
      const expiresAt = Timestamp.fromMillis(Date.now() + safeDays * 86_400_000);
      await updateDoc(doc(db, 'users', params.userId), {
        subscriptionStatus: 'active',
        subscriptionPlan: clamp(params.planName, 80),
        updatedAt: serverTimestamp(),
      });
      if (params.subscriptionId) {
        await updateDoc(doc(db, 'subscriptions', params.subscriptionId), {
          status: 'active',
          startsAt: serverTimestamp(),
          expiresAt,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `payments/${params.paymentId}`);
  }
}

export async function savePlatformSettings(settings: Omit<PlatformSetting, 'updatedAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'platform_settings', settings.id), {
      ...settings,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `platform_settings/${settings.id}`);
  }
}

export async function fetchAllEnrollments(): Promise<Enrollment[]> {
  try {
    const snap = await getDocs(query(collection(db, 'enrollments'), limit(200)));
    return snap.docs.map((d) => d.data() as Enrollment);
  } catch {
    return [];
  }
}

export async function fetchAllLessonProgress(): Promise<LessonProgress[]> {
  try {
    const snap = await getDocs(query(collection(db, 'lesson_progress'), limit(200)));
    return snap.docs.map((d) => d.data() as LessonProgress);
  } catch {
    return [];
  }
}

export async function fetchAllAnnouncementsAdmin(): Promise<Announcement[]> {
  try {
    const snap = await getDocs(query(collection(db, 'announcements'), limit(50)));
    return snap.docs.map((d) => d.data() as Announcement);
  } catch {
    return [];
  }
}

export async function deleteAnnouncement(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'announcements', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `announcements/${id}`);
  }
}

export async function createUserNotification(params: {
  userId: string;
  title: string;
  message: string;
  category: NotificationItem['category'];
}): Promise<void> {
  const id = cleanId('ntf');
  try {
    await setDoc(doc(db, 'notifications', id), {
      id,
      userId: params.userId,
      title: clamp(params.title, 160),
      message: clamp(params.message, 600),
      category: params.category,
      isRead: false,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `notifications/${id}`);
  }
}

export async function saveLesson(lesson: Omit<Lesson, 'createdAt' | 'updatedAt'>): Promise<void> {
  const cleanObjectives = (lesson.learningObjectives || [])
    .map((obj) => clamp(obj, 220))
    .filter(Boolean)
    .slice(0, 10);
  const payload: Record<string, unknown> = {
    id: lesson.id,
    courseId: lesson.courseId,
    topicTitle: clamp(lesson.topicTitle, 140),
    chapterTitle: clamp(lesson.chapterTitle || 'Core Module', 140),
    title: clamp(lesson.title, 160),
    description: clamp(lesson.description, 1200),
    learningObjectives: cleanObjectives,
    videoUrl: sanitizeSafeUrl(lesson.videoUrl, false),
    durationSeconds: Math.min(86400, Math.max(0, Math.round(Number(lesson.durationSeconds) || 0))),
    resourceTitle: clamp(lesson.resourceTitle, 160),
    resourceUrl: sanitizeSafeUrl(lesson.resourceUrl, true),
    orderIndex: Number.isFinite(lesson.orderIndex) ? lesson.orderIndex : 1,
    isFreePreview: Boolean(lesson.isFreePreview),
    isPublished: Boolean(lesson.isPublished),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'lessons', lesson.id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `lessons/${lesson.id}`);
  }
}

export async function reorderLessons(updates: Array<{ id: string; orderIndex: number }>): Promise<void> {
  if (updates.length === 0) return;
  const batch = writeBatch(db);
  for (const item of updates) {
    batch.update(doc(db, 'lessons', item.id), {
      orderIndex: item.orderIndex,
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'lessons/reorder');
  }
}

export async function deleteLesson(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'lessons', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `lessons/${id}`);
  }
}

export async function saveInstructor(inst: Omit<InstructorProfile, 'createdAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'instructors', inst.id), {
      id: inst.id,
      name: clamp(inst.name, 120),
      title: clamp(inst.title, 120),
      specialty: clamp(inst.specialty, 120),
      bio: clamp(inst.bio, 1200),
      ...(inst.credentials ? { credentials: clamp(inst.credentials, 240) } : {}),
      ...(inst.photoUrl ? { photoUrl: clamp(inst.photoUrl, 500) } : {}),
      ...(typeof inst.subjectsCount === 'number' ? { subjectsCount: inst.subjectsCount } : {}),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `instructors/${inst.id}`);
  }
}

export async function deleteInstructor(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'instructors', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `instructors/${id}`);
  }
}

export async function fetchPlatformSettings(): Promise<PlatformSetting | null> {
  try {
    const snap = await getDoc(doc(db, 'platform_settings', 'global'));
    return snap.exists() ? (snap.data() as PlatformSetting) : null;
  } catch {
    return null;
  }
}

export async function seedInitialCatalog(actorId: string, actorEmail: string): Promise<void> {
  const batch = writeBatch(db);
  for (const p of INITIAL_PROGRAMMES) {
    batch.set(doc(db, 'programmes', p.id), { ...p, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  }
  for (const inst of INITIAL_INSTRUCTORS) {
    batch.set(doc(db, 'instructors', inst.id), { ...inst, createdAt: serverTimestamp() });
  }
  for (const c of INITIAL_COURSES) {
    batch.set(doc(db, 'courses', c.id), { ...c, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  }
  for (const plan of INITIAL_PLANS) {
    batch.set(doc(db, 'subscription_plans', plan.id), { ...plan, updatedAt: serverTimestamp() });
  }
  for (const ex of INITIAL_EXAMINATIONS) {
    batch.set(doc(db, 'examinations', ex.id), { ...ex, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  }
  for (const sess of INITIAL_LIVE_SESSIONS) {
    batch.set(doc(db, 'live_sessions', sess.id), { ...sess, createdAt: serverTimestamp() });
  }
  batch.set(doc(db, 'platform_settings', 'global'), {
    id: 'global',
    platformName: 'VarsityEdge',
    supportEmail: 'support@varsityedge.ng',
    supportPhone: '+234 800 000 0000',
    activeExamCycle: '2027 UTME / WAEC',
    updatedAt: serverTimestamp(),
  });
  try {
    await batch.commit();
    const lessonBatch = writeBatch(db);
    for (const l of INITIAL_LESSONS) {
      lessonBatch.set(doc(db, 'lessons', l.id), { ...l, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    }
    await lessonBatch.commit();
    await logAudit({
      actorId,
      actorEmail,
      action: 'CATALOG_INITIALIZED',
      targetType: 'platform',
      targetId: 'global',
      summary: 'Initialized default JAMB/WAEC programmes, courses, lessons, plans, exams, and live sessions.',
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'seed_catalog');
  }
}
