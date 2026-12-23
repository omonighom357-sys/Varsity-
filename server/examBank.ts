import { readJsonStore, removeJsonStore, resolveStorePath, writeJsonStoreAtomic } from './durableStore.ts';

export interface ServerQuestion {
  id: string;
  examBoard?: 'JAMB' | 'WAEC' | 'NECO' | 'OTHER';
  programmeId?: string;
  subject: string;
  topic: string;
  difficulty: 'easy' | 'medium' | 'hard';
  questionType?: 'multiple_choice' | 'comprehension' | 'true_false' | 'calculation';
  year?: number;
  reviewStatus?: 'draft' | 'pending_review' | 'approved';
  isPublished?: boolean;
  stem: string;
  passage?: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  marks: number;
}

export const SERVER_QUESTION_BANK: ServerQuestion[] = [
  // MATHEMATICS
  {
    id: 'math-01',
    subject: 'Mathematics',
    topic: 'Quadratic Equations',
    difficulty: 'medium',
    stem: 'If the roots of the quadratic equation 2x^2 - 7x + 3 = 0 are α and β, find the value of α + β.',
    options: ['7/2', '-7/2', '3/2', '-3/2'],
    correctIndex: 0,
    explanation: 'For ax^2 + bx + c = 0, the sum of roots α + β = -b/a = -(-7)/2 = 7/2.',
    marks: 2,
  },
  {
    id: 'math-02',
    subject: 'Mathematics',
    topic: 'Quadratic Equations',
    difficulty: 'easy',
    stem: 'Factorise completely: x^2 - 5x + 6.',
    options: ['(x - 2)(x - 3)', '(x + 2)(x + 3)', '(x - 1)(x - 6)', '(x + 2)(x - 3)'],
    correctIndex: 0,
    explanation: 'Two numbers whose product is +6 and sum is -5 are -2 and -3. Thus (x - 2)(x - 3).',
    marks: 2,
  },
  {
    id: 'math-03',
    subject: 'Mathematics',
    topic: 'Trigonometry',
    difficulty: 'medium',
    stem: 'Evaluate sin(30°) + cos(60°).',
    options: ['1', '1/2', '√3/2', '√2'],
    correctIndex: 0,
    explanation: 'sin(30°) = 0.5 and cos(60°) = 0.5, so their sum equals 1.',
    marks: 2,
  },
  {
    id: 'math-04',
    subject: 'Mathematics',
    topic: 'Trigonometry',
    difficulty: 'hard',
    stem: 'If tan θ = 3/4 and θ is an acute angle, calculate the value of sin θ + cos θ.',
    options: ['7/5', '5/7', '1/5', '4/5'],
    correctIndex: 0,
    explanation: 'With opposite = 3 and adjacent = 4, hypotenuse = √(9 + 16) = 5. Hence sin θ = 3/5 and cos θ = 4/5, giving 7/5.',
    marks: 2,
  },
  {
    id: 'math-05',
    subject: 'Mathematics',
    topic: 'Calculus',
    difficulty: 'medium',
    stem: 'Differentiate y = 3x^4 - 5x^2 + 8 with respect to x.',
    options: ['12x^3 - 10x', '12x^3 - 5x', '3x^3 - 10x', '12x^4 - 10x'],
    correctIndex: 0,
    explanation: 'Using the power rule d/dx(x^n) = nx^(n-1), we obtain 12x^3 - 10x + 0.',
    marks: 2,
  },
  {
    id: 'math-06',
    subject: 'Mathematics',
    topic: 'Algebra & Indices',
    difficulty: 'easy',
    stem: 'Simplify: (27)^(2/3).',
    options: ['9', '18', '6', '27'],
    correctIndex: 0,
    explanation: 'The cube root of 27 is 3, and 3^2 = 9.',
    marks: 2,
  },
  {
    id: 'math-07',
    subject: 'Mathematics',
    topic: 'Progression (AP & GP)',
    difficulty: 'medium',
    stem: 'Find the 10th term of the arithmetic progression: 3, 7, 11, 15, ...',
    options: ['39', '35', '43', '41'],
    correctIndex: 0,
    explanation: 'Using Tn = a + (n - 1)d with a = 3, d = 4, n = 10: T10 = 3 + 9(4) = 39.',
    marks: 2,
  },
  {
    id: 'math-08',
    subject: 'Mathematics',
    topic: 'Probability',
    difficulty: 'easy',
    stem: 'A fair six-sided die is rolled once. What is the probability of obtaining a prime number?',
    options: ['1/2', '1/3', '2/3', '1/6'],
    correctIndex: 0,
    explanation: 'The prime numbers on a die are {2, 3, 5}, which is 3 out of 6 outcomes = 1/2.',
    marks: 2,
  },

  // PHYSICS
  {
    id: 'phy-01',
    subject: 'Physics',
    topic: 'Kinematics & Motion',
    difficulty: 'easy',
    stem: 'A car starts from rest and accelerates uniformly at 4 m/s^2 for 5 seconds. What is its final velocity?',
    options: ['20 m/s', '16 m/s', '9 m/s', '40 m/s'],
    correctIndex: 0,
    explanation: 'Using v = u + at where u = 0, a = 4, t = 5: v = 0 + (4 × 5) = 20 m/s.',
    marks: 2,
  },
  {
    id: 'phy-02',
    subject: 'Physics',
    topic: 'Electricity & Circuits',
    difficulty: 'medium',
    stem: 'Three resistors of 6 Ω, 6 Ω, and 6 Ω are connected in parallel. What is their equivalent resistance?',
    options: ['2 Ω', '18 Ω', '3 Ω', '6 Ω'],
    correctIndex: 0,
    explanation: '1/R = 1/6 + 1/6 + 1/6 = 3/6 = 1/2, so R = 2 Ω.',
    marks: 2,
  },
  {
    id: 'phy-03',
    subject: 'Physics',
    topic: 'Optics & Waves',
    difficulty: 'medium',
    stem: 'Which phenomenon explains why a straight pencil appears bent when partially immersed in water?',
    options: ['Refraction', 'Diffraction', 'Polarisation', 'Interference'],
    correctIndex: 0,
    explanation: 'Light changes speed and bends as it passes from water into air—this is refraction.',
    marks: 2,
  },
  {
    id: 'phy-04',
    subject: 'Physics',
    topic: 'Work, Energy & Power',
    difficulty: 'easy',
    stem: 'What is the SI unit of electrical power?',
    options: ['Watt', 'Joule', 'Coulomb', 'Volt'],
    correctIndex: 0,
    explanation: 'Power is the rate of doing work or transferring energy (J/s), measured in watts (W).',
    marks: 2,
  },
  {
    id: 'phy-05',
    subject: 'Physics',
    topic: 'Optics & Waves',
    difficulty: 'medium',
    stem: 'A wave has a frequency of 50 Hz and a wavelength of 4 m. Calculate its velocity.',
    options: ['200 m/s', '12.5 m/s', '54 m/s', '150 m/s'],
    correctIndex: 0,
    explanation: 'Using v = fλ = 50 × 4 = 200 m/s.',
    marks: 2,
  },
  {
    id: 'phy-06',
    subject: 'Physics',
    topic: 'Forces & Equilibrium',
    difficulty: 'hard',
    stem: 'An object of mass 5 kg is lifted vertically through a height of 8 m. Taking g = 10 m/s^2, calculate the gain in potential energy.',
    options: ['400 J', '40 J', '80 J', '500 J'],
    correctIndex: 0,
    explanation: 'PE = mgh = 5 × 10 × 8 = 400 J.',
    marks: 2,
  },

  // CHEMISTRY
  {
    id: 'chem-01',
    subject: 'Chemistry',
    topic: 'Atomic Structure',
    difficulty: 'easy',
    stem: 'Which subatomic particle carries a negative electrical charge?',
    options: ['Electron', 'Proton', 'Neutron', 'Positron'],
    correctIndex: 0,
    explanation: 'Electrons carry a unit negative charge (-1) and orbit the positively charged nucleus.',
    marks: 2,
  },
  {
    id: 'chem-02',
    subject: 'Chemistry',
    topic: 'Stoichiometry & Moles',
    difficulty: 'medium',
    stem: 'How many moles of carbon(IV) oxide are contained in 88 g of CO2? (C = 12, O = 16)',
    options: ['2.0 mol', '1.0 mol', '0.5 mol', '4.0 mol'],
    correctIndex: 0,
    explanation: 'Molar mass of CO2 = 12 + (2 × 16) = 44 g/mol. Moles = 88 / 44 = 2.0 mol.',
    marks: 2,
  },
  {
    id: 'chem-03',
    subject: 'Chemistry',
    topic: 'Acids, Bases & Salts',
    difficulty: 'easy',
    stem: 'A solution with a pH value of 2 is classified as:',
    options: ['Strongly acidic', 'Weakly acidic', 'Neutral', 'Strongly alkaline'],
    correctIndex: 0,
    explanation: 'pH values below 7 are acidic; a pH of 1–3 indicates a strongly acidic solution.',
    marks: 2,
  },
  {
    id: 'chem-04',
    subject: 'Chemistry',
    topic: 'Gas Laws',
    difficulty: 'medium',
    stem: 'Which law states that at constant temperature, the volume of a fixed mass of gas is inversely proportional to its pressure?',
    options: ["Boyle's Law", "Charles's Law", "Avogadro's Law", "Dalton's Law"],
    correctIndex: 0,
    explanation: "Boyle's Law states PV = k at constant temperature.",
    marks: 2,
  },
  {
    id: 'chem-05',
    subject: 'Chemistry',
    topic: 'Organic Chemistry',
    difficulty: 'medium',
    stem: 'What is the general molecular formula for the alkane homologous series?',
    options: ['CnH2n+2', 'CnH2n', 'CnH2n-2', 'CnH2n+1OH'],
    correctIndex: 0,
    explanation: 'Alkanes are saturated hydrocarbons with the general formula CnH2n+2.',
    marks: 2,
  },
  {
    id: 'chem-06',
    subject: 'Chemistry',
    topic: 'Chemical Bonding',
    difficulty: 'easy',
    stem: 'What type of bond is formed between sodium (Na) and chlorine (Cl) in sodium chloride?',
    options: ['Electrovalent (ionic) bond', 'Covalent bond', 'Metallic bond', 'Hydrogen bond'],
    correctIndex: 0,
    explanation: 'Sodium transfers one electron to chlorine, forming oppositely charged ions held by ionic attraction.',
    marks: 2,
  },

  // USE OF ENGLISH
  {
    id: 'eng-01',
    subject: 'Use of English',
    topic: 'Lexis & Structure',
    difficulty: 'easy',
    stem: 'Choose the option that is nearest in meaning to the capitalised word: The principal COMMENDED the students for their honesty.',
    options: ['Praised', 'Warned', 'Dismissed', 'Ignored'],
    correctIndex: 0,
    explanation: '"Commended" means formally praised or approved of someone.',
    marks: 2,
  },
  {
    id: 'eng-02',
    subject: 'Use of English',
    topic: 'Concord & Grammar',
    difficulty: 'medium',
    stem: 'Neither the teacher nor the students ____ aware of the sudden change in timetable.',
    options: ['were', 'was', 'is', 'has been'],
    correctIndex: 0,
    explanation: 'With "neither...nor", the verb agrees with the nearest subject ("students", plural), so "were" is correct.',
    marks: 2,
  },
  {
    id: 'eng-03',
    subject: 'Use of English',
    topic: 'Lexis & Structure',
    difficulty: 'medium',
    stem: 'Choose the option opposite in meaning to the capitalised word: Her response during the interview was remarkably CANDID.',
    options: ['Evasive', 'Honest', 'Direct', 'Frank'],
    correctIndex: 0,
    explanation: '"Candid" means truthful and straightforward; the opposite is "evasive" or secretive.',
    marks: 2,
  },
  {
    id: 'eng-04',
    subject: 'Use of English',
    topic: 'Oral English',
    difficulty: 'hard',
    stem: 'Choose the word that has the same vowel sound as the underlined letters in "seat".',
    options: ['Piece', 'Sit', 'Set', 'Sat'],
    correctIndex: 0,
    explanation: 'Both "seat" and "piece" share the long /i:/ vowel sound.',
    marks: 2,
  },
  {
    id: 'eng-05',
    subject: 'Use of English',
    topic: 'Idioms & Register',
    difficulty: 'medium',
    stem: 'When Tunde said he would "burn the midnight oil" before the exam, he meant he would:',
    options: ['Study late into the night', 'Sell kerosene in the market', 'Wake up late in the morning', 'Turn off the generator early'],
    correctIndex: 0,
    explanation: 'The idiom "burn the midnight oil" means working or studying late into the night.',
    marks: 2,
  },
  {
    id: 'eng-06',
    subject: 'Use of English',
    topic: 'Concord & Grammar',
    difficulty: 'easy',
    stem: 'Chidinma prefers reading textbooks ____ watching television late at night.',
    options: ['to', 'than', 'over', 'against'],
    correctIndex: 0,
    explanation: 'The correct grammatical collocation is "prefer X to Y".',
    marks: 2,
  },
];

export interface ServerExamDef {
  id: string;
  title: string;
  subject: string;
  durationMinutes: number;
  questionIds: string[];
  marksPerQuestion: number;
  negativeMarking: boolean;
}

export const SERVER_EXAMS: Record<string, ServerExamDef> = {
  'exam-jamb-math-mock': {
    id: 'exam-jamb-math-mock',
    title: 'JAMB UTME Mathematics Mock Examination',
    subject: 'Mathematics',
    durationMinutes: 20,
    questionIds: ['math-01', 'math-02', 'math-03', 'math-04', 'math-05', 'math-06', 'math-07', 'math-08'],
    marksPerQuestion: 2,
    negativeMarking: false,
  },
  'exam-jamb-phy-practice': {
    id: 'exam-jamb-phy-practice',
    title: 'Physics Core Concepts Practice CBT',
    subject: 'Physics',
    durationMinutes: 15,
    questionIds: ['phy-01', 'phy-02', 'phy-03', 'phy-04', 'phy-05', 'phy-06'],
    marksPerQuestion: 2,
    negativeMarking: false,
  },
  'exam-jamb-chem-practice': {
    id: 'exam-jamb-chem-practice',
    title: 'Chemistry Foundations & Stoichiometry CBT',
    subject: 'Chemistry',
    durationMinutes: 15,
    questionIds: ['chem-01', 'chem-02', 'chem-03', 'chem-04', 'chem-05', 'chem-06'],
    marksPerQuestion: 2,
    negativeMarking: false,
  },
  'exam-jamb-eng-practice': {
    id: 'exam-jamb-eng-practice',
    title: 'Use of English Comprehension & Concord Drill',
    subject: 'Use of English',
    durationMinutes: 15,
    questionIds: ['eng-01', 'eng-02', 'eng-03', 'eng-04', 'eng-05', 'eng-06'],
    marksPerQuestion: 2,
    negativeMarking: false,
  },
  'exam-jamb-full-mock': {
    id: 'exam-jamb-full-mock',
    title: 'JAMB UTME Multi-Subject Grand Mock',
    subject: 'Multi-Subject',
    durationMinutes: 40,
    questionIds: [
      'math-01', 'math-03', 'math-04', 'math-05', 'math-07',
      'phy-01', 'phy-02', 'phy-03', 'phy-05',
      'chem-02', 'chem-03', 'chem-04', 'chem-05',
      'eng-01', 'eng-02', 'eng-03', 'eng-05',
    ],
    marksPerQuestion: 2,
    negativeMarking: false,
  },
};

export interface DynamicExamConfig {
  id: string;
  title: string;
  subject: string;
  examType?: 'practice' | 'mock';
  questionCount: number;
  durationMinutes: number;
  marksPerQuestion: number;
  negativeMarking?: boolean;
  randomize?: boolean;
  showExplanations?: boolean;
  questionIds?: string[];
  requiredPlan?: 'free' | 'starter' | 'standard' | 'pro';
  isPublished?: boolean;
}

// Durable server-side registry of admin-synced Firestore questions (never exposed before grading)
let questionStorePath = resolveStorePath('synced_questions.json', 'QUESTION_BANK_STORE_PATH');
let questionsLoaded = false;
const syncedFirestoreQuestions = new Map<string, ServerQuestion>();

function ensureQuestionsLoaded(): void {
  if (questionsLoaded) return;
  questionsLoaded = true;
  const saved = readJsonStore<ServerQuestion[]>(questionStorePath);
  if (!Array.isArray(saved)) return;
  for (const raw of saved) {
    const normalized = normalizeDynamicQuestion(raw);
    if (normalized) syncedFirestoreQuestions.set(normalized.id, normalized);
  }
}

function flushQuestions(): void {
  writeJsonStoreAtomic(questionStorePath, Array.from(syncedFirestoreQuestions.values()));
}

const VALID_BOARDS = new Set(['JAMB', 'WAEC', 'NECO', 'OTHER']);
const VALID_Q_TYPES = new Set(['multiple_choice', 'comprehension', 'true_false', 'calculation']);
const VALID_REVIEW_STATES = new Set(['draft', 'pending_review', 'approved']);

function normalizeDynamicQuestion(q: ServerQuestion): ServerQuestion | null {
  if (
    !q ||
    typeof q.id !== 'string' ||
    !/^[a-zA-Z0-9_\-]+$/.test(q.id) ||
    typeof q.stem !== 'string' ||
    !Array.isArray(q.options) ||
    q.options.length < 2 ||
    typeof q.correctIndex !== 'number' ||
    !Number.isInteger(q.correctIndex) ||
    q.correctIndex < 0 ||
    q.correctIndex >= q.options.length
  ) {
    return null;
  }
  const boardRaw = typeof q.examBoard === 'string' ? q.examBoard.toUpperCase() : 'JAMB';
  const examBoard = (VALID_BOARDS.has(boardRaw) ? boardRaw : 'OTHER') as ServerQuestion['examBoard'];
  const qTypeRaw = typeof q.questionType === 'string' ? q.questionType : '';
  const questionType = VALID_Q_TYPES.has(qTypeRaw)
    ? (qTypeRaw as ServerQuestion['questionType'])
    : q.passage
      ? 'comprehension'
      : 'multiple_choice';
  const reviewRaw = typeof q.reviewStatus === 'string' ? q.reviewStatus : '';
  const isPublished = q.isPublished !== false;
  const reviewStatus = VALID_REVIEW_STATES.has(reviewRaw)
    ? (reviewRaw as ServerQuestion['reviewStatus'])
    : isPublished
      ? 'approved'
      : 'draft';
  const year =
    typeof q.year === 'number' && Number.isInteger(q.year) && q.year >= 1970 && q.year <= 2030
      ? q.year
      : undefined;

  return {
    id: q.id,
    examBoard,
    ...(typeof q.programmeId === 'string' && /^[a-zA-Z0-9_\-]+$/.test(q.programmeId)
      ? { programmeId: q.programmeId }
      : {}),
    subject: String(q.subject || 'General').slice(0, 80),
    topic: String(q.topic || 'General').slice(0, 120),
    difficulty: q.difficulty === 'easy' || q.difficulty === 'hard' ? q.difficulty : 'medium',
    questionType,
    ...(year ? { year } : {}),
    reviewStatus,
    isPublished,
    stem: String(q.stem).slice(0, 1600),
    passage: typeof q.passage === 'string' && q.passage.trim() ? q.passage.slice(0, 2400) : undefined,
    options: q.options.slice(0, 5).map((opt) => String(opt)),
    correctIndex: q.correctIndex,
    explanation: typeof q.explanation === 'string' ? q.explanation.slice(0, 1600) : '',
    marks: typeof q.marks === 'number' && Number.isFinite(q.marks) && q.marks > 0 ? q.marks : 2,
  };
}

/**
 * Synchronizes custom Firestore questions into the protected server grading pool.
 * When `replace` is true (default), performs a full snapshot sync so questions deleted
 * from Firestore are pruned immediately without touching built-in SERVER_QUESTION_BANK items.
 */
export function syncDynamicQuestions(
  questions: ServerQuestion[],
  options?: { replace?: boolean },
): { syncedCount: number; removedCount: number } {
  ensureQuestionsLoaded();
  const replace = options?.replace !== false;
  const previousIds = new Set(syncedFirestoreQuestions.keys());
  const nextMap = new Map<string, ServerQuestion>();

  for (const raw of questions) {
    const normalized = normalizeDynamicQuestion(raw);
    if (!normalized) continue;
    nextMap.set(normalized.id, normalized);
  }

  let removedCount = 0;
  if (replace) {
    for (const id of previousIds) {
      if (!nextMap.has(id)) removedCount += 1;
    }
    syncedFirestoreQuestions.clear();
  }

  for (const [id, q] of nextMap.entries()) {
    syncedFirestoreQuestions.set(id, q);
  }
  flushQuestions();

  return { syncedCount: nextMap.size, removedCount };
}

export function removeSyncedQuestion(questionId: string): boolean {
  ensureQuestionsLoaded();
  const removed = syncedFirestoreQuestions.delete(questionId);
  if (removed) flushQuestions();
  return removed;
}

export function getSyncedQuestionIds(): string[] {
  ensureQuestionsLoaded();
  return Array.from(syncedFirestoreQuestions.keys());
}

export function configureQuestionStoreForTests(customPath: string): void {
  questionStorePath = customPath;
  syncedFirestoreQuestions.clear();
  questionsLoaded = false;
}

export function reloadQuestionStoreForTests(): void {
  syncedFirestoreQuestions.clear();
  questionsLoaded = false;
}

export function clearSyncedQuestionsForTests(): void {
  syncedFirestoreQuestions.clear();
  questionsLoaded = true;
  removeJsonStore(questionStorePath);
}

export function getCombinedQuestionBank(extraQuestions: ServerQuestion[] = []): ServerQuestion[] {
  ensureQuestionsLoaded();
  const byId = new Map<string, ServerQuestion>();
  for (const q of SERVER_QUESTION_BANK) byId.set(q.id, q);
  for (const [id, q] of syncedFirestoreQuestions.entries()) byId.set(id, q);
  for (const q of extraQuestions) byId.set(q.id, q);
  return Array.from(byId.values());
}

export function fisherYatesShuffle<T>(items: T[], rng: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function resolveExamConfig(examId: string, firestoreExam?: Partial<DynamicExamConfig> | null): DynamicExamConfig | null {
  const builtIn = SERVER_EXAMS[examId];
  if (firestoreExam && firestoreExam.id) {
    return {
      id: firestoreExam.id,
      title: firestoreExam.title || builtIn?.title || 'Timed CBT Examination',
      subject: firestoreExam.subject || builtIn?.subject || 'General',
      examType: firestoreExam.examType === 'practice' ? 'practice' : 'mock',
      questionCount: Math.max(1, Math.min(250, Number(firestoreExam.questionCount) || builtIn?.questionIds.length || 8)),
      durationMinutes: Math.max(1, Math.min(360, Number(firestoreExam.durationMinutes) || builtIn?.durationMinutes || 15)),
      marksPerQuestion: Math.max(0.5, Math.min(20, Number(firestoreExam.marksPerQuestion) || builtIn?.marksPerQuestion || 2)),
      negativeMarking: Boolean(firestoreExam.negativeMarking ?? builtIn?.negativeMarking ?? false),
      randomize: Boolean(firestoreExam.randomize ?? false),
      showExplanations: firestoreExam.showExplanations !== false,
      questionIds: Array.isArray(firestoreExam.questionIds) && firestoreExam.questionIds.length > 0
        ? firestoreExam.questionIds
        : builtIn?.questionIds,
      requiredPlan: firestoreExam.requiredPlan ?? 'free',
      isPublished: firestoreExam.isPublished !== false,
    };
  }
  if (builtIn) {
    return {
      id: builtIn.id,
      title: builtIn.title,
      subject: builtIn.subject,
      examType: builtIn.id.includes('mock') ? 'mock' : 'practice',
      questionCount: builtIn.questionIds.length,
      durationMinutes: builtIn.durationMinutes,
      marksPerQuestion: builtIn.marksPerQuestion,
      negativeMarking: builtIn.negativeMarking,
      randomize: false,
      showExplanations: true,
      questionIds: builtIn.questionIds,
      requiredPlan: 'free',
      isPublished: true,
    };
  }
  return null;
}

export function selectQuestionsForExam(
  config: DynamicExamConfig,
  options?: { extraQuestions?: ServerQuestion[]; rng?: () => number; includeUnpublished?: boolean },
): ServerQuestion[] {
  const fullBank = getCombinedQuestionBank(options?.extraQuestions);
  // Students may only receive published, non-pending-review questions
  const bank = options?.includeUnpublished
    ? fullBank
    : fullBank.filter((q) => q.isPublished !== false && q.reviewStatus !== 'pending_review');
  const byId = new Map(bank.map((q) => [q.id, q]));

  let candidates: ServerQuestion[] = [];

  if (Array.isArray(config.questionIds) && config.questionIds.length > 0) {
    candidates = config.questionIds
      .map((id) => byId.get(id))
      .filter((q): q is ServerQuestion => Boolean(q));
  }

  // Dynamic subject/topic fallback when questionIds are not explicitly pinned
  if (candidates.length === 0) {
    const subjLower = (config.subject || '').trim().toLowerCase();
    if (!subjLower || subjLower === 'multi-subject' || subjLower === 'general') {
      candidates = [...bank];
    } else {
      const exactMatch = bank.filter((q) => q.subject.trim().toLowerCase() === subjLower);
      const partialMatch =
        exactMatch.length > 0
          ? exactMatch
          : bank.filter(
              (q) =>
                q.subject.toLowerCase().includes(subjLower) ||
                q.topic.toLowerCase().includes(subjLower),
            );
      candidates = partialMatch.length > 0 ? partialMatch : [];
    }
  }

  const ordered = config.randomize ? fisherYatesShuffle(candidates, options?.rng) : candidates;
  const limit = Math.max(1, Math.min(ordered.length || 1, config.questionCount || ordered.length));
  return ordered.slice(0, limit);
}

export function toPublicQuestion(q: ServerQuestion, marksOverride?: number) {
  return {
    id: q.id,
    subject: q.subject,
    topic: q.topic,
    difficulty: q.difficulty,
    stem: q.stem,
    ...(q.passage ? { passage: q.passage } : {}),
    options: q.options,
    marks: typeof marksOverride === 'number' && marksOverride > 0 ? marksOverride : q.marks,
  };
}

export function getPublicQuestionsForExam(examId: string) {
  const config = resolveExamConfig(examId) ?? {
    id: examId,
    title: 'Diagnostic CBT Assessment',
    subject: 'General',
    durationMinutes: 15,
    questionCount: 8,
    marksPerQuestion: 2,
    negativeMarking: false,
    randomize: false,
    showExplanations: true,
    isPublished: true,
  };
  const pool = selectQuestionsForExam(config);

  return {
    examId: config.id,
    title: config.title,
    subject: config.subject,
    durationMinutes: config.durationMinutes,
    marksPerQuestion: config.marksPerQuestion,
    negativeMarking: Boolean(config.negativeMarking),
    randomize: Boolean(config.randomize),
    showExplanations: config.showExplanations !== false,
    questions: pool.map((q) => toPublicQuestion(q, config.marksPerQuestion)),
  };
}

export function gradeExamSubmission(
  examId: string,
  answers: Record<string, number>,
  durationUsedSeconds: number,
  submittedQuestionIds?: string[],
  configOverride?: DynamicExamConfig | null,
  extraQuestions?: ServerQuestion[],
) {
  const config = configOverride ?? resolveExamConfig(examId);
  const bank = getCombinedQuestionBank(extraQuestions);
  const byId = new Map(bank.map((q) => [q.id, q]));

  const qIds =
    submittedQuestionIds && submittedQuestionIds.length > 0
      ? submittedQuestionIds
      : config
        ? selectQuestionsForExam(config, { extraQuestions }).map((q) => q.id)
        : SERVER_QUESTION_BANK.slice(0, 8).map((q) => q.id);

  const pool = qIds
    .map((id) => byId.get(id))
    .filter((q): q is ServerQuestion => Boolean(q));

  const negativeMarking = Boolean(config?.negativeMarking);
  const showExplanations = config?.showExplanations !== false;
  const marksPerQuestion = config?.marksPerQuestion ?? 2;

  let score = 0;
  let maxScore = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let unansweredCount = 0;

  const subjectMap: Record<string, { correct: number; total: number }> = {};
  const topicMap: Record<string, { subject: string; correct: number; total: number }> = {};

  const details = pool.map((q) => {
    const qMarks = config ? marksPerQuestion : q.marks;
    const selectedRaw = answers[q.id];
    const selectedIndex =
      typeof selectedRaw === 'number' && Number.isInteger(selectedRaw) && selectedRaw >= 0 && selectedRaw < q.options.length
        ? selectedRaw
        : null;

    maxScore += qMarks;
    const isCorrect = selectedIndex === q.correctIndex;
    let marksAwarded = 0;

    if (selectedIndex === null) {
      unansweredCount += 1;
    } else if (isCorrect) {
      correctCount += 1;
      marksAwarded = qMarks;
      score += qMarks;
    } else {
      incorrectCount += 1;
      if (negativeMarking) {
        marksAwarded = -0.5;
        score = Math.max(0, Number((score - 0.5).toFixed(2)));
      }
    }

    if (!subjectMap[q.subject]) subjectMap[q.subject] = { correct: 0, total: 0 };
    subjectMap[q.subject].total += 1;
    if (isCorrect) subjectMap[q.subject].correct += 1;

    if (!topicMap[q.topic]) topicMap[q.topic] = { subject: q.subject, correct: 0, total: 0 };
    topicMap[q.topic].total += 1;
    if (isCorrect) topicMap[q.topic].correct += 1;

    return {
      id: q.id,
      subject: q.subject,
      topic: q.topic,
      stem: q.stem,
      options: q.options,
      selectedIndex,
      correctIndex: q.correctIndex,
      isCorrect,
      explanation: showExplanations ? q.explanation : 'Explanations are disabled for this examination.',
      marksAwarded,
      maxMarks: qMarks,
    };
  });

  const subjectBreakdown = Object.entries(subjectMap).map(([subject, stat]) => ({
    subject,
    correct: stat.correct,
    total: stat.total,
    percentage: stat.total > 0 ? Math.round((stat.correct / stat.total) * 100) : 0,
  }));

  const topicBreakdown = Object.entries(topicMap).map(([topic, stat]) => ({
    topic,
    subject: stat.subject,
    correct: stat.correct,
    total: stat.total,
    percentage: stat.total > 0 ? Math.round((stat.correct / stat.total) * 100) : 0,
  }));

  const weakTopics = topicBreakdown.filter((t) => t.percentage < 60).map((t) => t.topic);
  const roundedScore = Number(score.toFixed(2));
  const percentage = maxScore > 0 ? Math.round((roundedScore / maxScore) * 100) : 0;

  return {
    examId: config ? config.id : examId,
    examTitle: config ? config.title : 'Diagnostic CBT Assessment',
    subject: config ? config.subject : 'General',
    score: roundedScore,
    maxScore,
    percentage,
    correctCount,
    incorrectCount,
    unansweredCount,
    durationUsedSeconds: Math.max(0, Math.round(durationUsedSeconds || 0)),
    negativeMarking,
    showExplanations,
    subjectBreakdown,
    topicBreakdown,
    weakTopics,
    details,
  };
}
