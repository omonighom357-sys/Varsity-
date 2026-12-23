import crypto from 'crypto';
import { readJsonStore, removeJsonStore, resolveStorePath, writeJsonStoreAtomic } from './durableStore.ts';

export interface ActiveExamSession {
  sessionId: string;
  examId: string;
  examTitle: string;
  subject: string;
  userId: string;
  questionIds: string[];
  durationMinutes: number;
  marksPerQuestion: number;
  negativeMarking: boolean;
  showExplanations: boolean;
  randomize: boolean;
  startedAtMs: number;
  expiresAtMs: number;
  submitted: boolean;
  submittedAtMs?: number;
}

const MIN_SECRET_LENGTH = 32;

export function resolveSessionSecret(env: NodeJS.ProcessEnv = process.env): string {
  const configured = (env.EXAM_SESSION_SECRET || '').trim();
  const isProduction = env.NODE_ENV === 'production';

  if (configured) {
    if (configured.length < MIN_SECRET_LENGTH) {
      throw new Error(
        `EXAM_SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters long.`,
      );
    }
    return configured;
  }

  if (isProduction) {
    throw new Error(
      'Missing required environment variable EXAM_SESSION_SECRET in production. ' +
        'Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"',
    );
  }

  // Non-production dev/test ephemeral secret only (never used when NODE_ENV=production)
  return crypto.randomBytes(32).toString('hex');
}

const SESSION_SECRET = resolveSessionSecret(process.env);

// Durable single-instance atomic JSON store (survives server restarts)
let sessionStorePath = resolveStorePath('exam_sessions.json', 'EXAM_SESSIONS_STORE_PATH');
let sessionLoaded = false;

interface SerializedSessionStore {
  sessions: ActiveExamSession[];
  activeKeys: Array<[string, string]>;
  submittedKeys: string[];
}

const sessionsById = new Map<string, ActiveExamSession>();
// Lookup active unsubmitted session by userId:examId so reloads cannot mint extra time
const activeKeyToSessionId = new Map<string, string>();
// Tracks submitted session IDs / submission keys to block duplicates
const submittedKeys = new Set<string>();

function ensureSessionsLoaded(): void {
  if (sessionLoaded) return;
  sessionLoaded = true;
  const saved = readJsonStore<SerializedSessionStore>(sessionStorePath);
  if (!saved) return;
  if (Array.isArray(saved.sessions)) {
    for (const s of saved.sessions) {
      if (s && typeof s.sessionId === 'string') sessionsById.set(s.sessionId, s);
    }
  }
  if (Array.isArray(saved.activeKeys)) {
    for (const [k, v] of saved.activeKeys) {
      if (typeof k === 'string' && typeof v === 'string') activeKeyToSessionId.set(k, v);
    }
  }
  if (Array.isArray(saved.submittedKeys)) {
    for (const k of saved.submittedKeys) {
      if (typeof k === 'string') submittedKeys.add(k);
    }
  }
}

function flushSessions(): void {
  const payload: SerializedSessionStore = {
    sessions: Array.from(sessionsById.values()),
    activeKeys: Array.from(activeKeyToSessionId.entries()),
    submittedKeys: Array.from(submittedKeys.values()),
  };
  writeJsonStoreAtomic(sessionStorePath, payload);
}

const MAX_GRACE_MS = 30_000; // 30s network grace after expiry
const MAX_STORE_SIZE = 5000;

function activeLookupKey(userId: string, examId: string): string {
  return `${userId}::${examId}`;
}

export function signSessionToken(session: ActiveExamSession): string {
  const payload = Buffer.from(
    JSON.stringify({
      sessionId: session.sessionId,
      examId: session.examId,
      userId: session.userId,
      questionIds: session.questionIds,
      durationMinutes: session.durationMinutes,
      marksPerQuestion: session.marksPerQuestion,
      negativeMarking: session.negativeMarking,
      showExplanations: session.showExplanations,
      startedAtMs: session.startedAtMs,
      expiresAtMs: session.expiresAtMs,
    }),
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export interface VerifiedSessionPayload {
  sessionId: string;
  examId: string;
  userId: string;
  questionIds: string[];
  durationMinutes: number;
  marksPerQuestion: number;
  negativeMarking: boolean;
  showExplanations: boolean;
  startedAtMs: number;
  expiresAtMs: number;
}

export function verifySessionToken(token: string): VerifiedSessionPayload {
  const parts = token.split('.');
  if (parts.length !== 2) {
    throw new Error('Malformed examination session token.');
  }
  const [payloadB64, sigB64] = parts;
  const expected = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  if (sigB64.length !== expected.length) {
    throw new Error('Invalid examination session signature.');
  }
  const ok = crypto.timingSafeEqual(Buffer.from(sigB64), Buffer.from(expected));
  if (!ok) {
    throw new Error('Invalid examination session signature.');
  }
  const decoded = JSON.parse(
    Buffer.from(payloadB64, 'base64url').toString('utf8'),
  ) as VerifiedSessionPayload;
  if (!decoded.sessionId || !decoded.examId || !Array.isArray(decoded.questionIds)) {
    throw new Error('Corrupted examination session payload.');
  }
  return decoded;
}

export function createOrResumeExamSession(params: {
  examId: string;
  examTitle: string;
  subject: string;
  userId: string;
  questionIds: string[];
  durationMinutes: number;
  marksPerQuestion: number;
  negativeMarking: boolean;
  showExplanations: boolean;
  randomize: boolean;
  forceNew?: boolean;
  nowMs?: number;
}): { session: ActiveExamSession; sessionToken: string; resumed: boolean } {
  ensureSessionsLoaded();
  const nowMs = params.nowMs ?? Date.now();
  const key = activeLookupKey(params.userId, params.examId);

  if (!params.forceNew && params.userId !== 'guest') {
    const existingId = activeKeyToSessionId.get(key);
    const existing = existingId ? sessionsById.get(existingId) : undefined;
    if (existing && !existing.submitted && existing.expiresAtMs > nowMs) {
      return {
        session: existing,
        sessionToken: signSessionToken(existing),
        resumed: true,
      };
    }
  }

  // Keep memory bounded
  if (sessionsById.size >= MAX_STORE_SIZE) {
    const firstKey = sessionsById.keys().next().value;
    if (firstKey) sessionsById.delete(firstKey);
  }

  const sessionId = `ses_${crypto.randomBytes(10).toString('hex')}`;
  const durationMinutes = Math.max(1, Math.min(360, Math.round(params.durationMinutes)));
  const session: ActiveExamSession = {
    sessionId,
    examId: params.examId,
    examTitle: params.examTitle,
    subject: params.subject,
    userId: params.userId,
    questionIds: [...params.questionIds],
    durationMinutes,
    marksPerQuestion: params.marksPerQuestion,
    negativeMarking: params.negativeMarking,
    showExplanations: params.showExplanations,
    randomize: params.randomize,
    startedAtMs: nowMs,
    expiresAtMs: nowMs + durationMinutes * 60_000,
    submitted: false,
  };

  sessionsById.set(sessionId, session);
  if (params.userId !== 'guest') {
    activeKeyToSessionId.set(key, sessionId);
  }
  flushSessions();

  return {
    session,
    sessionToken: signSessionToken(session),
    resumed: false,
  };
}

export function getExamSession(sessionId: string): ActiveExamSession | undefined {
  ensureSessionsLoaded();
  return sessionsById.get(sessionId);
}

export function isDuplicateSubmission(key: string): boolean {
  ensureSessionsLoaded();
  return submittedKeys.has(key);
}

export function validateAndConsumeSession(params: {
  sessionToken?: string;
  submissionKey?: string;
  callerUserId: string;
  examId: string;
  requireSessionToken?: boolean;
  nowMs?: number;
}): {
  ok: boolean;
  status?: number;
  error?: string;
  session?: VerifiedSessionPayload;
  elapsedSeconds?: number;
  wasExpired?: boolean;
} {
  ensureSessionsLoaded();
  const nowMs = params.nowMs ?? Date.now();

  if (params.submissionKey && submittedKeys.has(params.submissionKey)) {
    return { ok: false, status: 409, error: 'This examination submission has already been processed.' };
  }

  const recordKeyBounded = (key: string) => {
    submittedKeys.add(key);
    while (submittedKeys.size > MAX_STORE_SIZE) {
      const oldest = submittedKeys.values().next().value;
      if (!oldest) break;
      submittedKeys.delete(oldest);
    }
  };

  if (params.sessionToken) {
    let verified: VerifiedSessionPayload;
    try {
      verified = verifySessionToken(params.sessionToken);
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: err instanceof Error ? err.message : 'Invalid examination session.',
      };
    }

    if (verified.examId !== params.examId) {
      return { ok: false, status: 400, error: 'Session does not match the submitted examination.' };
    }
    if (verified.userId !== 'guest' && verified.userId !== params.callerUserId) {
      return { ok: false, status: 403, error: 'This examination session belongs to another account.' };
    }

    const stored = sessionsById.get(verified.sessionId);
    if (stored?.submitted || submittedKeys.has(`session:${verified.sessionId}`)) {
      return { ok: false, status: 409, error: 'This examination session has already been submitted.' };
    }

    const wasExpired = nowMs > verified.expiresAtMs + MAX_GRACE_MS;
    const rawElapsed = Math.max(1, Math.round((nowMs - verified.startedAtMs) / 1000));
    const maxAllowedSeconds = verified.durationMinutes * 60;
    const elapsedSeconds = Math.min(rawElapsed, maxAllowedSeconds);

    // Mark consumed atomically with FIFO bounding
    recordKeyBounded(`session:${verified.sessionId}`);
    if (params.submissionKey) recordKeyBounded(params.submissionKey);

    if (stored) {
      stored.submitted = true;
      stored.submittedAtMs = nowMs;
      const key = activeLookupKey(stored.userId, stored.examId);
      if (activeKeyToSessionId.get(key) === stored.sessionId) {
        activeKeyToSessionId.delete(key);
      }
    }
    flushSessions();

    return { ok: true, session: verified, elapsedSeconds, wasExpired };
  }

  if (params.requireSessionToken) {
    return {
      ok: false,
      status: 400,
      error: 'A signed examination sessionToken is required to submit this examination.',
    };
  }

  // Fallback for direct legacy submissions without session token (dev/compat only)
  if (params.submissionKey) {
    recordKeyBounded(params.submissionKey);
    flushSessions();
  }
  return { ok: true };
}

export function configureSessionStoreForTests(customPath: string): void {
  sessionStorePath = customPath;
  sessionsById.clear();
  activeKeyToSessionId.clear();
  submittedKeys.clear();
  sessionLoaded = false;
}

export function reloadSessionStoreForTests(): void {
  sessionsById.clear();
  activeKeyToSessionId.clear();
  submittedKeys.clear();
  sessionLoaded = false;
}

export function resetSessionStoreForTests(): void {
  sessionsById.clear();
  activeKeyToSessionId.clear();
  submittedKeys.clear();
  sessionLoaded = true;
  removeJsonStore(sessionStorePath);
}
