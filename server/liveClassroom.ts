import crypto from 'crypto';
import type { Response } from 'express';
import { INITIAL_LIVE_SESSIONS } from '../src/lib/catalog.ts';
import { canAccessLiveSession, type EntitlementSnapshot } from '../src/lib/entitlements.ts';
import type {
  LiveAttendance,
  LiveAttendanceSummary,
  LiveBroadcastProvider,
  LiveMessage,
  LiveParticipationSettings,
  LiveSession,
  PlanTier,
} from '../src/types.ts';
import {
  getActiveRedisAdapter,
  readJsonStore,
  removeJsonStore,
  resolveStorePath,
  writeJsonStoreAtomic,
} from './durableStore.ts';
import { resolveSessionSecret } from './examSession.ts';

export const DEFAULT_PARTICIPATION: LiveParticipationSettings = {
  chatEnabled: true,
  qaEnabled: true,
  moderationRequired: false,
  slowModeSeconds: 3,
};

const MAX_MESSAGES_PER_SESSION = 500;
const MAX_STUDENT_MESSAGE_LEN = 500;
const MAX_STAFF_MESSAGE_LEN = 1200;
const DUPLICATE_WINDOW_MS = 30_000;
const ACTIVE_VIEWER_WINDOW_MS = 90_000;
const HEARTBEAT_MAX_DELTA_MS = 120_000;
const STREAM_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;

const VALID_EXAM_BOARDS = new Set(['JAMB', 'WAEC', 'NECO', 'OTHER']);
const VALID_PROVIDERS = new Set<LiveBroadcastProvider>(['none', 'hls', 'livekit', 'external_embed']);
const VALID_TIERS = new Set<PlanTier>(['free', 'starter', 'standard', 'pro']);

// Shared secret resolver (enforces >=32 char EXAM_SESSION_SECRET in production; zero duplicate logic)
const STREAM_SIGNING_SECRET = resolveSessionSecret(process.env);

function getStreamSigningSecret(): string {
  return STREAM_SIGNING_SECRET;
}

/**
 * Validates external stream / recording URLs strictly:
 * - Only http: / https: (blocks javascript:, data:, file:, vbscript:, etc.)
 * - Rejects loopback, link-local metadata, and private RFC1918 IP ranges.
 */
export function validateSafeBroadcastUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, url: '' };
  if (typeof raw !== 'string') return { ok: false, error: 'URL must be a string.' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, url: '' };
  if (trimmed.length > 2048) return { ok: false, error: 'URL exceeds maximum allowed length.' };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL is not valid.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only HTTP/HTTPS stream URLs are permitted.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Embedded credentials in URLs are not permitted.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '169.254.169.254' ||
    host.endsWith('.local') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return { ok: false, error: 'Private or loopback hostnames are not permitted for broadcast URLs.' };
  }

  return { ok: true, url: parsed.toString() };
}

interface InternalLiveSession extends LiveSession {
  /** Kept strictly server-side; NEVER included in public listing responses. */
  privatePlaybackUrl?: string;
  /** Kept strictly server-side; returned ONLY via authorized /recording endpoint. */
  privateRecordingUrl?: string;
}

interface InternalAttendance extends LiveAttendance {
  joinedAtMs: number;
  lastSeenAtMs: number;
  segmentStartMs: number | null;
  accumulatedMs: number;
  leftAtMs: number | null;
}

interface UserSpamTracker {
  lastPostAtMs: number;
  lastNormalizedText: string;
}

let classroomStorePath = resolveStorePath('live_classroom.json', 'LIVE_CLASSROOM_STORE_PATH');
let classroomLoaded = false;

interface SerializedClassroomStore {
  sessions: InternalLiveSession[];
  messages: Array<[string, LiveMessage[]]>;
  attendance: Array<[string, InternalAttendance[]]>;
  peakConcurrent: Array<[string, number]>;
}

const sessionStore = new Map<string, InternalLiveSession>();
const messageStore = new Map<string, LiveMessage[]>();
const attendanceStore = new Map<string, Map<string, InternalAttendance>>();
const peakConcurrentStore = new Map<string, number>();
const spamTrackers = new Map<string, Map<string, UserSpamTracker>>();
const sseSubscribers = new Map<string, Set<Response>>();

function seedDefaultSessions(): void {
  if (sessionStore.size > 0) return;
  for (const s of INITIAL_LIVE_SESSIONS) {
    sessionStore.set(s.id, {
      ...s,
      examBoard: (s.programmeId?.toUpperCase().includes('WAEC')
        ? 'WAEC'
        : s.programmeId?.toUpperCase().includes('NECO')
          ? 'NECO'
          : 'JAMB') as LiveSession['examBoard'],
      broadcastProvider: 'none',
      participation: { ...DEFAULT_PARTICIPATION },
      recordingAvailable: false,
      activeViewerCount: 0,
    });
  }
}

function ensureClassroomLoaded(): void {
  if (classroomLoaded) return;
  classroomLoaded = true;
  const saved = readJsonStore<SerializedClassroomStore>(classroomStorePath);
  if (saved) {
    if (Array.isArray(saved.sessions)) {
      for (const s of saved.sessions) {
        if (s && typeof s.id === 'string') sessionStore.set(s.id, s);
      }
    }
    if (Array.isArray(saved.messages)) {
      for (const [sid, msgs] of saved.messages) {
        if (typeof sid === 'string' && Array.isArray(msgs)) messageStore.set(sid, msgs);
      }
    }
    if (Array.isArray(saved.attendance)) {
      for (const [sid, recs] of saved.attendance) {
        if (typeof sid === 'string' && Array.isArray(recs)) {
          attendanceStore.set(sid, new Map(recs.map((r) => [r.userId, r])));
        }
      }
    }
    if (Array.isArray(saved.peakConcurrent)) {
      for (const [sid, peak] of saved.peakConcurrent) {
        if (typeof sid === 'string' && typeof peak === 'number') peakConcurrentStore.set(sid, peak);
      }
    }
  }
  if (sessionStore.size === 0) seedDefaultSessions();
}

const INSTANCE_ID = crypto.randomBytes(6).toString('hex');
const HEARTBEAT_FLUSH_DEBOUNCE_MS = 5_000;
const HEARTBEAT_FLUSH_BATCH_THRESHOLD = 100;
let pendingFlushTimer: ReturnType<typeof setTimeout> | null = null;
let dirtyHeartbeatCount = 0;

function flushClassroom(): void {
  if (pendingFlushTimer) {
    clearTimeout(pendingFlushTimer);
    pendingFlushTimer = null;
  }
  dirtyHeartbeatCount = 0;
  const payload: SerializedClassroomStore = {
    sessions: Array.from(sessionStore.values()),
    messages: Array.from(messageStore.entries()),
    attendance: Array.from(attendanceStore.entries()).map(([sid, m]) => [sid, Array.from(m.values())]),
    peakConcurrent: Array.from(peakConcurrentStore.entries()),
  };
  writeJsonStoreAtomic(classroomStorePath, payload);
}

function scheduleAttendanceFlush(): void {
  dirtyHeartbeatCount += 1;
  if (dirtyHeartbeatCount >= HEARTBEAT_FLUSH_BATCH_THRESHOLD) {
    flushClassroom();
    return;
  }
  if (!pendingFlushTimer) {
    pendingFlushTimer = setTimeout(() => {
      pendingFlushTimer = null;
      if (dirtyHeartbeatCount > 0) {
        flushClassroom();
      }
    }, HEARTBEAT_FLUSH_DEBOUNCE_MS);
    pendingFlushTimer.unref?.();
  }
}

export function flushPendingAttendanceNow(): void {
  if (dirtyHeartbeatCount > 0 || pendingFlushTimer) {
    flushClassroom();
  }
}

export function getPendingAttendanceFlushCountForTests(): number {
  return dirtyHeartbeatCount;
}

export function configureLiveClassroomStoreForTests(customPath: string): void {
  if (pendingFlushTimer) {
    clearTimeout(pendingFlushTimer);
    pendingFlushTimer = null;
  }
  dirtyHeartbeatCount = 0;
  classroomStorePath = customPath;
  sessionStore.clear();
  messageStore.clear();
  attendanceStore.clear();
  peakConcurrentStore.clear();
  spamTrackers.clear();
  sseSubscribers.clear();
  classroomLoaded = false;
}

export function reloadLiveClassroomStoreForTests(): void {
  flushPendingAttendanceNow();
  sessionStore.clear();
  messageStore.clear();
  attendanceStore.clear();
  peakConcurrentStore.clear();
  spamTrackers.clear();
  classroomLoaded = false;
}

export function resetLiveClassroomStoreForTests(): void {
  if (pendingFlushTimer) {
    clearTimeout(pendingFlushTimer);
    pendingFlushTimer = null;
  }
  dirtyHeartbeatCount = 0;
  sessionStore.clear();
  messageStore.clear();
  attendanceStore.clear();
  peakConcurrentStore.clear();
  spamTrackers.clear();
  sseSubscribers.clear();
  classroomLoaded = true;
  removeJsonStore(classroomStorePath);
  seedDefaultSessions();
}

export function getProviderConfigurationStatus() {
  const livekitConfigured = Boolean(
    process.env.LIVEKIT_URL?.trim() &&
      process.env.LIVEKIT_API_KEY?.trim() &&
      process.env.LIVEKIT_API_SECRET?.trim(),
  );
  const cloudflareStreamConfigured = Boolean(
    process.env.CLOUDFLARE_STREAM_ACCOUNT_ID?.trim() &&
      process.env.CLOUDFLARE_STREAM_API_TOKEN?.trim(),
  );
  const muxConfigured = Boolean(
    process.env.MUX_TOKEN_ID?.trim() &&
      process.env.MUX_TOKEN_SECRET?.trim(),
  );
  const anyProviderConfigured = livekitConfigured || cloudflareStreamConfigured || muxConfigured;

  return {
    livekitConfigured,
    cloudflareStreamConfigured,
    muxConfigured,
    anyProviderConfigured,
    infrastructureState: anyProviderConfigured ? ('configured' as const) : ('unavailable' as const),
    recommendedArchitecture: 'one_to_many_hls_cdn',
  };
}

function computeActiveViewerCount(sessionId: string, nowMs = Date.now()): number {
  const sseCount = sseSubscribers.get(sessionId)?.size ?? 0;
  const attMap = attendanceStore.get(sessionId);
  let attActive = 0;
  if (attMap) {
    for (const rec of attMap.values()) {
      if (rec.active && nowMs - rec.lastSeenAtMs <= ACTIVE_VIEWER_WINDOW_MS) {
        attActive += 1;
      }
    }
  }
  const count = Math.max(sseCount, attActive);
  const prevPeak = peakConcurrentStore.get(sessionId) ?? 0;
  if (count > prevPeak) peakConcurrentStore.set(sessionId, count);
  return count;
}

/** Public-safe session serializer — NEVER leaks privatePlaybackUrl or privateRecordingUrl. */
export function toPublicLiveSession(session: InternalLiveSession): LiveSession {
  const { privatePlaybackUrl: _p, privateRecordingUrl: _r, ...pub } = session;
  return {
    ...pub,
    participation: session.participation ? { ...session.participation } : { ...DEFAULT_PARTICIPATION },
    activeViewerCount: computeActiveViewerCount(session.id),
  };
}

export function listLiveSessions(filters?: { status?: string; examBoard?: string }): LiveSession[] {
  ensureClassroomLoaded();
  const list = Array.from(sessionStore.values()).filter((s) => {
    if (filters?.status && filters.status !== 'all' && s.status !== filters.status) return false;
    if (filters?.examBoard && filters.examBoard !== 'ALL' && (s.examBoard || 'JAMB') !== filters.examBoard) return false;
    return true;
  });
  return list
    .sort((a, b) => {
      const rank: Record<LiveSession['status'], number> = { live: 0, scheduled: 1, ended: 2 };
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      return new Date(a.scheduledStart).getTime() - new Date(b.scheduledStart).getTime();
    })
    .map(toPublicLiveSession);
}

export function getInternalLiveSession(sessionId: string): InternalLiveSession | null {
  ensureClassroomLoaded();
  return sessionStore.get(sessionId) ?? null;
}

export function getPublicLiveSession(sessionId: string): LiveSession | null {
  ensureClassroomLoaded();
  const s = sessionStore.get(sessionId);
  return s ? toPublicLiveSession(s) : null;
}

export interface UpsertSessionInput {
  id?: string;
  title?: unknown;
  subject?: unknown;
  programmeId?: unknown;
  examBoard?: unknown;
  courseId?: unknown;
  description?: unknown;
  instructorId?: string;
  instructorName?: unknown;
  scheduledStart?: unknown;
  durationMinutes?: unknown;
  requiredPlan?: unknown;
  broadcastProvider?: unknown;
  playbackUrl?: unknown;
  recordingAvailable?: unknown;
  recordingTitle?: unknown;
  recordingDurationSeconds?: unknown;
  recordingUrl?: unknown;
  participation?: Partial<LiveParticipationSettings>;
}

function sanitizeParticipation(
  input: Partial<LiveParticipationSettings> | undefined,
  base: LiveParticipationSettings,
): LiveParticipationSettings {
  const slowRaw = typeof input?.slowModeSeconds === 'number' && Number.isFinite(input.slowModeSeconds)
    ? Math.round(input.slowModeSeconds)
    : base.slowModeSeconds;
  return {
    chatEnabled: typeof input?.chatEnabled === 'boolean' ? input.chatEnabled : base.chatEnabled,
    qaEnabled: typeof input?.qaEnabled === 'boolean' ? input.qaEnabled : base.qaEnabled,
    moderationRequired:
      typeof input?.moderationRequired === 'boolean' ? input.moderationRequired : base.moderationRequired,
    slowModeSeconds: Math.min(120, Math.max(0, slowRaw)),
  };
}

export function createLiveSessionRecord(
  input: UpsertSessionInput,
  actor: { uid: string; displayName: string },
): { ok: true; session: LiveSession } | { ok: false; error: string } {
  ensureClassroomLoaded();
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
  if (title.length < 3 || title.length > 160) {
    return { ok: false, error: 'Class title must be between 3 and 160 characters.' };
  }
  if (subject.length < 2 || subject.length > 80) {
    return { ok: false, error: 'Subject is required (2–80 characters).' };
  }

  const schedRaw = typeof input.scheduledStart === 'string' ? input.scheduledStart : '';
  const schedDate = new Date(schedRaw);
  if (!schedRaw || Number.isNaN(schedDate.getTime())) {
    return { ok: false, error: 'A valid scheduled start date/time is required.' };
  }

  const durationRaw = Number(input.durationMinutes);
  const durationMinutes = Number.isFinite(durationRaw) ? Math.min(360, Math.max(15, Math.round(durationRaw))) : 60;

  const playbackCheck = validateSafeBroadcastUrl(input.playbackUrl);
  if (!playbackCheck.ok) return playbackCheck;

  const recordingCheck = validateSafeBroadcastUrl(input.recordingUrl);
  if (!recordingCheck.ok) return recordingCheck;

  const examBoard =
    typeof input.examBoard === 'string' && VALID_EXAM_BOARDS.has(input.examBoard.toUpperCase())
      ? (input.examBoard.toUpperCase() as LiveSession['examBoard'])
      : 'JAMB';
  const requiredPlan =
    typeof input.requiredPlan === 'string' && VALID_TIERS.has(input.requiredPlan as PlanTier)
      ? (input.requiredPlan as PlanTier)
      : 'free';
  const broadcastProvider =
    typeof input.broadcastProvider === 'string' && VALID_PROVIDERS.has(input.broadcastProvider as LiveBroadcastProvider)
      ? (input.broadcastProvider as LiveBroadcastProvider)
      : playbackCheck.url
        ? 'hls'
        : 'none';

  const id =
    typeof input.id === 'string' && /^[a-zA-Z0-9_\-]{3,64}$/.test(input.id)
      ? input.id
      : `live-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

  if (sessionStore.has(id)) {
    return { ok: false, error: 'A classroom session with this ID already exists.' };
  }

  const nowIso = new Date().toISOString();
  const record: InternalLiveSession = {
    id,
    title,
    subject,
    programmeId: typeof input.programmeId === 'string' ? input.programmeId.slice(0, 80) : (examBoard || 'JAMB').toLowerCase(),
    examBoard,
    courseId: typeof input.courseId === 'string' && input.courseId.trim() ? input.courseId.trim().slice(0, 80) : undefined,
    description: typeof input.description === 'string' ? input.description.trim().slice(0, 1000) : '',
    instructorId: actor.uid,
    instructorName:
      typeof input.instructorName === 'string' && input.instructorName.trim()
        ? input.instructorName.trim().slice(0, 100)
        : actor.displayName || 'Instructor',
    scheduledStart: schedDate.toISOString(),
    durationMinutes,
    status: 'scheduled',
    roomName: `room-${id}`,
    requiredPlan,
    broadcastProvider,
    privatePlaybackUrl: playbackCheck.url || undefined,
    recordingAvailable: Boolean(input.recordingAvailable && recordingCheck.url),
    recordingTitle:
      typeof input.recordingTitle === 'string' && input.recordingTitle.trim()
        ? input.recordingTitle.trim().slice(0, 160)
        : undefined,
    recordingDurationSeconds:
      typeof input.recordingDurationSeconds === 'number' && Number.isFinite(input.recordingDurationSeconds)
        ? Math.max(0, Math.round(input.recordingDurationSeconds))
        : undefined,
    privateRecordingUrl: recordingCheck.url || undefined,
    participation: sanitizeParticipation(input.participation, DEFAULT_PARTICIPATION),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  sessionStore.set(id, record);
  flushClassroom();
  return { ok: true, session: toPublicLiveSession(record) };
}

export function updateLiveSessionRecord(
  sessionId: string,
  input: UpsertSessionInput,
): { ok: true; session: LiveSession } | { ok: false; error: string; status: number } {
  ensureClassroomLoaded();
  const existing = sessionStore.get(sessionId);
  if (!existing) return { ok: false, error: 'Live classroom session not found.', status: 404 };

  if (input.playbackUrl !== undefined) {
    const check = validateSafeBroadcastUrl(input.playbackUrl);
    if (!check.ok) return { ok: false, error: check.error, status: 400 };
    existing.privatePlaybackUrl = check.url || undefined;
  }
  if (input.recordingUrl !== undefined) {
    const check = validateSafeBroadcastUrl(input.recordingUrl);
    if (!check.ok) return { ok: false, error: check.error, status: 400 };
    existing.privateRecordingUrl = check.url || undefined;
  }
  if (typeof input.title === 'string') {
    const clean = input.title.trim();
    if (clean.length < 3 || clean.length > 160) {
      return { ok: false, error: 'Class title must be between 3 and 160 characters.', status: 400 };
    }
    existing.title = clean;
  }
  if (typeof input.subject === 'string' && input.subject.trim().length >= 2) {
    existing.subject = input.subject.trim().slice(0, 80);
  }
  if (typeof input.description === 'string') {
    existing.description = input.description.trim().slice(0, 1000);
  }
  if (typeof input.programmeId === 'string') {
    existing.programmeId = input.programmeId.trim().slice(0, 80);
  }
  if (typeof input.examBoard === 'string' && VALID_EXAM_BOARDS.has(input.examBoard.toUpperCase())) {
    existing.examBoard = input.examBoard.toUpperCase() as LiveSession['examBoard'];
  }
  if (typeof input.courseId === 'string') {
    existing.courseId = input.courseId.trim() ? input.courseId.trim().slice(0, 80) : undefined;
  }
  if (typeof input.instructorName === 'string' && input.instructorName.trim()) {
    existing.instructorName = input.instructorName.trim().slice(0, 100);
  }
  if (typeof input.scheduledStart === 'string' && input.scheduledStart.trim()) {
    const d = new Date(input.scheduledStart);
    if (Number.isNaN(d.getTime())) return { ok: false, error: 'Invalid scheduled start date.', status: 400 };
    existing.scheduledStart = d.toISOString();
  }
  if (input.durationMinutes !== undefined) {
    const dur = Number(input.durationMinutes);
    if (Number.isFinite(dur)) existing.durationMinutes = Math.min(360, Math.max(15, Math.round(dur)));
  }
  if (typeof input.requiredPlan === 'string' && VALID_TIERS.has(input.requiredPlan as PlanTier)) {
    existing.requiredPlan = input.requiredPlan as PlanTier;
  }
  if (typeof input.broadcastProvider === 'string' && VALID_PROVIDERS.has(input.broadcastProvider as LiveBroadcastProvider)) {
    existing.broadcastProvider = input.broadcastProvider as LiveBroadcastProvider;
  }
  if (typeof input.recordingTitle === 'string') {
    existing.recordingTitle = input.recordingTitle.trim().slice(0, 160) || undefined;
  }
  if (typeof input.recordingDurationSeconds === 'number' && Number.isFinite(input.recordingDurationSeconds)) {
    existing.recordingDurationSeconds = Math.max(0, Math.round(input.recordingDurationSeconds));
  }
  if (typeof input.recordingAvailable === 'boolean') {
    existing.recordingAvailable = input.recordingAvailable && Boolean(existing.privateRecordingUrl);
  }
  if (input.participation) {
    existing.participation = sanitizeParticipation(input.participation, existing.participation || DEFAULT_PARTICIPATION);
  }

  existing.updatedAt = new Date().toISOString();
  flushClassroom();
  const pub = toPublicLiveSession(existing);
  broadcastRoomEvent(sessionId, 'session:updated', pub);
  return { ok: true, session: pub };
}

export function transitionSessionStatus(
  sessionId: string,
  target: 'live' | 'ended',
  options?: { recordingUrl?: unknown; recordingTitle?: unknown; recordingDurationSeconds?: unknown },
): { ok: true; session: LiveSession } | { ok: false; error: string; status: number } {
  ensureClassroomLoaded();
  const existing = sessionStore.get(sessionId);
  if (!existing) return { ok: false, error: 'Live classroom session not found.', status: 404 };

  const nowIso = new Date().toISOString();
  if (target === 'live') {
    if (existing.status === 'ended') {
      return { ok: false, error: 'Completed sessions cannot be restarted. Schedule a new session instead.', status: 409 };
    }
    existing.status = 'live';
    if (!existing.actualStartedAt) existing.actualStartedAt = nowIso;
  } else {
    if (options?.recordingUrl !== undefined) {
      const check = validateSafeBroadcastUrl(options.recordingUrl);
      if (!check.ok) return { ok: false, error: check.error, status: 400 };
      existing.privateRecordingUrl = check.url || undefined;
      existing.recordingAvailable = Boolean(check.url);
    }
    if (typeof options?.recordingTitle === 'string' && options.recordingTitle.trim()) {
      existing.recordingTitle = options.recordingTitle.trim().slice(0, 160);
    }
    if (typeof options?.recordingDurationSeconds === 'number' && Number.isFinite(options.recordingDurationSeconds)) {
      existing.recordingDurationSeconds = Math.max(0, Math.round(options.recordingDurationSeconds));
    }
    existing.status = 'ended';
    existing.actualEndedAt = nowIso;
    closeSessionAttendance(sessionId);
  }

  existing.updatedAt = nowIso;
  flushClassroom();
  const pub = toPublicLiveSession(existing);
  broadcastRoomEvent(sessionId, 'session:updated', pub);
  return { ok: true, session: pub };
}

export function deleteLiveSessionRecord(sessionId: string): boolean {
  ensureClassroomLoaded();
  const removed = sessionStore.delete(sessionId);
  if (removed) {
    messageStore.delete(sessionId);
    attendanceStore.delete(sessionId);
    peakConcurrentStore.delete(sessionId);
    spamTrackers.delete(sessionId);
    flushClassroom();
    const subs = sseSubscribers.get(sessionId);
    if (subs) {
      for (const res of subs) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      sseSubscribers.delete(sessionId);
    }
  }
  return removed;
}

/* ============================================================
   SERVER-AUTHORITATIVE ATTENDANCE LEDGER
   (Strictly uses server timestamps; never trusts client duration)
   ============================================================ */

function toPublicAttendance(rec: InternalAttendance): LiveAttendance {
  return {
    id: rec.id,
    sessionId: rec.sessionId,
    userId: rec.userId,
    userName: rec.userName,
    joinedAtIso: new Date(rec.joinedAtMs).toISOString(),
    lastSeenAtIso: new Date(rec.lastSeenAtMs).toISOString(),
    leftAtIso: rec.leftAtMs ? new Date(rec.leftAtMs).toISOString() : undefined,
    joinCount: rec.joinCount,
    totalDurationSeconds: Math.round(rec.accumulatedMs / 1000),
    active: rec.active,
  };
}

export function recordAttendanceJoin(
  sessionId: string,
  userId: string,
  userName: string,
  nowMs = Date.now(),
): { attendance: LiveAttendance; isNewJoin: boolean } {
  ensureClassroomLoaded();
  let map = attendanceStore.get(sessionId);
  if (!map) {
    map = new Map();
    attendanceStore.set(sessionId, map);
  }

  const existing = map.get(userId);
  if (existing) {
    if (existing.active && existing.segmentStartMs !== null) {
      // Idempotent duplicate join: keep original segmentStartMs, refresh lastSeen only
      const delta = Math.max(0, Math.min(HEARTBEAT_MAX_DELTA_MS, nowMs - existing.lastSeenAtMs));
      existing.accumulatedMs += delta;
      existing.lastSeenAtMs = nowMs;
      return { attendance: toPublicAttendance(existing), isNewJoin: false };
    }
    // Re-entering after leaving
    existing.active = true;
    existing.segmentStartMs = nowMs;
    existing.lastSeenAtMs = nowMs;
    existing.leftAtMs = null;
    existing.joinCount = (existing.joinCount || 1) + 1;
    computeActiveViewerCount(sessionId, nowMs);
    broadcastRoomEvent(sessionId, 'audience:updated', {
      sessionId,
      activeViewerCount: computeActiveViewerCount(sessionId, nowMs),
    });
    return { attendance: toPublicAttendance(existing), isNewJoin: true };
  }

  const rec: InternalAttendance = {
    id: `${sessionId}_${userId}`,
    sessionId,
    userId,
    userName: (userName || 'Student').slice(0, 100),
    joinedAtMs: nowMs,
    lastSeenAtMs: nowMs,
    segmentStartMs: nowMs,
    accumulatedMs: 0,
    leftAtMs: null,
    joinCount: 1,
    active: true,
  };
  map.set(userId, rec);
  computeActiveViewerCount(sessionId, nowMs);
  flushClassroom();
  void getActiveRedisAdapter()
    .recordLiveViewerHeartbeat(sessionId, userId, nowMs, ACTIVE_VIEWER_WINDOW_MS)
    .catch(() => {});
  broadcastRoomEvent(sessionId, 'audience:updated', {
    sessionId,
    activeViewerCount: computeActiveViewerCount(sessionId, nowMs),
  });
  return { attendance: toPublicAttendance(rec), isNewJoin: true };
}

export function recordAttendanceHeartbeat(
  sessionId: string,
  userId: string,
  nowMs = Date.now(),
): LiveAttendance | null {
  ensureClassroomLoaded();
  const map = attendanceStore.get(sessionId);
  const rec = map?.get(userId);
  if (!rec || !rec.active) return null;
  const session = sessionStore.get(sessionId);
  if (session && session.status === 'ended') {
    return toPublicAttendance(rec);
  }
  const delta = Math.max(0, Math.min(HEARTBEAT_MAX_DELTA_MS, nowMs - rec.lastSeenAtMs));
  rec.accumulatedMs += delta;
  rec.lastSeenAtMs = nowMs;
  computeActiveViewerCount(sessionId, nowMs);
  // Debounced/batched persistence avoids synchronous full-store JSON writes on every viewer heartbeat
  scheduleAttendanceFlush();
  void getActiveRedisAdapter()
    .recordLiveViewerHeartbeat(sessionId, userId, nowMs, ACTIVE_VIEWER_WINDOW_MS)
    .catch(() => {});
  return toPublicAttendance(rec);
}

export function recordAttendanceLeave(
  sessionId: string,
  userId: string,
  nowMs = Date.now(),
): LiveAttendance | null {
  ensureClassroomLoaded();
  const map = attendanceStore.get(sessionId);
  const rec = map?.get(userId);
  if (!rec) return null;
  if (rec.active) {
    const delta = Math.max(0, Math.min(HEARTBEAT_MAX_DELTA_MS, nowMs - rec.lastSeenAtMs));
    rec.accumulatedMs += delta;
    rec.lastSeenAtMs = nowMs;
    rec.leftAtMs = nowMs;
    rec.segmentStartMs = null;
    rec.active = false;
    flushClassroom();
    void getActiveRedisAdapter().removeLiveViewer(sessionId, userId).catch(() => {});
    broadcastRoomEvent(sessionId, 'audience:updated', {
      sessionId,
      activeViewerCount: computeActiveViewerCount(sessionId, nowMs),
    });
  }
  return toPublicAttendance(rec);
}

export function closeSessionAttendance(sessionId: string, nowMs = Date.now()): void {
  ensureClassroomLoaded();
  const map = attendanceStore.get(sessionId);
  if (!map) return;
  let changed = false;
  for (const rec of map.values()) {
    if (rec.active) {
      const delta = Math.max(0, Math.min(HEARTBEAT_MAX_DELTA_MS, nowMs - rec.lastSeenAtMs));
      rec.accumulatedMs += delta;
      rec.lastSeenAtMs = nowMs;
      rec.leftAtMs = nowMs;
      rec.segmentStartMs = null;
      rec.active = false;
      changed = true;
    }
  }
  if (changed) flushClassroom();
}

export function getSessionAttendanceReport(sessionId: string): {
  records: LiveAttendance[];
  summary: LiveAttendanceSummary;
} {
  ensureClassroomLoaded();
  const map = attendanceStore.get(sessionId);
  const records = map ? Array.from(map.values()).map(toPublicAttendance) : [];
  records.sort((a, b) => (b.totalDurationSeconds || 0) - (a.totalDurationSeconds || 0));
  const totalUniqueAttendees = records.length;
  const nowMs = Date.now();
  const currentlyActive = map
    ? Array.from(map.values()).filter((r) => r.active && nowMs - r.lastSeenAtMs <= ACTIVE_VIEWER_WINDOW_MS).length
    : 0;
  const averageDurationSeconds =
    totalUniqueAttendees > 0
      ? Math.round(records.reduce((s, r) => s + (r.totalDurationSeconds || 0), 0) / totalUniqueAttendees)
      : 0;

  return {
    records,
    summary: {
      totalUniqueAttendees,
      currentlyActive,
      averageDurationSeconds,
      peakConcurrent: peakConcurrentStore.get(sessionId) ?? currentlyActive,
    },
  };
}

/* ============================================================
   MODERATED CLASSROOM INTERACTION (Q&A, CHAT, ANNOUNCEMENTS)
   ============================================================ */

export function listLiveMessagesForCaller(
  sessionId: string,
  caller: { userId: string; isStaff: boolean },
): LiveMessage[] {
  ensureClassroomLoaded();
  const msgs = messageStore.get(sessionId) ?? [];
  return msgs.filter((m) => {
    if (caller.isStaff) return true;
    const status = m.moderationStatus || 'visible';
    if (status === 'visible') return true;
    if (status === 'pending' && m.userId === caller.userId) return true;
    return false;
  });
}

export function postClassroomMessage(params: {
  sessionId: string;
  userId: string;
  userName: string;
  role: 'student' | 'instructor' | 'admin';
  text: unknown;
  kind?: unknown;
  nowMs?: number;
}): { ok: true; message: LiveMessage } | { ok: false; error: string; status: number } {
  ensureClassroomLoaded();
  const { sessionId, userId, userName, role, nowMs = Date.now() } = params;
  const session = sessionStore.get(sessionId);
  if (!session) return { ok: false, error: 'Live classroom session not found.', status: 404 };

  const isStaff = role === 'instructor' || role === 'admin';
  const settings = session.participation || DEFAULT_PARTICIPATION;
  const requestedKind = params.kind === 'announcement' || params.kind === 'question' ? params.kind : 'chat';

  if (requestedKind === 'announcement' && !isStaff) {
    return { ok: false, error: 'Only instructors and administrators can post classroom announcements.', status: 403 };
  }
  if (!isStaff) {
    if (requestedKind === 'question' && !settings.qaEnabled) {
      return { ok: false, error: 'Student questions are currently paused by the instructor.', status: 403 };
    }
    if (requestedKind === 'chat' && !settings.chatEnabled) {
      return { ok: false, error: 'Classroom chat is currently paused by the instructor.', status: 403 };
    }
  }

  const rawText = typeof params.text === 'string' ? params.text.trim() : '';
  const maxLen = isStaff ? MAX_STAFF_MESSAGE_LEN : MAX_STUDENT_MESSAGE_LEN;
  if (!rawText) return { ok: false, error: 'Message cannot be empty.', status: 400 };
  if (rawText.length > maxLen) {
    return { ok: false, error: `Message must be ${maxLen} characters or fewer.`, status: 400 };
  }

  // Spam & abuse controls for students (cooldown + duplicate suppression)
  if (!isStaff) {
    let sessSpam = spamTrackers.get(sessionId);
    if (!sessSpam) {
      sessSpam = new Map();
      spamTrackers.set(sessionId, sessSpam);
    }
    const prev = sessSpam.get(userId);
    const normalized = rawText.toLowerCase().replace(/\s+/g, ' ');
    if (prev) {
      const cooldownMs = settings.slowModeSeconds * 1000;
      if (cooldownMs > 0 && nowMs - prev.lastPostAtMs < cooldownMs) {
        const waitSec = Math.ceil((cooldownMs - (nowMs - prev.lastPostAtMs)) / 1000);
        return { ok: false, error: `Slow mode active. Please wait ${waitSec}s before posting again.`, status: 429 };
      }
      if (prev.lastNormalizedText === normalized && nowMs - prev.lastPostAtMs < DUPLICATE_WINDOW_MS) {
        return { ok: false, error: 'Duplicate message detected. Please avoid repeating the same message.', status: 429 };
      }
    }
    sessSpam.set(userId, { lastPostAtMs: nowMs, lastNormalizedText: normalized });
  }

  const message: LiveMessage = {
    id: `msg-${nowMs}-${crypto.randomBytes(3).toString('hex')}`,
    sessionId,
    userId,
    userName: (userName || 'Participant').slice(0, 80),
    text: rawText,
    isQuestion: requestedKind === 'question',
    kind: requestedKind,
    role,
    moderationStatus: isStaff || !settings.moderationRequired ? 'visible' : 'pending',
    isAnswered: false,
    isPinned: requestedKind === 'announcement',
    upvotes: 0,
    upvotedBy: [],
    createdAt: new Date(nowMs).toISOString(),
  };

  let msgs = messageStore.get(sessionId);
  if (!msgs) {
    msgs = [];
    messageStore.set(sessionId, msgs);
  }
  msgs.push(message);
  if (msgs.length > MAX_MESSAGES_PER_SESSION) {
    msgs.splice(0, msgs.length - MAX_MESSAGES_PER_SESSION);
  }
  flushClassroom();

  // Only broadcast visible messages to all subscribers; pending messages stay private until approved
  if (message.moderationStatus === 'visible') {
    broadcastRoomEvent(sessionId, 'message:created', message);
  }

  return { ok: true, message };
}

export function moderateClassroomMessage(
  sessionId: string,
  messageId: string,
  updates: {
    moderationStatus?: 'visible' | 'hidden';
    isAnswered?: boolean;
    isPinned?: boolean;
  },
): { ok: true; message: LiveMessage } | { ok: false; error: string; status: number } {
  ensureClassroomLoaded();
  const msgs = messageStore.get(sessionId);
  const msg = msgs?.find((m) => m.id === messageId);
  if (!msg) return { ok: false, error: 'Message not found.', status: 404 };

  if (updates.moderationStatus === 'visible' || updates.moderationStatus === 'hidden') {
    msg.moderationStatus = updates.moderationStatus;
  }
  if (typeof updates.isAnswered === 'boolean') msg.isAnswered = updates.isAnswered;
  if (typeof updates.isPinned === 'boolean') msg.isPinned = updates.isPinned;
  flushClassroom();

  broadcastRoomEvent(sessionId, 'message:updated', msg);
  return { ok: true, message: msg };
}

export function toggleQuestionUpvote(
  sessionId: string,
  messageId: string,
  userId: string,
): { ok: true; message: LiveMessage } | { ok: false; error: string; status: number } {
  ensureClassroomLoaded();
  const msgs = messageStore.get(sessionId);
  const msg = msgs?.find((m) => m.id === messageId);
  if (!msg || !msg.isQuestion || msg.moderationStatus !== 'visible') {
    return { ok: false, error: 'Question not found.', status: 404 };
  }
  const set = new Set(msg.upvotedBy || []);
  if (set.has(userId)) set.delete(userId);
  else set.add(userId);
  msg.upvotedBy = Array.from(set);
  msg.upvotes = msg.upvotedBy.length;
  flushClassroom();
  broadcastRoomEvent(sessionId, 'message:updated', msg);
  return { ok: true, message: msg };
}

export function deleteClassroomMessage(
  sessionId: string,
  messageId: string,
  caller: { userId: string; isStaff: boolean },
): { ok: true } | { ok: false; error: string; status: number } {
  ensureClassroomLoaded();
  const msgs = messageStore.get(sessionId);
  if (!msgs) return { ok: false, error: 'Message not found.', status: 404 };
  const idx = msgs.findIndex((m) => m.id === messageId);
  if (idx === -1) return { ok: false, error: 'Message not found.', status: 404 };
  const target = msgs[idx];
  if (!caller.isStaff && target.userId !== caller.userId) {
    return { ok: false, error: 'You cannot delete another participant’s message.', status: 403 };
  }
  msgs.splice(idx, 1);
  flushClassroom();
  broadcastRoomEvent(sessionId, 'message:deleted', { id: messageId, sessionId });
  return { ok: true };
}

/* ============================================================
   RECORDING & REPLAY AUTHORIZATION
   (Strictly gated by completion + entitlement; never public)
   ============================================================ */

export function getAuthorizedRecording(
  sessionId: string,
  entitlements: EntitlementSnapshot,
):
  | {
      ok: true;
      recording: {
        sessionId: string;
        title: string;
        subject: string;
        instructorName: string;
        recordingTitle: string;
        durationSeconds: number;
        playbackUrl: string;
        provider: LiveBroadcastProvider;
      };
    }
  | { ok: false; status: number; error: string; code?: string } {
  ensureClassroomLoaded();
  const session = sessionStore.get(sessionId);
  if (!session) return { ok: false, status: 404, error: 'Classroom session not found.' };
  if (!canAccessLiveSession(session, entitlements)) {
    return {
      ok: false,
      status: 403,
      code: entitlements.isExpired ? 'SUBSCRIPTION_EXPIRED' : 'ENTITLEMENT_REQUIRED',
      error: entitlements.isExpired
        ? 'Your subscription has expired. Renew your plan to access classroom recordings.'
        : `This recording requires an active ${session.requiredPlan || 'standard'} subscription.`,
    };
  }
  if (session.status !== 'ended') {
    return { ok: false, status: 404, error: 'Recording is only available after the session has ended.' };
  }
  if (!session.recordingAvailable || !session.privateRecordingUrl) {
    return { ok: false, status: 404, error: 'No completed recording is attached to this session yet.' };
  }
  return {
    ok: true,
    recording: {
      sessionId: session.id,
      title: session.title,
      subject: session.subject,
      instructorName: session.instructorName,
      recordingTitle: session.recordingTitle || `${session.title} (Replay)`,
      durationSeconds: session.recordingDurationSeconds || session.durationMinutes * 60,
      playbackUrl: session.privateRecordingUrl,
      provider: session.broadcastProvider || 'hls',
    },
  };
}

export function getAuthorizedPlaybackInfo(session: InternalLiveSession): {
  provider: LiveBroadcastProvider;
  configured: boolean;
  infrastructureState: 'operational' | 'configured' | 'unavailable';
  playbackUrl: string | null;
  statusMessage: string;
} {
  const providerStatus = getProviderConfigurationStatus();
  if (session.privatePlaybackUrl && (session.broadcastProvider === 'hls' || session.broadcastProvider === 'external_embed')) {
    const isOperational = session.status === 'live';
    return {
      provider: session.broadcastProvider,
      configured: true,
      infrastructureState: isOperational ? 'operational' : 'configured',
      playbackUrl: session.privatePlaybackUrl,
      statusMessage: isOperational
        ? 'Broadcast stream operational and ready for playback.'
        : 'Broadcast URL is configured and waiting for instructor to go live.',
    };
  }
  if (session.broadcastProvider === 'livekit' && providerStatus.livekitConfigured) {
    return {
      provider: 'livekit',
      configured: true,
      infrastructureState: session.status === 'live' ? 'operational' : 'configured',
      playbackUrl: null,
      statusMessage: 'LiveKit credentials configured (interactive token channel ready).',
    };
  }
  return {
    provider: 'none',
    configured: false,
    infrastructureState: 'unavailable',
    playbackUrl: null,
    statusMessage:
      'Broadcast transport unavailable (no stream URL or CDN provider configured). Moderated Q&A, announcements, attendance, and whiteboard remain live.',
  };
}

/* ============================================================
   SHORT-LIVED HMAC STREAM TOKENS + SSE BROADCAST
   ============================================================ */

export interface StreamTokenPayload {
  sid: string;
  uid: string;
  staff: boolean;
  exp: number;
}

export function mintStreamToken(sessionId: string, userId: string, isStaff: boolean): string {
  const payload: StreamTokenPayload = {
    sid: sessionId,
    uid: userId,
    staff: isStaff,
    exp: Date.now() + STREAM_TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getStreamSigningSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyStreamToken(token: string, expectedSessionId: string): StreamTokenPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getStreamSigningSecret()).update(encoded).digest('base64url');
  if (sig.length !== expectedSig.length) return null;
  const ok = crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig));
  if (!ok) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as StreamTokenPayload;
    if (!parsed || parsed.sid !== expectedSessionId || !parsed.uid || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function addSseSubscriber(sessionId: string, res: Response): () => void {
  let set = sseSubscribers.get(sessionId);
  if (!set) {
    set = new Set();
    sseSubscribers.set(sessionId, set);
  }
  set.add(res);
  broadcastRoomEvent(sessionId, 'audience:updated', {
    sessionId,
    activeViewerCount: computeActiveViewerCount(sessionId),
  });
  return () => {
    const current = sseSubscribers.get(sessionId);
    if (!current) return;
    current.delete(res);
    if (current.size === 0) sseSubscribers.delete(sessionId);
    broadcastRoomEvent(sessionId, 'audience:updated', {
      sessionId,
      activeViewerCount: computeActiveViewerCount(sessionId),
    });
  };
}

function deliverLocalRoomEvent(sessionId: string, event: string, data: unknown): void {
  const subs = sseSubscribers.get(sessionId);
  if (!subs || subs.size === 0) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of Array.from(subs)) {
    try {
      res.write(frame);
    } catch {
      subs.delete(res);
    }
  }
}

export async function initLiveClassroomRedisCoordination(): Promise<boolean> {
  const redis = getActiveRedisAdapter();
  if (!redis.isConnected()) return false;
  return redis.subscribeToLiveEvents((sessionId, event, wrapped) => {
    if (
      wrapped &&
      typeof wrapped === 'object' &&
      'originInstance' in wrapped &&
      'payload' in wrapped
    ) {
      const msg = wrapped as { originInstance: string; payload: unknown };
      if (msg.originInstance === INSTANCE_ID) return;
      deliverLocalRoomEvent(sessionId, event, msg.payload);
    } else {
      deliverLocalRoomEvent(sessionId, event, wrapped);
    }
  });
}

export function broadcastRoomEvent(sessionId: string, event: string, data: unknown): void {
  deliverLocalRoomEvent(sessionId, event, data);
  const redis = getActiveRedisAdapter();
  if (redis.isConnected()) {
    void redis.publishLiveEvent(sessionId, event, {
      originInstance: INSTANCE_ID,
      payload: data,
    });
  }
}
