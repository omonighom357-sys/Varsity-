export type UserRole = 'student' | 'instructor' | 'exam_manager' | 'admin' | 'super_admin';
export type PlanTier = 'free' | 'starter' | 'standard' | 'pro';
export type SubscriptionStatus = 'free' | 'active' | 'expired';

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  role: UserRole;
  programmeInterest?: string;
  phone?: string;
  targetScore?: number;
  subscriptionPlan?: string;
  subscriptionStatus: SubscriptionStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface InstructorProfile {
  id: string;
  name: string;
  title: string;
  specialty: string;
  bio: string;
  credentials?: string;
  photoUrl?: string;
  subjectsCount?: number;
  createdAt?: unknown;
}

export interface Programme {
  id: string;
  code: string;
  name: string;
  description: string;
  isActive: boolean;
  orderIndex: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Course {
  id: string;
  programmeId: string;
  subject: string;
  title: string;
  description: string;
  instructorName: string;
  thumbnailUrl?: string;
  level?: 'foundation' | 'intermediate' | 'intensive';
  lessonCount?: number;
  totalDurationMinutes?: number;
  requiredPlan: PlanTier;
  isPublished: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Lesson {
  id: string;
  courseId: string;
  topicTitle: string;
  chapterTitle: string;
  title: string;
  description?: string;
  learningObjectives?: string[];
  videoUrl?: string;
  durationSeconds: number;
  resourceTitle?: string;
  resourceUrl?: string;
  orderIndex: number;
  isFreePreview?: boolean;
  isPublished: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LessonProgress {
  id: string;
  userId: string;
  courseId: string;
  lessonId: string;
  lastPositionSeconds: number;
  durationSeconds: number;
  percentComplete: number;
  completed: boolean;
  updatedAt?: unknown;
}

export interface Enrollment {
  id: string;
  userId: string;
  courseId: string;
  createdAt?: unknown;
}

export interface Bookmark {
  id: string;
  userId: string;
  itemType: 'lesson' | 'course' | 'exam' | 'material';
  itemId: string;
  title: string;
  createdAt?: unknown;
}

export interface SubscriptionPlan {
  id: string;
  name: string;
  audience?: string;
  description?: string;
  priceNgn: number;
  durationDays: number;
  cbtAccess?: boolean;
  mockAccess?: boolean;
  liveClassAccess?: boolean;
  materialAccess?: boolean;
  aiTutorAccess?: boolean;
  isActive: boolean;
  isPopular?: boolean;
  orderIndex: number;
  updatedAt?: unknown;
}

export interface SubscriptionRecord {
  id: string;
  userId: string;
  planId: string;
  planName: string;
  amountNgn: number;
  status: 'pending' | 'active' | 'expired' | 'cancelled';
  paymentRef: string;
  provider: string;
  startsAt?: unknown;
  expiresAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PaymentRecord {
  id: string;
  userId: string;
  userEmail: string;
  planId: string;
  planName: string;
  amountNgn: number;
  reference: string;
  provider: string;
  status: 'initialized' | 'verified' | 'failed';
  createdAt?: unknown;
}

export interface Examination {
  id: string;
  title: string;
  programmeId: string;
  subject: string;
  examType: 'practice' | 'mock';
  questionCount: number;
  durationMinutes: number;
  marksPerQuestion: number;
  negativeMarking?: boolean;
  randomize?: boolean;
  showExplanations?: boolean;
  questionIds?: string[];
  requiredPlan?: PlanTier;
  isPublished: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PublicQuestion {
  id: string;
  subject: string;
  topic: string;
  difficulty: 'easy' | 'medium' | 'hard';
  stem: string;
  options: string[];
  marks: number;
  passage?: string;
}

export interface GradedQuestionDetail {
  id: string;
  subject: string;
  topic: string;
  stem: string;
  options: string[];
  selectedIndex: number | null;
  correctIndex: number;
  isCorrect: boolean;
  explanation: string;
  marksAwarded: number;
  maxMarks: number;
}

export interface ExamSubmissionResult {
  examId: string;
  examTitle: string;
  subject: string;
  score: number;
  maxScore: number;
  percentage: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  durationUsedSeconds: number;
  negativeMarking?: boolean;
  showExplanations?: boolean;
  wasExpired?: boolean;
  sessionId?: string;
  attemptId?: string;
  firestorePersisted?: boolean;
  subjectBreakdown: Array<{ subject: string; correct: number; total: number; percentage: number }>;
  topicBreakdown: Array<{ topic: string; subject: string; correct: number; total: number; percentage: number }>;
  weakTopics: string[];
  details: GradedQuestionDetail[];
}

export interface ExamAttemptRecord {
  id: string;
  userId: string;
  examId: string;
  examTitle: string;
  subject: string;
  score: number;
  maxScore: number;
  percentage: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  durationUsedSeconds?: number;
  status: 'completed';
  subjectBreakdown?: Array<{ subject: string; correct: number; total: number; percentage: number }>;
  topicBreakdown?: Array<{ topic: string; subject: string; correct: number; total: number; percentage: number }>;
  weakTopics?: string[];
  submittedAt?: unknown;
  /** Runtime provenance flag set only when record originates from the authoritative server store. */
  isServerVerified?: boolean;
}

export type ExamBoard = 'JAMB' | 'WAEC' | 'NECO' | 'OTHER';
export type QuestionType = 'multiple_choice' | 'comprehension' | 'true_false' | 'calculation';
export type QuestionReviewStatus = 'draft' | 'pending_review' | 'approved';

export interface QuestionBankItem {
  id: string;
  examBoard?: ExamBoard;
  programmeId?: string;
  subject: string;
  topic: string;
  difficulty: 'easy' | 'medium' | 'hard';
  questionType?: QuestionType;
  year?: number;
  reviewStatus?: QuestionReviewStatus;
  stem: string;
  passage?: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
  marks: number;
  isPublished: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type LiveBroadcastProvider = 'none' | 'hls' | 'livekit' | 'external_embed';

export interface LiveParticipationSettings {
  chatEnabled: boolean;
  qaEnabled: boolean;
  moderationRequired: boolean;
  slowModeSeconds: number;
}

export interface LiveSession {
  id: string;
  title: string;
  subject: string;
  programmeId?: string;
  examBoard?: 'JAMB' | 'WAEC' | 'NECO' | 'OTHER';
  courseId?: string;
  description?: string;
  instructorId?: string;
  instructorName: string;
  scheduledStart: string;
  durationMinutes: number;
  status: 'scheduled' | 'live' | 'ended';
  roomName: string;
  requiredPlan?: PlanTier;
  broadcastProvider?: LiveBroadcastProvider;
  participation?: LiveParticipationSettings;
  actualStartedAt?: string;
  actualEndedAt?: string;
  recordingAvailable?: boolean;
  recordingTitle?: string;
  recordingDurationSeconds?: number;
  activeViewerCount?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LiveMessage {
  id: string;
  sessionId: string;
  userId: string;
  userName: string;
  text: string;
  isQuestion: boolean;
  kind?: 'chat' | 'question' | 'announcement';
  role?: 'student' | 'instructor' | 'admin';
  moderationStatus?: 'visible' | 'pending' | 'hidden';
  isAnswered?: boolean;
  isPinned?: boolean;
  upvotes?: number;
  upvotedBy?: string[];
  createdAt?: unknown;
}

export interface LiveAttendance {
  id: string;
  sessionId: string;
  userId: string;
  userName: string;
  joinedAt?: unknown;
  lastSeenAt?: unknown;
  leftAt?: unknown;
  joinedAtIso?: string;
  lastSeenAtIso?: string;
  leftAtIso?: string;
  joinCount?: number;
  totalDurationSeconds?: number;
  active?: boolean;
}

export interface LiveAttendanceSummary {
  totalUniqueAttendees: number;
  currentlyActive: number;
  averageDurationSeconds: number;
  peakConcurrent: number;
}

export interface Announcement {
  id: string;
  title: string;
  body: string;
  audience: 'all' | 'students' | 'instructors';
  authorId: string;
  authorName: string;
  createdAt?: unknown;
}

export interface NotificationItem {
  id: string;
  userId: string;
  title: string;
  message: string;
  category: 'exam' | 'class' | 'subscription' | 'academic' | 'system';
  isRead: boolean;
  createdAt?: unknown;
}

export interface SupportRequest {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  subject: string;
  message: string;
  status: 'open' | 'in_progress' | 'resolved';
  reply?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AuditLog {
  id: string;
  actorId: string;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  createdAt?: unknown;
}

export interface PlatformSetting {
  id: string;
  platformName: string;
  supportEmail: string;
  supportPhone?: string;
  activeExamCycle: string;
  updatedAt?: unknown;
}

export type PortalView =
  | 'dashboard'
  | 'my-learning'
  | 'courses'
  | 'video-lessons'
  | 'live-classes'
  | 'ai-tutor'
  | 'cbt-practice'
  | 'mock-exams'
  | 'study-materials'
  | 'results'
  | 'performance'
  | 'notifications'
  | 'subscription'
  | 'profile'
  | 'support'
  | 'admin-overview'
  | 'admin-students'
  | 'admin-programmes'
  | 'admin-courses'
  | 'admin-videos'
  | 'admin-questions'
  | 'admin-exams'
  | 'admin-live'
  | 'admin-instructors'
  | 'admin-subscriptions'
  | 'admin-payments'
  | 'admin-ai-analytics'
  | 'admin-notifications'
  | 'admin-support'
  | 'admin-announcements'
  | 'admin-reports'
  | 'admin-audit'
  | 'admin-settings';
