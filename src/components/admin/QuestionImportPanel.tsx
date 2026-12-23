import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileJson,
  FileSpreadsheet,
  Pencil,
  RefreshCw,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { batchSaveQuestions, logAudit } from '../../lib/db';
import { getAuthHeaders } from '../../lib/firebase';
import {
  CSV_IMPORT_HEADER_TEMPLATE,
  JSON_IMPORT_SCHEMA_TEMPLATE,
  QUESTION_BOARDS,
  QUESTION_DIFFICULTIES,
  QUESTION_TYPES,
  normalizeQuestionFingerprint,
  parseAndValidateQuestionImport,
  validateQuestionRow,
  type ImportValidationResult,
  type RawQuestionInput,
  type ValidatedImportRow,
} from '../../lib/questionBankUtils';
import type { ExamBoard, Programme, QuestionBankItem, QuestionType, UserProfile } from '../../types';

interface CommitSummary {
  totalRows: number;
  acceptedCount: number;
  rejectedInvalidCount: number;
  skippedDuplicateCount: number;
  syncedCount?: number;
}

export const QuestionImportPanel: React.FC<{
  actor: UserProfile;
  programmes: Programme[];
  existingQuestions: QuestionBankItem[];
  onFlash: (msg: string) => void;
  onSyncQuestions: (items: QuestionBankItem[]) => Promise<{ syncedCount?: number } | void>;
  onCommitted: () => void;
}> = ({ actor, programmes, existingQuestions, onFlash, onSyncQuestions, onCommitted }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [rawContent, setRawContent] = useState('');
  const [fileName, setFileName] = useState('');
  const [validating, setValidating] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [validation, setValidation] = useState<ImportValidationResult | null>(null);
  const [rowFilter, setRowFilter] = useState<'all' | 'valid' | 'invalid' | 'duplicate'>('all');
  const [requireZeroErrors, setRequireZeroErrors] = useState(false);
  const [editingRowNum, setEditingRowNum] = useState<number | null>(null);
  const [rowDraft, setRowDraft] = useState<RawQuestionInput | null>(null);
  const [commitSummary, setCommitSummary] = useState<CommitSummary | null>(null);

  const downloadTemplate = (target: 'csv' | 'json') => {
    const content = target === 'csv' ? CSV_IMPORT_HEADER_TEMPLATE : JSON_IMPORT_SCHEMA_TEMPLATE;
    const mime = target === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `varsity-edge-questions-template.${target}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileSelected = async (file: File) => {
    const lower = file.name.toLowerCase();
    const detectedFormat: 'csv' | 'json' = lower.endsWith('.json') ? 'json' : 'csv';
    setFormat(detectedFormat);
    setFileName(file.name);
    setCommitSummary(null);
    const text = await file.text();
    setRawContent(text);
    await runValidation(detectedFormat, text);
  };

  const revalidateLocalRows = (rows: ValidatedImportRow[], targetFormat: 'csv' | 'json'): ImportValidationResult => {
    const existingIds = new Set(existingQuestions.map((q) => q.id));
    const existingFingerprints = new Set(
      existingQuestions.map((q) => normalizeQuestionFingerprint(q.subject, q.stem)),
    );
    const batchIds = new Set<string>();
    const batchFingerprints = new Set<string>();

    const nextRows = rows.map((row) =>
      validateQuestionRow(row.raw, row.rowNumber, existingIds, existingFingerprints, batchIds, batchFingerprints),
    );
    return {
      format: targetFormat,
      totalRows: nextRows.length,
      validCount: nextRows.filter((r) => r.valid && !r.isDuplicate).length,
      invalidCount: nextRows.filter((r) => !r.valid).length,
      duplicateCount: nextRows.filter((r) => r.isDuplicate).length,
      rows: nextRows,
    };
  };

  const runValidation = async (targetFormat: 'csv' | 'json' = format, text: string = rawContent) => {
    setValidating(true);
    setCommitSummary(null);
    setEditingRowNum(null);
    setRowDraft(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/questions/validate-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          format: targetFormat,
          content: text,
          existingQuestions: existingQuestions.map((q) => ({ id: q.id, subject: q.subject, stem: q.stem })),
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as ImportValidationResult;
        setValidation(data);
        return;
      }
      // Fallback to identical pure validator if server endpoint is temporarily unreachable
      setValidation(
        parseAndValidateQuestionImport({
          format: targetFormat,
          content: text,
          existingQuestions,
        }),
      );
    } catch {
      setValidation(
        parseAndValidateQuestionImport({
          format: targetFormat,
          content: text,
          existingQuestions,
        }),
      );
    } finally {
      setValidating(false);
    }
  };

  const startEditRow = (row: ValidatedImportRow) => {
    setEditingRowNum(row.rowNumber);
    const existingOpts = Array.isArray(row.raw.options)
      ? row.raw.options.map((o) => String(o ?? ''))
      : typeof row.raw.options === 'string'
        ? row.raw.options.split('|').map((o) => o.trim())
        : [row.raw.optionA, row.raw.optionB, row.raw.optionC, row.raw.optionD, row.raw.optionE]
            .map((o) => (typeof o === 'string' ? o : ''))
            .filter((_, idx) => idx < 4 || Boolean(_));

    while (existingOpts.length < 4) existingOpts.push('');

    setRowDraft({
      ...row.raw,
      examBoard: (row.draft?.examBoard || String(row.raw.examBoard || 'JAMB')).toUpperCase(),
      programmeId: String(row.raw.programmeId || row.draft?.programmeId || programmes[0]?.id || 'jamb-utme'),
      subject: String(row.raw.subject || ''),
      topic: String(row.raw.topic || ''),
      difficulty: String(row.raw.difficulty || 'medium').toLowerCase(),
      questionType: String(row.raw.questionType || 'multiple_choice'),
      year: row.raw.year ?? '',
      marks: row.raw.marks ?? 2,
      stem: String(row.raw.stem || ''),
      passage: String(row.raw.passage || ''),
      options: existingOpts,
      correctIndex: row.raw.correctIndex ?? row.raw.correctAnswer ?? row.raw.answer ?? '',
      explanation: String(row.raw.explanation || ''),
    });
  };

  const saveEditedRow = () => {
    if (!validation || editingRowNum === null || !rowDraft) return;
    const updatedRows = validation.rows.map((row) =>
      row.rowNumber === editingRowNum ? { ...row, raw: { ...rowDraft } } : row,
    );
    setValidation(revalidateLocalRows(updatedRows, validation.format));
    setEditingRowNum(null);
    setRowDraft(null);
  };

  const removePreviewRow = (rowNum: number) => {
    if (!validation) return;
    const remaining = validation.rows.filter((r) => r.rowNumber !== rowNum);
    setValidation(revalidateLocalRows(remaining, validation.format));
    if (editingRowNum === rowNum) {
      setEditingRowNum(null);
      setRowDraft(null);
    }
  };

  const filteredRows = useMemo(() => {
    if (!validation) return [];
    return validation.rows.filter((row) => {
      if (rowFilter === 'valid') return row.valid && !row.isDuplicate;
      if (rowFilter === 'invalid') return !row.valid;
      if (rowFilter === 'duplicate') return row.isDuplicate;
      return true;
    });
  }, [validation, rowFilter]);

  const handleCommit = async () => {
    if (!validation) return;
    if (requireZeroErrors && (validation.invalidCount > 0 || validation.duplicateCount > 0)) {
      onFlash('Fix or remove all invalid and duplicate rows before committing.');
      return;
    }

    const acceptedRows = validation.rows.filter((r) => r.valid && !r.isDuplicate && r.draft);
    if (acceptedRows.length === 0) {
      onFlash('No valid, non-duplicate questions are ready to import.');
      return;
    }

    setCommitting(true);
    try {
      const toInsert: Array<Omit<QuestionBankItem, 'createdAt' | 'updatedAt'>> = acceptedRows.map((r) => ({
        id: r.draft!.id,
        examBoard: r.draft!.examBoard,
        programmeId: r.draft!.programmeId,
        subject: r.draft!.subject,
        topic: r.draft!.topic,
        difficulty: r.draft!.difficulty,
        questionType: r.draft!.questionType,
        year: r.draft!.year,
        reviewStatus: r.draft!.reviewStatus,
        stem: r.draft!.stem,
        passage: r.draft!.passage,
        options: r.draft!.options,
        correctIndex: r.draft!.correctIndex,
        explanation: r.draft!.explanation,
        marks: r.draft!.marks,
        isPublished: r.draft!.isPublished,
      }));

      await batchSaveQuestions(toInsert);
      await logAudit({
        actorId: actor.uid,
        actorEmail: actor.email,
        action: 'QUESTIONS_BULK_IMPORTED',
        targetType: 'question_bank',
        targetId: validation.format,
        summary: `Imported ${acceptedRows.length} question(s) from ${validation.format.toUpperCase()} (${validation.invalidCount} rejected, ${validation.duplicateCount} duplicates skipped)`,
      });

      const mergedList = [...(toInsert as QuestionBankItem[]), ...existingQuestions];
      const syncRes = await onSyncQuestions(mergedList);

      setCommitSummary({
        totalRows: validation.totalRows,
        acceptedCount: acceptedRows.length,
        rejectedInvalidCount: validation.invalidCount,
        skippedDuplicateCount: validation.duplicateCount,
        syncedCount: syncRes?.syncedCount,
      });
      onFlash(`Imported ${acceptedRows.length} valid question(s).`);
      onCommitted();
    } catch (err) {
      onFlash(err instanceof Error ? err.message : 'Bulk import failed.');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Template Downloads */}
      <div className="ve-obsidian-card rounded-3xl p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#F5F2EA]">Bulk Question Import</h2>
            <p className="mt-1 text-xs text-[#A6A198]">
              Upload or paste CSV / JSON files. Every row is structurally validated, checked for duplicates, and editable before committing.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => downloadTemplate('csv')}
              className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-[#C5A15D]" /> CSV Header Template
            </button>
            <button
              type="button"
              onClick={() => downloadTemplate('json')}
              className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-[#C5A15D]" /> JSON Schema Template
            </button>
          </div>
        </div>

        {/* Format Toggle + File Upload */}
        <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-4">
            <div className="inline-flex w-full rounded-full border border-white/[0.09] bg-[#141414] p-1">
              <button
                type="button"
                onClick={() => setFormat('csv')}
                className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-full py-1.5 text-xs font-semibold cursor-pointer ${
                  format === 'csv' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'
                }`}
              >
                <FileSpreadsheet className="h-3.5 w-3.5" /> CSV
              </button>
              <button
                type="button"
                onClick={() => setFormat('json')}
                className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-full py-1.5 text-xs font-semibold cursor-pointer ${
                  format === 'json' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'
                }`}
              >
                <FileJson className="h-3.5 w-3.5" /> JSON
              </button>
            </div>

            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file) void handleFileSelected(file);
              }}
              className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-[#C5A15D]/35 bg-[#12110E] px-4 py-8 text-center transition-colors hover:border-[#C5A15D]/70"
            >
              <Upload className="h-6 w-6 text-[#C5A15D]" />
              <p className="mt-2.5 text-xs font-medium text-[#F5F2EA]">
                {fileName || 'Drop a .csv or .json file here'}
              </p>
              <p className="mt-1 text-[11px] text-[#7D786F]">Click to browse local files (max 500 rows per batch)</p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.json,text/csv,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleFileSelected(file);
                  e.target.value = '';
                }}
              />
            </div>

            <button
              type="button"
              disabled={validating || !rawContent.trim()}
              onClick={() => void runValidation(format, rawContent)}
              className="ve-btn-gold inline-flex w-full items-center justify-center gap-2 rounded-full py-2.5 text-sm font-semibold disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${validating ? 'animate-spin' : ''}`} />
              {validating ? 'Validating Dataset...' : 'Validate & Preview'}
            </button>
          </div>

          <div className="lg:col-span-8">
            <label className="mb-1.5 block font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
              Paste {format.toUpperCase()} Payload (or review uploaded file text)
            </label>
            <textarea
              value={rawContent}
              onChange={(e) => setRawContent(e.target.value)}
              rows={9}
              spellCheck={false}
              placeholder={
                format === 'csv'
                  ? 'examBoard,programmeId,subject,topic,difficulty,questionType,year,marks,stem,passage,optionA,optionB,optionC,optionD,optionE,correctAnswer,explanation,isPublished'
                  : '{\n  "questions": [\n    { "examBoard": "JAMB", "subject": "...", "topic": "...", "stem": "...", "options": ["...", "...", "...", "..."], "correctIndex": 0 }\n  ]\n}'
              }
              className="w-full ve-input rounded-2xl p-3.5 font-mono text-xs leading-relaxed"
            />
          </div>
        </div>
      </div>

      {/* Post-Import Summary Banner */}
      {commitSummary && (
        <div className="rounded-2xl border border-[#4EA87C]/35 bg-[#112018] p-4 sm:p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#4EA87C]" />
              <div>
                <h3 className="font-display text-sm font-semibold text-[#F5F2EA]">Import Summary</h3>
                <p className="mt-1 text-xs text-[#C7E8D6]">
                  Accepted <span className="font-mono font-semibold">{commitSummary.acceptedCount}</span> of{' '}
                  <span className="font-mono">{commitSummary.totalRows}</span> rows · Rejected{' '}
                  <span className="font-mono text-[#F2B3B3]">{commitSummary.rejectedInvalidCount}</span> invalid · Skipped{' '}
                  <span className="font-mono text-[#F2D399]">{commitSummary.skippedDuplicateCount}</span> duplicate(s)
                  {typeof commitSummary.syncedCount === 'number'
                    ? ` · ${commitSummary.syncedCount} custom question(s) synced to server`
                    : ''}
                  .
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCommitSummary(null)}
              className="text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Validation Error Banner */}
      {validation?.parseError && (
        <div className="flex items-start gap-3 rounded-2xl border border-[#D66363]/40 bg-[#231212] p-4 text-xs text-[#F2B3B3]">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold text-[#F5F2EA]">File Validation Failed</p>
            <p className="mt-0.5">{validation.parseError}</p>
          </div>
        </div>
      )}

      {/* Validation Preview Table & Commit Bar */}
      {validation && !validation.parseError && (
        <div className="ve-obsidian-card rounded-3xl p-5 sm:p-6 space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: 'Total Rows', value: validation.totalRows, tone: 'text-[#F5F2EA]' },
              { label: 'Ready to Import', value: validation.validCount, tone: 'text-[#4EA87C]' },
              { label: 'Invalid Rows', value: validation.invalidCount, tone: 'text-[#D66363]' },
              { label: 'Duplicates Flagged', value: validation.duplicateCount, tone: 'text-[#D9A44A]' },
            ].map((stat) => (
              <div key={stat.label} className="rounded-2xl border border-white/[0.08] bg-[#141414] px-4 py-3">
                <p className="text-[11px] text-[#A6A198]">{stat.label}</p>
                <p className={`mt-1 font-mono text-xl font-semibold tabular-nums ${stat.tone}`}>{stat.value}</p>
              </div>
            ))}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'valid', 'invalid', 'duplicate'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setRowFilter(key)}
                  className={`rounded-full border px-3 py-1 font-mono text-[11px] uppercase cursor-pointer ${
                    rowFilter === key
                      ? 'border-[#C5A15D]/60 bg-[#C5A15D]/15 text-[#E2C98E]'
                      : 'border-white/[0.08] bg-[#141414] text-[#A6A198] hover:text-[#F5F2EA]'
                  }`}
                >
                  {key}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-[#D8D1C2] cursor-pointer">
                <input
                  type="checkbox"
                  checked={requireZeroErrors}
                  onChange={(e) => setRequireZeroErrors(e.target.checked)}
                  className="accent-[#C5A15D]"
                />
                Block commit if any invalid/duplicate row exists
              </label>
              <button
                type="button"
                disabled={
                  committing ||
                  validation.validCount === 0 ||
                  (requireZeroErrors && (validation.invalidCount > 0 || validation.duplicateCount > 0))
                }
                onClick={() => void handleCommit()}
                className="ve-btn-gold inline-flex items-center gap-1.5 rounded-full px-5 py-2 text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {committing
                  ? 'Importing...'
                  : `Commit ${validation.validCount} Valid Question${validation.validCount === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-white/[0.07]">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="border-b border-white/[0.07] bg-[#141414] font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
                <tr>
                  <th className="px-3.5 py-2.5">Row</th>
                  <th className="px-3.5 py-2.5">Status</th>
                  <th className="px-3.5 py-2.5">Classification</th>
                  <th className="px-3.5 py-2.5">Stem & Options</th>
                  <th className="px-3.5 py-2.5">Issues / Warnings</th>
                  <th className="px-3.5 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05] bg-[#0F0F0F]">
                {filteredRows.map((row) => (
                  <React.Fragment key={row.rowNumber}>
                    <tr className="hover:bg-white/[0.02]">
                      <td className="px-3.5 py-3 font-mono text-[#A6A198]">#{row.rowNumber}</td>
                      <td className="px-3.5 py-3">
                        {!row.valid ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase text-[#F2B3B3]">
                            <XCircle className="h-3.5 w-3.5 text-[#D66363]" /> Invalid
                          </span>
                        ) : row.isDuplicate ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase text-[#F2D399]">
                            <AlertTriangle className="h-3.5 w-3.5 text-[#D9A44A]" /> Duplicate
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase text-[#A8E0C2]">
                            <CheckCircle2 className="h-3.5 w-3.5 text-[#4EA87C]" /> Ready
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-3 text-[#D8D1C2]">
                        <div>{String(row.draft?.examBoard || row.raw.examBoard || '—')} · {String(row.draft?.subject || row.raw.subject || '—')}</div>
                        <div className="font-mono text-[10px] text-[#7D786F]">
                          {String(row.draft?.topic || row.raw.topic || '—')} · {String(row.draft?.difficulty || row.raw.difficulty || 'medium')}
                          {row.draft?.year ? ` · ${row.draft.year}` : ''}
                        </div>
                      </td>
                      <td className="max-w-xs px-3.5 py-3">
                        <p className="truncate font-medium text-[#F5F2EA]">{String(row.draft?.stem || row.raw.stem || 'Missing stem')}</p>
                        {row.draft && (
                          <p className="mt-0.5 font-mono text-[10px] text-[#C5A15D]">
                            {row.draft.options.length} options · Correct: {String.fromCharCode(65 + row.draft.correctIndex)}
                          </p>
                        )}
                      </td>
                      <td className="max-w-xs px-3.5 py-3 space-y-1">
                        {row.errors.map((err, i) => (
                          <p key={i} className="text-[11px] text-[#F2B3B3]">• {err}</p>
                        ))}
                        {row.duplicateReason && (
                          <p className="text-[11px] text-[#F2D399]">• {row.duplicateReason}</p>
                        )}
                        {row.warnings.map((w, i) => (
                          <p key={i} className="text-[11px] text-[#A6A198]">• {w}</p>
                        ))}
                      </td>
                      <td className="px-3.5 py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => startEditRow(row)}
                          className="mr-2 inline-flex items-center gap-1 rounded-lg border border-white/[0.08] px-2.5 py-1 text-[11px] text-[#E2C98E] hover:border-[#C5A15D]/50 cursor-pointer"
                        >
                          <Pencil className="h-3 w-3" /> Fix
                        </button>
                        <button
                          type="button"
                          onClick={() => removePreviewRow(row.rowNumber)}
                          className="inline-flex items-center rounded-lg border border-white/[0.08] p-1 text-[#A6A198] hover:text-[#D66363] cursor-pointer"
                          aria-label="Remove row"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>

                    {editingRowNum === row.rowNumber && rowDraft && (
                      <tr className="bg-[#16140F]">
                        <td colSpan={6} className="p-4">
                          <div className="space-y-3">
                            <div className="flex items-center justify-between">
                              <span className="font-mono text-[10px] uppercase tracking-wider text-[#E2C98E]">
                                Inline Row Correction — Row #{row.rowNumber}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingRowNum(null);
                                  setRowDraft(null);
                                }}
                                className="text-xs text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                              <select
                                value={String(rowDraft.examBoard || 'JAMB')}
                                onChange={(e) => setRowDraft({ ...rowDraft, examBoard: e.target.value as ExamBoard })}
                                className="ve-input rounded-lg px-2.5 py-1.5 text-xs"
                              >
                                {QUESTION_BOARDS.map((b) => (
                                  <option key={b} value={b} className="bg-[#111111]">{b}</option>
                                ))}
                              </select>
                              <input
                                value={String(rowDraft.subject || '')}
                                onChange={(e) => setRowDraft({ ...rowDraft, subject: e.target.value })}
                                placeholder="Subject"
                                className="ve-input rounded-lg px-2.5 py-1.5 text-xs"
                              />
                              <input
                                value={String(rowDraft.topic || '')}
                                onChange={(e) => setRowDraft({ ...rowDraft, topic: e.target.value })}
                                placeholder="Topic"
                                className="ve-input rounded-lg px-2.5 py-1.5 text-xs"
                              />
                              <select
                                value={String(rowDraft.difficulty || 'medium')}
                                onChange={(e) => setRowDraft({ ...rowDraft, difficulty: e.target.value })}
                                className="ve-input rounded-lg px-2.5 py-1.5 text-xs"
                              >
                                {QUESTION_DIFFICULTIES.map((d) => (
                                  <option key={d} value={d} className="bg-[#111111]">{d}</option>
                                ))}
                              </select>
                              <select
                                value={String(rowDraft.questionType || 'multiple_choice')}
                                onChange={(e) => setRowDraft({ ...rowDraft, questionType: e.target.value as QuestionType })}
                                className="ve-input rounded-lg px-2.5 py-1.5 text-xs"
                              >
                                {QUESTION_TYPES.map((t) => (
                                  <option key={t} value={t} className="bg-[#111111]">{t}</option>
                                ))}
                              </select>
                            </div>
                            <textarea
                              value={String(rowDraft.stem || '')}
                              onChange={(e) => setRowDraft({ ...rowDraft, stem: e.target.value })}
                              rows={2}
                              placeholder="Question stem"
                              className="w-full ve-input rounded-lg px-3 py-2 text-xs"
                            />
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                              {(Array.isArray(rowDraft.options) ? rowDraft.options : ['', '', '', '']).map((opt, idx) => (
                                <input
                                  key={idx}
                                  value={String(opt)}
                                  onChange={(e) => {
                                    const nextOpts = [...(rowDraft.options as string[])];
                                    nextOpts[idx] = e.target.value;
                                    setRowDraft({ ...rowDraft, options: nextOpts });
                                  }}
                                  placeholder={`Option ${String.fromCharCode(65 + idx)}`}
                                  className="ve-input rounded-lg px-2.5 py-1.5 text-xs"
                                />
                              ))}
                            </div>
                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                              <input
                                value={String(rowDraft.correctIndex ?? '')}
                                onChange={(e) => setRowDraft({ ...rowDraft, correctIndex: e.target.value })}
                                placeholder="Correct (0-4 or A-E)"
                                className="ve-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
                              />
                              <input
                                value={String(rowDraft.year ?? '')}
                                onChange={(e) => setRowDraft({ ...rowDraft, year: e.target.value })}
                                placeholder="Year (optional)"
                                className="ve-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
                              />
                              <input
                                value={String(rowDraft.marks ?? 2)}
                                onChange={(e) => setRowDraft({ ...rowDraft, marks: e.target.value })}
                                placeholder="Marks"
                                className="ve-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
                              />
                              <button
                                type="button"
                                onClick={saveEditedRow}
                                className="ve-btn-gold rounded-lg px-4 py-1.5 text-xs font-semibold cursor-pointer"
                              >
                                Apply & Re-Validate
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
                {filteredRows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-xs text-[#7D786F]">
                      No rows match the selected filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
