import type {
  ExamBoard,
  QuestionBankItem,
  QuestionReviewStatus,
  QuestionType,
} from '../types';

export const QUESTION_BOARDS: ExamBoard[] = ['JAMB', 'WAEC', 'NECO', 'OTHER'];
export const QUESTION_DIFFICULTIES: Array<'easy' | 'medium' | 'hard'> = ['easy', 'medium', 'hard'];
export const QUESTION_TYPES: QuestionType[] = [
  'multiple_choice',
  'comprehension',
  'true_false',
  'calculation',
];
export const QUESTION_REVIEW_STATUSES: QuestionReviewStatus[] = [
  'approved',
  'pending_review',
  'draft',
];

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  multiple_choice: 'Multiple Choice',
  comprehension: 'Comprehension',
  true_false: 'True / False',
  calculation: 'Calculation',
};

export const REVIEW_STATUS_LABELS: Record<QuestionReviewStatus, string> = {
  approved: 'Approved',
  pending_review: 'Awaiting Review',
  draft: 'Draft',
};

export function inferReviewStatus(q: Pick<QuestionBankItem, 'isPublished' | 'reviewStatus'>): QuestionReviewStatus {
  if (q.reviewStatus === 'approved' || q.reviewStatus === 'pending_review' || q.reviewStatus === 'draft') {
    return q.reviewStatus;
  }
  return q.isPublished === false ? 'draft' : 'approved';
}

export function normalizeQuestionFingerprint(subject: string, stem: string): string {
  const s = (subject || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const q = (stem || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return `${s}::${q}`;
}

export interface QuestionFilterState {
  search: string;
  examBoard: string;
  subject: string;
  topic: string;
  difficulty: string;
  status: 'all' | 'published' | 'draft' | 'pending_review';
  programmeId: string;
  year: string;
}

export const DEFAULT_QUESTION_FILTERS: QuestionFilterState = {
  search: '',
  examBoard: 'all',
  subject: 'all',
  topic: 'all',
  difficulty: 'all',
  status: 'all',
  programmeId: 'all',
  year: 'all',
};

export function filterQuestions(
  questions: QuestionBankItem[],
  filters: QuestionFilterState,
): QuestionBankItem[] {
  const q = filters.search.trim().toLowerCase();
  return questions.filter((item) => {
    const board = item.examBoard || 'JAMB';
    const review = inferReviewStatus(item);

    if (filters.examBoard !== 'all' && board !== filters.examBoard) return false;
    if (filters.subject !== 'all' && item.subject.toLowerCase() !== filters.subject.toLowerCase()) return false;
    if (filters.topic !== 'all' && item.topic.toLowerCase() !== filters.topic.toLowerCase()) return false;
    if (filters.difficulty !== 'all' && item.difficulty !== filters.difficulty) return false;
    if (filters.programmeId !== 'all' && (item.programmeId || '') !== filters.programmeId) return false;
    if (filters.year !== 'all' && String(item.year ?? '') !== filters.year) return false;

    if (filters.status === 'published' && item.isPublished === false) return false;
    if (filters.status === 'draft' && item.isPublished !== false) return false;
    if (filters.status === 'pending_review' && review !== 'pending_review') return false;

    if (q) {
      const haystack = `${item.id} ${board} ${item.subject} ${item.topic} ${item.stem} ${item.passage || ''} ${item.year || ''} ${item.questionType || ''}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export interface CountEntry {
  name: string;
  count: number;
}

export interface QuestionBankAnalytics {
  total: number;
  published: number;
  draft: number;
  awaitingReview: number;
  byBoard: CountEntry[];
  bySubject: CountEntry[];
  byDifficulty: CountEntry[];
  byType: CountEntry[];
  byYear: CountEntry[];
}

function toSortedCounts(map: Map<string, number>, sortByName = false): CountEntry[] {
  const entries = Array.from(map.entries()).map(([name, count]) => ({ name, count }));
  return sortByName
    ? entries.sort((a, b) => a.name.localeCompare(b.name))
    : entries.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function computeQuestionBankAnalytics(
  questions: Array<Partial<QuestionBankItem> & Pick<QuestionBankItem, 'subject' | 'difficulty'>>,
): QuestionBankAnalytics {
  let published = 0;
  let draft = 0;
  let awaitingReview = 0;

  const boardMap = new Map<string, number>();
  const subjectMap = new Map<string, number>();
  const diffMap = new Map<string, number>([
    ['easy', 0],
    ['medium', 0],
    ['hard', 0],
  ]);
  const typeMap = new Map<string, number>();
  const yearMap = new Map<string, number>();

  for (const q of questions) {
    const isPub = q.isPublished !== false;
    if (isPub) published += 1;
    else draft += 1;

    if (inferReviewStatus({ isPublished: isPub, reviewStatus: q.reviewStatus }) === 'pending_review') {
      awaitingReview += 1;
    }

    const board = q.examBoard || 'JAMB';
    boardMap.set(board, (boardMap.get(board) || 0) + 1);

    const subj = (q.subject || 'General').trim();
    subjectMap.set(subj, (subjectMap.get(subj) || 0) + 1);

    const diff = q.difficulty === 'easy' || q.difficulty === 'hard' ? q.difficulty : 'medium';
    diffMap.set(diff, (diffMap.get(diff) || 0) + 1);

    const qType = q.questionType || (q.passage ? 'comprehension' : 'multiple_choice');
    typeMap.set(qType, (typeMap.get(qType) || 0) + 1);

    if (typeof q.year === 'number' && Number.isInteger(q.year)) {
      const y = String(q.year);
      yearMap.set(y, (yearMap.get(y) || 0) + 1);
    }
  }

  return {
    total: questions.length,
    published,
    draft,
    awaitingReview,
    byBoard: toSortedCounts(boardMap),
    bySubject: toSortedCounts(subjectMap),
    byDifficulty: ['easy', 'medium', 'hard'].map((name) => ({
      name,
      count: diffMap.get(name) || 0,
    })),
    byType: toSortedCounts(typeMap),
    byYear: toSortedCounts(yearMap, true),
  };
}

/**
 * RFC-4180 compliant CSV parser supporting quoted fields, escaped quotes (""),
 * embedded commas, and CRLF/LF newlines.
 */
export function parseCsvRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const text = input.replace(/^\uFEFF/, ''); // strip UTF-8 BOM
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }

  return rows;
}

export interface RawQuestionInput {
  id?: unknown;
  examBoard?: unknown;
  programmeId?: unknown;
  subject?: unknown;
  topic?: unknown;
  difficulty?: unknown;
  questionType?: unknown;
  year?: unknown;
  reviewStatus?: unknown;
  stem?: unknown;
  passage?: unknown;
  options?: unknown;
  optionA?: unknown;
  optionB?: unknown;
  optionC?: unknown;
  optionD?: unknown;
  optionE?: unknown;
  correctIndex?: unknown;
  correctAnswer?: unknown;
  answer?: unknown;
  explanation?: unknown;
  marks?: unknown;
  isPublished?: unknown;
}

export interface NormalizedQuestionDraft {
  id: string;
  examBoard: ExamBoard;
  programmeId?: string;
  subject: string;
  topic: string;
  difficulty: 'easy' | 'medium' | 'hard';
  questionType: QuestionType;
  year?: number;
  reviewStatus: QuestionReviewStatus;
  stem: string;
  passage?: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  marks: number;
  isPublished: boolean;
}

export interface ValidatedImportRow {
  rowNumber: number;
  raw: RawQuestionInput;
  draft?: NormalizedQuestionDraft;
  valid: boolean;
  isDuplicate: boolean;
  duplicateReason?: string;
  errors: string[];
  warnings: string[];
}

export interface ImportValidationResult {
  format: 'csv' | 'json';
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  rows: ValidatedImportRow[];
  parseError?: string;
}

function parseAnswerIndex(raw: unknown, optionCount: number): { index: number | null; error?: string } {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { index: null, error: 'Missing required answer index (correctIndex / A-E).' };
  }
  const str = String(raw).trim();
  const letterMatch = /^[A-Ea-e]$/.exec(str);
  if (letterMatch) {
    const idx = letterMatch[0].toUpperCase().charCodeAt(0) - 65;
    if (idx < 0 || idx >= optionCount) {
      return {
        index: null,
        error: `Answer "${str}" is out of range for ${optionCount} option(s).`,
      };
    }
    return { index: idx };
  }
  if (!/^-?\d+$/.test(str)) {
    return { index: null, error: `Invalid answer index "${str}". Use 0-${optionCount - 1} or A-${String.fromCharCode(64 + optionCount)}.` };
  }
  const num = Number(str);
  if (!Number.isInteger(num) || num < 0 || num >= optionCount) {
    return {
      index: null,
      error: `Answer index ${num} is out of bounds for ${optionCount} option(s) (valid: 0–${optionCount - 1}).`,
    };
  }
  return { index: num };
}

function parseBooleanValue(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const low = raw.trim().toLowerCase();
    if (['true', '1', 'yes', 'published'].includes(low)) return true;
    if (['false', '0', 'no', 'draft'].includes(low)) return false;
  }
  return fallback;
}

function sanitizeIdCandidate(raw: unknown, rowNumber: number): string {
  if (typeof raw === 'string' && raw.trim()) {
    const cleaned = raw.trim().replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 64);
    if (cleaned.length >= 2) return cleaned;
  }
  const suffix = Math.random().toString(36).slice(2, 8);
  return `q_imp_${Date.now().toString(36)}_${rowNumber}_${suffix}`;
}

export function validateQuestionRow(
  raw: RawQuestionInput,
  rowNumber: number,
  existingIds: Set<string>,
  existingFingerprints: Set<string>,
  batchIds: Set<string>,
  batchFingerprints: Set<string>,
): ValidatedImportRow {
  const errors: string[] = [];
  const warnings: string[] = [];

  const subject = typeof raw.subject === 'string' ? raw.subject.trim() : '';
  const topic = typeof raw.topic === 'string' ? raw.topic.trim() : '';
  const stem = typeof raw.stem === 'string' ? raw.stem.trim() : '';
  const passage = typeof raw.passage === 'string' ? raw.passage.trim() : '';
  const explanation = typeof raw.explanation === 'string' ? raw.explanation.trim() : '';

  if (subject.length < 2 || subject.length > 80) {
    errors.push('Subject is required (2–80 characters).');
  }
  if (topic.length < 2 || topic.length > 120) {
    errors.push('Topic is required (2–120 characters).');
  }
  if (stem.length < 5 || stem.length > 1600) {
    errors.push('Question stem is required (5–1600 characters).');
  }

  let options: string[] = [];
  if (Array.isArray(raw.options)) {
    options = raw.options.map((o) => String(o ?? '').trim()).filter(Boolean).slice(0, 5);
  } else if (typeof raw.options === 'string' && raw.options.trim()) {
    options = raw.options.split('|').map((o) => o.trim()).filter(Boolean).slice(0, 5);
  } else {
    options = [raw.optionA, raw.optionB, raw.optionC, raw.optionD, raw.optionE]
      .map((o) => (typeof o === 'string' ? o.trim() : ''))
      .filter(Boolean);
  }

  if (options.length < 2) {
    errors.push('At least 2 answer options are required.');
  } else if (options.length > 5) {
    errors.push('Maximum of 5 answer options allowed.');
  }

  const rawAnswer =
    raw.correctIndex !== undefined && raw.correctIndex !== ''
      ? raw.correctIndex
      : raw.correctAnswer !== undefined && raw.correctAnswer !== ''
        ? raw.correctAnswer
        : raw.answer;
  const answerParsed = parseAnswerIndex(rawAnswer, Math.max(2, options.length));
  if (answerParsed.error) errors.push(answerParsed.error);

  const boardRaw = typeof raw.examBoard === 'string' ? raw.examBoard.trim().toUpperCase() : 'JAMB';
  let examBoard: ExamBoard = 'JAMB';
  if (boardRaw && QUESTION_BOARDS.includes(boardRaw as ExamBoard)) {
    examBoard = boardRaw as ExamBoard;
  } else if (boardRaw) {
    warnings.push(`Unknown exam board "${boardRaw}" normalized to OTHER.`);
    examBoard = 'OTHER';
  }

  const diffRaw = typeof raw.difficulty === 'string' ? raw.difficulty.trim().toLowerCase() : 'medium';
  let difficulty: 'easy' | 'medium' | 'hard' = 'medium';
  if (diffRaw && QUESTION_DIFFICULTIES.includes(diffRaw as 'easy' | 'medium' | 'hard')) {
    difficulty = diffRaw as 'easy' | 'medium' | 'hard';
  } else if (diffRaw) {
    errors.push(`Invalid difficulty "${diffRaw}". Use easy, medium, or hard.`);
  }

  const typeRaw = typeof raw.questionType === 'string' ? raw.questionType.trim().toLowerCase() : '';
  let questionType: QuestionType = passage ? 'comprehension' : 'multiple_choice';
  if (typeRaw) {
    if (QUESTION_TYPES.includes(typeRaw as QuestionType)) {
      questionType = typeRaw as QuestionType;
    } else {
      errors.push(`Invalid questionType "${typeRaw}". Use ${QUESTION_TYPES.join(', ')}.`);
    }
  }

  let year: number | undefined;
  if (raw.year !== undefined && raw.year !== null && String(raw.year).trim() !== '') {
    const parsedYear = Number(raw.year);
    if (!Number.isInteger(parsedYear) || parsedYear < 1970 || parsedYear > 2030) {
      errors.push(`Invalid examination year "${String(raw.year)}". Use an integer between 1970 and 2030.`);
    } else {
      year = parsedYear;
    }
  }

  let marks = 2;
  if (raw.marks !== undefined && raw.marks !== null && String(raw.marks).trim() !== '') {
    const parsedMarks = Number(raw.marks);
    if (!Number.isFinite(parsedMarks) || parsedMarks <= 0 || parsedMarks > 20) {
      errors.push(`Invalid marks "${String(raw.marks)}". Use a number between 0.5 and 20.`);
    } else {
      marks = parsedMarks;
    }
  }

  const reviewRaw = typeof raw.reviewStatus === 'string' ? raw.reviewStatus.trim().toLowerCase() : '';
  const isPublished = parseBooleanValue(raw.isPublished, false);
  let reviewStatus: QuestionReviewStatus = isPublished ? 'approved' : 'pending_review';
  if (reviewRaw && QUESTION_REVIEW_STATUSES.includes(reviewRaw as QuestionReviewStatus)) {
    reviewStatus = reviewRaw as QuestionReviewStatus;
  } else if (reviewRaw) {
    warnings.push(`Unknown reviewStatus "${reviewRaw}" defaulted to ${reviewStatus}.`);
  }

  if (!explanation) {
    warnings.push('No explanation provided — recommended before publishing.');
  }

  const id = sanitizeIdCandidate(raw.id, rowNumber);
  const rawExplicitId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
  const fingerprint = subject && stem ? normalizeQuestionFingerprint(subject, stem) : '';

  let isDuplicate = false;
  let duplicateReason: string | undefined;
  if (rawExplicitId && (existingIds.has(rawExplicitId) || batchIds.has(rawExplicitId))) {
    isDuplicate = true;
    duplicateReason = existingIds.has(rawExplicitId)
      ? `Duplicate ID "${rawExplicitId}" already exists in question bank.`
      : `Duplicate ID "${rawExplicitId}" appears earlier in this import file.`;
  } else if (fingerprint && (existingFingerprints.has(fingerprint) || batchFingerprints.has(fingerprint))) {
    isDuplicate = true;
    duplicateReason = existingFingerprints.has(fingerprint)
      ? 'Duplicate question stem already exists for this subject.'
      : 'Duplicate question stem appears earlier in this import file.';
  }

  if (rawExplicitId) batchIds.add(rawExplicitId);
  if (fingerprint) batchFingerprints.add(fingerprint);

  const valid = errors.length === 0;
  const draft: NormalizedQuestionDraft | undefined = valid
    ? {
        id,
        examBoard,
        programmeId: typeof raw.programmeId === 'string' && raw.programmeId.trim() ? raw.programmeId.trim().slice(0, 64) : undefined,
        subject,
        topic,
        difficulty,
        questionType,
        year,
        reviewStatus,
        stem,
        passage: passage ? passage.slice(0, 2400) : undefined,
        options,
        correctIndex: answerParsed.index ?? 0,
        explanation: explanation.slice(0, 1600),
        marks,
        isPublished,
      }
    : undefined;

  return {
    rowNumber,
    raw,
    draft,
    valid,
    isDuplicate,
    duplicateReason,
    errors,
    warnings,
  };
}

const CSV_HEADER_ALIASES: Record<string, keyof RawQuestionInput> = {
  id: 'id',
  examboard: 'examBoard',
  board: 'examBoard',
  exam_board: 'examBoard',
  programmeid: 'programmeId',
  programme_id: 'programmeId',
  programme: 'programmeId',
  subject: 'subject',
  topic: 'topic',
  difficulty: 'difficulty',
  questiontype: 'questionType',
  question_type: 'questionType',
  type: 'questionType',
  year: 'year',
  exam_year: 'year',
  examyear: 'year',
  reviewstatus: 'reviewStatus',
  review_status: 'reviewStatus',
  stem: 'stem',
  question: 'stem',
  passage: 'passage',
  options: 'options',
  optiona: 'optionA',
  option_a: 'optionA',
  a: 'optionA',
  optionb: 'optionB',
  option_b: 'optionB',
  b: 'optionB',
  optionc: 'optionC',
  option_c: 'optionC',
  c: 'optionC',
  optiond: 'optionD',
  option_d: 'optionD',
  d: 'optionD',
  optione: 'optionE',
  option_e: 'optionE',
  e: 'optionE',
  correctindex: 'correctIndex',
  correct_index: 'correctIndex',
  correctanswer: 'correctAnswer',
  correct_answer: 'correctAnswer',
  answer: 'answer',
  explanation: 'explanation',
  marks: 'marks',
  ispublished: 'isPublished',
  is_published: 'isPublished',
  published: 'isPublished',
};

export function parseAndValidateQuestionImport(params: {
  format: 'csv' | 'json';
  content: string;
  existingQuestions: Array<Pick<QuestionBankItem, 'id' | 'subject' | 'stem'>>;
}): ImportValidationResult {
  const { format, content, existingQuestions } = params;
  const trimmed = (content || '').trim();
  if (!trimmed) {
    return {
      format,
      totalRows: 0,
      validCount: 0,
      invalidCount: 0,
      duplicateCount: 0,
      rows: [],
      parseError: 'Import content is empty. Upload or paste a CSV or JSON dataset first.',
    };
  }

  let rawItems: RawQuestionInput[] = [];
  if (format === 'json') {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        rawItems = parsed as RawQuestionInput[];
      } else if (
        parsed &&
        typeof parsed === 'object' &&
        Array.isArray((parsed as { questions?: unknown }).questions)
      ) {
        rawItems = (parsed as { questions: RawQuestionInput[] }).questions;
      } else {
        return {
          format,
          totalRows: 0,
          validCount: 0,
          invalidCount: 0,
          duplicateCount: 0,
          rows: [],
          parseError: 'JSON must be an array of questions or an object containing a "questions" array.',
        };
      }
    } catch (err) {
      return {
        format,
        totalRows: 0,
        validCount: 0,
        invalidCount: 0,
        duplicateCount: 0,
        rows: [],
        parseError: `Malformed JSON: ${err instanceof Error ? err.message : 'Unable to parse file.'}`,
      };
    }
  } else {
    const table = parseCsvRows(trimmed);
    if (table.length < 2) {
      return {
        format,
        totalRows: 0,
        validCount: 0,
        invalidCount: 0,
        duplicateCount: 0,
        rows: [],
        parseError: 'CSV must include a header row and at least one question row.',
      };
    }
    const headers = table[0].map((h) => CSV_HEADER_ALIASES[h.trim().toLowerCase().replace(/\s+/g, '_')] || null);
    if (!headers.includes('stem') || !headers.includes('subject')) {
      return {
        format,
        totalRows: 0,
        validCount: 0,
        invalidCount: 0,
        duplicateCount: 0,
        rows: [],
        parseError: 'CSV header must contain at least "subject" and "stem" columns.',
      };
    }
    rawItems = table.slice(1).map((cells) => {
      const obj: RawQuestionInput = {};
      headers.forEach((key, idx) => {
        if (key && cells[idx] !== undefined && cells[idx] !== '') {
          obj[key] = cells[idx];
        }
      });
      return obj;
    });
  }

  const existingIds = new Set(existingQuestions.map((q) => q.id));
  const existingFingerprints = new Set(
    existingQuestions.map((q) => normalizeQuestionFingerprint(q.subject, q.stem)),
  );
  const batchIds = new Set<string>();
  const batchFingerprints = new Set<string>();

  const rows = rawItems.slice(0, 500).map((item, idx) =>
    validateQuestionRow(item, idx + 1, existingIds, existingFingerprints, batchIds, batchFingerprints),
  );

  const validCount = rows.filter((r) => r.valid && !r.isDuplicate).length;
  const duplicateCount = rows.filter((r) => r.isDuplicate).length;
  const invalidCount = rows.filter((r) => !r.valid).length;

  return {
    format,
    totalRows: rows.length,
    validCount,
    invalidCount,
    duplicateCount,
    rows,
  };
}

export const CSV_IMPORT_HEADER_TEMPLATE =
  'examBoard,programmeId,subject,topic,difficulty,questionType,year,marks,stem,passage,optionA,optionB,optionC,optionD,optionE,correctAnswer,explanation,isPublished\n';

export const JSON_IMPORT_SCHEMA_TEMPLATE = JSON.stringify(
  {
    questions: [
      {
        examBoard: 'JAMB',
        programmeId: 'jamb-utme',
        subject: '',
        topic: '',
        difficulty: 'medium',
        questionType: 'multiple_choice',
        year: 2025,
        marks: 2,
        stem: '',
        passage: '',
        options: ['', '', '', ''],
        correctIndex: 0,
        explanation: '',
        isPublished: false,
      },
    ],
  },
  null,
  2,
);
