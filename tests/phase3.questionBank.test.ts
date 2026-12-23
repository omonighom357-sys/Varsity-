import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearSyncedQuestionsForTests,
  removeSyncedQuestion,
  selectQuestionsForExam,
  syncDynamicQuestions,
  type DynamicExamConfig,
  type ServerQuestion,
} from '../server/examBank.ts';
import {
  DEFAULT_QUESTION_FILTERS,
  computeQuestionBankAnalytics,
  filterQuestions,
  parseAndValidateQuestionImport,
  parseCsvRows,
} from '../src/lib/questionBankUtils.ts';
import type { QuestionBankItem } from '../src/types.ts';

const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

test('Question CRUD sync preserves classification fields and excludes draft/pending questions from student exams', () => {
  clearSyncedQuestionsForTests();

  const publishedQ: ServerQuestion = {
    id: 'p3-pub-1',
    examBoard: 'WAEC',
    programmeId: 'waec-ssce',
    subject: 'Chemistry',
    topic: 'Electrochemistry',
    difficulty: 'hard',
    questionType: 'calculation',
    year: 2024,
    reviewStatus: 'approved',
    isPublished: true,
    stem: 'Calculate the mass of copper deposited when 2 A flows for 965 seconds.',
    options: ['0.635 g', '1.27 g', '0.318 g', '2.54 g'],
    correctIndex: 0,
    explanation: 'Using m = (M I t) / (n F) = (63.5 × 2 × 965) / (2 × 96500) = 0.635 g.',
    marks: 3,
  };

  const draftQ: ServerQuestion = {
    id: 'p3-draft-1',
    examBoard: 'NECO',
    subject: 'Chemistry',
    topic: 'Electrochemistry',
    difficulty: 'medium',
    questionType: 'multiple_choice',
    reviewStatus: 'draft',
    isPublished: false,
    stem: 'Draft question that must not appear in student exams.',
    options: ['A', 'B', 'C', 'D'],
    correctIndex: 0,
    explanation: 'Draft explanation.',
    marks: 2,
  };

  const pendingQ: ServerQuestion = {
    id: 'p3-pending-1',
    examBoard: 'JAMB',
    subject: 'Chemistry',
    topic: 'Electrochemistry',
    difficulty: 'easy',
    questionType: 'multiple_choice',
    reviewStatus: 'pending_review',
    isPublished: true,
    stem: 'Pending review question that must not appear in student exams.',
    options: ['A', 'B', 'C', 'D'],
    correctIndex: 1,
    explanation: 'Pending explanation.',
    marks: 2,
  };

  const res = syncDynamicQuestions([publishedQ, draftQ, pendingQ], { replace: true });
  assert.equal(res.syncedCount, 3);
  assert.equal(res.removedCount, 0);

  // Student-facing selection MUST exclude draft and pending_review items
  const studentCfg: DynamicExamConfig = {
    id: 'p3-chem-set',
    title: 'Electrochemistry Set',
    subject: 'Chemistry',
    questionCount: 10,
    durationMinutes: 15,
    marksPerQuestion: 3,
    questionIds: ['p3-pub-1', 'p3-draft-1', 'p3-pending-1'],
    randomize: false,
  };
  const studentSelected = selectQuestionsForExam(studentCfg);
  assert.deepEqual(studentSelected.map((q) => q.id), ['p3-pub-1']);

  // Update draft to published & approved => now eligible
  syncDynamicQuestions([publishedQ, { ...draftQ, isPublished: true, reviewStatus: 'approved' }], {
    replace: true,
  });
  const afterPublish = selectQuestionsForExam({
    ...studentCfg,
    questionIds: ['p3-pub-1', 'p3-draft-1'],
  });
  assert.deepEqual(afterPublish.map((q) => q.id), ['p3-pub-1', 'p3-draft-1']);

  // Delete question removes it from selection
  assert.equal(removeSyncedQuestion('p3-draft-1'), true);
  const afterDelete = selectQuestionsForExam({
    ...studentCfg,
    questionIds: ['p3-pub-1', 'p3-draft-1'],
  });
  assert.deepEqual(afterDelete.map((q) => q.id), ['p3-pub-1']);

  clearSyncedQuestionsForTests();
});

test('CSV RFC-4180 parser and bulk import validator enforce structure, bounds, and duplicate detection', () => {
  const csv = [
    'id,examBoard,programmeId,subject,topic,difficulty,questionType,year,marks,stem,passage,optionA,optionB,optionC,optionD,correctAnswer,explanation,isPublished',
    // Row 1: valid with quoted comma and letter answer
    'imp-1,WAEC,waec-ssce,Mathematics,Algebra,medium,multiple_choice,2023,2,"Solve for x: 2x + 4 = 10, given x > 0",,3,4,5,6,A,"2x = 6 => x = 3",true',
    // Row 2: invalid answer index out of range
    'imp-2,JAMB,jamb-utme,Physics,Optics,easy,multiple_choice,2022,2,"Which lens converges parallel light rays?",,Convex,Concave,Plane,Prism,9,"Convex converges light",false',
    // Row 3: invalid missing stem and bad difficulty
    'imp-3,NECO,neco-ssce,Biology,Cells,impossible,multiple_choice,2024,2,"",,A,B,C,D,0,"",false',
    // Row 4: duplicate stem of existing question
    'imp-4,JAMB,jamb-utme,Mathematics,Algebra,medium,multiple_choice,2025,2,"Existing stem for duplicate detection",,1,2,3,4,0,"",false',
    // Row 5: duplicate stem within the same batch (matches row 1)
    'imp-5,WAEC,waec-ssce,Mathematics,Algebra,medium,multiple_choice,2023,2,"Solve for x: 2x + 4 = 10, given x > 0",,3,4,5,6,A,"Duplicate row",false',
    // Row 6: invalid examination year
    'imp-6,OTHER,,English,Grammar,easy,multiple_choice,1800,2,"Choose the correct verb form.",,go,goes,went,gone,B,"",false',
  ].join('\n');

  const parsedRows = parseCsvRows(csv);
  assert.equal(parsedRows.length, 7);

  const report = parseAndValidateQuestionImport({
    format: 'csv',
    content: csv,
    existingQuestions: [
      { id: 'existing-1', subject: 'Mathematics', stem: 'Existing stem for duplicate detection!' },
    ],
  });

  assert.equal(report.totalRows, 6);
  assert.equal(report.validCount, 1);
  assert.equal(report.invalidCount, 3);
  assert.equal(report.duplicateCount, 2);
  assert.equal(report.rows[0].draft?.correctIndex, 0);
  assert.equal(report.rows[0].draft?.year, 2023);
  assert.ok(report.rows[1].errors.some((e) => e.includes('out of bounds')));
  assert.ok(report.rows[2].errors.some((e) => e.includes('stem')));
  assert.ok(report.rows[2].errors.some((e) => e.includes('difficulty')));
  assert.equal(report.rows[3].isDuplicate, true);
  assert.equal(report.rows[4].isDuplicate, true);
  assert.ok(report.rows[5].errors.some((e) => e.includes('year')));
});

test('JSON bulk import validates structure and rejects malformed JSON cleanly', () => {
  const bad = parseAndValidateQuestionImport({
    format: 'json',
    content: '{ not valid json',
    existingQuestions: [],
  });
  assert.ok(bad.parseError?.includes('Malformed JSON'));
  assert.equal(bad.totalRows, 0);

  const goodJson = JSON.stringify({
    questions: [
      {
        examBoard: 'NECO',
        subject: 'Physics',
        topic: 'Waves',
        difficulty: 'easy',
        questionType: 'true_false',
        stem: 'Sound waves are longitudinal waves in air.',
        options: ['True', 'False'],
        correctIndex: 0,
        explanation: 'Air particles oscillate parallel to wave propagation.',
      },
      {
        examBoard: 'JAMB',
        subject: 'Physics',
        topic: 'Waves',
        difficulty: 'easy',
        stem: 'Invalid option answer index example.',
        options: ['Only one'],
        correctIndex: 0,
      },
    ],
  });

  const report = parseAndValidateQuestionImport({
    format: 'json',
    content: goodJson,
    existingQuestions: [],
  });
  assert.equal(report.parseError, undefined);
  assert.equal(report.totalRows, 2);
  assert.equal(report.validCount, 1);
  assert.equal(report.invalidCount, 1);
  assert.equal(report.rows[0].draft?.questionType, 'true_false');
  assert.equal(report.rows[0].draft?.options.length, 2);
});

test('Advanced filtering and genuine analytics compute exact counts without fabrication', () => {
  const dataset: QuestionBankItem[] = [
    {
      id: 'f-1',
      examBoard: 'JAMB',
      programmeId: 'jamb-utme',
      subject: 'Mathematics',
      topic: 'Calculus',
      difficulty: 'hard',
      questionType: 'calculation',
      year: 2024,
      reviewStatus: 'approved',
      stem: 'Differentiate sin(x) with respect to x.',
      options: ['cos(x)', '-cos(x)', 'sin(x)', '-sin(x)'],
      correctIndex: 0,
      marks: 2,
      isPublished: true,
    },
    {
      id: 'f-2',
      examBoard: 'WAEC',
      programmeId: 'waec-ssce',
      subject: 'Use of English',
      topic: 'Comprehension',
      difficulty: 'medium',
      questionType: 'comprehension',
      year: 2023,
      reviewStatus: 'pending_review',
      passage: 'A short passage about renewable energy in West Africa.',
      stem: 'What is the main argument of the passage?',
      options: ['Solar reduces costs', 'Coal is cleaner', 'Grid needs no repair', 'Oil is infinite'],
      correctIndex: 0,
      marks: 2,
      isPublished: false,
    },
    {
      id: 'f-3',
      examBoard: 'NECO',
      programmeId: 'neco-ssce',
      subject: 'Mathematics',
      topic: 'Algebra',
      difficulty: 'easy',
      year: 2024,
      stem: 'Solve 3x = 12.',
      options: ['4', '3', '9', '36'],
      correctIndex: 0,
      marks: 2,
      isPublished: false,
    },
  ];

  const analytics = computeQuestionBankAnalytics(dataset);
  assert.equal(analytics.total, 3);
  assert.equal(analytics.published, 1);
  assert.equal(analytics.draft, 2);
  assert.equal(analytics.awaitingReview, 1);
  assert.deepEqual(analytics.byDifficulty, [
    { name: 'easy', count: 1 },
    { name: 'medium', count: 1 },
    { name: 'hard', count: 1 },
  ]);
  assert.equal(analytics.bySubject.find((s) => s.name === 'Mathematics')?.count, 2);
  assert.equal(analytics.byYear.find((y) => y.name === '2024')?.count, 2);

  assert.equal(
    filterQuestions(dataset, { ...DEFAULT_QUESTION_FILTERS, examBoard: 'WAEC' }).length,
    1,
  );
  assert.equal(
    filterQuestions(dataset, { ...DEFAULT_QUESTION_FILTERS, status: 'pending_review' }).length,
    1,
  );
  assert.equal(
    filterQuestions(dataset, { ...DEFAULT_QUESTION_FILTERS, year: '2024', subject: 'Mathematics' }).length,
    2,
  );
  assert.equal(
    filterQuestions(dataset, { ...DEFAULT_QUESTION_FILTERS, difficulty: 'hard' })[0].id,
    'f-1',
  );
  assert.equal(
    filterQuestions(dataset, { ...DEFAULT_QUESTION_FILTERS, programmeId: 'neco-ssce' })[0].id,
    'f-3',
  );
});

test('Live HTTP Phase 3 staff endpoints enforce auth and prevent answer leakage', async () => {
  const analyticsNoAuth = await fetch(`${BASE_URL}/api/admin/questions/analytics`);
  assert.equal(analyticsNoAuth.status, 401);

  const analyticsBadToken = await fetch(`${BASE_URL}/api/admin/questions/analytics`, {
    headers: { Authorization: 'Bearer fake-token' },
  });
  assert.equal(analyticsBadToken.status, 401);

  const importNoAuth = await fetch(`${BASE_URL}/api/admin/questions/validate-import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'json', content: '[]' }),
  });
  assert.equal(importNoAuth.status, 401);

  const previewNoAuth = await fetch(`${BASE_URL}/api/admin/questions/preview-paper`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Unauthorized Preview' }),
  });
  assert.equal(previewNoAuth.status, 401);

  const catalogNoAuth = await fetch(`${BASE_URL}/api/admin/questions/catalog`);
  assert.equal(catalogNoAuth.status, 401);

  // Student-facing exam paper still strips correctIndex and explanation
  const paperRes = await fetch(`${BASE_URL}/api/exams/exam-jamb-math-mock/paper`);
  assert.equal(paperRes.status, 200);
  const paper = (await paperRes.json()) as { questions: Array<Record<string, unknown>> };
  assert.ok(paper.questions.length > 0);
  for (const q of paper.questions) {
    assert.equal('correctIndex' in q, false);
    assert.equal('explanation' in q, false);
  }
});
