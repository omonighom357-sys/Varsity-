import crypto from 'crypto';
import type { GradedQuestionDetail } from '../src/types.ts';
import { FIREBASE_CONFIG } from './auth.ts';
import {
  readJsonStore,
  removeJsonStore,
  resolveStorePath,
  writeJsonStoreAtomic,
} from './durableStore.ts';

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

function encodeFirestoreValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encodeFirestoreValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = encodeFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

/**
 * Best-effort server-initiated write of the immutable summary document into Firestore `exam_attempts`
 * using the caller's verified Firebase ID token. Question details/explanations are never written to Firestore.
 */
export async function syncAttemptSummaryToFirestore(
  record: PersistedExamAttempt,
  idToken: string,
): Promise<boolean> {
  if (!FIREBASE_CONFIG.projectId || !idToken) return false;
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_CONFIG.projectId)}/databases/${encodeURIComponent(FIREBASE_CONFIG.firestoreDatabaseId)}/documents`;
  const url = `${baseUrl}/exam_attempts?documentId=${encodeURIComponent(record.attemptId)}`;

  const fields: Record<string, Record<string, unknown>> = {
    id: { stringValue: record.attemptId },
    userId: { stringValue: record.userId },
    examId: { stringValue: record.examId.slice(0, 128) },
    examTitle: { stringValue: record.examTitle.slice(0, 160) },
    subject: { stringValue: record.subject.slice(0, 80) },
    score: encodeFirestoreValue(record.score),
    maxScore: encodeFirestoreValue(record.maxScore),
    percentage: encodeFirestoreValue(record.percentage),
    correctCount: encodeFirestoreValue(record.correctCount),
    incorrectCount: encodeFirestoreValue(record.incorrectCount),
    unansweredCount: encodeFirestoreValue(record.unansweredCount),
    durationUsedSeconds: encodeFirestoreValue(Math.min(86400, Math.max(0, record.durationUsedSeconds))),
    status: { stringValue: 'completed' },
    subjectBreakdown: encodeFirestoreValue(record.subjectBreakdown.slice(0, 20)),
    topicBreakdown: encodeFirestoreValue(record.topicBreakdown.slice(0, 60)),
    weakTopics: encodeFirestoreValue(record.weakTopics.slice(0, 20)),
    submittedAt: { timestampValue: record.submittedAt },
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields }),
    });
    return res.ok;
  } catch {
    return false;
  }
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
