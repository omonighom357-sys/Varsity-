import crypto from 'crypto';
import type { GradedQuestionDetail } from '../src/types.ts';
import {
  readJsonStore,
  removeJsonStore,
  resolveStorePath,
  writeJsonStoreAtomic,
} from './durableStore.ts';
import {
  syncExamAttemptViaAdmin,
  type ExamAttemptAdminStoreTarget,
  type FirestoreSyncOutcome,
} from './firebaseAdmin.ts';

export interface PersistedExamAttempt {
  attemptId: string;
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
  durationUsedSeconds: number;
  negativeMarking: boolean;
  showExplanations: boolean;
  subjectBreakdown: Array<{ subject: string; correct: number; total: number; percentage: number }>;
  topicBreakdown: Array<{ topic: string; subject: string; correct: number; total: number; percentage: number }>;
  weakTopics: string[];
  details: GradedQuestionDetail[];
  submittedAt: string;
  status: 'completed';
  sessionId?: string;
}

export type PersistedAttemptSummary = Omit<PersistedExamAttempt, 'details'>;

const DEFAULT_STORE_PATH = resolveStorePath('exam_results.json', 'EXAM_RESULTS_STORE_PATH');

let storePath = DEFAULT_STORE_PATH;
let loaded = false;
const attemptsById = new Map<string, PersistedExamAttempt>();

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  const parsed = readJsonStore<PersistedExamAttempt[]>(storePath);
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (item && typeof item.attemptId === 'string' && typeof item.userId === 'string') {
        attemptsById.set(item.attemptId, item);
      }
    }
  }
}

function flushToDisk(): void {
  writeJsonStoreAtomic(storePath, Array.from(attemptsById.values()));
}

export function generateAuthoritativeAttemptId(): string {
  return `att_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
}

export function persistAuthoritativeAttempt(
  record: PersistedExamAttempt,
): PersistedExamAttempt {
  ensureLoaded();
  // Immutable once written — refuse to overwrite an existing attemptId
  if (attemptsById.has(record.attemptId)) {
    throw new Error('Attempt record already exists and is immutable.');
  }
  const sanitizedDetails = record.details.map((d) => ({
    ...d,
    explanation: record.showExplanations
      ? d.explanation
      : 'Explanations are disabled for this examination.',
  }));
  const stored: PersistedExamAttempt = {
    ...record,
    status: 'completed',
    details: sanitizedDetails,
  };
  attemptsById.set(stored.attemptId, stored);
  flushToDisk();
  return stored;
}

export function listAuthoritativeAttemptSummariesForUser(
  userId: string,
): PersistedAttemptSummary[] {
  ensureLoaded();
  return Array.from(attemptsById.values())
    .filter((a) => a.userId === userId)
    .sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt))
    .map(({ details: _details, ...summary }) => summary);
}

export function getAuthorizedAttemptReview(params: {
  attemptId: string;
  callerUserId: string;
  isStaff: boolean;
}):
  | { ok: true; review: PersistedExamAttempt }
  | { ok: false; status: 403 | 404; error: string } {
  ensureLoaded();
  const record = attemptsById.get(params.attemptId);
  if (!record) {
    return { ok: false, status: 404, error: 'Examination attempt review not found.' };
  }
  if (record.userId !== params.callerUserId && !params.isStaff) {
    return {
      ok: false,
      status: 403,
      error: 'You are not authorized to view this examination review.',
    };
  }
  // Re-enforce explanation visibility on every read
  const safeReview: PersistedExamAttempt = {
    ...record,
    details: record.details.map((d) => ({
      ...d,
      explanation: record.showExplanations
        ? d.explanation
        : 'Explanations are disabled for this examination.',
    })),
  };
  return { ok: true, review: safeReview };
}

/**
 * Trusted server-side Admin SDK write of the immutable summary document into Firestore `exam_attempts`.
 * Satisfies firestore.rules:619 (`isAdmin()` only for creates), enforces caller UID ownership,
 * strips question details/explanations, and returns honest failure diagnostics without masking errors.
 */
export async function syncAttemptSummaryToFirestore(
  record: PersistedExamAttempt,
  callerUid: string,
  options?: { target?: ExamAttemptAdminStoreTarget },
): Promise<FirestoreSyncOutcome> {
  return syncExamAttemptViaAdmin(
    {
      attemptId: record.attemptId,
      userId: record.userId,
      examId: record.examId,
      examTitle: record.examTitle,
      subject: record.subject,
      score: record.score,
      maxScore: record.maxScore,
      percentage: record.percentage,
      correctCount: record.correctCount,
      incorrectCount: record.incorrectCount,
      unansweredCount: record.unansweredCount,
      durationUsedSeconds: record.durationUsedSeconds,
      subjectBreakdown: record.subjectBreakdown,
      topicBreakdown: record.topicBreakdown,
      weakTopics: record.weakTopics,
      submittedAt: record.submittedAt,
    },
    callerUid,
    options,
  );
}

export function configureExamResultsStoreForTests(customPath: string): void {
  storePath = customPath;
  attemptsById.clear();
  loaded = true;
}

export function reloadExamResultsStoreForTests(): void {
  attemptsById.clear();
  loaded = false;
}

export function resetExamResultsStoreForTests(): void {
  attemptsById.clear();
  loaded = true;
  removeJsonStore(storePath);
}
