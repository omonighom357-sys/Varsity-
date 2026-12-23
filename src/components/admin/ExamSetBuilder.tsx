import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  ListChecks,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { cleanId, logAudit, saveExamination } from '../../lib/db';
import { getAuthHeaders } from '../../lib/firebase';
import { QUESTION_BOARDS, QUESTION_DIFFICULTIES } from '../../lib/questionBankUtils';
import type {
  Examination,
  PlanTier,
  Programme,
  PublicQuestion,
  QuestionBankItem,
  UserProfile,
} from '../../types';

export interface ServerCatalogEntry {
  id: string;
  examBoard?: string;
  programmeId?: string;
  subject: string;
  topic: string;
  difficulty: 'easy' | 'medium' | 'hard';
  questionType?: string;
  year?: number;
  reviewStatus?: string;
  isPublished?: boolean;
  stemPreview: string;
  marks: number;
}

interface PaperPreviewPayload {
  examId: string;
  title: string;
  subject: string;
  durationMinutes: number;
  questionCount: number;
  configuredQuestionCount: number;
  totalMarks: number;
  negativeMarking: boolean;
  randomize: boolean;
  showExplanations: boolean;
  missingQuestionIds: string[];
  questions: Array<PublicQuestion & { examBoard?: string; year?: number }>;
}

export const ExamSetBuilder: React.FC<{
  actor: UserProfile;
  programmes: Programme[];
  exams: Examination[];
  questions: QuestionBankItem[];
  serverCatalog: ServerCatalogEntry[];
  onFlash: (msg: string) => void;
  onRefreshCatalog: () => void;
}> = ({ actor, programmes, exams, questions, serverCatalog, onFlash, onRefreshCatalog }) => {
  const [editingExamId, setEditingExamId] = useState<string | null>(null);
  const [examTitle, setExamTitle] = useState('');
  const [examProgId, setExamProgId] = useState(programmes[0]?.id || 'jamb-utme');
  const [examSubject, setExamSubject] = useState('Mathematics');
  const [examType, setExamType] = useState<'mock' | 'practice'>('mock');
  const [examDur, setExamDur] = useState(20);
  const [examCount, setExamCount] = useState(8);
  const [examMarks, setExamMarks] = useState(2);
  const [examNegMarking, setExamNegMarking] = useState(false);
  const [examRandomize, setExamRandomize] = useState(true);
  const [examShowExpl, setExamShowExpl] = useState(true);
  const [examPlan, setExamPlan] = useState<PlanTier>('free');
  const [examPublished, setExamPublished] = useState(true);
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);

  // Multi-facet picker filters
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerBoard, setPickerBoard] = useState('all');
  const [pickerSubject, setPickerSubject] = useState('all');
  const [pickerTopic, setPickerTopic] = useState('all');
  const [pickerDiff, setPickerDiff] = useState('all');

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<PaperPreviewPayload | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const combinedCatalog = useMemo(() => {
    const byId = new Map<string, ServerCatalogEntry>();
    for (const item of serverCatalog) byId.set(item.id, item);
    for (const q of questions) {
      byId.set(q.id, {
        id: q.id,
        examBoard: q.examBoard || 'JAMB',
        programmeId: q.programmeId,
        subject: q.subject,
        topic: q.topic,
        difficulty: q.difficulty,
        questionType: q.questionType || (q.passage ? 'comprehension' : 'multiple_choice'),
        year: q.year,
        reviewStatus: q.reviewStatus || (q.isPublished === false ? 'draft' : 'approved'),
        isPublished: q.isPublished !== false,
        stemPreview: q.stem.slice(0, 140),
        marks: q.marks,
      });
    }
    return Array.from(byId.values());
  }, [serverCatalog, questions]);

  const subjectOptions = useMemo(
    () => Array.from(new Set(combinedCatalog.map((i) => i.subject))).sort(),
    [combinedCatalog],
  );
  const topicOptions = useMemo(
    () =>
      Array.from(
        new Set(
          combinedCatalog
            .filter((i) => pickerSubject === 'all' || i.subject === pickerSubject)
            .map((i) => i.topic),
        ),
      ).sort(),
    [combinedCatalog, pickerSubject],
  );

  const filteredPool = useMemo(() => {
    const query = pickerSearch.trim().toLowerCase();
    return combinedCatalog.filter((item) => {
      if (item.isPublished === false || item.reviewStatus === 'pending_review') return false;
      if (pickerBoard !== 'all' && (item.examBoard || 'JAMB') !== pickerBoard) return false;
      if (pickerSubject !== 'all' && item.subject !== pickerSubject) return false;
      if (pickerTopic !== 'all' && item.topic !== pickerTopic) return false;
      if (pickerDiff !== 'all' && item.difficulty !== pickerDiff) return false;
      if (query) {
        return `${item.id} ${item.examBoard || ''} ${item.subject} ${item.topic} ${item.stemPreview}`
          .toLowerCase()
          .includes(query);
      }
      return true;
    });
  }, [combinedCatalog, pickerSearch, pickerBoard, pickerSubject, pickerTopic, pickerDiff]);

  const catalogById = useMemo(
    () => new Map(combinedCatalog.map((item) => [item.id, item])),
    [combinedCatalog],
  );

  const resetExamForm = () => {
    setEditingExamId(null);
    setExamTitle('');
    setExamProgId(programmes[0]?.id || 'jamb-utme');
    setExamSubject('Mathematics');
    setExamType('mock');
    setExamDur(20);
    setExamCount(8);
    setExamMarks(2);
    setExamNegMarking(false);
    setExamRandomize(true);
    setExamShowExpl(true);
    setExamPlan('free');
    setExamPublished(true);
    setSelectedQuestionIds([]);
  };

  const loadExamIntoForm = (ex: Examination) => {
    setEditingExamId(ex.id);
    setExamTitle(ex.title);
    setExamProgId(ex.programmeId || programmes[0]?.id || 'jamb-utme');
    setExamSubject(ex.subject);
    setExamType(ex.examType);
    setExamDur(ex.durationMinutes);
    setExamCount(ex.questionCount);
    setExamMarks(ex.marksPerQuestion || 2);
    setExamNegMarking(Boolean(ex.negativeMarking));
    setExamRandomize(Boolean(ex.randomize));
    setExamShowExpl(ex.showExplanations !== false);
    setExamPlan(ex.requiredPlan ?? 'free');
    setExamPublished(ex.isPublished !== false);
    setSelectedQuestionIds(Array.isArray(ex.questionIds) ? ex.questionIds : []);
  };

  const toggleQuestionPin = (id: string) => {
    setSelectedQuestionIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const movePinned = (idx: number, direction: -1 | 1) => {
    const swapIdx = idx + direction;
    if (swapIdx < 0 || swapIdx >= selectedQuestionIds.length) return;
    setSelectedQuestionIds((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(swapIdx, 0, item);
      return next;
    });
  };

  const autoAssignMatching = () => {
    const target = Math.max(1, Math.min(filteredPool.length, examCount));
    if (target === 0 || filteredPool.length === 0) {
      onFlash('No published questions match your current picker filters.');
      return;
    }
    const nextIds = filteredPool.slice(0, target).map((item) => item.id);
    setSelectedQuestionIds(nextIds);
    onFlash(`Assigned ${nextIds.length} matching question(s) to this examination set.`);
  };

  const openPaperPreview = async (payload: {
    id: string;
    title: string;
    subject: string;
    examType: 'mock' | 'practice';
    questionCount: number;
    durationMinutes: number;
    marksPerQuestion: number;
    negativeMarking: boolean;
    randomize: boolean;
    showExplanations: boolean;
    questionIds?: string[];
  }) => {
    setPreviewOpen(true);
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewData(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/questions/preview-paper', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Unable to generate paper preview.');
      }
      setPreviewData((await res.json()) as PaperPreviewPayload);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Unable to preview paper.');
    } finally {
      setPreviewLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Examination Set Builder Form */}
      <div className="ve-obsidian-card rounded-3xl p-5 sm:p-6 lg:col-span-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F5F2EA]">
              {editingExamId ? 'Edit Examination Set' : 'Examination Set Builder'}
            </h2>
            <p className="text-[11px] text-[#A6A198]">
              Assign questions manually, auto-fill from filters, or use dynamic subject pooling.
            </p>
          </div>
          {editingExamId && (
            <button
              type="button"
              onClick={resetExamForm}
              className="text-xs text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
            >
              Cancel edit
            </button>
          )}
        </div>

        <form
          className="space-y-3.5"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!examTitle.trim()) return;
            const id = editingExamId || cleanId('exam');
            await saveExamination({
              id,
              title: examTitle.trim(),
              programmeId: examProgId || programmes[0]?.id || 'jamb-utme',
              subject: examSubject.trim() || 'General',
              examType,
              questionCount: Math.max(1, Math.min(200, examCount)),
              durationMinutes: Math.max(1, Math.min(360, examDur)),
              marksPerQuestion: Math.max(0.5, Math.min(20, examMarks)),
              negativeMarking: examNegMarking,
              randomize: examRandomize,
              showExplanations: examShowExpl,
              questionIds: selectedQuestionIds.length > 0 ? selectedQuestionIds : undefined,
              requiredPlan: examPlan,
              isPublished: examPublished,
            });
            await logAudit({
              actorId: actor.uid,
              actorEmail: actor.email,
              action: editingExamId ? 'EXAM_UPDATED' : 'EXAM_PUBLISHED',
              targetType: 'examination',
              targetId: id,
              summary: `${editingExamId ? 'Updated' : 'Created'} exam "${examTitle.trim()}" (${selectedQuestionIds.length > 0 ? `${selectedQuestionIds.length} pinned` : 'dynamic'}, ${examPlan}, ${examPublished ? 'published' : 'draft'})`,
            });
            resetExamForm();
            onFlash(editingExamId ? 'Examination configuration updated.' : 'Examination set saved.');
            onRefreshCatalog();
          }}
        >
          <input
            value={examTitle}
            onChange={(e) => setExamTitle(e.target.value)}
            placeholder="Examination title (e.g. JAMB Mathematics Grand Mock)"
            className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm"
          />

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <select
              value={examProgId}
              onChange={(e) => setExamProgId(e.target.value)}
              className="ve-input rounded-xl px-3.5 py-2.5 text-sm"
            >
              {(programmes.length > 0
                ? programmes
                : [{ id: 'jamb-utme', name: 'JAMB UTME' }]
              ).map((p) => (
                <option key={p.id} value={p.id} className="bg-[#111111]">{p.name}</option>
              ))}
            </select>
            <input
              value={examSubject}
              onChange={(e) => setExamSubject(e.target.value)}
              placeholder="Subject (or Multi-Subject)"
              className="ve-input rounded-xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <select
              value={examType}
              onChange={(e) => setExamType(e.target.value as 'mock' | 'practice')}
              className="ve-input rounded-xl px-3 py-2 text-xs"
            >
              <option value="mock" className="bg-[#111111]">Timed Mock</option>
              <option value="practice" className="bg-[#111111]">Practice Drill</option>
            </select>
            <select
              value={examPlan}
              onChange={(e) => setExamPlan(e.target.value as PlanTier)}
              className="ve-input rounded-xl px-3 py-2 text-xs"
            >
              <option value="free" className="bg-[#111111]">Free Tier</option>
              <option value="starter" className="bg-[#111111]">Starter Plan</option>
              <option value="standard" className="bg-[#111111]">Standard Plan</option>
              <option value="pro" className="bg-[#111111]">Pro / Annual</option>
            </select>
            <label className="text-[10px] font-mono uppercase text-[#A6A198]">
              Questions
              <input
                type="number"
                min={1}
                max={180}
                value={examCount}
                onChange={(e) => setExamCount(Number(e.target.value))}
                className="mt-0.5 w-full ve-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
              />
            </label>
            <label className="text-[10px] font-mono uppercase text-[#A6A198]">
              Minutes
              <input
                type="number"
                min={1}
                max={360}
                value={examDur}
                onChange={(e) => setExamDur(Number(e.target.value))}
                className="mt-0.5 w-full ve-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.08] bg-[#141414] p-3 text-xs text-[#D8D1C2] sm:grid-cols-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={examRandomize} onChange={(e) => setExamRandomize(e.target.checked)} className="accent-[#C5A15D]" />
              Randomise
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={examNegMarking} onChange={(e) => setExamNegMarking(e.target.checked)} className="accent-[#C5A15D]" />
              Neg. mark (-0.5)
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={examShowExpl} onChange={(e) => setExamShowExpl(e.target.checked)} className="accent-[#C5A15D]" />
              Explanations
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={examPublished} onChange={(e) => setExamPublished(e.target.checked)} className="accent-[#4EA87C]" />
              Published
            </label>
            <label className="col-span-2 flex items-center gap-2 text-[11px] text-[#A6A198]">
              Marks / Q:
              <input
                type="number"
                step="0.5"
                min={0.5}
                max={20}
                value={examMarks}
                onChange={(e) => setExamMarks(Number(e.target.value))}
                className="w-20 ve-input rounded-lg px-2 py-1 text-xs font-mono"
              />
            </label>
          </div>

          {/* Multi-filter Question Picker */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#121212] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#F5F2EA]">
                <ListChecks className="h-3.5 w-3.5 text-[#C5A15D]" />
                Select Questions ({selectedQuestionIds.length} assigned)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={autoAssignMatching}
                  className="inline-flex items-center gap-1 rounded-full border border-[#C5A15D]/35 bg-[#C5A15D]/12 px-2.5 py-1 font-mono text-[10px] text-[#E2C98E] hover:bg-[#C5A15D]/20 cursor-pointer"
                >
                  <Sparkles className="h-3 w-3" /> Auto-fill {examCount}
                </button>
                {selectedQuestionIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedQuestionIds([])}
                    className="text-[11px] text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <select
                value={pickerBoard}
                onChange={(e) => setPickerBoard(e.target.value)}
                className="ve-input rounded-lg px-2 py-1.5 text-[11px]"
              >
                <option value="all" className="bg-[#111111]">All Boards</option>
                {QUESTION_BOARDS.map((b) => (
                  <option key={b} value={b} className="bg-[#111111]">{b}</option>
                ))}
              </select>
              <select
                value={pickerSubject}
                onChange={(e) => {
                  setPickerSubject(e.target.value);
                  setPickerTopic('all');
                }}
                className="ve-input rounded-lg px-2 py-1.5 text-[11px]"
              >
                <option value="all" className="bg-[#111111]">All Subjects</option>
                {subjectOptions.map((s) => (
                  <option key={s} value={s} className="bg-[#111111]">{s}</option>
                ))}
              </select>
              <select
                value={pickerTopic}
                onChange={(e) => setPickerTopic(e.target.value)}
                className="ve-input rounded-lg px-2 py-1.5 text-[11px]"
              >
                <option value="all" className="bg-[#111111]">All Topics</option>
                {topicOptions.map((t) => (
                  <option key={t} value={t} className="bg-[#111111]">{t}</option>
                ))}
              </select>
              <select
                value={pickerDiff}
                onChange={(e) => setPickerDiff(e.target.value)}
                className="ve-input rounded-lg px-2 py-1.5 text-[11px]"
              >
                <option value="all" className="bg-[#111111]">Any Difficulty</option>
                {QUESTION_DIFFICULTIES.map((d) => (
                  <option key={d} value={d} className="bg-[#111111]">{d}</option>
                ))}
              </select>
            </div>

            <input
              value={pickerSearch}
              onChange={(e) => setPickerSearch(e.target.value)}
              placeholder="Search published question IDs or stems..."
              className="w-full ve-input rounded-lg px-3 py-1.5 text-xs"
            />

            <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
              {filteredPool.map((item) => {
                const checked = selectedQuestionIds.includes(item.id);
                return (
                  <label
                    key={item.id}
                    className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] cursor-pointer transition-colors ${
                      checked
                        ? 'border-[#C5A15D]/55 bg-[#C5A15D]/12 text-[#F5F2EA]'
                        : 'border-white/[0.05] text-[#A6A198] hover:bg-white/[0.03]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleQuestionPin(item.id)}
                      className="mt-0.5 accent-[#C5A15D]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[#E2C98E]">
                        <span>{item.id}</span>
                        <span className="text-[#7D786F]">· {item.examBoard || 'JAMB'}</span>
                        <span className="text-[#A6A198]">· {item.subject} / {item.topic}</span>
                        <span className="text-[#7D786F]">· {item.difficulty}</span>
                        {item.year && <span className="text-[#7D786F]">· {item.year}</span>}
                      </div>
                      <p className="mt-0.5 truncate text-[#D8D1C2]">{item.stemPreview}</p>
                    </div>
                  </label>
                );
              })}
              {filteredPool.length === 0 && (
                <p className="py-4 text-center text-[11px] text-[#7D786F]">
                  No published questions match your filter criteria.
                </p>
              )}
            </div>

            {selectedQuestionIds.length > 0 && (
              <div className="border-t border-white/[0.06] pt-2.5 space-y-1.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
                  Assigned Order ({selectedQuestionIds.length})
                </p>
                <div className="max-h-28 space-y-1 overflow-y-auto pr-1">
                  {selectedQuestionIds.map((id, idx) => {
                    const meta = catalogById.get(id);
                    return (
                      <div
                        key={id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[#191919] px-2.5 py-1 text-[11px]"
                      >
                        <span className="min-w-0 truncate text-[#D8D1C2]">
                          <span className="font-mono text-[#E2C98E]">#{idx + 1}</span> {id}
                          {meta ? ` · ${meta.subject}` : ' (not in server bank)'}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => movePinned(idx, -1)}
                            className="p-0.5 text-[#A6A198] hover:text-[#F5F2EA] disabled:opacity-30 cursor-pointer"
                            aria-label="Move up"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === selectedQuestionIds.length - 1}
                            onClick={() => movePinned(idx, 1)}
                            className="p-0.5 text-[#A6A198] hover:text-[#F5F2EA] disabled:opacity-30 cursor-pointer"
                            aria-label="Move down"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleQuestionPin(id)}
                            className="p-0.5 text-[#A6A198] hover:text-[#D66363] cursor-pointer"
                            aria-label="Remove pinned question"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="submit"
              className="ve-btn-gold inline-flex flex-1 items-center justify-center gap-1.5 rounded-full py-2.5 text-sm font-semibold cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {editingExamId ? 'Save Changes' : 'Save Examination Set'}
            </button>
            <button
              type="button"
              onClick={() =>
                void openPaperPreview({
                  id: editingExamId || 'preview-draft',
                  title: examTitle.trim() || 'Draft Examination Paper',
                  subject: examSubject.trim() || 'General',
                  examType,
                  questionCount: Math.max(1, examCount),
                  durationMinutes: Math.max(1, examDur),
                  marksPerQuestion: Math.max(0.5, examMarks),
                  negativeMarking: examNegMarking,
                  randomize: examRandomize,
                  showExplanations: examShowExpl,
                  questionIds: selectedQuestionIds.length > 0 ? selectedQuestionIds : undefined,
                })
              }
              className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-2.5 text-xs font-medium cursor-pointer"
            >
              <Eye className="h-3.5 w-3.5 text-[#C5A15D]" /> Preview Paper
            </button>
          </div>
        </form>
      </div>

      {/* Existing Examinations List */}
      <div className="space-y-3 lg:col-span-6">
        {exams.map((ex) => (
          <div
            key={ex.id}
            className={`ve-obsidian-card flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5 ${
              editingExamId === ex.id ? 'border-[#C5A15D]/55 bg-[#191610]' : ''
            }`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-[#E2C98E]">
                <span>{ex.subject} · {ex.examType}</span>
                <span className="text-[#A6A198]">· {ex.requiredPlan || 'free'} tier</span>
              </div>
              <h3 className="mt-1 font-display text-base font-semibold text-[#F5F2EA]">{ex.title}</h3>
              <p className="mt-1 font-mono text-xs text-[#A6A198] tabular-nums">
                {ex.questionCount} questions · {ex.durationMinutes} min · {ex.marksPerQuestion} marks/Q
                {Array.isArray(ex.questionIds) && ex.questionIds.length > 0
                  ? ` · ${ex.questionIds.length} pinned`
                  : ' · dynamic pool'}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5 font-mono text-[10px]">
                {ex.randomize && (
                  <span className="rounded-full border border-white/[0.1] bg-[#191919] px-2.5 py-0.5 text-[#D8D1C2]">
                    Randomise
                  </span>
                )}
                {ex.negativeMarking && (
                  <span className="rounded-full border border-[#D9A44A]/40 bg-[#2A2112] px-2.5 py-0.5 text-[#F2D399]">
                    Neg. Mark (-0.5)
                  </span>
                )}
                {ex.showExplanations === false && (
                  <span className="rounded-full border border-white/[0.1] bg-[#191919] px-2.5 py-0.5 text-[#A6A198]">
                    Expl. Off
                  </span>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  void openPaperPreview({
                    id: ex.id,
                    title: ex.title,
                    subject: ex.subject,
                    examType: ex.examType,
                    questionCount: ex.questionCount,
                    durationMinutes: ex.durationMinutes,
                    marksPerQuestion: ex.marksPerQuestion || 2,
                    negativeMarking: Boolean(ex.negativeMarking),
                    randomize: Boolean(ex.randomize),
                    showExplanations: ex.showExplanations !== false,
                    questionIds: ex.questionIds,
                  })
                }
                className="inline-flex items-center gap-1 rounded-full border border-white/[0.1] bg-[#191919] px-3 py-1.5 text-xs text-[#E2C98E] hover:border-[#C5A15D]/50 cursor-pointer"
              >
                <Eye className="h-3.5 w-3.5" /> Preview
              </button>
              <button
                type="button"
                onClick={() => loadExamIntoForm(ex)}
                className="inline-flex items-center gap-1 rounded-full border border-white/[0.1] bg-[#191919] px-3 py-1.5 text-xs text-[#D8D1C2] hover:border-[#C5A15D]/50 hover:text-[#F5F2EA] cursor-pointer"
              >
                <Pencil className="h-3.5 w-3.5" /> Edit
              </button>
              <button
                type="button"
                onClick={async () => {
                  await saveExamination({
                    ...ex,
                    isPublished: !ex.isPublished,
                  });
                  onFlash(ex.isPublished ? 'Examination moved to draft.' : 'Examination published.');
                  onRefreshCatalog();
                }}
                className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 font-mono text-[11px] uppercase cursor-pointer ${
                  ex.isPublished
                    ? 'border-[#4EA87C]/35 bg-[#13261D] text-[#A8E0C2]'
                    : 'border-[#D9A44A]/35 bg-[#2A2112] text-[#F2D399]'
                }`}
              >
                {ex.isPublished ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                {ex.isPublished ? 'Published' : 'Draft'}
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Staff Paper Preview Modal */}
      {previewOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md"
          onClick={() => setPreviewOpen(false)}
        >
          <div
            className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-3xl border border-white/[0.12] bg-[#0D0D0D] p-5 shadow-2xl sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">
                  Student-Safe Paper Preview (Answers Stripped Server-Side)
                </p>
                <h3 className="mt-1 font-display text-lg font-semibold text-[#F5F2EA]">
                  {previewData?.title || examTitle || 'Examination Preview'}
                </h3>
              </div>
              <button
                type="button"
                aria-label="Close preview"
                onClick={() => setPreviewOpen(false)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/[0.12] text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {previewLoading && (
              <p className="py-10 text-center text-xs text-[#A6A198]">Generating server paper preview...</p>
            )}
            {previewError && (
              <p className="rounded-xl border border-[#D66363]/40 bg-[#231212] p-3 text-xs text-[#F2B3B3]">
                {previewError}
              </p>
            )}
            {previewData && (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-white/[0.07] bg-[#141414] px-3 py-2">
                    <p className="text-[10px] font-mono uppercase text-[#A6A198]">Resolved</p>
                    <p className="font-mono text-sm font-semibold text-[#F5F2EA]">
                      {previewData.questionCount} / {previewData.configuredQuestionCount}
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#141414] px-3 py-2">
                    <p className="text-[10px] font-mono uppercase text-[#A6A198]">Duration</p>
                    <p className="font-mono text-sm font-semibold text-[#F5F2EA]">
                      {previewData.durationMinutes} min
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#141414] px-3 py-2">
                    <p className="text-[10px] font-mono uppercase text-[#A6A198]">Total Marks</p>
                    <p className="font-mono text-sm font-semibold text-[#E2C98E]">
                      {previewData.totalMarks}
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#141414] px-3 py-2">
                    <p className="text-[10px] font-mono uppercase text-[#A6A198]">Mode</p>
                    <p className="font-mono text-xs font-semibold text-[#D8D1C2]">
                      {previewData.randomize ? 'Randomised' : 'Ordered'}
                    </p>
                  </div>
                </div>

                {previewData.missingQuestionIds.length > 0 && (
                  <p className="rounded-xl border border-[#D9A44A]/35 bg-[#2A2112] p-3 text-xs text-[#F2D399]">
                    Missing pinned ID(s) not found in the active server bank:{' '}
                    <span className="font-mono">{previewData.missingQuestionIds.join(', ')}</span>
                  </p>
                )}

                <div className="space-y-3">
                  {previewData.questions.map((q, idx) => (
                    <div key={q.id} className="rounded-2xl border border-white/[0.07] bg-[#141414] p-4 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase text-[#C5A15D]">
                        <span>Q{idx + 1} · {q.examBoard || 'JAMB'} · {q.subject} · {q.topic}</span>
                        <span className="text-[#A6A198]">{q.difficulty} · {q.marks} marks</span>
                      </div>
                      {q.passage && (
                        <div className="rounded-xl border border-white/[0.06] bg-[#0F0F0F] p-3 text-xs italic text-[#A6A198]">
                          {q.passage}
                        </div>
                      )}
                      <p className="text-sm font-medium text-[#F5F2EA]">{q.stem}</p>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {q.options.map((opt, optIdx) => (
                          <div
                            key={optIdx}
                            className="rounded-lg border border-white/[0.06] bg-[#191919] px-3 py-1.5 text-xs text-[#D8D1C2]"
                          >
                            <span className="mr-2 font-mono text-[#C5A15D]">
                              {String.fromCharCode(65 + optIdx)}.
                            </span>
                            {opt}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                  {previewData.questions.length === 0 && (
                    <p className="py-6 text-center text-xs text-[#A6A198]">
                      No published questions matched this examination configuration.
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
