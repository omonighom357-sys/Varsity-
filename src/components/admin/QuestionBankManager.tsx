import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { cleanId, deleteQuestion, logAudit, saveQuestion } from '../../lib/db';
import { getAuthHeaders } from '../../lib/firebase';
import {
  DEFAULT_QUESTION_FILTERS,
  QUESTION_BOARDS,
  QUESTION_DIFFICULTIES,
  QUESTION_REVIEW_STATUSES,
  QUESTION_TYPES,
  QUESTION_TYPE_LABELS,
  REVIEW_STATUS_LABELS,
  computeQuestionBankAnalytics,
  filterQuestions,
  inferReviewStatus,
  type QuestionFilterState,
} from '../../lib/questionBankUtils';
import type {
  ExamBoard,
  Programme,
  QuestionBankItem,
  QuestionReviewStatus,
  QuestionType,
  UserProfile,
} from '../../types';
import { QuestionImportPanel } from './QuestionImportPanel';

const EMPTY_OPTIONS = ['', '', '', ''];

export const QuestionBankManager: React.FC<{
  actor: UserProfile;
  programmes: Programme[];
  questions: QuestionBankItem[];
  serverBankCount: number;
  onFlash: (msg: string) => void;
  onSyncQuestions: (items: QuestionBankItem[]) => Promise<{ syncedCount?: number } | void>;
  onRefresh: () => void;
}> = ({ actor, programmes, questions, serverBankCount, onFlash, onSyncQuestions, onRefresh }) => {
  const [subTab, setSubTab] = useState<'library' | 'editor' | 'import'>('library');
  const [showCharts, setShowCharts] = useState(true);
  const [filters, setFilters] = useState<QuestionFilterState>(DEFAULT_QUESTION_FILTERS);

  // Editor state
  const [editingQId, setEditingQId] = useState<string | null>(null);
  const [qBoard, setQBoard] = useState<ExamBoard>('JAMB');
  const [qProgId, setQProgId] = useState<string>(programmes[0]?.id || 'jamb-utme');
  const [qSubject, setQSubject] = useState('Mathematics');
  const [qTopic, setQTopic] = useState('Algebra');
  const [qDiff, setQDiff] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [qType, setQType] = useState<QuestionType>('multiple_choice');
  const [qYear, setQYear] = useState<string>('');
  const [qMarks, setQMarks] = useState<number>(2);
  const [qStem, setQStem] = useState('');
  const [qPassage, setQPassage] = useState('');
  const [qOpts, setQOpts] = useState<string[]>([...EMPTY_OPTIONS]);
  const [qCorrect, setQCorrect] = useState<number>(0);
  const [qExp, setQExp] = useState('');
  const [qReviewStatus, setQReviewStatus] = useState<QuestionReviewStatus>('approved');
  const [qPublished, setQPublished] = useState<boolean>(false);
  const [saving, setSaving] = useState(false);

  // Preview modal state
  const [previewQ, setPreviewQ] = useState<QuestionBankItem | null>(null);
  const [revealAnswerInPreview, setRevealAnswerInPreview] = useState(false);

  // Genuine analytics computed strictly from actual Firestore question records
  const analytics = useMemo(() => computeQuestionBankAnalytics(questions), [questions]);

  const subjectChoices = useMemo(
    () => Array.from(new Set(questions.map((q) => q.subject))).sort(),
    [questions],
  );
  const topicChoices = useMemo(
    () =>
      Array.from(
        new Set(
          questions
            .filter((q) => filters.subject === 'all' || q.subject === filters.subject)
            .map((q) => q.topic),
        ),
      ).sort(),
    [questions, filters.subject],
  );
  const yearChoices = useMemo(
    () =>
      Array.from(
        new Set(
          questions
            .map((q) => q.year)
            .filter((y): y is number => typeof y === 'number' && Number.isInteger(y)),
        ),
      ).sort((a, b) => b - a),
    [questions],
  );

  const filteredQuestions = useMemo(
    () => filterQuestions(questions, filters),
    [questions, filters],
  );

  const resetEditor = () => {
    setEditingQId(null);
    setQBoard('JAMB');
    setQProgId(programmes[0]?.id || 'jamb-utme');
    setQSubject('Mathematics');
    setQTopic('Algebra');
    setQDiff('medium');
    setQType('multiple_choice');
    setQYear('');
    setQMarks(2);
    setQStem('');
    setQPassage('');
    setQOpts([...EMPTY_OPTIONS]);
    setQCorrect(0);
    setQExp('');
    setQReviewStatus('approved');
    setQPublished(false);
  };

  const loadForEdit = (q: QuestionBankItem) => {
    setEditingQId(q.id);
    setQBoard(q.examBoard || 'JAMB');
    setQProgId(q.programmeId || programmes[0]?.id || 'jamb-utme');
    setQSubject(q.subject);
    setQTopic(q.topic);
    setQDiff(q.difficulty);
    setQType(q.questionType || (q.passage ? 'comprehension' : 'multiple_choice'));
    setQYear(typeof q.year === 'number' ? String(q.year) : '');
    setQMarks(q.marks || 2);
    setQStem(q.stem);
    setQPassage(q.passage || '');
    const opts = [...q.options];
    while (opts.length < 2) opts.push('');
    setQOpts(opts.slice(0, 5));
    setQCorrect(Math.min(opts.length - 1, Math.max(0, q.correctIndex)));
    setQExp(q.explanation || '');
    setQReviewStatus(inferReviewStatus(q));
    setQPublished(q.isPublished !== false);
    setSubTab('editor');
  };

  const duplicateQuestion = async (q: QuestionBankItem) => {
    const newId = cleanId('q');
    const copy: Omit<QuestionBankItem, 'createdAt' | 'updatedAt'> = {
      id: newId,
      examBoard: q.examBoard || 'JAMB',
      programmeId: q.programmeId,
      subject: q.subject,
      topic: q.topic,
      difficulty: q.difficulty,
      questionType: q.questionType || (q.passage ? 'comprehension' : 'multiple_choice'),
      year: q.year,
      reviewStatus: 'draft',
      stem: `${q.stem} (Copy)`,
      passage: q.passage,
      options: [...q.options],
      correctIndex: q.correctIndex,
      explanation: q.explanation || '',
      marks: q.marks || 2,
      isPublished: false,
    };
    await saveQuestion(copy);
    await logAudit({
      actorId: actor.uid,
      actorEmail: actor.email,
      action: 'QUESTION_DUPLICATED',
      targetType: 'question',
      targetId: newId,
      summary: `Duplicated question ${q.id} as draft ${newId}`,
    });
    const nextList = [copy as QuestionBankItem, ...questions];
    await onSyncQuestions(nextList);
    onFlash('Question duplicated as a draft.');
    onRefresh();
  };

  const togglePublish = async (q: QuestionBankItem) => {
    const nextPublished = q.isPublished === false;
    const updated: Omit<QuestionBankItem, 'createdAt' | 'updatedAt'> = {
      id: q.id,
      examBoard: q.examBoard || 'JAMB',
      programmeId: q.programmeId,
      subject: q.subject,
      topic: q.topic,
      difficulty: q.difficulty,
      questionType: q.questionType || (q.passage ? 'comprehension' : 'multiple_choice'),
      year: q.year,
      reviewStatus: nextPublished ? 'approved' : q.reviewStatus || 'draft',
      stem: q.stem,
      passage: q.passage,
      options: [...q.options],
      correctIndex: q.correctIndex,
      explanation: q.explanation || '',
      marks: q.marks || 2,
      isPublished: nextPublished,
    };
    await saveQuestion(updated);
    await logAudit({
      actorId: actor.uid,
      actorEmail: actor.email,
      action: nextPublished ? 'QUESTION_PUBLISHED' : 'QUESTION_UNPUBLISHED',
      targetType: 'question',
      targetId: q.id,
      summary: `${nextPublished ? 'Published' : 'Unpublished'} ${q.subject} question ${q.id}`,
    });
    const nextList = questions.map((item) => (item.id === q.id ? (updated as QuestionBankItem) : item));
    await onSyncQuestions(nextList);
    onFlash(nextPublished ? 'Question published & synced to server bank.' : 'Question moved to draft.');
    onRefresh();
  };

  const handleDelete = async (q: QuestionBankItem) => {
    await deleteQuestion(q.id);
    try {
      const headers = await getAuthHeaders();
      await fetch(`/api/admin/questions/${encodeURIComponent(q.id)}`, {
        method: 'DELETE',
        headers,
      });
    } catch {
      // Fallback snapshot sync below removes the deleted ID
    }
    const remaining = questions.filter((item) => item.id !== q.id);
    await onSyncQuestions(remaining);
    await logAudit({
      actorId: actor.uid,
      actorEmail: actor.email,
      action: 'QUESTION_DELETED',
      targetType: 'question',
      targetId: q.id,
      summary: `Deleted ${q.examBoard || 'JAMB'} ${q.subject} question ${q.id}`,
    });
    if (editingQId === q.id) resetEditor();
    onFlash('Question removed from Firestore and server bank.');
    onRefresh();
  };

  const handleSaveEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedOpts = qOpts.map((o) => o.trim()).filter(Boolean);
    if (qStem.trim().length < 5) {
      onFlash('Question stem must be at least 5 characters long.');
      return;
    }
    if (cleanedOpts.length < 2) {
      onFlash('Please provide at least 2 answer options.');
      return;
    }
    const parsedYear = qYear.trim() ? Number(qYear.trim()) : undefined;
    if (
      parsedYear !== undefined &&
      (!Number.isInteger(parsedYear) || parsedYear < 1970 || parsedYear > 2030)
    ) {
      onFlash('Examination year must be an integer between 1970 and 2030.');
      return;
    }

    const safeCorrect = Math.min(cleanedOpts.length - 1, Math.max(0, qCorrect));
    const id = editingQId || cleanId('q');
    const saved: Omit<QuestionBankItem, 'createdAt' | 'updatedAt'> = {
      id,
      examBoard: qBoard,
      programmeId: qProgId || undefined,
      subject: qSubject.trim() || 'General',
      topic: qTopic.trim() || 'General',
      difficulty: qDiff,
      questionType: qType,
      year: parsedYear,
      reviewStatus: qPublished ? 'approved' : qReviewStatus,
      stem: qStem.trim(),
      passage: qPassage.trim() || undefined,
      options: cleanedOpts,
      correctIndex: safeCorrect,
      explanation: qExp.trim(),
      marks: Math.max(0.5, Math.min(20, Number(qMarks) || 2)),
      isPublished: qPublished,
    };

    setSaving(true);
    try {
      await saveQuestion(saved);
      await logAudit({
        actorId: actor.uid,
        actorEmail: actor.email,
        action: editingQId ? 'QUESTION_UPDATED' : 'QUESTION_CREATED',
        targetType: 'question',
        targetId: id,
        summary: `${editingQId ? 'Updated' : 'Created'} ${qBoard} ${saved.subject} (${saved.topic}) [${saved.isPublished ? 'published' : 'draft'}]`,
      });
      const nextList = editingQId
        ? questions.map((item) => (item.id === id ? (saved as QuestionBankItem) : item))
        : [saved as QuestionBankItem, ...questions];
      await onSyncQuestions(nextList);
      resetEditor();
      setSubTab('library');
      onFlash(editingQId ? 'Question updated & synced.' : 'Question saved & synced.');
      onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const openEditorPreview = () => {
    const cleanedOpts = qOpts.map((o) => o.trim()).filter(Boolean);
    setRevealAnswerInPreview(false);
    setPreviewQ({
      id: editingQId || 'preview-draft',
      examBoard: qBoard,
      programmeId: qProgId,
      subject: qSubject.trim() || 'General',
      topic: qTopic.trim() || 'General',
      difficulty: qDiff,
      questionType: qType,
      year: qYear.trim() ? Number(qYear.trim()) : undefined,
      reviewStatus: qPublished ? 'approved' : qReviewStatus,
      stem: qStem.trim() || 'Question preview stem',
      passage: qPassage.trim() || undefined,
      options: cleanedOpts.length > 0 ? cleanedOpts : ['Option A', 'Option B'],
      correctIndex: Math.min(Math.max(0, cleanedOpts.length - 1), qCorrect),
      explanation: qExp.trim(),
      marks: Number(qMarks) || 2,
      isPublished: qPublished,
    });
  };

  const activeFiltersCount = Object.entries(filters).filter(
    ([key, val]) => key !== 'search' && val !== 'all',
  ).length + (filters.search.trim() ? 1 : 0);

  return (
    <div className="space-y-5">
      {/* Genuine Analytics KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">
        {[
          { label: 'Firestore Questions', value: analytics.total, tone: 'text-[#F5F2EA]' },
          { label: 'Published', value: analytics.published, tone: 'text-[#4EA87C]' },
          { label: 'Drafts', value: analytics.draft, tone: 'text-[#D9A44A]' },
          { label: 'Awaiting Review', value: analytics.awaitingReview, tone: 'text-[#E2C98E]' },
          { label: 'Active Server Pool', value: serverBankCount, tone: 'text-[#C5A15D]' },
        ].map((kpi) => (
          <div key={kpi.label} className="ve-obsidian-card rounded-2xl px-4 py-3.5">
            <p className="text-[11px] text-[#A6A198]">{kpi.label}</p>
            <p className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${kpi.tone}`}>
              {kpi.value}
            </p>
          </div>
        ))}
      </div>

      {/* Collapsible Distribution Charts (Genuine Data Only) */}
      {analytics.total > 0 && (
        <div className="ve-obsidian-card rounded-3xl p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-[#C5A15D]" />
              <h3 className="font-display text-sm font-semibold text-[#F5F2EA]">
                Question Bank Analytics (Live Records)
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowCharts((prev) => !prev)}
              className="text-xs text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
            >
              {showCharts ? 'Hide charts' : 'Show charts'}
            </button>
          </div>

          {showCharts && (
            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="rounded-2xl border border-white/[0.06] bg-[#121212] p-3.5">
                <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
                  By Examination Board
                </p>
                <div className="h-36">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={analytics.byBoard}>
                      <XAxis dataKey="name" tick={{ fill: '#A6A198', fontSize: 10 }} axisLine={false} tickLine={false} />
                      <YAxis allowDecimals={false} tick={{ fill: '#7D786F', fontSize: 10 }} axisLine={false} tickLine={false} width={24} />
                      <Tooltip
                        contentStyle={{ background: '#111111', border: '1px solid rgba(197,161,93,0.3)', borderRadius: 12, fontSize: 12 }}
                        itemStyle={{ color: '#E2C98E' }}
                      />
                      <Bar dataKey="count" fill="#C5A15D" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="rounded-2xl border border-white/[0.06] bg-[#121212] p-3.5">
                <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
                  By Subject (Top 6)
                </p>
                <div className="h-36">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={analytics.bySubject.slice(0, 6)}>
                      <XAxis dataKey="name" tick={{ fill: '#A6A198', fontSize: 9 }} axisLine={false} tickLine={false} />
                      <YAxis allowDecimals={false} tick={{ fill: '#7D786F', fontSize: 10 }} axisLine={false} tickLine={false} width={24} />
                      <Tooltip
                        contentStyle={{ background: '#111111', border: '1px solid rgba(197,161,93,0.3)', borderRadius: 12, fontSize: 12 }}
                        itemStyle={{ color: '#E2C98E' }}
                      />
                      <Bar dataKey="count" fill="#E2C98E" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="rounded-2xl border border-white/[0.06] bg-[#121212] p-3.5">
                <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
                  By Difficulty
                </p>
                <div className="h-36">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={analytics.byDifficulty}>
                      <XAxis dataKey="name" tick={{ fill: '#A6A198', fontSize: 10 }} axisLine={false} tickLine={false} />
                      <YAxis allowDecimals={false} tick={{ fill: '#7D786F', fontSize: 10 }} axisLine={false} tickLine={false} width={24} />
                      <Tooltip
                        contentStyle={{ background: '#111111', border: '1px solid rgba(197,161,93,0.3)', borderRadius: 12, fontSize: 12 }}
                        itemStyle={{ color: '#A8E0C2' }}
                      />
                      <Bar dataKey="count" fill="#4EA87C" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Sub-navigation Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex flex-wrap rounded-full border border-white/[0.09] bg-[#141414] p-1">
          <button
            type="button"
            onClick={() => setSubTab('library')}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${
              subTab === 'library' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'
            }`}
          >
            Library ({questions.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('editor')}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${
              subTab === 'editor' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'
            }`}
          >
            <Plus className="h-3.5 w-3.5" /> {editingQId ? 'Edit Question' : 'New Question'}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('import')}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${
              subTab === 'import' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'
            }`}
          >
            <Upload className="h-3.5 w-3.5" /> Bulk Import
          </button>
        </div>

        {subTab === 'library' && activeFiltersCount > 0 && (
          <button
            type="button"
            onClick={() => setFilters(DEFAULT_QUESTION_FILTERS)}
            className="inline-flex items-center gap-1.5 text-xs text-[#E2C98E] hover:underline cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Reset filters ({activeFiltersCount})
          </button>
        )}
      </div>

      {/* TAB 1: QUESTION LIBRARY & ADVANCED FILTERING */}
      {subTab === 'library' && (
        <div className="space-y-4">
          <div className="ve-obsidian-card rounded-3xl p-4 sm:p-5 space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-[#A6A198]" />
              <input
                value={filters.search}
                onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
                placeholder="Search by ID, stem, passage, subject, topic, or board..."
                className="w-full ve-input rounded-full py-2 pl-10 pr-4 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
              <select
                value={filters.examBoard}
                onChange={(e) => setFilters((prev) => ({ ...prev, examBoard: e.target.value }))}
                className="ve-input rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="all" className="bg-[#111111]">All Boards</option>
                {QUESTION_BOARDS.map((b) => (
                  <option key={b} value={b} className="bg-[#111111]">{b}</option>
                ))}
              </select>

              <select
                value={filters.subject}
                onChange={(e) => setFilters((prev) => ({ ...prev, subject: e.target.value, topic: 'all' }))}
                className="ve-input rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="all" className="bg-[#111111]">All Subjects</option>
                {subjectChoices.map((s) => (
                  <option key={s} value={s} className="bg-[#111111]">{s}</option>
                ))}
              </select>

              <select
                value={filters.topic}
                onChange={(e) => setFilters((prev) => ({ ...prev, topic: e.target.value }))}
                className="ve-input rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="all" className="bg-[#111111]">All Topics</option>
                {topicChoices.map((t) => (
                  <option key={t} value={t} className="bg-[#111111]">{t}</option>
                ))}
              </select>

              <select
                value={filters.difficulty}
                onChange={(e) => setFilters((prev) => ({ ...prev, difficulty: e.target.value }))}
                className="ve-input rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="all" className="bg-[#111111]">All Difficulty</option>
                {QUESTION_DIFFICULTIES.map((d) => (
                  <option key={d} value={d} className="bg-[#111111]">{d}</option>
                ))}
              </select>

              <select
                value={filters.status}
                onChange={(e) =>
                  setFilters((prev) => ({
                    ...prev,
                    status: e.target.value as QuestionFilterState['status'],
                  }))
                }
                className="ve-input rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="all" className="bg-[#111111]">All Status</option>
                <option value="published" className="bg-[#111111]">Published</option>
                <option value="draft" className="bg-[#111111]">Drafts</option>
                <option value="pending_review" className="bg-[#111111]">Awaiting Review</option>
              </select>

              <select
                value={filters.programmeId}
                onChange={(e) => setFilters((prev) => ({ ...prev, programmeId: e.target.value }))}
                className="ve-input rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="all" className="bg-[#111111]">All Programmes</option>
                {programmes.map((p) => (
                  <option key={p.id} value={p.id} className="bg-[#111111]">{p.name}</option>
                ))}
              </select>

              <select
                value={filters.year}
                onChange={(e) => setFilters((prev) => ({ ...prev, year: e.target.value }))}
                className="ve-input rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="all" className="bg-[#111111]">All Years</option>
                {yearChoices.map((y) => (
                  <option key={y} value={String(y)} className="bg-[#111111]">{y}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Desktop Obsidian Table */}
          <div className="hidden overflow-x-auto rounded-3xl border border-white/[0.07] bg-[#0F0F0F] md:block">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/[0.07] bg-[#141414] font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
                <tr>
                  <th className="px-4 py-3">Board / Year</th>
                  <th className="px-4 py-3">Subject & Topic</th>
                  <th className="px-4 py-3">Question</th>
                  <th className="px-4 py-3">Level</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {filteredQuestions.map((q) => {
                  const isPub = q.isPublished !== false;
                  const review = inferReviewStatus(q);
                  return (
                    <tr key={q.id} className="transition-colors hover:bg-white/[0.02]">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <p className="font-mono font-semibold text-[#E2C98E]">{q.examBoard || 'JAMB'}</p>
                        <p className="font-mono text-[10px] text-[#7D786F]">{q.year || '—'}</p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-[#F5F2EA]">{q.subject}</p>
                        <p className="text-[11px] text-[#7D786F]">{q.topic}</p>
                      </td>
                      <td className="max-w-md px-4 py-3">
                        <p className="line-clamp-2 font-medium text-[#D8D1C2]">{q.stem}</p>
                        <p className="mt-0.5 font-mono text-[10px] text-[#7D786F]">
                          {QUESTION_TYPE_LABELS[q.questionType || (q.passage ? 'comprehension' : 'multiple_choice')]} · {q.options.length} opts · {q.marks}m
                          {q.passage ? ' · Passage attached' : ''}
                        </p>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] uppercase text-[#A6A198] whitespace-nowrap">
                        {q.difficulty}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 font-mono text-[10px] uppercase ${
                            isPub
                              ? 'text-[#4EA87C]'
                              : review === 'pending_review'
                                ? 'text-[#E2C98E]'
                                : 'text-[#D9A44A]'
                          }`}
                        >
                          {isPub ? 'Published' : REVIEW_STATUS_LABELS[review]}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            aria-label="Preview question"
                            title="Preview question"
                            onClick={() => {
                              setRevealAnswerInPreview(false);
                              setPreviewQ(q);
                            }}
                            className="rounded-lg p-1.5 text-[#A6A198] hover:bg-white/[0.06] hover:text-[#E2C98E] cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="Edit question"
                            title="Edit question"
                            onClick={() => loadForEdit(q)}
                            className="rounded-lg p-1.5 text-[#A6A198] hover:bg-white/[0.06] hover:text-[#F5F2EA] cursor-pointer"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="Duplicate question"
                            title="Duplicate as draft"
                            onClick={() => void duplicateQuestion(q)}
                            className="rounded-lg p-1.5 text-[#A6A198] hover:bg-white/[0.06] hover:text-[#E2C98E] cursor-pointer"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={isPub ? 'Unpublish question' : 'Publish question'}
                            title={isPub ? 'Unpublish question' : 'Publish question'}
                            onClick={() => void togglePublish(q)}
                            className={`rounded-lg p-1.5 hover:bg-white/[0.06] cursor-pointer ${
                              isPub ? 'text-[#4EA87C]' : 'text-[#D9A44A]'
                            }`}
                          >
                            {isPub ? <EyeOff className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                          </button>
                          <button
                            type="button"
                            aria-label="Delete question"
                            title="Delete question"
                            onClick={() => void handleDelete(q)}
                            className="rounded-lg p-1.5 text-[#7D786F] hover:bg-white/[0.06] hover:text-[#D66363] cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Responsive Cards */}
          <div className="space-y-3 md:hidden">
            {filteredQuestions.map((q) => {
              const isPub = q.isPublished !== false;
              return (
                <div key={q.id} className="ve-obsidian-card rounded-2xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase">
                    <span className="text-[#E2C98E]">
                      {q.examBoard || 'JAMB'} {q.year ? `· ${q.year}` : ''} · {q.difficulty}
                    </span>
                    <span className={isPub ? 'text-[#4EA87C]' : 'text-[#D9A44A]'}>
                      {isPub ? 'Published' : 'Draft'}
                    </span>
                  </div>
                  <p className="text-xs text-[#A6A198]">{q.subject} · {q.topic}</p>
                  <p className="text-sm font-medium text-[#F5F2EA]">{q.stem}</p>
                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-white/[0.06] pt-2.5">
                    <button type="button" onClick={() => { setRevealAnswerInPreview(false); setPreviewQ(q); }} className="text-xs text-[#E2C98E] cursor-pointer">Preview</button>
                    <button type="button" onClick={() => loadForEdit(q)} className="text-xs text-[#F5F2EA] cursor-pointer">Edit</button>
                    <button type="button" onClick={() => void duplicateQuestion(q)} className="text-xs text-[#A6A198] cursor-pointer">Duplicate</button>
                    <button type="button" onClick={() => void togglePublish(q)} className="text-xs text-[#4EA87C] cursor-pointer">{isPub ? 'Unpublish' : 'Publish'}</button>
                    <button type="button" onClick={() => void handleDelete(q)} className="text-xs text-[#D66363] cursor-pointer">Delete</button>
                  </div>
                </div>
              );
            })}
          </div>

          {filteredQuestions.length === 0 && (
            <div className="ve-obsidian-panel rounded-3xl p-8 text-center space-y-2">
              <p className="text-sm font-medium text-[#F5F2EA]">
                {questions.length === 0
                  ? 'No custom Firestore questions yet.'
                  : 'No questions match your active filters.'}
              </p>
              <p className="text-xs text-[#A6A198]">
                {questions.length === 0
                  ? `The authoritative built-in server bank (${serverBankCount} questions) remains active. Add questions manually or use Bulk Import (CSV/JSON).`
                  : 'Try clearing one or more filter criteria above.'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: CREATE / EDIT QUESTION FORM */}
      {subTab === 'editor' && (
        <div className="ve-obsidian-card rounded-3xl p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-semibold text-[#F5F2EA]">
                {editingQId ? 'Edit Question' : 'Create Question'}
              </h2>
              <p className="text-xs text-[#A6A198]">
                Full academic classification with preview-before-publish verification.
              </p>
            </div>
            {editingQId && (
              <button
                type="button"
                onClick={resetEditor}
                className="text-xs text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
              >
                Start Fresh
              </button>
            )}
          </div>

          <form className="mt-5 space-y-4" onSubmit={(e) => void handleSaveEditor(e)}>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <label className="text-[10px] font-mono uppercase text-[#A6A198]">
                Exam Board
                <select
                  value={qBoard}
                  onChange={(e) => setQBoard(e.target.value as ExamBoard)}
                  className="mt-1 w-full ve-input rounded-xl px-3 py-2 text-xs"
                >
                  {QUESTION_BOARDS.map((b) => (
                    <option key={b} value={b} className="bg-[#111111]">{b}</option>
                  ))}
                </select>
              </label>

              <label className="text-[10px] font-mono uppercase text-[#A6A198]">
                Programme
                <select
                  value={qProgId}
                  onChange={(e) => setQProgId(e.target.value)}
                  className="mt-1 w-full ve-input rounded-xl px-3 py-2 text-xs"
                >
                  {programmes.map((p) => (
                    <option key={p.id} value={p.id} className="bg-[#111111]">{p.name}</option>
                  ))}
                </select>
              </label>

              <label className="text-[10px] font-mono uppercase text-[#A6A198]">
                Question Type
                <select
                  value={qType}
                  onChange={(e) => {
                    const nextType = e.target.value as QuestionType;
                    setQType(nextType);
                    if (nextType === 'true_false' && qOpts.every((o) => !o.trim())) {
                      setQOpts(['True', 'False']);
                      setQCorrect(0);
                    }
                  }}
                  className="mt-1 w-full ve-input rounded-xl px-3 py-2 text-xs"
                >
                  {QUESTION_TYPES.map((t) => (
                    <option key={t} value={t} className="bg-[#111111]">{QUESTION_TYPE_LABELS[t]}</option>
                  ))}
                </select>
              </label>

              <label className="text-[10px] font-mono uppercase text-[#A6A198]">
                Difficulty
                <select
                  value={qDiff}
                  onChange={(e) => setQDiff(e.target.value as 'easy' | 'medium' | 'hard')}
                  className="mt-1 w-full ve-input rounded-xl px-3 py-2 text-xs"
                >
                  {QUESTION_DIFFICULTIES.map((d) => (
                    <option key={d} value={d} className="bg-[#111111]">{d}</option>
                  ))}
                </select>
              </label>

              <label className="text-[10px] font-mono uppercase text-[#A6A198]">
                Exam Year
                <input
                  type="number"
                  min={1970}
                  max={2030}
                  value={qYear}
                  onChange={(e) => setQYear(e.target.value)}
                  placeholder="Optional"
                  className="mt-1 w-full ve-input rounded-xl px-3 py-2 text-xs font-mono"
                />
              </label>

              <label className="text-[10px] font-mono uppercase text-[#A6A198]">
                Marks
                <input
                  type="number"
                  step="0.5"
                  min={0.5}
                  max={20}
                  value={qMarks}
                  onChange={(e) => setQMarks(Number(e.target.value))}
                  className="mt-1 w-full ve-input rounded-xl px-3 py-2 text-xs font-mono"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                value={qSubject}
                onChange={(e) => setQSubject(e.target.value)}
                placeholder="Subject (e.g. Mathematics, Physics, Use of English)"
                className="ve-input rounded-xl px-3.5 py-2.5 text-sm"
              />
              <input
                value={qTopic}
                onChange={(e) => setQTopic(e.target.value)}
                placeholder="Topic (e.g. Quadratic Equations, Optics)"
                className="ve-input rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>

            <textarea
              value={qPassage}
              onChange={(e) => setQPassage(e.target.value)}
              rows={2}
              placeholder="Comprehension passage or shared stimulus context (optional)"
              className="w-full ve-input rounded-xl px-3.5 py-2.5 text-xs"
            />

            <textarea
              value={qStem}
              onChange={(e) => setQStem(e.target.value)}
              rows={3}
              placeholder="Question stem"
              className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm"
            />

            <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-[#121212] p-4">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
                  Answer Options (select radio button for correct answer)
                </p>
                {qOpts.length < 5 && (
                  <button
                    type="button"
                    onClick={() => setQOpts((prev) => [...prev, ''])}
                    className="text-xs text-[#E2C98E] hover:underline cursor-pointer"
                  >
                    + Add option
                  </button>
                )}
              </div>
              {qOpts.map((opt, idx) => (
                <div key={idx} className="flex items-center gap-2.5">
                  <input
                    type="radio"
                    name="qbCorrectOpt"
                    checked={qCorrect === idx}
                    onChange={() => setQCorrect(idx)}
                    className="accent-[#C5A15D]"
                  />
                  <span className="w-4 font-mono text-xs text-[#C5A15D]">
                    {String.fromCharCode(65 + idx)}
                  </span>
                  <input
                    value={opt}
                    onChange={(e) =>
                      setQOpts((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                    }
                    placeholder={`Option ${String.fromCharCode(65 + idx)}`}
                    className="flex-1 ve-input rounded-xl px-3 py-2 text-sm"
                  />
                  {qOpts.length > 2 && (
                    <button
                      type="button"
                      onClick={() => {
                        setQOpts((prev) => prev.filter((_, i) => i !== idx));
                        setQCorrect((prev) => Math.max(0, prev >= idx ? prev - 1 : prev));
                      }}
                      className="p-1 text-[#7D786F] hover:text-[#D66363] cursor-pointer"
                      aria-label="Remove option"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <textarea
              value={qExp}
              onChange={(e) => setQExp(e.target.value)}
              rows={2}
              placeholder="Worked explanation (protected server-side; revealed only after grading when explanations are enabled)"
              className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm"
            />

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#141414] px-4 py-3 text-xs">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-2 text-[#D8D1C2] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={qPublished}
                    onChange={(e) => {
                      setQPublished(e.target.checked);
                      if (e.target.checked) setQReviewStatus('approved');
                    }}
                    className="accent-[#4EA87C]"
                  />
                  Publish to active question bank
                </label>
                {!qPublished && (
                  <label className="inline-flex items-center gap-2 text-[#A6A198]">
                    Review status:
                    <select
                      value={qReviewStatus}
                      onChange={(e) => setQReviewStatus(e.target.value as QuestionReviewStatus)}
                      className="ve-input rounded-lg px-2 py-1 text-xs"
                    >
                      {QUESTION_REVIEW_STATUSES.map((st) => (
                        <option key={st} value={st} className="bg-[#111111]">
                          {REVIEW_STATUS_LABELS[st]}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={openEditorPreview}
                  className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  <Eye className="h-3.5 w-3.5 text-[#C5A15D]" /> Preview
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="ve-btn-gold inline-flex items-center gap-1.5 rounded-full px-6 py-2 text-sm font-semibold disabled:opacity-60 cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                  {saving ? 'Saving...' : editingQId ? 'Update Question' : qPublished ? 'Publish Question' : 'Save Draft'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* TAB 3: BULK CSV / JSON IMPORT */}
      {subTab === 'import' && (
        <QuestionImportPanel
          actor={actor}
          programmes={programmes}
          existingQuestions={questions}
          onFlash={onFlash}
          onSyncQuestions={onSyncQuestions}
          onCommitted={() => {
            onRefresh();
          }}
        />
      )}

      {/* QUESTION PREVIEW MODAL */}
      {previewQ && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md"
          onClick={() => setPreviewQ(null)}
        >
          <div
            className="w-full max-w-2xl rounded-3xl border border-white/[0.12] bg-[#0D0D0D] p-5 shadow-2xl sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">
                  {previewQ.examBoard || 'JAMB'} {previewQ.year ? `· ${previewQ.year}` : ''} · {previewQ.subject} · {previewQ.topic} · {previewQ.difficulty} · {previewQ.marks}m
                </p>
                <h3 className="mt-1 font-display text-base font-semibold text-[#F5F2EA]">
                  Question Preview ({previewQ.isPublished !== false ? 'Published' : 'Draft'})
                </h3>
              </div>
              <button
                type="button"
                aria-label="Close preview"
                onClick={() => setPreviewQ(null)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/[0.12] text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {previewQ.passage && (
              <div className="rounded-2xl border border-white/[0.08] bg-[#141414] p-4 text-xs leading-relaxed italic text-[#D8D1C2]">
                {previewQ.passage}
              </div>
            )}

            <p className="text-sm font-medium leading-relaxed text-[#F5F2EA]">{previewQ.stem}</p>

            <div className="space-y-2">
              {previewQ.options.map((opt, idx) => {
                const isCorrect = idx === previewQ.correctIndex;
                return (
                  <div
                    key={idx}
                    className={`rounded-xl border px-4 py-2.5 text-sm ${
                      revealAnswerInPreview && isCorrect
                        ? 'border-[#4EA87C]/55 bg-[#12241A] text-[#E6F8EE]'
                        : 'border-white/[0.08] bg-[#141414] text-[#D8D1C2]'
                    }`}
                  >
                    <span className="mr-2.5 font-mono text-xs text-[#C5A15D]">
                      {String.fromCharCode(65 + idx)}.
                    </span>
                    {opt}
                    {revealAnswerInPreview && isCorrect && (
                      <span className="ml-2 font-mono text-[10px] uppercase text-[#4EA87C]">
                        Correct Answer
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] pt-3">
              <button
                type="button"
                onClick={() => setRevealAnswerInPreview((prev) => !prev)}
                className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium cursor-pointer"
              >
                {revealAnswerInPreview ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5 text-[#C5A15D]" />}
                {revealAnswerInPreview ? 'Hide Staff Answer Key' : 'Reveal Staff Answer Key'}
              </button>
              <span className="font-mono text-[10px] text-[#7D786F]">
                Students never receive answers prior to grading.
              </span>
            </div>

            {revealAnswerInPreview && previewQ.explanation && (
              <div className="rounded-2xl border border-[#C5A15D]/25 bg-[#17140E] p-3.5 text-xs text-[#D8D1C2]">
                <p className="mb-1 font-mono text-[10px] uppercase text-[#C5A15D]">Explanation</p>
                {previewQ.explanation}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
