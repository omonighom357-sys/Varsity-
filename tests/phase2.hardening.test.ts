import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  clearSyncedQuestionsForTests,
  getSyncedQuestionIds,
  gradeExamSubmission,
  removeSyncedQuestion,
  selectQuestionsForExam,
  SERVER_QUESTION_BANK,
  syncDynamicQuestions,
  type DynamicExamConfig,
  type ServerQuestion,
} from '../server/examBank.ts';
import { resolveSessionSecret } from '../server/examSession.ts';
import {
  configureExamResultsStoreForTests,
  generateAuthoritativeAttemptId,
  getAuthorizedAttemptReview,
  listAuthoritativeAttemptSummariesForUser,
  persistAuthoritativeAttempt,
  reloadExamResultsStoreForTests,
  resetExamResultsStoreForTests,
  type PersistedExamAttempt,
} from '../server/examResultsStore.ts';
import { evaluateExamAccess } from '../server/examAccess.ts';
import { getEntitlementSnapshot } from '../src/lib/entitlements.ts';
import type { UserProfile } from '../src/types.ts';

const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

function makeProfile(overrides: Partial<UserProfile>): UserProfile {
  return {
    uid: 'user-test',
    email: 'student@example.com',
    displayName: 'Test Student',
    role: 'student',
    subscriptionPlan: 'free',
    subscriptionStatus: 'free',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('Question sync handles create, update, and deletion without touching built-in bank', () => {
  clearSyncedQuestionsForTests();
  const builtInCountBefore = SERVER_QUESTION_BANK.length;

  const q1: ServerQuestion = {
    id: 'hard-q-1',
    subject: 'Biology',
    topic: 'Cell Division',
    difficulty: 'easy',
    stem: 'Which phase aligns chromosomes at the cell equator?',
    options: ['Metaphase', 'Prophase', 'Anaphase', 'Telophase'],
    correctIndex: 0,
    explanation: 'Chromosomes line up along the metaphase plate during metaphase.',
    marks: 2,
  };
  const q2: ServerQuestion = {
    id: 'hard-q-2',
    subject: 'Biology',
    topic: 'Genetics',
    difficulty: 'medium',
    stem: 'Which molecule carries genetic instructions?',
    options: ['DNA', 'Lipid', 'Starch', 'Glucose'],
    correctIndex: 0,
    explanation: 'DNA stores hereditary information.',
    marks: 2,
  };

  // Create two custom questions
  const createRes = syncDynamicQuestions([q1, q2]);
  assert.equal(createRes.syncedCount, 2);
  assert.equal(createRes.removedCount, 0);
  assert.deepEqual(getSyncedQuestionIds().sort(), ['hard-q-1', 'hard-q-2']);

  // Update q1 (changed stem and correctIndex)
  const q1Updated: ServerQuestion = {
    ...q1,
    stem: 'During which phase do sister chromatids separate to opposite poles?',
    correctIndex: 2,
    explanation: 'Sister chromatids separate during anaphase.',
  };
  const updateRes = syncDynamicQuestions([q1Updated, q2]);
  assert.equal(updateRes.syncedCount, 2);
  assert.equal(updateRes.removedCount, 0);

  const cfg: DynamicExamConfig = {
    id: 'hard-bio-exam',
    title: 'Hardening Bio Exam',
    subject: 'Biology',
    questionCount: 5,
    durationMinutes: 10,
    marksPerQuestion: 2,
    questionIds: ['hard-q-1', 'hard-q-2'],
    randomize: false,
  };
  const gradedUpdated = gradeExamSubmission(
    cfg.id,
    { 'hard-q-1': 2, 'hard-q-2': 0 },
    45,
    ['hard-q-1', 'hard-q-2'],
    cfg,
  );
  assert.equal(gradedUpdated.correctCount, 2);
  assert.equal(gradedUpdated.details[0].stem, q1Updated.stem);

  // Full snapshot omitting q2 removes q2 cleanly
  const deleteSnapshotRes = syncDynamicQuestions([q1Updated]);
  assert.equal(deleteSnapshotRes.syncedCount, 1);
  assert.equal(deleteSnapshotRes.removedCount, 1);
  assert.deepEqual(getSyncedQuestionIds(), ['hard-q-1']);

  // Deleted question cannot be selected for new exams
  const afterDeleteSelect = selectQuestionsForExam({
    ...cfg,
    questionIds: ['hard-q-1', 'hard-q-2'],
  });
  assert.deepEqual(afterDeleteSelect.map((q) => q.id), ['hard-q-1']);

  // Single-item removal helper deletes q1
  assert.equal(removeSyncedQuestion('hard-q-1'), true);
  assert.equal(removeSyncedQuestion('hard-q-1'), false);
  assert.deepEqual(getSyncedQuestionIds(), []);

  // Built-in bank remains untouched
  assert.equal(SERVER_QUESTION_BANK.length, builtInCountBefore);
  assert.ok(SERVER_QUESTION_BANK.some((q) => q.id === 'math-01'));
});

test('Session secret configuration fails closed in production and allows dev fallback', () => {
  assert.throws(
    () => resolveSessionSecret({ NODE_ENV: 'production' }),
    /EXAM_SESSION_SECRET/,
  );
  assert.throws(
    () => resolveSessionSecret({ NODE_ENV: 'production', EXAM_SESSION_SECRET: '   ' }),
    /EXAM_SESSION_SECRET/,
  );
  assert.throws(
    () => resolveSessionSecret({ NODE_ENV: 'production', EXAM_SESSION_SECRET: 'too-short-secret' }),
    /at least 32 characters/,
  );

  const validSecret = 'a'.repeat(48);
  assert.equal(
    resolveSessionSecret({ NODE_ENV: 'production', EXAM_SESSION_SECRET: validSecret }),
    validSecret,
  );

  const devSecret = resolveSessionSecret({ NODE_ENV: 'development' });
  assert.equal(devSecret.length, 64);
  assert.match(devSecret, /^[0-9a-f]{64}$/);
});

test('Server-authoritative exam results store enforces immutability, cross-device reload, access control, and explanation visibility', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'varsity-edge-results-'));
  const tmpFile = path.join(tmpDir, 'exam_results.json');
  configureExamResultsStoreForTests(tmpFile);

  try {
    const attemptWithExplanations: PersistedExamAttempt = {
      attemptId: generateAuthoritativeAttemptId(),
      userId: 'student-owner',
      examId: 'exam-jamb-math-mock',
      examTitle: 'JAMB Math Mock',
      subject: 'Mathematics',
      score: 4,
      maxScore: 4,
      percentage: 100,
      correctCount: 2,
      incorrectCount: 0,
      unansweredCount: 0,
      durationUsedSeconds: 90,
      negativeMarking: false,
      showExplanations: true,
      subjectBreakdown: [{ subject: 'Mathematics', correct: 2, total: 2, percentage: 100 }],
      topicBreakdown: [{ topic: 'Quadratic Equations', subject: 'Mathematics', correct: 2, total: 2, percentage: 100 }],
      weakTopics: [],
      details: [
        {
          id: 'math-01',
          subject: 'Mathematics',
          topic: 'Quadratic Equations',
          stem: 'Find sum of roots',
          options: ['7/2', '-7/2', '3/2', '-3/2'],
          selectedIndex: 0,
          correctIndex: 0,
          isCorrect: true,
          explanation: 'Sum of roots equals -b/a.',
          marksAwarded: 2,
          maxMarks: 2,
        },
      ],
      submittedAt: new Date().toISOString(),
      status: 'completed',
    };

    persistAuthoritativeAttempt(attemptWithExplanations);

    // Immutability check: cannot overwrite existing attemptId
    assert.throws(
      () => persistAuthoritativeAttempt({ ...attemptWithExplanations, score: 99 }),
      /immutable/,
    );

    // Hidden-explanations attempt sanitizes explanations on write
    const hiddenAttempt: PersistedExamAttempt = {
      ...attemptWithExplanations,
      attemptId: generateAuthoritativeAttemptId(),
      userId: 'student-owner',
      showExplanations: false,
      details: [
        {
          ...attemptWithExplanations.details[0],
          explanation: 'SECRET_EXPLANATION_MUST_NOT_LEAK',
        },
      ],
    };
    persistAuthoritativeAttempt(hiddenAttempt);

    // Simulate cross-device / fresh-process reload from disk
    reloadExamResultsStoreForTests();

    // Summaries omit details and belong strictly to owner
    const ownerSummaries = listAuthoritativeAttemptSummariesForUser('student-owner');
    assert.equal(ownerSummaries.length, 2);
    assert.equal('details' in ownerSummaries[0], false);
    assert.equal(listAuthoritativeAttemptSummariesForUser('student-other').length, 0);

    // Owner can read review with explanations
    const ownerRead = getAuthorizedAttemptReview({
      attemptId: attemptWithExplanations.attemptId,
      callerUserId: 'student-owner',
      isStaff: false,
    });
    assert.equal(ownerRead.ok, true);
    if (ownerRead.ok) {
      assert.equal(ownerRead.review.details[0].explanation, 'Sum of roots equals -b/a.');
    }

    // Authorized staff can read review
    const staffRead = getAuthorizedAttemptReview({
      attemptId: attemptWithExplanations.attemptId,
      callerUserId: 'admin-uid',
      isStaff: true,
    });
    assert.equal(staffRead.ok, true);

    // Other student is rejected with 403
    const otherRead = getAuthorizedAttemptReview({
      attemptId: attemptWithExplanations.attemptId,
      callerUserId: 'student-other',
      isStaff: false,
    });
    assert.equal(otherRead.ok, false);
    if (!otherRead.ok) {
      assert.equal(otherRead.status, 403);
    }

    // Missing attempt returns 404
    const missingRead = getAuthorizedAttemptReview({
      attemptId: 'att_does_not_exist',
      callerUserId: 'student-owner',
      isStaff: false,
    });
    assert.equal(missingRead.ok, false);
    if (!missingRead.ok) {
      assert.equal(missingRead.status, 404);
    }

    // showExplanations: false masks explanation on read as well
    const hiddenRead = getAuthorizedAttemptReview({
      attemptId: hiddenAttempt.attemptId,
      callerUserId: 'student-owner',
      isStaff: false,
    });
    assert.equal(hiddenRead.ok, true);
    if (hiddenRead.ok) {
      assert.equal(
        hiddenRead.review.details[0].explanation,
        'Explanations are disabled for this examination.',
      );
    }
  } finally {
    resetExamResultsStoreForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Controlled paid-exam and draft entitlement checks enforce 401, 403, and 404', () => {
  const paidExam: DynamicExamConfig = {
    id: 'exam-paid-standard',
    title: 'Standard Grand Mock',
    subject: 'Mathematics',
    examType: 'mock',
    questionCount: 10,
    durationMinutes: 30,
    marksPerQuestion: 2,
    requiredPlan: 'standard',
    isPublished: true,
  };
  const draftExam: DynamicExamConfig = {
    ...paidExam,
    id: 'exam-draft-pro',
    requiredPlan: 'pro',
    isPublished: false,
  };
  const futureExpiry = new Date(Date.now() + 86_400_000 * 14).toISOString();
  const pastExpiry = new Date(Date.now() - 86_400_000 * 2).toISOString();

  // Unauthenticated on paid exam => 401
  const unauth = evaluateExamAccess(paidExam, null, 'begin');
  assert.equal(unauth.allowed, false);
  if (!unauth.allowed) {
    assert.equal(unauth.status, 401);
    assert.equal(unauth.code, 'AUTH_REQUIRED');
  }

  // Free student on standard exam => 403
  const freeDecision = evaluateExamAccess(
    paidExam,
    {
      isAuthenticated: true,
      entitlements: getEntitlementSnapshot({ profile: makeProfile({ subscriptionPlan: 'free', subscriptionStatus: 'free' }) }),
    },
    'begin',
  );
  assert.equal(freeDecision.allowed, false);
  if (!freeDecision.allowed) {
    assert.equal(freeDecision.status, 403);
    assert.equal(freeDecision.code, 'ENTITLEMENT_REQUIRED');
  }

  // Starter student on standard exam => 403
  const starterDecision = evaluateExamAccess(
    paidExam,
    {
      isAuthenticated: true,
      entitlements: getEntitlementSnapshot({
        profile: makeProfile({
          subscriptionPlan: 'starter',
          subscriptionStatus: 'active',
        }),
        subscriptions: [
          {
            id: 'sub-starter',
            userId: 'user-test',
            paymentRef: 'ref-test',
            provider: 'paystack',
            planId: 'starter',
            planName: 'Starter Plan',
            amountNgn: 5000,
            status: 'active',
            startsAt: new Date(Date.now() - 86_400_000).toISOString(),
            expiresAt: futureExpiry,
          },
        ],
      }),
    },
    'begin',
  );
  assert.equal(starterDecision.allowed, false);
  if (!starterDecision.allowed) {
    assert.equal(starterDecision.status, 403);
    assert.equal(starterDecision.code, 'ENTITLEMENT_REQUIRED');
  }

  // Expired standard student => 403 SUBSCRIPTION_EXPIRED
  const expiredDecision = evaluateExamAccess(
    paidExam,
    {
      isAuthenticated: true,
      entitlements: getEntitlementSnapshot({
        profile: makeProfile({
          subscriptionPlan: 'standard',
          subscriptionStatus: 'expired',
        }),
        subscriptions: [
          {
            id: 'sub-expired',
            userId: 'user-test',
            paymentRef: 'ref-test',
            provider: 'paystack',
            planId: 'standard',
            planName: 'Standard Plan',
            amountNgn: 12000,
            status: 'active',
            startsAt: new Date(Date.now() - 86_400_000 * 32).toISOString(),
            expiresAt: pastExpiry,
          },
        ],
      }),
    },
    'begin',
  );
  assert.equal(expiredDecision.allowed, false);
  if (!expiredDecision.allowed) {
    assert.equal(expiredDecision.status, 403);
    assert.equal(expiredDecision.code, 'SUBSCRIPTION_EXPIRED');
  }

  // Active standard student => allowed
  const allowedDecision = evaluateExamAccess(
    paidExam,
    {
      isAuthenticated: true,
      entitlements: getEntitlementSnapshot({
        profile: makeProfile({
          subscriptionPlan: 'standard',
          subscriptionStatus: 'active',
        }),
        subscriptions: [
          {
            id: 'sub-standard',
            userId: 'user-test',
            paymentRef: 'ref-test',
            provider: 'paystack',
            planId: 'standard',
            planName: 'Standard Plan',
            amountNgn: 12000,
            status: 'active',
            startsAt: new Date(Date.now() - 86_400_000).toISOString(),
            expiresAt: futureExpiry,
          },
        ],
      }),
    },
    'begin',
  );
  assert.equal(allowedDecision.allowed, true);

  // Free student on draft exam => 404
  const draftFree = evaluateExamAccess(
    draftExam,
    {
      isAuthenticated: true,
      entitlements: getEntitlementSnapshot({ profile: makeProfile({}) }),
    },
    'open',
  );
  assert.equal(draftFree.allowed, false);
  if (!draftFree.allowed) {
    assert.equal(draftFree.status, 404);
    assert.equal(draftFree.code, 'NOT_FOUND');
  }

  // Admin on draft pro exam => allowed
  const draftAdmin = evaluateExamAccess(
    draftExam,
    {
      isAuthenticated: true,
      entitlements: getEntitlementSnapshot({
        profile: makeProfile({ role: 'admin' }),
      }),
    },
    'open',
  );
  assert.equal(draftAdmin.allowed, true);
});

test('Live HTTP hardened routes reject unauthenticated and invalid-token access', async () => {
  const deleteNoAuth = await fetch(`${BASE_URL}/api/admin/questions/q-test`, {
    method: 'DELETE',
  });
  assert.equal(deleteNoAuth.status, 401);

  const attemptsNoAuth = await fetch(`${BASE_URL}/api/exams/attempts`);
  assert.equal(attemptsNoAuth.status, 401);

  const attemptsBadToken = await fetch(`${BASE_URL}/api/exams/attempts`, {
    headers: { Authorization: 'Bearer invalid-jwt-token' },
  });
  assert.equal(attemptsBadToken.status, 401);

  const reviewNoAuth = await fetch(`${BASE_URL}/api/exams/attempts/att_fake/review`);
  assert.equal(reviewNoAuth.status, 401);

  const reviewBadToken = await fetch(`${BASE_URL}/api/exams/attempts/att_fake/review`, {
    headers: { Authorization: 'Bearer invalid-jwt-token' },
  });
  assert.equal(reviewBadToken.status, 401);
});
