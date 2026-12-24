import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  getFirebaseAdminDiagnostics,
  syncExamAttemptViaAdmin,
  TokenRevokedError,
  verifyIdTokenViaAdminSdk,
  type AdminTokenVerifier,
  type ExamAttemptAdminStoreTarget,
} from '../server/firebaseAdmin.ts';
import {
  configureExamResultsStoreForTests,
  persistAuthoritativeAttempt,
  syncAttemptSummaryToFirestore,
} from '../server/examResultsStore.ts';
import {
  configurePaymentLedgerForTests,
  getPaymentLedgerEntry,
  recordPaymentInitialized,
  verifyAndActivatePaymentLifecycle,
} from '../server/paymentLedger.ts';
import { PostgresStoreAdapter, type PostgresQueryExecutor } from '../server/postgresAdapter.ts';
import { RedisSharedAdapter, type MinimalRedisClient } from '../server/redisAdapter.ts';
import { createRateLimiter, resetRateLimiterForTests } from '../server/rateLimiter.ts';
import {
  bootstrapSharedInfrastructure,
  flushPendingSharedWrites,
  getPersistenceStatus,
  getStoreRevision,
  resetSharedAdaptersForTests,
  resolveStorePath,
  syncNamespaceFromPostgres,
  writeJsonStoreAtomic,
} from '../server/durableStore.ts';
import { StoreConflictError } from '../server/sharedStore.ts';
import {
  configureLiveClassroomStoreForTests,
  createLiveSessionRecord,
  flushPendingAttendanceNow,
  getAuthorizedPlaybackInfo,
  getInternalLiveSession,
  getPendingAttendanceFlushCountForTests,
  getProviderConfigurationStatus,
  getSessionAttendanceReport,
  recordAttendanceHeartbeat,
  recordAttendanceJoin,
  reloadLiveClassroomStoreForTests,
  transitionSessionStatus,
} from '../server/liveClassroom.ts';
import { detectMediaPlaybackCompatibility } from '../src/lib/hlsSupport.ts';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'varsity-edge-p8-rem-'));

after(() => {
  resetSharedAdaptersForTests();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup issues
  }
});

describe('Remediation 1 — Firebase Admin Exam Results, Ownership & Token Revocation', () => {
  it('writes exam_attempts summaries via privileged target, strips details, and enforces student ownership', async () => {
    const resultsFile = path.join(tmpDir, 'rem1_results.json');
    configureExamResultsStoreForTests(resultsFile);

    const attempt = persistAuthoritativeAttempt({
      attemptId: 'att_rem1_owner',
      userId: 'stu-owner-1',
      examId: 'exam-jamb-math-mock',
      examTitle: 'JAMB Math Mock',
      subject: 'Mathematics',
      score: 18,
      maxScore: 20,
      percentage: 90,
      correctCount: 9,
      incorrectCount: 1,
      unansweredCount: 0,
      durationUsedSeconds: 420,
      negativeMarking: false,
      showExplanations: true,
      subjectBreakdown: [{ subject: 'Mathematics', correct: 9, total: 10, percentage: 90 }],
      topicBreakdown: [{ topic: 'Calculus', subject: 'Mathematics', correct: 5, total: 5, percentage: 100 }],
      weakTopics: [],
      details: [
        {
          id: 'q1',
          stem: 'Find dy/dx of x^2',
          subject: 'Mathematics',
          topic: 'Calculus',
          options: ['x', '2x', 'x^2', '2'],
          selectedIndex: 1,
          correctIndex: 1,
          isCorrect: true,
          explanation: 'Power rule gives 2x.',
          marksAwarded: 2,
          maxMarks: 2,
        },
      ],
      submittedAt: new Date().toISOString(),
      status: 'completed',
    });

    const writtenDocs: Array<{ id: string; data: Record<string, unknown> }> = [];
    const target: ExamAttemptAdminStoreTarget = {
      async createAttemptDoc(id, data) {
        writtenDocs.push({ id, data });
      },
    };

    // 1. Cross-user ownership spoofing MUST fail closed without writing
    const spoofed = await syncAttemptSummaryToFirestore(attempt, 'stu-attacker-2', { target });
    assert.equal(spoofed.synced, false);
    assert.equal(spoofed.code, 'OWNERSHIP_MISMATCH');
    assert.equal(writtenDocs.length, 0);

    // 2. Owner write succeeds via privileged target and strips sensitive details/explanations
    const valid = await syncAttemptSummaryToFirestore(attempt, 'stu-owner-1', { target });
    assert.equal(valid.synced, true);
    assert.equal(writtenDocs.length, 1);
    assert.equal(writtenDocs[0].id, 'att_rem1_owner');
    assert.equal(writtenDocs[0].data.status, 'completed');
    assert.equal('details' in writtenDocs[0].data, false);
    assert.equal(writtenDocs[0].data.userId, 'stu-owner-1');
  });

  it('never reports failed Firestore Admin writes as synced and exposes explicit error codes', async () => {
    const failingTarget: ExamAttemptAdminStoreTarget = {
      async createAttemptDoc() {
        throw Object.assign(new Error('7 PERMISSION_DENIED: Missing IAM role'), { code: 'permission-denied' });
      },
    };

    const failOutcome = await syncExamAttemptViaAdmin(
      {
        attemptId: 'att_rem1_fail',
        userId: 'stu-1',
        examId: 'exam-1',
        examTitle: 'Test',
        subject: 'Physics',
        score: 10,
        maxScore: 20,
        percentage: 50,
        correctCount: 5,
        incorrectCount: 5,
        unansweredCount: 0,
        durationUsedSeconds: 300,
        subjectBreakdown: [],
        topicBreakdown: [],
        weakTopics: [],
        submittedAt: new Date().toISOString(),
      },
      'stu-1',
      { target: failingTarget },
    );

    assert.equal(failOutcome.synced, false);
    assert.equal(failOutcome.code, 'permission-denied');
    assert.match(failOutcome.error || '', /PERMISSION_DENIED/i);

    // Without credentials or target, reports ADMIN_UNCONFIGURED instead of pretending success
    const unconfiguredOutcome = await syncExamAttemptViaAdmin(
      {
        attemptId: 'att_rem1_unconf',
        userId: 'stu-1',
        examId: 'exam-1',
        examTitle: 'Test',
        subject: 'Physics',
        score: 10,
        maxScore: 20,
        percentage: 50,
        correctCount: 5,
        incorrectCount: 5,
        unansweredCount: 0,
        durationUsedSeconds: 300,
        subjectBreakdown: [],
        topicBreakdown: [],
        weakTopics: [],
        submittedAt: new Date().toISOString(),
      },
      'stu-1',
      { env: {} },
    );
    assert.equal(unconfiguredOutcome.synced, false);
    assert.equal(unconfiguredOutcome.code, 'FIREBASE_ADMIN_UNCONFIGURED');
  });

  it('enforces checkRevoked in verifyIdTokenViaAdminSdk and detects Admin credential sources', async () => {
    const checkRevokedCalls: boolean[] = [];
    const revokedVerifier: AdminTokenVerifier = {
      async verifyIdToken(_token, checkRevoked) {
        checkRevokedCalls.push(Boolean(checkRevoked));
        throw Object.assign(new Error('Firebase ID token has been revoked.'), {
          code: 'auth/id-token-revoked',
        });
      },
    };

    await assert.rejects(
      () => verifyIdTokenViaAdminSdk('fake-jwt', { checkRevoked: true, verifier: revokedVerifier }),
      TokenRevokedError,
    );
    assert.deepEqual(checkRevokedCalls, [true]);

    const diagUnconf = getFirebaseAdminDiagnostics({});
    assert.equal(diagUnconf.configured, false);
    assert.equal(diagUnconf.credentialSource, 'unconfigured');

    const diagAdc = getFirebaseAdminDiagnostics({ FIREBASE_ADMIN_USE_ADC: 'true' });
    assert.equal(diagAdc.configured, true);
    assert.equal(diagAdc.credentialSource, 'adc_default');
  });
});

describe('Remediation 2 — End-to-End Paystack Verification, Webhooks & Subscription Activation', () => {
  it('activates subscriptions atomically ONLY after verified Paystack response, matching amount/currency/owner', async () => {
    const ledgerFile = path.join(tmpDir, 'rem2_ledger.json');
    configurePaymentLedgerForTests(ledgerFile);

    recordPaymentInitialized({
      reference: 'VE-REM2-OK',
      userId: 'stu-pay-1',
      userEmail: 'student@varsityedge.edu.ng',
      planId: 'plan-utme-pro',
      planName: 'UTME Pro Monthly',
      expectedAmountNgn: 5000,
      expectedCurrency: 'NGN',
      durationDays: 30,
    });

    const syncCalls: Array<{ ref: string; outcome: 'verified' | 'failed'; planId: string }> = [];

    // 1. Wrong user is blocked BEFORE contacting Paystack or activating
    let apiHits = 0;
    const wrongOwner = await verifyAndActivatePaymentLifecycle({
      reference: 'VE-REM2-OK',
      secretKey: 'sk_test_dummy_key',
      defaultCurrency: 'NGN',
      callerUserId: 'stu-other-user',
      callerEmail: 'other@example.com',
      isAdmin: false,
      fetchTransaction: async () => {
        apiHits += 1;
        return { ok: true, data: { status: 'success', amountKobo: 500_000, currency: 'NGN' } };
      },
      syncFirestore: async (entry, outcome) => {
        syncCalls.push({ ref: entry.reference, outcome, planId: entry.planId });
        return { synced: true };
      },
    });
    assert.equal(wrongOwner.ok, false);
    if (!wrongOwner.ok) assert.equal(wrongOwner.httpStatus, 403);
    assert.equal(apiHits, 0);
    assert.equal(syncCalls.length, 0);

    // 2. Owner verification succeeds & activates subscription once
    const verified = await verifyAndActivatePaymentLifecycle({
      reference: 'VE-REM2-OK',
      secretKey: 'sk_test_dummy_key',
      defaultCurrency: 'NGN',
      callerUserId: 'stu-pay-1',
      callerEmail: 'student@varsityedge.edu.ng',
      isAdmin: false,
      fetchTransaction: async () => {
        apiHits += 1;
        return {
          ok: true,
          data: {
            status: 'success',
            amountKobo: 500_000,
            currency: 'NGN',
            channel: 'card',
            paidAt: '2026-12-24T00:00:00Z',
            customerEmail: 'student@varsityedge.edu.ng',
          },
        };
      },
      syncFirestore: async (entry, outcome) => {
        syncCalls.push({ ref: entry.reference, outcome, planId: entry.planId });
        return { synced: true };
      },
    });
    assert.equal(verified.ok, true);
    if (verified.ok) {
      assert.equal(verified.verified, true);
      assert.equal(verified.subscriptionActivated, true);
      assert.equal(verified.firestoreSynced, true);
    }
    assert.equal(syncCalls.length, 1);

    // 3. Replaying verification or duplicate webhook never double-activates Firestore
    const replay = await verifyAndActivatePaymentLifecycle({
      reference: 'VE-REM2-OK',
      secretKey: 'sk_test_dummy_key',
      defaultCurrency: 'NGN',
      callerUserId: 'stu-pay-1',
      callerEmail: 'student@varsityedge.edu.ng',
      isAdmin: false,
      webhookEventKey: 'charge.success:evt-100',
      fetchTransaction: async () => ({
        ok: true,
        data: { status: 'success', amountKobo: 500_000, currency: 'NGN' },
      }),
      syncFirestore: async (entry, outcome) => {
        syncCalls.push({ ref: entry.reference, outcome, planId: entry.planId });
        return { synced: true };
      },
    });
    assert.equal(replay.ok, true);
    if (replay.ok) {
      assert.equal(replay.alreadyProcessed, true);
      assert.equal(replay.subscriptionActivated, true);
    }
    assert.equal(syncCalls.length, 1);
  });

  it('rejects optimistic webhook claims, underpayment, and failed transactions without activating subscriptions', async () => {
    const ledgerFile = path.join(tmpDir, 'rem2_rejects.json');
    configurePaymentLedgerForTests(ledgerFile);

    recordPaymentInitialized({
      reference: 'VE-REM2-FAIL-HOOK',
      userId: 'stu-pay-2',
      userEmail: 'stu2@example.edu',
      planId: 'plan-utme-pro',
      planName: 'UTME Pro Monthly',
      expectedAmountNgn: 5000,
      expectedCurrency: 'NGN',
      durationDays: 30,
    });

    const outcomes: string[] = [];
    // Even if caller came from webhook path, Paystack API says "failed" -> must NOT activate!
    const failedHook = await verifyAndActivatePaymentLifecycle({
      reference: 'VE-REM2-FAIL-HOOK',
      secretKey: 'sk_test_dummy_key',
      defaultCurrency: 'NGN',
      callerUserId: 'stu-pay-2',
      callerEmail: 'stu2@example.edu',
      isAdmin: true,
      webhookEventKey: 'charge.success:forged-or-stale',
      fetchTransaction: async () => ({
        ok: true,
        data: { status: 'failed', amountKobo: 500_000, currency: 'NGN' },
      }),
      syncFirestore: async (_entry, outcome) => {
        outcomes.push(outcome);
        return { synced: true };
      },
    });
    assert.equal(failedHook.ok, true);
    if (failedHook.ok) {
      assert.equal(failedHook.verified, false);
      assert.equal(failedHook.subscriptionActivated, false);
      assert.equal(failedHook.status, 'failed');
    }
    assert.deepEqual(outcomes, ['failed']);

    // Duplicate webhook event key is ignored immediately
    const dupHook = await verifyAndActivatePaymentLifecycle({
      reference: 'VE-REM2-FAIL-HOOK',
      secretKey: 'sk_test_dummy_key',
      defaultCurrency: 'NGN',
      callerUserId: 'stu-pay-2',
      callerEmail: 'stu2@example.edu',
      isAdmin: true,
      webhookEventKey: 'charge.success:forged-or-stale',
      fetchTransaction: async () => {
        throw new Error('Should not re-query for duplicate webhook eventKey');
      },
    });
    assert.equal(dupHook.ok, true);
    if (dupHook.ok) {
      assert.equal(dupHook.alreadyProcessed, true);
      assert.equal(dupHook.subscriptionActivated, false);
    }

    // Amount mismatch -> 400 + never activates
    recordPaymentInitialized({
      reference: 'VE-REM2-LOW',
      userId: 'stu-pay-3',
      userEmail: 'stu3@example.edu',
      planId: 'plan-utme-pro',
      planName: 'UTME Pro Monthly',
      expectedAmountNgn: 5000,
      expectedCurrency: 'NGN',
      durationDays: 30,
    });
    const underpaid = await verifyAndActivatePaymentLifecycle({
      reference: 'VE-REM2-LOW',
      secretKey: 'sk_test_dummy_key',
      defaultCurrency: 'NGN',
      callerUserId: 'stu-pay-3',
      callerEmail: 'stu3@example.edu',
      isAdmin: false,
      fetchTransaction: async () => ({
        ok: true,
        data: { status: 'success', amountKobo: 100_000, currency: 'NGN' },
      }),
      syncFirestore: async () => {
        throw new Error('Underpayment must NEVER trigger subscription activation!');
      },
    });
    assert.equal(underpaid.ok, false);
    if (!underpaid.ok) assert.equal(underpaid.httpStatus, 400);
    assert.equal(getPaymentLedgerEntry('VE-REM2-LOW')?.status, 'amount_mismatch');
  });
});

describe('Remediation 3 — PostgreSQL, Redis, Migration & Concurrency-Safe Shared Infrastructure', () => {
  function createInMemoryPostgresPool(): {
    pool: {
      connect(): Promise<{ query: PostgresQueryExecutor['query']; release(): void }>;
      query: PostgresQueryExecutor['query'];
      end(): Promise<void>;
    };
    rows: Map<string, { schema_version: number; revision: number; data: unknown; updated_at: Date }>;
    queries: string[];
  } {
    const rows = new Map<string, { schema_version: number; revision: number; data: unknown; updated_at: Date }>();
    const queries: string[] = [];

    const runQuery: PostgresQueryExecutor['query'] = async (text, params = []) => {
      const sql = text.replace(/\s+/g, ' ').trim();
      queries.push(sql);

      if (sql === 'SELECT 1' || sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 } as never;
      }
      if (sql.startsWith('CREATE TABLE IF NOT EXISTS ve_shared_stores')) {
        return { rows: [], rowCount: 0 } as never;
      }
      if (sql.startsWith('SELECT schema_version, revision, data, updated_at FROM ve_shared_stores WHERE namespace = $1')) {
        const ns = String(params[0]);
        const row = rows.get(ns);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 } as never;
      }
      if (sql.startsWith('SELECT schema_version, revision, data FROM ve_shared_stores WHERE namespace = $1 FOR UPDATE')) {
        const ns = String(params[0]);
        const row = rows.get(ns);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 } as never;
      }
      if (sql.startsWith('SELECT revision FROM ve_shared_stores WHERE namespace = $1')) {
        const ns = String(params[0]);
        const row = rows.get(ns);
        return { rows: row ? [{ revision: row.revision }] : [], rowCount: row ? 1 : 0 } as never;
      }
      if (sql.startsWith('UPDATE ve_shared_stores SET schema_version = $2, revision = revision + 1')) {
        const [ns, sv, dataJson, expectedRev] = params as [string, number, string, number];
        const cur = rows.get(ns);
        if (!cur || cur.revision !== expectedRev) return { rows: [], rowCount: 0 } as never;
        cur.schema_version = sv;
        cur.revision += 1;
        cur.data = JSON.parse(dataJson);
        cur.updated_at = new Date();
        return { rows: [{ revision: cur.revision }], rowCount: 1 } as never;
      }
      if (sql.includes('ON CONFLICT (namespace) DO NOTHING') && sql.includes('VALUES ($1, $2, 1')) {
        const [ns, sv, dataJson] = params as [string, number, string];
        if (rows.has(ns)) return { rows: [], rowCount: 0 } as never;
        rows.set(ns, { schema_version: sv, revision: 1, data: JSON.parse(dataJson), updated_at: new Date() });
        return { rows: [{ revision: 1 }], rowCount: 1 } as never;
      }
      if (sql.includes('ON CONFLICT (namespace) DO NOTHING')) {
        const [ns, sv, rev, dataJson, updatedAt] = params as [string, number, number, string, string];
        if (rows.has(ns)) return { rows: [], rowCount: 0 } as never;
        rows.set(ns, {
          schema_version: sv,
          revision: rev,
          data: JSON.parse(dataJson),
          updated_at: new Date(updatedAt),
        });
        return { rows: [], rowCount: 1 } as never;
      }
      if (sql.includes('ON CONFLICT (namespace) DO UPDATE')) {
        const [ns, sv, dataJson] = params as [string, number, string];
        const cur = rows.get(ns);
        const nextRev = cur ? cur.revision + 1 : 1;
        rows.set(ns, { schema_version: sv, revision: nextRev, data: JSON.parse(dataJson), updated_at: new Date() });
        return { rows: [{ revision: nextRev }], rowCount: 1 } as never;
      }
      throw new Error(`Unhandled SQL in test mock: ${sql}`);
    };

    return {
      rows,
      queries,
      pool: {
        async connect() {
          return { query: runQuery, release() {} };
        },
        query: runQuery,
        async end() {},
      },
    };
  }

  function createInMemoryRedisClient(): MinimalRedisClient {
    const zsets = new Map<string, Map<string, number>>();
    return {
      async ping() {
        return 'PONG';
      },
      async eval(_script, _numkeys, key, nowArg, windowArg, limitArg, memberArg) {
        const k = String(key);
        const now = Number(nowArg);
        const win = Number(windowArg);
        const limit = Number(limitArg);
        const member = String(memberArg);
        let map = zsets.get(k);
        if (!map) {
          map = new Map();
          zsets.set(k, map);
        }
        for (const [m, score] of Array.from(map.entries())) {
          if (score <= now - win) map.delete(m);
        }
        if (map.size >= limit) {
          const oldest = Math.min(...map.values());
          return [0, 0, Math.max(1000, oldest + win - now)];
        }
        map.set(member, now);
        return [1, Math.max(0, limit - map.size), win];
      },
      async zadd(key, score, member) {
        let map = zsets.get(key);
        if (!map) {
          map = new Map();
          zsets.set(key, map);
        }
        map.set(member, Number(score));
        return 1;
      },
      async zrem(key, member) {
        return zsets.get(key)?.delete(member) ? 1 : 0;
      },
      async zremrangebyscore(key, _min, max) {
        const map = zsets.get(key);
        if (!map) return 0;
        let removed = 0;
        for (const [m, s] of Array.from(map.entries())) {
          if (s <= Number(max)) {
            map.delete(m);
            removed += 1;
          }
        }
        return removed;
      },
      async zcard(key) {
        return zsets.get(key)?.size ?? 0;
      },
      async expire() {
        return 1;
      },
      async publish() {
        return 1;
      },
      async quit() {},
    };
  }

  it('executes transactional PostgreSQL reads/writes, SELECT FOR UPDATE locking, optimistic conflicts, and non-destructive JSON migration', async () => {
    const { pool, rows, queries } = createInMemoryPostgresPool();
    const pg = new PostgresStoreAdapter(pool as never);
    assert.equal(await pg.connectAndInitialize({}), true);
    assert.equal(pg.isConnected(), true);

    // Prepare legacy v1 JSON file on disk
    const migDir = fs.mkdtempSync(path.join(tmpDir, 'mig-'));
    fs.writeFileSync(
      path.join(migDir, 'exam_results.json'),
      JSON.stringify([{ attemptId: 'att-mig-1', score: 12 }]),
      'utf8',
    );
    // Pre-existing row in Postgres MUST NOT be overwritten
    await pg.writeEnvelope('payment_ledger', [{ reference: 'existing-pg-row' }]);

    const migRes = await pg.migrateLocalJsonDirectory(migDir, ['exam_results', 'payment_ledger']);
    assert.deepEqual(migRes.migrated, ['exam_results']);
    assert.deepEqual(migRes.skipped, ['payment_ledger']);
    assert.equal((rows.get('payment_ledger')?.data as Array<{ reference: string }>)[0].reference, 'existing-pg-row');

    // Optimistic conflict enforcement
    const env1 = await pg.writeEnvelope('exam_sessions', { count: 1 }, { expectedRevision: 0 });
    assert.equal(env1.revision, 1);
    await assert.rejects(
      () => pg.writeEnvelope('exam_sessions', { count: 99 }, { expectedRevision: 0 }),
      StoreConflictError,
    );

    // Row-locked SELECT ... FOR UPDATE mutation
    await pg.mutateTransaction<{ items: string[] }>('live_classroom', (cur) => ({
      items: [...(cur?.items || []), 'session-a'],
    }));
    assert.ok(queries.some((q) => q.includes('FOR UPDATE')));
    const loaded = await pg.readEnvelope<{ items: string[] }>('live_classroom');
    assert.deepEqual(loaded?.data.items, ['session-a']);
  });

  it('enforces distributed Redis rate limits, fail-closed option, and shared bootstrap lifecycle', async () => {
    resetRateLimiterForTests();
    const redis = new RedisSharedAdapter(createInMemoryRedisClient());
    assert.equal(await redis.connect({}), true);

    const mw = createRateLimiter({
      name: 'rem3_rl',
      windowMs: 60_000,
      maxRequests: 2,
      redisAdapter: redis,
    });

    const invoke = async () => {
      const headers: Record<string, string> = {};
      let statusCode = 200;
      let passed = false;
      const req = { headers: { 'x-forwarded-for': '198.51.100.5' }, socket: {}, ip: '198.51.100.5' } as never;
      const res = {
        setHeader(k: string, v: string) {
          headers[k.toLowerCase()] = v;
        },
        status(code: number) {
          statusCode = code;
          return this;
        },
        json() {
          return this;
        },
      };
      await mw(req, res as never, () => {
        passed = true;
      });
      return { statusCode, passed, headers };
    };

    const r1 = await invoke();
    const r2 = await invoke();
    const r3 = await invoke();
    assert.equal(r1.passed, true);
    assert.equal(r1.headers['x-ratelimit-store'], 'redis');
    assert.equal(r2.passed, true);
    assert.equal(r3.passed, false);
    assert.equal(r3.statusCode, 429);

    // Fail closed when Redis unavailable and failClosedWithoutRedis=true
    const downRedis = new RedisSharedAdapter();
    const failClosedMw = createRateLimiter({
      name: 'rem3_strict',
      windowMs: 60_000,
      maxRequests: 5,
      redisAdapter: downRedis,
      failClosedWithoutRedis: true,
    });
    let failStatus = 200;
    await failClosedMw(
      { headers: {}, socket: {}, ip: '127.0.0.1' } as never,
      {
        setHeader() {},
        status(c: number) {
          failStatus = c;
          return this;
        },
        json() {
          return this;
        },
      } as never,
      () => {},
    );
    assert.equal(failStatus, 503);

    // Bootstrap shared infrastructure with injected PG + Redis reports multiInstanceReady=true
    const { pool } = createInMemoryPostgresPool();
    const pg = new PostgresStoreAdapter(pool as never);
    const status = await bootstrapSharedInfrastructure(
      {},
      { postgresAdapter: pg, redisAdapter: redis },
    );
    assert.equal(status.mode, 'postgresql');
    assert.equal(status.multiInstanceReady, true);

    // Write-through sync to PostgreSQL & cross-instance read
    const managedPath = resolveStorePath('exam_results.json');
    writeJsonStoreAtomic(managedPath, [{ attemptId: 'att-pg-sync' }]);
    await flushPendingSharedWrites();
    const synced = await syncNamespaceFromPostgres<Array<{ attemptId: string }>>('exam_results');
    assert.equal(synced?.[0].attemptId, 'att-pg-sync');

    // Reset back cleanly & verify disconnected strict mode throws
    resetSharedAdaptersForTests();
    assert.equal(getPersistenceStatus().multiInstanceReady, false);
    await assert.rejects(
      () => bootstrapSharedInfrastructure({ STRICT_PRODUCTION_CONFIG: 'true' }),
      /ExternalStoreUnavailableError|not configured/i,
    );
  });

  it('runs live PostgreSQL & Redis integration when DATABASE_URL and REDIS_URL are configured (otherwise blocked)', async () => {
    if (!process.env.DATABASE_URL?.trim() || !process.env.REDIS_URL?.trim()) {
      // External services are unprovisioned in sandbox; report honestly rather than faking pass
      assert.equal(new PostgresStoreAdapter().getHealth({}).configured, false);
      assert.equal(new RedisSharedAdapter().getHealth({}).configured, false);
      return;
    }

    const pg = new PostgresStoreAdapter();
    const pgOk = await pg.connectAndInitialize(process.env);
    assert.equal(pgOk, true);
    const env = await pg.writeEnvelope('test_rem3_live', { ok: true, ts: Date.now() });
    assert.ok(env.revision >= 1);
    await pg.close();

    const redis = new RedisSharedAdapter();
    const rOk = await redis.connect(process.env);
    assert.equal(rOk, true);
    const rl = await redis.checkSlidingWindowRateLimit(`live_test_${Date.now()}`, 60_000, 5);
    assert.equal(rl.allowed, true);
    await redis.close();
  });
});

describe('Remediation 4 — Live Classroom Batched Heartbeats, HLS Playback & Honest Status', () => {
  it('batches attendance heartbeats in memory instead of synchronous disk rewrite on every ping, without duplicates', () => {
    const clsFile = path.join(tmpDir, 'rem4_live.json');
    configureLiveClassroomStoreForTests(clsFile);
    createLiveSessionRecord(
      {
        id: 'rem4-batch-session',
        title: 'JAMB Physics Live Clinic',
        subject: 'Physics',
        examBoard: 'JAMB',
        scheduledStart: new Date().toISOString(),
        durationMinutes: 60,
        broadcastProvider: 'hls',
        playbackUrl: 'https://cdn.example.edu/live/physics.m3u8',
      },
      { uid: 'inst-1', displayName: 'Prof. Okonkwo' },
    );

    const revAfterCreate = getStoreRevision(clsFile);
    const t0 = Date.now();
    recordAttendanceJoin('rem4-batch-session', 'stu-batch-1', 'Ada', t0);
    const revAfterJoin = getStoreRevision(clsFile);

    // Send 10 heartbeats — disk revision MUST NOT increment 10 times!
    for (let i = 1; i <= 10; i++) {
      recordAttendanceHeartbeat('rem4-batch-session', 'stu-batch-1', t0 + i * 30_000);
    }
    assert.equal(getStoreRevision(clsFile), revAfterJoin);
    assert.equal(getPendingAttendanceFlushCountForTests(), 10);
    assert.ok(revAfterJoin >= revAfterCreate);

    // Explicit flush writes once and persists exact cumulative duration without duplicate rows
    flushPendingAttendanceNow();
    assert.equal(getStoreRevision(clsFile), revAfterJoin + 1);
    assert.equal(getPendingAttendanceFlushCountForTests(), 0);

    reloadLiveClassroomStoreForTests();
    const report = getSessionAttendanceReport('rem4-batch-session');
    assert.equal(report.records.length, 1);
    assert.equal(report.records[0].totalDurationSeconds, 300);
  });

  it('distinguishes HLS playback engines (native vs hls.js vs unsupported) and broadcast operational state honestly', () => {
    const hlsUrl = 'https://cdn.example.edu/live/stream.m3u8';

    const safari = detectMediaPlaybackCompatibility(hlsUrl, 'hls', {
      nativeSupported: true,
      hlsJsSupported: false,
    });
    assert.equal(safari.playbackEngine, 'native');
    assert.equal(safari.canPlayDirectly, true);

    const chrome = detectMediaPlaybackCompatibility(hlsUrl, 'hls', {
      nativeSupported: false,
      hlsJsSupported: true,
    });
    assert.equal(chrome.playbackEngine, 'hls.js');
    assert.equal(chrome.canPlayDirectly, true);
    assert.equal(chrome.requiresHlsEngine, true);

    const legacy = detectMediaPlaybackCompatibility(hlsUrl, 'hls', {
      nativeSupported: false,
      hlsJsSupported: false,
    });
    assert.equal(legacy.playbackEngine, 'unsupported');
    assert.equal(legacy.canPlayDirectly, false);
    assert.ok(legacy.message);

    // Honest infrastructureState lifecycle on classroom sessions
    const clsFile = path.join(tmpDir, 'rem4_status.json');
    configureLiveClassroomStoreForTests(clsFile);

    const unconfRes = createLiveSessionRecord(
      {
        id: 'rem4-unconf',
        title: 'No Stream Configured',
        subject: 'Chemistry',
        scheduledStart: new Date().toISOString(),
        durationMinutes: 60,
      },
      { uid: 'inst-2', displayName: 'Tutor' },
    );
    assert.equal(unconfRes.ok, true);
    const unconfPlayback = getAuthorizedPlaybackInfo(getInternalLiveSession('rem4-unconf')!);
    assert.equal(unconfPlayback.configured, false);
    assert.equal(unconfPlayback.infrastructureState, 'unavailable');
    assert.equal(unconfPlayback.playbackUrl, null);

    createLiveSessionRecord(
      {
        id: 'rem4-hls',
        title: 'HLS Stream Clinic',
        subject: 'Chemistry',
        scheduledStart: new Date().toISOString(),
        durationMinutes: 60,
        broadcastProvider: 'hls',
        playbackUrl: 'https://cdn.example.edu/live/chem.m3u8',
      },
      { uid: 'inst-2', displayName: 'Tutor' },
    );
    const configuredOnly = getAuthorizedPlaybackInfo(getInternalLiveSession('rem4-hls')!);
    assert.equal(configuredOnly.configured, true);
    assert.equal(configuredOnly.infrastructureState, 'configured');

    transitionSessionStatus('rem4-hls', 'live');
    const operational = getAuthorizedPlaybackInfo(getInternalLiveSession('rem4-hls')!);
    assert.equal(operational.configured, true);
    assert.equal(operational.infrastructureState, 'operational');
    assert.equal(getProviderConfigurationStatus().infrastructureState, 'unavailable');
  });
});

describe('Remediation 4 & Security — Live HTTP Payment Route Boundaries', () => {
  it('enforces auth on /api/payments/verify and rejects invalid HMAC signature on /api/payments/webhook', async () => {
    const BASE = 'http://127.0.0.1:3000';
    const verifyRes = await fetch(`${BASE}/api/payments/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference: 'VE-TEST-UNAUTH' }),
    });
    assert.equal(verifyRes.status, 401);

    const hookRes = await fetch(`${BASE}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-paystack-signature': 'deadbeef',
      },
      body: JSON.stringify({ event: 'charge.success', data: { reference: 'VE-TEST-UNAUTH' } }),
    });
    // Either 503 (Paystack unconfigured in sandbox) or 401 (bad signature if test key set) — NEVER 200
    assert.ok(hookRes.status === 503 || hookRes.status === 401);
  });
});
