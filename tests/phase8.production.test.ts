import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  getStoreRevision,
  readJsonEnvelope,
  readJsonStore,
  writeJsonStoreAtomic,
} from '../server/durableStore.ts';
import {
  assertExternalSharedStoreReady,
  ExternalStoreUnavailableError,
  getStoreHealthState,
  resetStoreHealthForTests,
  STORE_SCHEMA_VERSION,
  StoreConflictError,
  withNamespaceLock,
} from '../server/sharedStore.ts';
import {
  assertProductionConfigOrThrow,
  classifyPaystackMode,
  validateProductionConfig,
} from '../server/productionConfig.ts';
import {
  getFirebaseAdminConfigStatus,
  verifyFirebaseIdTokenWithCerts,
} from '../server/auth.ts';
import {
  configureExamResultsStoreForTests,
  listAuthoritativeAttemptSummariesForUser,
  persistAuthoritativeAttempt,
  reloadExamResultsStoreForTests,
} from '../server/examResultsStore.ts';
import {
  configureSessionStoreForTests,
  createOrResumeExamSession,
  validateAndConsumeSession,
} from '../server/examSession.ts';
import {
  configureLiveClassroomStoreForTests,
  createLiveSessionRecord,
  getSessionAttendanceReport,
  recordAttendanceHeartbeat,
  recordAttendanceJoin,
} from '../server/liveClassroom.ts';
import {
  configurePaymentLedgerForTests,
  getPaymentLedgerEntry,
  recordPaymentInitialized,
  recordWebhookEvent,
  reloadPaymentLedgerForTests,
  settleVerifiedPayment,
} from '../server/paymentLedger.ts';
import { createRateLimiter, resetRateLimiterForTests } from '../server/rateLimiter.ts';
import { detectMediaPlaybackCompatibility, isHlsStreamUrl } from '../src/lib/hlsSupport.ts';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'varsity-edge-p8-'));

after(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures
  }
});

describe('Phase 8 — Shared Store Boundary, Migration, Locking & Recovery', () => {
  it('non-destructively migrates legacy v1 raw JSON payloads to v2 versioned envelopes', () => {
    const legacyFile = path.join(tmpDir, 'legacy_v1.json');
    const legacyPayload = [{ attemptId: 'att-legacy-1', userId: 'u-1', score: 16 }];
    fs.writeFileSync(legacyFile, JSON.stringify(legacyPayload), 'utf8');

    const envelope = readJsonEnvelope<typeof legacyPayload>(legacyFile);
    assert.ok(envelope);
    assert.equal(envelope.schemaVersion, STORE_SCHEMA_VERSION);
    assert.equal(envelope.revision, 1);
    assert.deepEqual(envelope.data, legacyPayload);
  });

  it('enforces optimistic revision locking with StoreConflictError', () => {
    const lockFile = path.join(tmpDir, 'optimistic.json');
    assert.equal(writeJsonStoreAtomic(lockFile, { value: 1 }), true);
    const rev1 = getStoreRevision(lockFile);
    assert.equal(rev1, 1);

    // Matching revision succeeds
    assert.equal(writeJsonStoreAtomic(lockFile, { value: 2 }, { expectedRevision: rev1 }), true);
    assert.equal(getStoreRevision(lockFile), 2);

    // Stale revision throws StoreConflictError instead of silently overwriting
    assert.throws(
      () => writeJsonStoreAtomic(lockFile, { value: 999 }, { expectedRevision: rev1 }),
      StoreConflictError,
    );
    assert.deepEqual(readJsonStore<{ value: number }>(lockFile), { value: 2 });
  });

  it('quarantines corrupt JSON files and recovers outage health state on subsequent valid write', () => {
    resetStoreHealthForTests();
    const corruptFile = path.join(tmpDir, 'corrupt.json');
    fs.writeFileSync(corruptFile, '{not valid json!!!', 'utf8');

    const recovered = readJsonStore(corruptFile);
    assert.equal(recovered, null);
    assert.equal(getStoreHealthState().outageActive, true);
    const quarantined = fs.readdirSync(tmpDir).filter((f) => f.startsWith('corrupt.json.corrupt-'));
    assert.equal(quarantined.length, 1);

    // Next valid write clears outage flag and records lastRecoveredAt
    assert.equal(writeJsonStoreAtomic(corruptFile, { recovered: true }), true);
    const health = getStoreHealthState();
    assert.equal(health.outageActive, false);
    assert.ok(health.lastRecoveredAt);
  });

  it('serializes concurrent mutations with per-namespace async lock without lost writes', async () => {
    let counter = 0;
    await Promise.all(
      Array.from({ length: 50 }, () =>
        withNamespaceLock('p8-counter', async () => {
          const snapshot = counter;
          await new Promise((r) => setTimeout(r, 1));
          counter = snapshot + 1;
        }),
      ),
    );
    assert.equal(counter, 50);
  });

  it('persists exam_results via shared versioned durableStore across restart', () => {
    const resultsFile = path.join(tmpDir, 'exam_results_v2.json');
    configureExamResultsStoreForTests(resultsFile);
    persistAuthoritativeAttempt({
      attemptId: 'att_p8_1',
      userId: 'stu-p8-1',
      examId: 'exam-jamb-math-mock',
      examTitle: 'JAMB Math Mock',
      subject: 'Mathematics',
      score: 14,
      maxScore: 16,
      percentage: 87.5,
      correctCount: 7,
      incorrectCount: 1,
      unansweredCount: 0,
      durationUsedSeconds: 480,
      negativeMarking: false,
      showExplanations: true,
      subjectBreakdown: [{ subject: 'Mathematics', correct: 7, total: 8, percentage: 87.5 }],
      topicBreakdown: [{ topic: 'Algebra', subject: 'Mathematics', correct: 4, total: 4, percentage: 100 }],
      weakTopics: [],
      details: [],
      submittedAt: new Date().toISOString(),
      status: 'completed',
    });

    reloadExamResultsStoreForTests();
    const list = listAuthoritativeAttemptSummariesForUser('stu-p8-1');
    assert.equal(list.length, 1);
    assert.equal(list[0].attemptId, 'att_p8_1');
  });

  it('fails closed on unconfigured external PostgreSQL, Redis, and Firestore Admin adapters', () => {
    const emptyEnv: NodeJS.ProcessEnv = {};
    assert.throws(() => assertExternalSharedStoreReady('postgresql', emptyEnv), ExternalStoreUnavailableError);
    assert.throws(() => assertExternalSharedStoreReady('redis', emptyEnv), ExternalStoreUnavailableError);
    assert.throws(() => assertExternalSharedStoreReady('firestore_admin', emptyEnv), ExternalStoreUnavailableError);
  });
});

describe('Phase 8 — Production Config Validation & Secret Hygiene', () => {
  it('enforces EXAM_SESSION_SECRET, Paystack key prefix, currency code, and strict mode without leaking secrets', () => {
    const badSecret = 'secret-value-must-never-leak-1234';
    const report = validateProductionConfig({
      NODE_ENV: 'production',
      EXAM_SESSION_SECRET: 'short',
      PAYSTACK_SECRET_KEY: badSecret,
      PAYSTACK_CURRENCY: 'invalid!',
    });
    assert.equal(report.sessionSecretValid, false);
    assert.equal(report.paystackMode, 'invalid');
    assert.ok(report.missingRequired.length >= 3);
    assert.equal(JSON.stringify(report).includes(badSecret), false);

    assert.throws(
      () =>
        assertProductionConfigOrThrow({
          NODE_ENV: 'production',
          EXAM_SESSION_SECRET: 'short',
          PAYSTACK_SECRET_KEY: badSecret,
        }),
      (err: Error) => !err.message.includes(badSecret) && /EXAM_SESSION_SECRET/.test(err.message),
    );

    assert.equal(classifyPaystackMode('sk_test_0123456789abcdef'), 'sandbox');
    assert.equal(classifyPaystackMode('sk_live_0123456789abcdef'), 'live');
    assert.equal(classifyPaystackMode(''), 'unconfigured');

    assert.throws(
      () =>
        assertProductionConfigOrThrow({
          NODE_ENV: 'production',
          STRICT_PRODUCTION_CONFIG: 'true',
          EXAM_SESSION_SECRET: 'x'.repeat(32),
        }),
      /STRICT_PRODUCTION_CONFIG/,
    );
  });
});

describe('Phase 8 — Auth Revocation Guard & Admin Config Honesty', () => {
  it('rejects revoked tokens using auth_time and reports Admin revocation status honestly', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const projectId = 'p8-test-project';
    const nowSec = 1_700_000_000;
    const b64u = (v: unknown) =>
      Buffer.from(JSON.stringify(v)).toString('base64url');
    const header = b64u({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
    const payload = b64u({
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: 'user-p8',
      email: 'u@example.edu',
      email_verified: true,
      iat: nowSec - 100,
      exp: nowSec + 3600,
      auth_time: nowSec - 600,
    });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
    const token = `${header}.${payload}.${sig}`;

    // Valid before revocation timestamp
    const ok = verifyFirebaseIdTokenWithCerts(token, { k1: publicKey }, projectId, nowSec, {
      revokedBeforeSec: nowSec - 900,
    });
    assert.equal(ok.uid, 'user-p8');

    // Rejected when auth_time < revokedBeforeSec
    assert.throws(
      () =>
        verifyFirebaseIdTokenWithCerts(token, { k1: publicKey }, projectId, nowSec, {
          revokedBeforeSec: nowSec - 100,
        }),
      /revoked/i,
    );

    const adminStatus = getFirebaseAdminConfigStatus({});
    assert.equal(adminStatus.configured, false);
    assert.equal(adminStatus.revocationCheckSupported, false);
  });
});

describe('Phase 8 — Paystack Currency, Pending & Recovered States', () => {
  it('rejects currency mismatches and tracks pending/failed -> recovered transitions idempotently', () => {
    const ledgerFile = path.join(tmpDir, 'payment_ledger_p8.json');
    configurePaymentLedgerForTests(ledgerFile);
    recordPaymentInitialized({
      reference: 'VE-P8-CUR',
      userId: 'stu-p8',
      userEmail: 'stu@example.edu',
      planId: 'plan-pro-monthly',
      planName: 'Pro Monthly',
      expectedAmountNgn: 5000,
      expectedCurrency: 'NGN',
      durationDays: 30,
    });

    const badCurrency = settleVerifiedPayment({
      reference: 'VE-P8-CUR',
      callerUserId: 'stu-p8',
      callerEmail: 'stu@example.edu',
      isAdmin: false,
      providerStatus: 'success',
      paidAmountNgn: 5000,
      paidCurrency: 'USD',
    });
    assert.equal(badCurrency.ok, false);
    if (!badCurrency.ok) assert.equal(badCurrency.httpStatus, 400);
    assert.equal(getPaymentLedgerEntry('VE-P8-CUR')?.status, 'currency_mismatch');

    // Pending -> recovered lifecycle
    recordPaymentInitialized({
      reference: 'VE-P8-REC',
      userId: 'stu-p8',
      userEmail: 'stu@example.edu',
      planId: 'plan-pro-monthly',
      planName: 'Pro Monthly',
      expectedAmountNgn: 5000,
      expectedCurrency: 'NGN',
      durationDays: 30,
    });
    const pending = settleVerifiedPayment({
      reference: 'VE-P8-REC',
      callerUserId: 'stu-p8',
      callerEmail: 'stu@example.edu',
      isAdmin: false,
      providerStatus: 'pending',
      paidAmountNgn: 0,
      paidCurrency: 'NGN',
    });
    assert.equal(pending.ok, true);
    if (pending.ok) {
      assert.equal(pending.verified, false);
      assert.equal(pending.status, 'pending');
    }

    const recovered = settleVerifiedPayment({
      reference: 'VE-P8-REC',
      callerUserId: 'stu-p8',
      callerEmail: 'stu@example.edu',
      isAdmin: false,
      providerStatus: 'success',
      paidAmountNgn: 5000,
      paidCurrency: 'NGN',
    });
    assert.equal(recovered.ok, true);
    if (recovered.ok) {
      assert.equal(recovered.verified, true);
      assert.equal(recovered.status, 'recovered');
      assert.equal(recovered.entry?.recoveredFrom, 'pending');
    }

    // Subsequent webhook replay is ignored cleanly across restarts
    const wh1 = recordWebhookEvent({
      reference: 'VE-P8-REC',
      event: 'charge.success',
      eventKey: 'charge.success:p8_evt_1',
      providerStatus: 'success',
      paidAmountNgn: 5000,
      paidCurrency: 'NGN',
    });
    assert.equal(wh1.duplicate, false);
    assert.equal(wh1.status, 'recovered');

    reloadPaymentLedgerForTests();
    const wh2 = recordWebhookEvent({
      reference: 'VE-P8-REC',
      event: 'charge.success',
      eventKey: 'charge.success:p8_evt_1',
      providerStatus: 'success',
      paidAmountNgn: 5000,
      paidCurrency: 'NGN',
    });
    assert.equal(wh2.duplicate, true);
  });
});

describe('Phase 8 — CBT Strict sessionToken Gate & Concurrent Live Activity', () => {
  it('blocks tokenless submissions when requireSessionToken is enabled while preserving resume', () => {
    const sessFile = path.join(tmpDir, 'exam_sessions_p8.json');
    configureSessionStoreForTests(sessFile);

    const blocked = validateAndConsumeSession({
      callerUserId: 'stu-cbt-1',
      examId: 'exam-jamb-math-mock',
      requireSessionToken: true,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 400);

    const s1 = createOrResumeExamSession({
      examId: 'exam-jamb-math-mock',
      examTitle: 'JAMB Math',
      subject: 'Mathematics',
      userId: 'stu-cbt-1',
      questionIds: ['math-01', 'math-02'],
      durationMinutes: 20,
      marksPerQuestion: 2,
      negativeMarking: false,
      showExplanations: true,
      randomize: false,
    });
    const s2 = createOrResumeExamSession({
      examId: 'exam-jamb-math-mock',
      examTitle: 'JAMB Math',
      subject: 'Mathematics',
      userId: 'stu-cbt-1',
      questionIds: ['math-01', 'math-02'],
      durationMinutes: 20,
      marksPerQuestion: 2,
      negativeMarking: false,
      showExplanations: true,
      randomize: false,
    });
    assert.equal(s2.resumed, true);
    assert.equal(s2.session.sessionId, s1.session.sessionId);

    const sub = validateAndConsumeSession({
      sessionToken: s1.sessionToken,
      callerUserId: 'stu-cbt-1',
      examId: 'exam-jamb-math-mock',
      requireSessionToken: true,
    });
    assert.equal(sub.ok, true);

    const dup = validateAndConsumeSession({
      sessionToken: s1.sessionToken,
      callerUserId: 'stu-cbt-1',
      examId: 'exam-jamb-math-mock',
      requireSessionToken: true,
    });
    assert.equal(dup.ok, false);
    assert.equal(dup.status, 409);
  });

  it('handles concurrent live classroom attendance accurately', () => {
    const clsFile = path.join(tmpDir, 'live_p8.json');
    configureLiveClassroomStoreForTests(clsFile);
    createLiveSessionRecord(
      {
        id: 'p8-live-conc',
        title: 'Concurrent Live Session',
        subject: 'Physics',
        examBoard: 'JAMB',
        scheduledStart: new Date(Date.now() + 60_000).toISOString(),
        durationMinutes: 60,
      },
      { uid: 'inst-p8', displayName: 'Instructor' },
    );
    const t0 = Date.now();
    for (let i = 0; i < 50; i++) {
      recordAttendanceJoin('p8-live-conc', `viewer-${i}`, `Student ${i}`, t0);
      recordAttendanceHeartbeat('p8-live-conc', `viewer-${i}`, t0 + 30_000);
    }
    const report = getSessionAttendanceReport('p8-live-conc');
    assert.equal(report.summary.totalUniqueAttendees, 50);
    assert.equal(report.summary.averageDurationSeconds, 30);
  });
});

describe('Phase 8 — Rate Limiter, HLS Compatibility & Live HTTP Security Audit', () => {
  it('enforces sliding-window rate limits with Retry-After and X-RateLimit headers', () => {
    resetRateLimiterForTests();
    const mw = createRateLimiter({ name: 'p8_unit', windowMs: 60_000, maxRequests: 2 });
    const makeRes = () => {
      const headers: Record<string, string> = {};
      let statusCode = 200;
      let body: unknown = null;
      return {
        headers,
        get statusCode() {
          return statusCode;
        },
        get body() {
          return body;
        },
        setHeader(k: string, v: string) {
          headers[k.toLowerCase()] = v;
        },
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: unknown) {
          body = payload;
          return this;
        },
      };
    };
    const req = { headers: { 'x-forwarded-for': '203.0.113.10' }, socket: {}, ip: '203.0.113.10' } as never;

    let passed = 0;
    const r1 = makeRes();
    mw(req, r1 as never, () => { passed += 1; });
    const r2 = makeRes();
    mw(req, r2 as never, () => { passed += 1; });
    const r3 = makeRes();
    mw(req, r3 as never, () => { passed += 1; });

    assert.equal(passed, 2);
    assert.equal(r3.statusCode, 429);
    assert.ok(r3.headers['retry-after']);
    assert.equal(r3.headers['x-ratelimit-remaining'], '0');
  });

  it('detects HLS (.m3u8) URLs honestly without falsely claiming unsupported native playback', () => {
    assert.equal(isHlsStreamUrl('https://cdn.example.edu/live/master.m3u8'), true);
    assert.equal(isHlsStreamUrl('https://cdn.example.edu/replay.mp4'), false);
    const hlsCheck = detectMediaPlaybackCompatibility('https://cdn.example.edu/live/master.m3u8', 'hls');
    assert.equal(hlsCheck.isHls, true);
    assert.equal(hlsCheck.canPlayDirectly, false);
    assert.equal(hlsCheck.requiresHlsEngine, true);
    const mp4Check = detectMediaPlaybackCompatibility('https://cdn.example.edu/replay.mp4', 'hls');
    assert.equal(mp4Check.canPlayDirectly, true);
  });

  it('serves Phase 8 security headers, sanitized health diagnostics, CORS isolation, and clean JSON errors', async () => {
    const BASE = 'http://127.0.0.1:3000';
    const res = await fetch(`${BASE}/api/health`, {
      headers: { Origin: 'https://untrusted.example.com' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.ok(res.headers.get('x-ratelimit-limit'));

    const body = (await res.json()) as {
      ok: boolean;
      storage: { schemaVersion: number; multiInstanceReady: boolean; externalAdapters: unknown[] };
      config: { readyForMultiInstanceProduction: boolean; paystackMode: string };
    };
    assert.equal(body.ok, true);
    assert.equal(body.storage.schemaVersion, 2);
    assert.equal(body.storage.multiInstanceReady, false);
    assert.ok(Array.isArray(body.storage.externalAdapters));
    assert.equal(body.config.readyForMultiInstanceProduction, false);

    // Malformed JSON returns clean 400 with zero stack trace
    const badJson = await fetch(`${BASE}/api/exams/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);
    const badBody = (await badJson.text()).toLowerCase();
    assert.equal(badBody.includes('syntaxerror'), false);
    assert.equal(badBody.includes('/app/'), false);
  });
});
