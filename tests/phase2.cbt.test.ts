import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fisherYatesShuffle,
  gradeExamSubmission,
  resolveExamConfig,
  selectQuestionsForExam,
  syncDynamicQuestions,
  toPublicQuestion,
  type DynamicExamConfig,
  type ServerQuestion,
} from '../server/examBank.ts';
import {
  createOrResumeExamSession,
  resetSessionStoreForTests,
  validateAndConsumeSession,
} from '../server/examSession.ts';

const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

test('Dynamic question bank sync, pinning, subject selection, and questionCount limit', () => {
  const customQuestions: ServerQuestion[] = [
    {
      id: 'p2-custom-bio-1',
      subject: 'Biology',
      topic: 'Cell Biology',
      difficulty: 'easy',
      stem: 'Which organelle is responsible for ATP synthesis?',
      options: ['Mitochondrion', 'Ribosome', 'Golgi body', 'Lysosome'],
      correctIndex: 0,
      explanation: 'Mitochondria carry out oxidative phosphorylation to produce ATP.',
      marks: 3,
    },
    {
      id: 'p2-custom-bio-2',
      subject: 'Biology',
      topic: 'Genetics',
      difficulty: 'medium',
      stem: 'What is the phenotypic ratio of a monohybrid cross between two heterozygotes?',
      options: ['3:1', '1:2:1', '9:3:3:1', '1:1'],
      correctIndex: 0,
      explanation: 'Aa × Aa yields 3 dominant : 1 recessive phenotype.',
      marks: 3,
    },
    {
      id: 'p2-custom-bio-3',
      subject: 'Biology',
      topic: 'Ecology',
      difficulty: 'medium',
      stem: 'Which trophic level contains primary producers?',
      options: ['First trophic level', 'Second trophic level', 'Third trophic level', 'Decomposers'],
      correctIndex: 0,
      explanation: 'Autotrophs form the base (first trophic level) of food chains.',
      marks: 3,
    },
  ];

  const synced = syncDynamicQuestions(customQuestions);
  assert.equal(synced.syncedCount, 3);

  // Pinned questionIds honored accurately
  const pinnedCfg: DynamicExamConfig = {
    id: 'p2-pinned-exam',
    title: 'Pinned Bio Drill',
    subject: 'Biology',
    questionCount: 2,
    durationMinutes: 10,
    marksPerQuestion: 3,
    questionIds: ['p2-custom-bio-2', 'p2-custom-bio-1'],
    randomize: false,
  };
  const pinned = selectQuestionsForExam(pinnedCfg);
  assert.deepEqual(pinned.map((q) => q.id), ['p2-custom-bio-2', 'p2-custom-bio-1']);

  // Subject fallback with questionCount limit
  const dynamicCfg: DynamicExamConfig = {
    id: 'p2-dynamic-bio',
    title: 'Dynamic Bio Pool',
    subject: 'Biology',
    questionCount: 2,
    durationMinutes: 10,
    marksPerQuestion: 3,
    randomize: false,
  };
  const selected = selectQuestionsForExam(dynamicCfg);
  assert.equal(selected.length, 2);
  assert.ok(selected.every((q) => q.subject === 'Biology'));

  // Authoritative grading uses synced custom questions
  const graded = gradeExamSubmission(
    dynamicCfg.id,
    { 'p2-custom-bio-1': 0, 'p2-custom-bio-2': 1 },
    120,
    ['p2-custom-bio-1', 'p2-custom-bio-2'],
    dynamicCfg,
  );
  assert.equal(graded.correctCount, 1);
  assert.equal(graded.incorrectCount, 1);
  assert.equal(graded.score, 3);
  assert.equal(graded.maxScore, 6);
  assert.equal(graded.percentage, 50);
  assert.ok(graded.weakTopics.includes('Genetics'));
});

test('Randomization honors randomize flag and uses deterministic Fisher-Yates shuffle', () => {
  const input = ['a', 'b', 'c', 'd', 'e', 'f'];
  let seed = 42;
  const deterministicRng = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const shuffled = fisherYatesShuffle(input, deterministicRng);
  assert.equal(shuffled.length, input.length);
  assert.deepEqual([...shuffled].sort(), [...input].sort());
  assert.notDeepEqual(shuffled, input, 'Shuffled order should differ from original');

  const cfgNoShuffle = resolveExamConfig('exam-jamb-math-mock')!;
  const ordered = selectQuestionsForExam({ ...cfgNoShuffle, randomize: false });
  assert.deepEqual(ordered.map((q) => q.id), cfgNoShuffle.questionIds);
});

test('Negative marking (-0.5) floors at zero and explanation visibility is enforced', () => {
  const cfg: DynamicExamConfig = {
    id: 'p2-neg-exam',
    title: 'Negative Marking Test',
    subject: 'Mathematics',
    questionCount: 4,
    durationMinutes: 10,
    marksPerQuestion: 2,
    negativeMarking: true,
    showExplanations: false,
    questionIds: ['math-01', 'math-02', 'math-03', 'math-04'],
  };

  // 1 correct (+2), 2 wrong (-1.0), 1 unanswered (0) => 1.0 / 8
  const mixed = gradeExamSubmission(
    cfg.id,
    { 'math-01': 0, 'math-02': 1, 'math-03': 2 },
    95,
    cfg.questionIds,
    cfg,
  );
  assert.equal(mixed.score, 1);
  assert.equal(mixed.maxScore, 8);
  assert.equal(mixed.correctCount, 1);
  assert.equal(mixed.incorrectCount, 2);
  assert.equal(mixed.unansweredCount, 1);
  assert.equal(mixed.negativeMarking, true);
  assert.equal(mixed.showExplanations, false);
  assert.equal(mixed.details.find((d) => d.id === 'math-02')?.marksAwarded, -0.5);
  assert.equal(mixed.details.find((d) => d.id === 'math-04')?.marksAwarded, 0);
  assert.ok(
    mixed.details.every((d) => d.explanation === 'Explanations are disabled for this examination.'),
    'Explanations must be hidden when showExplanations is false',
  );

  // All wrong should floor at 0 (never negative)
  const floored = gradeExamSubmission(
    cfg.id,
    { 'math-01': 1, 'math-02': 2 },
    60,
    ['math-01', 'math-02'],
    cfg,
  );
  assert.equal(floored.score, 0);
  assert.equal(floored.percentage, 0);
});

test('Public question serializer strictly strips correctIndex and explanation', () => {
  const pub = toPublicQuestion({
    id: 'leak-check-1',
    subject: 'Physics',
    topic: 'Optics',
    difficulty: 'easy',
    stem: 'Speed of light in vacuum?',
    options: ['3e8 m/s', '3e6 m/s', '3e5 m/s', '3e4 m/s'],
    correctIndex: 0,
    explanation: 'Secret answer rationale',
    marks: 2,
  });
  assert.equal('correctIndex' in pub, false);
  assert.equal('explanation' in pub, false);
});

test('Persistent session resumes without extending timer and blocks tampering, wrong owner, and duplicates', () => {
  resetSessionStoreForTests();
  const t0 = 1_700_000_000_000;

  const first = createOrResumeExamSession({
    examId: 'exam-jamb-math-mock',
    examTitle: 'JAMB Math Mock',
    subject: 'Mathematics',
    userId: 'student-a',
    questionIds: ['math-03', 'math-01', 'math-02'],
    durationMinutes: 10,
    marksPerQuestion: 2,
    negativeMarking: false,
    showExplanations: true,
    randomize: true,
    nowMs: t0,
  });
  assert.equal(first.resumed, false);

  // Reload 3 minutes later returns exact same session, expiry, and question order
  const resumed = createOrResumeExamSession({
    examId: 'exam-jamb-math-mock',
    examTitle: 'JAMB Math Mock',
    subject: 'Mathematics',
    userId: 'student-a',
    questionIds: ['math-08', 'math-07', 'math-06'],
    durationMinutes: 10,
    marksPerQuestion: 2,
    negativeMarking: false,
    showExplanations: true,
    randomize: true,
    nowMs: t0 + 180_000,
  });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.session.sessionId, first.session.sessionId);
  assert.equal(resumed.session.startedAtMs, t0);
  assert.equal(resumed.session.expiresAtMs, t0 + 600_000);
  assert.deepEqual(resumed.session.questionIds, ['math-03', 'math-01', 'math-02']);

  // Tampered token rejected
  const badSig = validateAndConsumeSession({
    sessionToken: `${first.sessionToken}tampered`,
    callerUserId: 'student-a',
    examId: 'exam-jamb-math-mock',
    nowMs: t0 + 200_000,
  });
  assert.equal(badSig.ok, false);
  assert.equal(badSig.status, 400);

  // Wrong owner rejected
  const wrongUser = validateAndConsumeSession({
    sessionToken: first.sessionToken,
    callerUserId: 'student-b',
    examId: 'exam-jamb-math-mock',
    nowMs: t0 + 200_000,
  });
  assert.equal(wrongUser.ok, false);
  assert.equal(wrongUser.status, 403);

  // Wrong examId rejected
  const wrongExam = validateAndConsumeSession({
    sessionToken: first.sessionToken,
    callerUserId: 'student-a',
    examId: 'exam-jamb-phy-practice',
    nowMs: t0 + 200_000,
  });
  assert.equal(wrongExam.ok, false);
  assert.equal(wrongExam.status, 400);

  // Valid expired submission succeeds once, clamps elapsedSeconds to duration, flags wasExpired
  const expiredConsume = validateAndConsumeSession({
    sessionToken: first.sessionToken,
    submissionKey: 'sub-once-1',
    callerUserId: 'student-a',
    examId: 'exam-jamb-math-mock',
    nowMs: t0 + 900_000,
  });
  assert.equal(expiredConsume.ok, true);
  assert.equal(expiredConsume.wasExpired, true);
  assert.equal(expiredConsume.elapsedSeconds, 600);

  // Duplicate submission blocked with 409
  const dupSession = validateAndConsumeSession({
    sessionToken: first.sessionToken,
    callerUserId: 'student-a',
    examId: 'exam-jamb-math-mock',
    nowMs: t0 + 910_000,
  });
  assert.equal(dupSession.ok, false);
  assert.equal(dupSession.status, 409);

  const dupKey = validateAndConsumeSession({
    submissionKey: 'sub-once-1',
    callerUserId: 'student-a',
    examId: 'exam-jamb-math-mock',
    nowMs: t0 + 910_000,
  });
  assert.equal(dupKey.ok, false);
  assert.equal(dupKey.status, 409);
});

test('Live HTTP CBT endpoints prevent answer leakage, reject unauthorized staff calls, and block duplicates', async () => {
  // Start session
  const startRes = await fetch(`${BASE_URL}/api/exams/exam-jamb-math-mock/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(startRes.status, 200);
  const startBody = (await startRes.json()) as {
    sessionToken: string;
    startedAtMs: number;
    expiresAtMs: number;
    questions: Array<Record<string, unknown>>;
  };
  assert.ok(startBody.sessionToken);
  assert.ok(startBody.expiresAtMs > startBody.startedAtMs);
  assert.ok(startBody.questions.length > 0);
  for (const q of startBody.questions) {
    assert.equal('correctIndex' in q, false, 'Answer leaked in /start');
    assert.equal('explanation' in q, false, 'Explanation leaked in /start');
  }

  // Paper preview also strips answers/explanations
  const paperRes = await fetch(`${BASE_URL}/api/exams/exam-jamb-math-mock/paper`);
  assert.equal(paperRes.status, 200);
  const paperBody = (await paperRes.json()) as { questions: Array<Record<string, unknown>> };
  for (const q of paperBody.questions) {
    assert.equal('correctIndex' in q, false, 'Answer leaked in /paper');
    assert.equal('explanation' in q, false, 'Explanation leaked in /paper');
  }

  // Tampered session token rejected on submit
  const tamperedRes = await fetch(`${BASE_URL}/api/exams/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      examId: 'exam-jamb-math-mock',
      answers: {},
      sessionToken: `${startBody.sessionToken}x`,
    }),
  });
  assert.equal(tamperedRes.status, 400);

  // First submission succeeds and returns authoritative score
  const sub1 = await fetch(`${BASE_URL}/api/exams/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      examId: 'exam-jamb-math-mock',
      answers: { 'math-01': 0 },
      sessionToken: startBody.sessionToken,
      submissionKey: `live_test_${Date.now()}`,
    }),
  });
  assert.equal(sub1.status, 200);
  const sub1Body = (await sub1.json()) as { score: number; details: Array<Record<string, unknown>> };
  assert.ok(sub1Body.score >= 2);
  assert.ok('explanation' in sub1Body.details[0]);

  // Duplicate submission using same sessionToken is rejected with 409
  const sub2 = await fetch(`${BASE_URL}/api/exams/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      examId: 'exam-jamb-math-mock',
      answers: { 'math-01': 0 },
      sessionToken: startBody.sessionToken,
    }),
  });
  assert.equal(sub2.status, 409);

  // Non-existent exam returns 404
  const missingRes = await fetch(`${BASE_URL}/api/exams/nonexistent-exam-999/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(missingRes.status, 404);

  // Staff question sync & catalog endpoints reject unauthenticated and bogus tokens
  const syncNoAuth = await fetch(`${BASE_URL}/api/admin/questions/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ questions: [] }),
  });
  assert.equal(syncNoAuth.status, 401);

  const syncBadAuth = await fetch(`${BASE_URL}/api/admin/questions/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer not-a-real-jwt',
    },
    body: JSON.stringify({ questions: [] }),
  });
  assert.equal(syncBadAuth.status, 401);

  const catNoAuth = await fetch(`${BASE_URL}/api/admin/questions/catalog`);
  assert.equal(catNoAuth.status, 401);
});
