import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  configureSessionStoreForTests,
  createOrResumeExamSession,
  getExamSession,
  isDuplicateSubmission,
  reloadSessionStoreForTests,
  resolveSessionSecret,
  validateAndConsumeSession,
} from '../server/examSession.ts';
import {
  configureQuestionStoreForTests,
  getSyncedQuestionIds,
  gradeExamSubmission,
  reloadQuestionStoreForTests,
  resolveExamConfig,
  selectQuestionsForExam,
  syncDynamicQuestions,
} from '../server/examBank.ts';
import {
  configureLiveClassroomStoreForTests,
  createLiveSessionRecord,
  getInternalLiveSession,
  getPublicLiveSession,
  getSessionAttendanceReport,
  listLiveMessagesForCaller,
  postClassroomMessage,
  recordAttendanceHeartbeat,
  recordAttendanceJoin,
  reloadLiveClassroomStoreForTests,
} from '../server/liveClassroom.ts';
import {
  configurePaymentLedgerForTests,
  getPaymentLedgerEntry,
  recordPaymentInitialized,
  recordWebhookEvent,
  reloadPaymentLedgerForTests,
  settleVerifiedPayment,
  verifyPaymentSignatureRaw,
} from '../server/paymentLedger.ts';
import { computeStudentIntelligence } from '../src/lib/studentIntelligence.ts';
import type { Course, ExamAttemptRecord, Examination, Lesson, LessonProgress } from '../src/types.ts';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'varsity-edge-p7-'));
const sessionFile = path.join(tmpDir, 'exam_sessions.json');
const questionFile = path.join(tmpDir, 'synced_questions.json');
const classroomFile = path.join(tmpDir, 'live_classroom.json');
const paymentFile = path.join(tmpDir, 'payment_ledger.json');

after(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures
  }
});

describe('Phase 7 — Shared Secret Policy & Durable Restart Recovery', () => {
  it('enforces >= 32 character EXAM_SESSION_SECRET in production', () => {
    assert.throws(() => resolveSessionSecret({ NODE_ENV: 'production' }), /EXAM_SESSION_SECRET/);
    assert.throws(
      () => resolveSessionSecret({ NODE_ENV: 'production', EXAM_SESSION_SECRET: 'too-short-secret-123' }),
      /EXAM_SESSION_SECRET/,
    );
    const valid = 'x'.repeat(32);
    assert.equal(resolveSessionSecret({ NODE_ENV: 'production', EXAM_SESSION_SECRET: valid }), valid);
  });

  it('persists exam sessions and replay protection across simulated process restart', () => {
    configureSessionStoreForTests(sessionFile);
    const started = createOrResumeExamSession({
      examId: 'jamb-english-mock',
      examTitle: 'JAMB Use of English Mock',
      subject: 'English Language',
      userId: 'stu-p7-1',
      questionIds: ['q1', 'q2', 'q3'],
      durationMinutes: 30,
      marksPerQuestion: 2,
      negativeMarking: false,
      showExplanations: true,
      randomize: true,
      forceNew: true,
    });
    assert.equal(started.resumed, false);

    // Simulate process restart
    reloadSessionStoreForTests();
    const restored = getExamSession(started.session.sessionId);
    assert.ok(restored);
    assert.equal(restored.userId, 'stu-p7-1');
    assert.deepEqual(restored.questionIds, ['q1', 'q2', 'q3']);

    const consume = validateAndConsumeSession({
      sessionToken: started.sessionToken,
      submissionKey: 'sub-p7-replay-1',
      callerUserId: 'stu-p7-1',
      examId: 'jamb-english-mock',
    });
    assert.equal(consume.ok, true);

    // Simulate second restart and confirm replay is still blocked
    reloadSessionStoreForTests();
    assert.equal(isDuplicateSubmission('sub-p7-replay-1'), true);
    const replay = validateAndConsumeSession({
      sessionToken: started.sessionToken,
      submissionKey: 'sub-p7-replay-1',
      callerUserId: 'stu-p7-1',
      examId: 'jamb-english-mock',
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.status, 409);
  });

  it('persists synchronized Firestore questions across simulated restart', () => {
    configureQuestionStoreForTests(questionFile);
    const syncRes = syncDynamicQuestions([
      {
        id: 'q-p7-durable-1',
        subject: 'Physics',
        topic: 'Kinematics',
        stem: 'What is the SI unit of velocity?',
        options: ['m/s', 'm/s^2', 'N', 'J'],
        correctIndex: 0,
        explanation: 'Velocity is displacement per unit time in m/s.',
        marks: 2,
        examBoard: 'JAMB',
        difficulty: 'easy',
        isPublished: true,
      },
    ]);
    assert.equal(syncRes.syncedCount, 1);

    reloadQuestionStoreForTests();
    assert.ok(getSyncedQuestionIds().includes('q-p7-durable-1'));
  });

  it('persists live classroom sessions, messages, and attendance across restart without leaking private URLs', () => {
    configureLiveClassroomStoreForTests(classroomFile);
    const created = createLiveSessionRecord(
      {
        id: 'p7-live-restart',
        title: 'Phase 7 Durable Broadcast',
        subject: 'Mathematics',
        examBoard: 'JAMB',
        scheduledStart: new Date(Date.now() + 3600_000).toISOString(),
        durationMinutes: 60,
        playbackUrl: 'https://cdn.example.edu/private/stream.m3u8',
        recordingUrl: 'https://cdn.example.edu/private/replay.m3u8',
        recordingAvailable: true,
      },
      { uid: 'inst-p7', displayName: 'Prof. Okafor' },
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const msgRes = postClassroomMessage({
      sessionId: 'p7-live-restart',
      userId: 'stu-p7-live',
      userName: 'Adaeze',
      role: 'student',
      text: 'Will this formula apply to NECO too?',
      kind: 'question',
    });
    assert.equal(msgRes.ok, true);

    const t0 = Date.now();
    recordAttendanceJoin('p7-live-restart', 'stu-p7-live', 'Adaeze', t0);
    recordAttendanceHeartbeat('p7-live-restart', 'stu-p7-live', t0 + 45_000);

    // Simulate process restart
    reloadLiveClassroomStoreForTests();
    const pub = getPublicLiveSession('p7-live-restart');
    assert.ok(pub);
    assert.equal('privatePlaybackUrl' in pub, false);
    assert.equal('privateRecordingUrl' in pub, false);

    const internal = getInternalLiveSession('p7-live-restart');
    assert.equal(internal?.privatePlaybackUrl, 'https://cdn.example.edu/private/stream.m3u8');

    const msgs = listLiveMessagesForCaller('p7-live-restart', { userId: 'stu-p7-live', isStaff: false });
    assert.equal(msgs.length, 1);

    const report = getSessionAttendanceReport('p7-live-restart');
    assert.equal(report.summary.totalUniqueAttendees, 1);
    assert.equal(report.records[0].totalDurationSeconds, 45);
  });
});

describe('Phase 7 — Paystack Payment Lifecycle Integrity', () => {
  it('verifies HMAC-SHA512 over exact raw request bytes and rejects tampered payloads', () => {
    const secret = 'sk_test_phase7_raw_hmac_verification_key';
    const rawPayload = Buffer.from('{\n  "event": "charge.success",\n  "data": { "reference": "VE-123" }\n}', 'utf8');
    const validSig = crypto.createHmac('sha512', secret).update(rawPayload).digest('hex');

    assert.equal(verifyPaymentSignatureRaw(rawPayload, validSig, secret), true);
    // Re-serialized compact JSON must NOT match the signature computed over the raw whitespace payload
    const reserialized = Buffer.from(JSON.stringify(JSON.parse(rawPayload.toString('utf8'))), 'utf8');
    assert.equal(verifyPaymentSignatureRaw(reserialized, validSig, secret), false);
    assert.equal(verifyPaymentSignatureRaw(rawPayload, '0'.repeat(validSig.length), secret), false);
    assert.equal(verifyPaymentSignatureRaw(rawPayload, undefined, secret), false);
  });

  it('enforces price integrity, account ownership, idempotent duplicate checks, and webhook replay protection', () => {
    configurePaymentLedgerForTests(paymentFile);
    recordPaymentInitialized({
      reference: 'VE-P7-1001',
      userId: 'stu-pay-1',
      userEmail: 'student1@example.edu',
      planId: 'plan-pro-monthly',
      planName: 'Pro Monthly',
      expectedAmountNgn: 5000,
      durationDays: 30,
    });

    // Wrong owner rejected (403)
    const wrongOwner = settleVerifiedPayment({
      reference: 'VE-P7-1001',
      callerUserId: 'stu-pay-2',
      callerEmail: 'other@example.edu',
      isAdmin: false,
      providerStatus: 'success',
      paidAmountNgn: 5000,
    });
    assert.equal(wrongOwner.ok, false);
    if (!wrongOwner.ok) assert.equal(wrongOwner.httpStatus, 403);

    // Underpayment rejected (400)
    const mismatch = settleVerifiedPayment({
      reference: 'VE-P7-1001',
      callerUserId: 'stu-pay-1',
      callerEmail: 'student1@example.edu',
      isAdmin: false,
      providerStatus: 'success',
      paidAmountNgn: 1500,
    });
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.httpStatus, 400);
    assert.equal(getPaymentLedgerEntry('VE-P7-1001')?.status, 'amount_mismatch');

    // Failed/abandoned handling on a fresh reference
    recordPaymentInitialized({
      reference: 'VE-P7-1002',
      userId: 'stu-pay-1',
      userEmail: 'student1@example.edu',
      planId: 'plan-pro-monthly',
      planName: 'Pro Monthly',
      expectedAmountNgn: 5000,
      durationDays: 30,
    });
    const abandoned = settleVerifiedPayment({
      reference: 'VE-P7-1002',
      callerUserId: 'stu-pay-1',
      callerEmail: 'student1@example.edu',
      isAdmin: false,
      providerStatus: 'abandoned',
      paidAmountNgn: 0,
    });
    assert.equal(abandoned.ok, true);
    if (abandoned.ok) {
      assert.equal(abandoned.verified, false);
      assert.equal(abandoned.status, 'abandoned');
    }

    // Valid payment verifies once, then becomes idempotent duplicate across restarts
    const paid = settleVerifiedPayment({
      reference: 'VE-P7-1002',
      callerUserId: 'stu-pay-1',
      callerEmail: 'student1@example.edu',
      isAdmin: false,
      providerStatus: 'success',
      paidAmountNgn: 5000,
      channel: 'card',
    });
    assert.equal(paid.ok, true);
    if (paid.ok) {
      assert.equal(paid.verified, true);
      assert.equal(paid.alreadyProcessed, false);
    }

    reloadPaymentLedgerForTests();
    const dupVerify = settleVerifiedPayment({
      reference: 'VE-P7-1002',
      callerUserId: 'stu-pay-1',
      callerEmail: 'student1@example.edu',
      isAdmin: false,
      providerStatus: 'success',
      paidAmountNgn: 5000,
    });
    assert.equal(dupVerify.ok, true);
    if (dupVerify.ok) assert.equal(dupVerify.alreadyProcessed, true);

    // Webhook replay protection survives restart
    const wh1 = recordWebhookEvent({
      reference: 'VE-P7-1002',
      event: 'charge.success',
      eventKey: 'charge.success:evt_999',
      providerStatus: 'success',
      paidAmountNgn: 5000,
      channel: 'card',
    });
    assert.equal(wh1.duplicate, false);

    reloadPaymentLedgerForTests();
    const wh2 = recordWebhookEvent({
      reference: 'VE-P7-1002',
      event: 'charge.success',
      eventKey: 'charge.success:evt_999',
      providerStatus: 'success',
      paidAmountNgn: 5000,
      channel: 'card',
    });
    assert.equal(wh2.duplicate, true);
  });
});

describe('Phase 7 — Live HTTP Security Headers, Health & Fail-Closed Payments', () => {
  const BASE = 'http://127.0.0.1:3000';

  it('serves iframe-safe security headers and honest storage readiness on /api/health', async () => {
    const res = await fetch(`${BASE}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.match(res.headers.get('permissions-policy') || '', /camera=\(\)/);
    assert.notEqual((res.headers.get('x-frame-options') || '').toUpperCase(), 'DENY');

    const body = (await res.json()) as {
      ok: boolean;
      storage?: { mode?: string; multiInstanceReady?: boolean };
    };
    assert.equal(body.ok, true);
    assert.ok(body.storage);
    assert.equal(body.storage.multiInstanceReady, false);
    assert.ok(body.storage.mode === 'local_atomic_json' || body.storage.mode === 'memory_fallback');
  });

  it('rejects unauthenticated payment initialize/verify requests and fails closed on unconfigured webhook', async () => {
    const initRes = await fetch(`${BASE}/api/payments/initialize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: 'plan-pro-monthly' }),
    });
    assert.equal(initRes.status, 401);

    const verRes = await fetch(`${BASE}/api/payments/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference: 'VE-TEST-UNAUTH' }),
    });
    assert.equal(verRes.status, 401);

    const whRes = await fetch(`${BASE}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'charge.success', data: { reference: 'VE-TEST' } }),
    });
    // Without PAYSTACK_SECRET_KEY configured, webhook MUST fail closed (503) and never simulate success
    assert.equal(whRes.status, 503);
  });
});

describe('Phase 7 — Simulated Single-Node Benchmarks (NOT Distributed 5,000-User Load Tests)', () => {
  it('measures synthetic single-node throughput across CBT, Intelligence, Live Classroom, and HTTP burst', async () => {
    const benchSessionFile = path.join(tmpDir, 'bench_sessions.json');
    const benchClassroomFile = path.join(tmpDir, 'bench_classroom.json');
    configureSessionStoreForTests(benchSessionFile);
    configureLiveClassroomStoreForTests(benchClassroomFile);

    const examConfig = resolveExamConfig('exam-jamb-math-mock');
    assert.ok(examConfig);

    // 1. 1,000 question bank selections
    const tSel0 = performance.now();
    let selectedSampleIds: string[] = [];
    for (let i = 0; i < 1000; i++) {
      const qs = selectQuestionsForExam(examConfig);
      if (i === 0) selectedSampleIds = qs.map((q) => q.id);
    }
    const selectMs = performance.now() - tSel0;

    // 2. 200 CBT session create + grade operations (includes atomic JSON flush)
    const tCbt0 = performance.now();
    for (let i = 0; i < 200; i++) {
      createOrResumeExamSession({
        examId: examConfig.id,
        examTitle: examConfig.title,
        subject: examConfig.subject,
        userId: `bench-user-${i}`,
        questionIds: selectedSampleIds,
        durationMinutes: examConfig.durationMinutes,
        marksPerQuestion: examConfig.marksPerQuestion,
        negativeMarking: Boolean(examConfig.negativeMarking),
        showExplanations: examConfig.showExplanations !== false,
        randomize: false,
      });
      gradeExamSubmission(examConfig.id, { [selectedSampleIds[0]]: 0 }, 120, selectedSampleIds, examConfig);
    }
    const cbtMs = performance.now() - tCbt0;

    // 3. 500 computeStudentIntelligence analytics runs
    const sampleAttempts: ExamAttemptRecord[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `att-${idx}`,
      userId: 'bench-stu',
      examId: 'jamb-math-mock',
      examTitle: 'JAMB Mathematics Mock',
      subject: idx % 2 === 0 ? 'Mathematics' : 'Physics',
      status: 'completed',
      score: 12 + (idx % 5),
      maxScore: 20,
      percentage: 60 + (idx % 5) * 8,
      correctCount: 6 + (idx % 3),
      incorrectCount: 2,
      unansweredCount: 2,
      durationUsedSeconds: 900,
      submittedAt: new Date(Date.now() - idx * 86_400_000).toISOString(),
      isServerVerified: true,
      subjectBreakdown: [
        {
          subject: idx % 2 === 0 ? 'Mathematics' : 'Physics',
          correct: 6,
          total: 10,
          percentage: 60,
        },
      ],
      topicBreakdown: [
        {
          topic: 'Algebra',
          subject: 'Mathematics',
          correct: 3,
          total: 5,
          percentage: 60,
        },
      ],
    }));
    const sampleLessons: Lesson[] = [
      {
        id: 'l-1',
        courseId: 'c-1',
        topicTitle: 'Algebra',
        chapterTitle: 'Quadratics',
        title: 'Quadratic Equations',
        description: 'Roots and factorisation',
        orderIndex: 1,
        durationSeconds: 1500,
        isFreePreview: true,
        isPublished: true,
      },
    ];
    const sampleCourses: Course[] = [
      {
        id: 'c-1',
        programmeId: 'jamb',
        title: 'JAMB Mathematics',
        subject: 'Mathematics',
        description: 'Core syllabus',
        instructorName: 'Prof. Okafor',
        level: 'intermediate',
        lessonCount: 1,
        requiredPlan: 'free',
        isPublished: true,
      },
    ];
    const sampleProgress: LessonProgress[] = [
      {
        id: 'prog-1',
        userId: 'bench-stu',
        lessonId: 'l-1',
        courseId: 'c-1',
        completed: true,
        percentComplete: 100,
        lastPositionSeconds: 1500,
        durationSeconds: 1500,
        updatedAt: new Date().toISOString(),
      },
    ];
    const sampleExams: Examination[] = [];
    const tIntel0 = performance.now();
    for (let i = 0; i < 500; i++) {
      computeStudentIntelligence({
        attempts: sampleAttempts,
        progressList: sampleProgress,
        lessons: sampleLessons,
        courses: sampleCourses,
        exams: sampleExams,
      });
    }
    const intelMs = performance.now() - tIntel0;

    // 4. 100 live classroom attendance join + heartbeat ops (includes atomic JSON flush)
    createLiveSessionRecord(
      {
        id: 'bench-live-1',
        title: 'Benchmark Live Session',
        subject: 'Physics',
        examBoard: 'JAMB',
        scheduledStart: new Date(Date.now() + 60_000).toISOString(),
        durationMinutes: 60,
      },
      { uid: 'inst-bench', displayName: 'Instructor' },
    );
    const tLive0 = performance.now();
    const nowMs = Date.now();
    for (let i = 0; i < 100; i++) {
      recordAttendanceJoin('bench-live-1', `viewer-${i}`, `Viewer ${i}`, nowMs);
      recordAttendanceHeartbeat('bench-live-1', `viewer-${i}`, nowMs + 30_000);
    }
    const liveReport = getSessionAttendanceReport('bench-live-1');
    const liveMs = performance.now() - tLive0;
    assert.equal(liveReport.summary.totalUniqueAttendees, 100);

    // 5. 100 concurrent HTTP requests (50 /api/health + 50 /api/live/sessions)
    const tHttp0 = performance.now();
    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        fetch(i % 2 === 0 ? 'http://127.0.0.1:3000/api/health' : 'http://127.0.0.1:3000/api/live/sessions'),
      ),
    );
    const httpMs = performance.now() - tHttp0;
    assert.ok(results.every((r) => r.status === 200));

    console.log(
      [
        'SIMULATED SINGLE-NODE BENCHMARK (NOT a 5,000-user distributed load test):',
        `  selectQuestionsForExam (1,000 ops): ${selectMs.toFixed(1)} ms`,
        `  CBT create+grade w/ atomic JSON flush (200 ops): ${cbtMs.toFixed(1)} ms`,
        `  computeStudentIntelligence (500 ops): ${intelMs.toFixed(1)} ms`,
        `  Live join+heartbeat+report w/ atomic JSON flush (100 ops): ${liveMs.toFixed(1)} ms`,
        `  Concurrent HTTP burst (100 reqs: 50 health + 50 live): ${httpMs.toFixed(1)} ms`,
      ].join('\n'),
    );
  });
});
