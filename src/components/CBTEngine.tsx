import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Flag,
  Grid,
  MinusCircle,
  RotateCcw,
  Send,
  ShieldCheck,
  Shuffle,
  X,
  XCircle,
} from 'lucide-react';
import { formatDuration } from '../lib/db';
import { getAuthHeaders } from '../lib/firebase';
import type { ExamSubmissionResult, PublicQuestion } from '../types';
import { BrandSymbol } from './BrandMark';

interface CBTEngineProps {
  examId: string;
  userId?: string;
  onExit: () => void;
  onCompleted?: () => void;
}

interface PaperPayload {
  examId: string;
  title: string;
  subject: string;
  durationMinutes: number;
  marksPerQuestion: number;
  negativeMarking?: boolean;
  randomize?: boolean;
  showExplanations?: boolean;
  questions: PublicQuestion[];
}

interface StartSessionPayload extends PaperPayload {
  sessionId: string;
  sessionToken: string;
  startedAtMs: number;
  expiresAtMs: number;
  resumed: boolean;
}

interface PersistedSessionState {
  sessionId: string;
  sessionToken: string;
  startedAtMs: number;
  expiresAtMs: number;
  answers: Record<string, number>;
  flagged: Record<string, boolean>;
  currentIndex: number;
  paper: PaperPayload;
}

export const EXAM_REVIEW_CACHE_PREFIX = 'varsityedge_exam_review_';
const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E'];

type Stage = 'loading' | 'instructions' | 'starting' | 'active' | 'submitting' | 'results' | 'error';
type NavFilter = 'all' | 'unanswered' | 'flagged';
type ReviewFilter = 'all' | 'incorrect' | 'correct' | 'unanswered';

export const CBTEngine: React.FC<CBTEngineProps> = ({ examId, userId, onExit, onCompleted }) => {
  const [stage, setStage] = useState<Stage>('loading');
  const [paper, setPaper] = useState<PaperPayload | null>(null);
  const [sessionId, setSessionId] = useState<string>('');
  const [sessionToken, setSessionToken] = useState<string>('');
  const [startedAtMs, setStartedAtMs] = useState<number>(0);
  const [expiresAtMs, setExpiresAtMs] = useState<number>(0);
  const [resumedBanner, setResumedBanner] = useState(false);

  const [errorMsg, setErrorMsg] = useState('');
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [flagged, setFlagged] = useState<Record<string, boolean>>({});
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [navFilter, setNavFilter] = useState<NavFilter>('all');

  const [result, setResult] = useState<ExamSubmissionResult | null>(null);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all');
  const [expandedDetails, setExpandedDetails] = useState<Record<string, boolean>>({});

  const submittedRef = useRef(false);
  const autoSubmitTriggeredRef = useRef(false);
  const sessionKey = `varsityedge_cbt_session_${userId || 'guest'}_${examId}`;

  const clearSavedSession = useCallback(() => {
    try {
      localStorage.removeItem(sessionKey);
    } catch {
      // ignore storage errors
    }
  }, [sessionKey]);

  const persistSession = useCallback(
    (snapshot: PersistedSessionState) => {
      try {
        localStorage.setItem(sessionKey, JSON.stringify(snapshot));
      } catch {
        // ignore storage quota errors
      }
    },
    [sessionKey],
  );

  // Submit current answers authoritatively to the backend
  const executeSubmission = useCallback(
    async (opts?: {
      paperOverride?: PaperPayload;
      answersOverride?: Record<string, number>;
      sessionTokenOverride?: string;
      startedAtOverride?: number;
      sessionIdOverride?: string;
    }) => {
      const targetPaper = opts?.paperOverride ?? paper;
      const targetAnswers = opts?.answersOverride ?? answers;
      const targetToken = opts?.sessionTokenOverride ?? sessionToken;
      const targetStartedAt = opts?.startedAtOverride ?? startedAtMs;
      const targetSessionId = opts?.sessionIdOverride ?? sessionId;

      if (!targetPaper || submittedRef.current) return;
      submittedRef.current = true;
      setConfirmSubmit(false);
      setMobileNavOpen(false);
      setStage('submitting');

      const elapsed = targetStartedAt > 0
        ? Math.max(1, Math.round((Date.now() - targetStartedAt) / 1000))
        : 1;
      const submissionKey = targetSessionId
        ? `submit_${targetSessionId}`
        : `${targetPaper.examId}_${userId || 'guest'}_${targetStartedAt || Date.now()}`;

      try {
        const authHeaders = await getAuthHeaders();
        const res = await fetch('/api/exams/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            examId: targetPaper.examId,
            answers: targetAnswers,
            durationUsedSeconds: elapsed,
            questionIds: targetPaper.questions.map((q) => q.id),
            submissionKey,
            sessionToken: targetToken || undefined,
          }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error((errBody as { error?: string }).error || 'Failed to submit examination.');
        }

        const graded = (await res.json()) as ExamSubmissionResult;
        setResult(graded);
        clearSavedSession();

        // Auto-expand incorrect questions for immediate learning
        const initialExpanded: Record<string, boolean> = {};
        graded.details.forEach((d) => {
          if (!d.isCorrect) initialExpanded[d.id] = true;
        });
        setExpandedDetails(initialExpanded);

        if (userId) {
          onCompleted?.();
        }
        setStage('results');
      } catch (err) {
        submittedRef.current = false;
        autoSubmitTriggeredRef.current = false;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Network error submitting exam. Your answers remain saved locally.',
        );
        setStage('error');
      }
    },
    [paper, answers, sessionToken, startedAtMs, sessionId, userId, clearSavedSession, onCompleted],
  );

  // Initial load: check for an active saved session FIRST so reload restores countdown & answers seamlessly
  useEffect(() => {
    let active = true;
    submittedRef.current = false;
    autoSubmitTriggeredRef.current = false;
    setStage('loading');

    const loadInitial = async () => {
      try {
        const rawSaved = localStorage.getItem(sessionKey);
        if (rawSaved) {
          const parsed = JSON.parse(rawSaved) as PersistedSessionState;
          if (parsed?.sessionToken && parsed?.paper?.questions?.length > 0 && parsed.expiresAtMs > 0) {
            if (!active) return;
            setPaper(parsed.paper);
            setSessionId(parsed.sessionId);
            setSessionToken(parsed.sessionToken);
            setStartedAtMs(parsed.startedAtMs);
            setExpiresAtMs(parsed.expiresAtMs);
            setAnswers(parsed.answers || {});
            setFlagged(parsed.flagged || {});
            const clampedIdx = Math.min(
              Math.max(0, parsed.currentIndex || 0),
              parsed.paper.questions.length - 1,
            );
            setCurrentIndex(clampedIdx);

            const secsLeft = Math.max(0, Math.floor((parsed.expiresAtMs - Date.now()) / 1000));
            setRemainingSeconds(secsLeft);

            if (secsLeft <= 0) {
              autoSubmitTriggeredRef.current = true;
              await executeSubmission({
                paperOverride: parsed.paper,
                answersOverride: parsed.answers || {},
                sessionTokenOverride: parsed.sessionToken,
                startedAtOverride: parsed.startedAtMs,
                sessionIdOverride: parsed.sessionId,
              });
              return;
            }

            setResumedBanner(true);
            setStage('active');
            return;
          }
        }
      } catch {
        clearSavedSession();
      }

      // No active session: fetch metadata preview WITHOUT starting the countdown clock
      try {
        const authHeaders = await getAuthHeaders();
        const res = await fetch(`/api/exams/${encodeURIComponent(examId)}/paper`, {
          headers: authHeaders,
        });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
          if (res.status === 401) {
            throw new Error(errBody.error || 'Please sign in to access this examination.');
          }
          if (res.status === 403) {
            throw new Error(
              errBody.code === 'SUBSCRIPTION_EXPIRED'
                ? 'Your subscription has expired. Renew your plan to unlock this examination.'
                : errBody.error || 'Your current plan does not include access to this examination.',
            );
          }
          throw new Error(errBody.error || 'Could not load examination paper.');
        }
        const data = (await res.json()) as PaperPayload;
        if (!active) return;
        setPaper(data);
        setRemainingSeconds(data.durationMinutes * 60);
        setStage('instructions');
      } catch (err) {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to fetch exam.');
        setStage('error');
      }
    };

    void loadInitial();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId, sessionKey]);

  // Begin or resume authoritative server session
  const handleBeginExam = useCallback(async () => {
    setStage('starting');
    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch(`/api/exams/${encodeURIComponent(examId)}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Unable to start examination session.');
      }
      const data = (await res.json()) as StartSessionPayload;
      const loadedPaper: PaperPayload = {
        examId: data.examId,
        title: data.title,
        subject: data.subject,
        durationMinutes: data.durationMinutes,
        marksPerQuestion: data.marksPerQuestion,
        negativeMarking: data.negativeMarking,
        randomize: data.randomize,
        showExplanations: data.showExplanations,
        questions: data.questions,
      };
      const secsLeft = Math.max(1, Math.floor((data.expiresAtMs - Date.now()) / 1000));
      setPaper(loadedPaper);
      setSessionId(data.sessionId);
      setSessionToken(data.sessionToken);
      setStartedAtMs(data.startedAtMs);
      setExpiresAtMs(data.expiresAtMs);
      setRemainingSeconds(secsLeft);
      setResumedBanner(Boolean(data.resumed));
      setCurrentIndex(0);
      setAnswers({});
      setFlagged({});
      persistSession({
        sessionId: data.sessionId,
        sessionToken: data.sessionToken,
        startedAtMs: data.startedAtMs,
        expiresAtMs: data.expiresAtMs,
        answers: {},
        flagged: {},
        currentIndex: 0,
        paper: loadedPaper,
      });
      setStage('active');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start examination session.');
      setStage('error');
    }
  }, [examId, persistSession]);

  // Persist session state on every answer / flag / question navigation
  useEffect(() => {
    if (stage !== 'active' || !paper || !sessionToken || !expiresAtMs) return;
    persistSession({
      sessionId,
      sessionToken,
      startedAtMs,
      expiresAtMs,
      answers,
      flagged,
      currentIndex,
      paper,
    });
  }, [answers, flagged, currentIndex, stage, paper, sessionId, sessionToken, startedAtMs, expiresAtMs, persistSession]);

  // Server-anchored countdown timer (recomputes against expiresAtMs so tab sleep/reload grants zero extra time)
  useEffect(() => {
    if (stage !== 'active' || !expiresAtMs) return;
    const tick = () => {
      const secs = Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000));
      setRemainingSeconds(secs);
      if (secs <= 0 && !autoSubmitTriggeredRef.current) {
        autoSubmitTriggeredRef.current = true;
        void executeSubmission();
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [stage, expiresAtMs, executeSubmission]);

  const currentQuestion = paper?.questions[currentIndex];
  const answeredCount = useMemo(
    () => (paper ? paper.questions.filter((q) => typeof answers[q.id] === 'number').length : 0),
    [paper, answers],
  );
  const flaggedCount = useMemo(
    () => (paper ? paper.questions.filter((q) => flagged[q.id]).length : 0),
    [paper, flagged],
  );

  // Keyboard shortcuts (A-E choose option, ArrowLeft/ArrowRight navigate, F flag for review)
  useEffect(() => {
    if (stage !== 'active' || !currentQuestion) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const key = e.key.toUpperCase();
      if (OPTION_LETTERS.includes(key)) {
        const idx = OPTION_LETTERS.indexOf(key);
        if (idx >= 0 && idx < currentQuestion.options.length) {
          setAnswers((prev) => ({ ...prev, [currentQuestion.id]: idx }));
        }
      } else if (e.key === 'ArrowRight' && paper && currentIndex < paper.questions.length - 1) {
        setCurrentIndex((i) => i + 1);
      } else if (e.key === 'ArrowLeft' && currentIndex > 0) {
        setCurrentIndex((i) => i - 1);
      } else if (key === 'F') {
        setFlagged((prev) => ({ ...prev, [currentQuestion.id]: !prev[currentQuestion.id] }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage, currentQuestion, currentIndex, paper]);

  const filteredNavItems = useMemo(() => {
    if (!paper) return [];
    return paper.questions
      .map((q, index) => ({ q, index }))
      .filter(({ q }) => {
        if (navFilter === 'unanswered') return typeof answers[q.id] !== 'number';
        if (navFilter === 'flagged') return Boolean(flagged[q.id]);
        return true;
      });
  }, [paper, answers, flagged, navFilter]);

  const filteredDetails = useMemo(() => {
    if (!result) return [];
    return result.details.filter((d) => {
      if (reviewFilter === 'incorrect') return d.selectedIndex !== null && !d.isCorrect;
      if (reviewFilter === 'correct') return d.isCorrect;
      if (reviewFilter === 'unanswered') return d.selectedIndex === null;
      return true;
    });
  }, [result, reviewFilter]);

  if (stage === 'loading' || stage === 'starting' || stage === 'submitting') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#080808] p-6">
        <div className="ve-obsidian-card max-w-md rounded-2xl p-8 text-center">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-white/[0.12] border-t-[#C5A15D]" />
          <p className="mt-4 text-sm font-medium text-[#F5F2EA]">
            {stage === 'loading'
              ? 'Loading examination environment...'
              : stage === 'starting'
                ? 'Initializing timed session...'
                : 'Submitting and marking on the server...'}
          </p>
          <p className="mt-1 font-mono text-[11px] text-[#A6A198]">
            {stage === 'submitting'
              ? 'Authoritative grading & topic diagnostics'
              : 'Protected server-side question bank'}
          </p>
        </div>
      </div>
    );
  }

  if (stage === 'error') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#080808] p-6">
        <div className="ve-obsidian-card max-w-md rounded-2xl border-[#D66363]/35 p-8">
          <div className="flex h-10 w-10 items-center justify-center rounded-full border border-[#D66363]/35 bg-[#2A1515] text-[#F08C8C]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-[#F5F2EA]">Examination error</h2>
          <p className="mt-2 text-sm leading-relaxed text-[#A6A198]">{errorMsg}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            {paper && sessionToken && (
              <button
                type="button"
                onClick={() => {
                  setErrorMsg('');
                  void executeSubmission();
                }}
                className="ve-btn-gold rounded-full px-5 py-2.5 text-sm font-semibold cursor-pointer"
              >
                Retry Submission
              </button>
            )}
            <button
              type="button"
              onClick={onExit}
              className="ve-btn-ghost rounded-full px-5 py-2.5 text-sm font-semibold cursor-pointer"
            >
              Return
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (stage === 'instructions' && paper) {
    return (
      <div className="min-h-screen bg-[#080808] px-4 py-10 sm:px-8">
        <div className="ve-obsidian-card ve-view-enter relative mx-auto max-w-2xl overflow-hidden rounded-3xl p-6 sm:p-10">
          <div className="pointer-events-none absolute inset-x-12 top-0 h-px ve-gold-hairline" />

          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#A6A198] transition-colors hover:text-[#F5F2EA] cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>

          <div className="mt-6 flex items-center gap-2.5">
            <BrandSymbol variant="dark" size={24} />
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#E2C98E]">
              {paper.subject} · Computer-Based Examination
            </p>
          </div>
          <h1 className="mt-2.5 font-display text-2xl font-semibold tracking-tight text-[#F5F2EA] sm:text-3xl">
            {paper.title}
          </h1>

          <div className="mt-6 grid grid-cols-3 divide-x divide-white/[0.08] rounded-2xl border border-white/[0.08] bg-[#141414] py-4 text-center">
            <div>
              <div className="font-mono text-xl font-semibold text-[#F5F2EA] tabular-nums">
                {paper.questions.length}
              </div>
              <div className="mt-0.5 text-xs text-[#A6A198]">Questions</div>
            </div>
            <div>
              <div className="font-mono text-xl font-semibold text-[#F5F2EA] tabular-nums">
                {paper.durationMinutes} min
              </div>
              <div className="mt-0.5 text-xs text-[#A6A198]">Duration</div>
            </div>
            <div>
              <div className="font-mono text-xl font-semibold text-[#E2C98E] tabular-nums">
                {paper.marksPerQuestion}
              </div>
              <div className="mt-0.5 text-xs text-[#A6A198]">Marks each</div>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap gap-2">
            {paper.negativeMarking && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#D9A44A]/40 bg-[#2A2112] px-3 py-1 font-mono text-[11px] text-[#F2D399]">
                <MinusCircle className="h-3.5 w-3.5" />
                Negative marking (-0.5 / wrong)
              </span>
            )}
            {paper.randomize && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-[#191919] px-3 py-1 font-mono text-[11px] text-[#D8D1C2]">
                <Shuffle className="h-3.5 w-3.5 text-[#E2C98E]" />
                Randomised order
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-[#191919] px-3 py-1 font-mono text-[11px] text-[#D8D1C2]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#4EA87C]" />
              {paper.showExplanations === false
                ? 'Explanations restricted'
                : 'Explanations after marking'}
            </span>
          </div>

          <div className="mt-6 space-y-2.5 text-sm text-[#D8D1C2]">
            <p className="font-semibold text-[#F5F2EA]">Candidate instructions</p>
            <ul className="list-disc space-y-2 pl-5 text-[#A6A198]">
              <li>
                Your session timer is anchored on the server. Reloading the page restores your answers and
                continues the remaining countdown without granting extra time.
              </li>
              <li>
                Keyboard shortcuts: press <span className="font-mono text-[#E2C98E]">A–E</span> to choose an option,
                arrow keys to move between questions, and <span className="font-mono text-[#E2C98E]">F</span> to flag.
              </li>
              <li>
                Correct answers and explanations are strictly withheld until authoritative server-side marking completes.
              </li>
              {paper.negativeMarking ? (
                <li>
                  Negative marking is enabled: each incorrect answer deducts 0.5 marks (minimum score 0). Unanswered items earn 0 marks.
                </li>
              ) : (
                <li>There is no negative marking on this paper. Unanswered questions receive zero marks.</li>
              )}
            </ul>
          </div>

          {!userId && (
            <div className="mt-6 rounded-xl border border-[#D9A44A]/35 bg-[#2A2112] p-3.5 text-xs leading-relaxed text-[#F2D399]">
              You are taking this CBT in guest preview mode. Sign in with Google to save your score history and weakness analytics.
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleBeginExam()}
            className="ve-btn-gold mt-8 w-full rounded-full px-6 py-3.5 text-sm font-semibold cursor-pointer"
          >
            Begin Examination
          </button>
        </div>
      </div>
    );
  }

  if (stage === 'results' && result) {
    return (
      <div className="min-h-screen bg-[#080808] px-4 py-8 sm:px-8">
        <div className="mx-auto max-w-4xl space-y-6 ve-view-enter">
          <div className="ve-obsidian-card relative overflow-hidden rounded-3xl p-6 sm:p-8">
            <div className="pointer-events-none absolute inset-x-12 top-0 h-px ve-gold-hairline" />

            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
              <div>
                <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#4EA87C]">
                  Examination Result · Server Verified
                  {result.wasExpired ? ' · Time Expired' : ''}
                </p>
                <h1 className="mt-1.5 font-display text-2xl font-semibold text-[#F5F2EA]">{result.examTitle}</h1>
                <p className="mt-1 text-xs text-[#A6A198]">
                  Completed in{' '}
                  <span className="font-mono text-[#D8D1C2] tabular-nums">
                    {formatDuration(result.durationUsedSeconds)}
                  </span>
                  {result.negativeMarking && (
                    <span className="ml-2 text-[#F2D399]">· Negative marking (-0.5) applied</span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={onExit}
                className="ve-btn-gold rounded-full px-5 py-2.5 text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                Done &amp; Return
              </button>
            </div>

            <div className="mt-6 grid grid-cols-2 gap-4 border-y border-white/[0.08] py-5 sm:grid-cols-5">
              <div>
                <div className="font-mono text-2xl font-semibold text-[#E2C98E] tabular-nums">
                  {result.percentage}%
                </div>
                <div className="text-xs text-[#A6A198]">Overall Score</div>
              </div>
              <div>
                <div className="font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
                  {result.score}/{result.maxScore}
                </div>
                <div className="text-xs text-[#A6A198]">Marks</div>
              </div>
              <div>
                <div className="font-mono text-2xl font-semibold text-[#4EA87C] tabular-nums">
                  {result.correctCount}
                </div>
                <div className="text-xs text-[#A6A198]">Correct</div>
              </div>
              <div>
                <div className="font-mono text-2xl font-semibold text-[#D66363] tabular-nums">
                  {result.incorrectCount}
                </div>
                <div className="text-xs text-[#A6A198]">Incorrect</div>
              </div>
              <div>
                <div className="font-mono text-2xl font-semibold text-[#A6A198] tabular-nums">
                  {result.unansweredCount}
                </div>
                <div className="text-xs text-[#A6A198]">Unanswered</div>
              </div>
            </div>

            {result.weakTopics.length > 0 && (
              <div className="mt-6 rounded-2xl border border-[#D9A44A]/35 bg-[#2A2112] p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#F2D399]">
                  <AlertTriangle className="h-4 w-4 text-[#D9A44A]" />
                  Recommended revision topics (below 60%)
                </div>
                <p className="mt-1 text-sm text-[#D8C299]">
                  Focus your next study session on: {result.weakTopics.join(' · ')}
                </p>
              </div>
            )}

            <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-2">
              <div>
                <h3 className="text-sm font-semibold text-[#F5F2EA]">Subject performance</h3>
                <div className="mt-3 space-y-3.5">
                  {result.subjectBreakdown.map((sub) => (
                    <div key={sub.subject}>
                      <div className="flex justify-between text-xs text-[#D8D1C2]">
                        <span>{sub.subject}</span>
                        <span className="font-mono text-[#E2C98E] tabular-nums">
                          {sub.correct}/{sub.total} ({sub.percentage}%)
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#B48F4B] via-[#C5A15D] to-[#E2C98E]"
                          style={{ width: `${sub.percentage}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#F5F2EA]">Topic breakdown</h3>
                <div className="mt-3 divide-y divide-white/[0.07]">
                  {result.topicBreakdown.map((t) => (
                    <div key={`${t.subject}-${t.topic}`} className="flex items-center justify-between py-2.5 text-xs">
                      <span className="text-[#D8D1C2]">{t.topic}</span>
                      <span
                        className={`font-mono font-medium tabular-nums ${
                          t.percentage < 60 ? 'text-[#D9A44A]' : 'text-[#4EA87C]'
                        }`}
                      >
                        {t.percentage}% · {t.percentage < 60 ? 'Needs work' : 'Strong'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Expandable Answer Review & Explanations */}
          <div className="ve-obsidian-card rounded-3xl p-6 sm:p-8">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="font-display text-lg font-semibold text-[#F5F2EA]">
                Answer review &amp; explanations
              </h2>
              <div className="inline-flex flex-wrap rounded-full border border-white/[0.08] bg-[#141414] p-1 text-xs">
                {(
                  [
                    { id: 'all', label: `All (${result.details.length})` },
                    { id: 'incorrect', label: `Incorrect (${result.incorrectCount})` },
                    { id: 'correct', label: `Correct (${result.correctCount})` },
                    { id: 'unanswered', label: `Skipped (${result.unansweredCount})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setReviewFilter(tab.id)}
                    className={`rounded-full px-3 py-1 font-medium transition-colors cursor-pointer ${
                      reviewFilter === tab.id
                        ? 'bg-[#C5A15D] text-[#080808]'
                        : 'text-[#A6A198] hover:text-[#F5F2EA]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-6 space-y-3">
              {filteredDetails.map((d) => {
                const originalIndex = result.details.findIndex((item) => item.id === d.id);
                const isOpen = Boolean(expandedDetails[d.id]);
                return (
                  <div
                    key={d.id}
                    className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#141414]"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedDetails((prev) => ({ ...prev, [d.id]: !prev[d.id] }))
                      }
                      className="flex w-full items-start justify-between gap-4 p-4 text-left transition-colors hover:bg-[#191919] cursor-pointer"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#A6A198]">
                          <span className="font-mono text-[#E2C98E]">Q{originalIndex + 1}</span>
                          <span>· {d.subject} · {d.topic}</span>
                          <span
                            className={`inline-flex items-center gap-1 font-medium ${
                              d.isCorrect
                                ? 'text-[#4EA87C]'
                                : d.selectedIndex === null
                                  ? 'text-[#A6A198]'
                                  : 'text-[#D66363]'
                            }`}
                          >
                            {d.isCorrect ? (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5" />
                            )}
                            {d.selectedIndex === null
                              ? 'Unanswered'
                              : d.isCorrect
                                ? 'Correct'
                                : 'Incorrect'}
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm font-medium text-[#F5F2EA]">{d.stem}</p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span
                          className={`font-mono text-xs font-semibold tabular-nums ${
                            d.marksAwarded > 0
                              ? 'text-[#4EA87C]'
                              : d.marksAwarded < 0
                                ? 'text-[#F08C8C]'
                                : 'text-[#A6A198]'
                          }`}
                        >
                          {d.marksAwarded > 0 ? `+${d.marksAwarded}` : d.marksAwarded} / {d.maxMarks}
                        </span>
                        {isOpen ? (
                          <ChevronUp className="h-4 w-4 text-[#A6A198]" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-[#A6A198]" />
                        )}
                      </div>
                    </button>

                    {isOpen && (
                      <div className="border-t border-white/[0.06] bg-[#111111] p-4 space-y-3">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {d.options.map((opt, optIdx) => {
                            const isCorrectOpt = optIdx === d.correctIndex;
                            const isSelected = optIdx === d.selectedIndex;
                            return (
                              <div
                                key={`${d.id}-${optIdx}`}
                                className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                                  isCorrectOpt
                                    ? 'border-[#4EA87C]/45 bg-[#13261D] text-[#A8E0C2] font-medium'
                                    : isSelected && !isCorrectOpt
                                      ? 'border-[#D66363]/45 bg-[#2A1515] text-[#F5B4B4]'
                                      : 'border-white/[0.08] bg-[#141414] text-[#A6A198]'
                                }`}
                              >
                                <span className="font-mono font-semibold mr-2">
                                  {OPTION_LETTERS[optIdx]}.
                                </span>
                                {opt}
                              </div>
                            );
                          })}
                        </div>
                        <p className="rounded-xl border border-white/[0.06] bg-[#141414] p-3 text-xs leading-relaxed text-[#A6A198]">
                          <span className="font-semibold text-[#E2C98E]">Explanation: </span>
                          {d.explanation}
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
              {filteredDetails.length === 0 && (
                <p className="py-8 text-center text-sm text-[#A6A198]">
                  No questions match this filter.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!paper || !currentQuestion) return null;

  const isLowTime = remainingSeconds <= 300;
  const isCriticalTime = remainingSeconds <= 60;
  const progressPct = Math.round((answeredCount / Math.max(1, paper.questions.length)) * 100);
  const currentSelected = answers[currentQuestion.id];

  const NavigatorPanel = (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-sm font-semibold text-[#F5F2EA]">Question navigator</h2>
        <span className="font-mono text-[11px] text-[#E2C98E] tabular-nums">{progressPct}%</span>
      </div>

      <div className="grid grid-cols-3 gap-1 rounded-full border border-white/[0.08] bg-[#141414] p-1 text-[11px]">
        {(
          [
            { id: 'all', label: 'All' },
            { id: 'unanswered', label: 'Open' },
            { id: 'flagged', label: 'Flagged' },
          ] as const
        ).map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setNavFilter(f.id)}
            className={`rounded-full py-1 font-medium transition-colors cursor-pointer ${
              navFilter === f.id
                ? 'bg-[#C5A15D] text-[#080808]'
                : 'text-[#A6A198] hover:text-[#F5F2EA]'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-5 gap-2">
        {filteredNavItems.map(({ q, index }) => {
          const isAns = typeof answers[q.id] === 'number';
          const isFlag = Boolean(flagged[q.id]);
          const isCurr = index === currentIndex;
          return (
            <button
              key={q.id}
              type="button"
              onClick={() => {
                setCurrentIndex(index);
                setMobileNavOpen(false);
              }}
              className={`flex h-10 items-center justify-center rounded-lg border font-mono text-xs font-semibold tabular-nums transition-colors cursor-pointer ${
                isCurr
                  ? 'border-[#C5A15D] bg-[#C5A15D] text-[#080808]'
                  : isFlag
                    ? 'border-[#D9A44A]/55 bg-[#2A2112] text-[#F2D399]'
                    : isAns
                      ? 'border-[#C5A15D]/45 bg-[#C5A15D]/14 text-[#E2C98E]'
                      : 'border-white/[0.08] bg-[#191919] text-[#A6A198] hover:border-white/[0.18] hover:text-[#F5F2EA]'
              }`}
            >
              {index + 1}
              {isFlag && !isCurr ? '*' : ''}
            </button>
          );
        })}
        {filteredNavItems.length === 0 && (
          <p className="col-span-5 py-4 text-center text-xs text-[#A6A198]">No matching items.</p>
        )}
      </div>

      <div className="space-y-2 border-t border-white/[0.08] pt-4 text-xs text-[#A6A198]">
        <div className="flex justify-between">
          <span>Answered</span>
          <span className="font-mono font-semibold text-[#E2C98E] tabular-nums">{answeredCount}</span>
        </div>
        <div className="flex justify-between">
          <span>Marked for review (*)</span>
          <span className="font-mono font-semibold text-[#D9A44A] tabular-nums">{flaggedCount}</span>
        </div>
        <div className="flex justify-between">
          <span>Unanswered</span>
          <span className="font-mono font-semibold text-[#F5F2EA] tabular-nums">
            {paper.questions.length - answeredCount}
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen flex-col bg-[#080808]">
      {/* Sticky Obsidian CBT Header */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#111111]/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="min-w-0">
            <h1 className="truncate font-display text-sm font-semibold text-[#F5F2EA] sm:text-base">
              {paper.title}
            </h1>
            <p className="font-mono text-[11px] text-[#A6A198] tabular-nums">
              {answeredCount}/{paper.questions.length} answered · {flaggedCount} flagged
              {paper.negativeMarking ? ' · -0.5 wrong' : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <div
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-mono text-xs sm:text-sm font-semibold tabular-nums ${
                isCriticalTime
                  ? 'border-[#D66363]/55 bg-[#2A1515] text-[#F5B4B4]'
                  : isLowTime
                    ? 'border-[#D9A44A]/50 bg-[#2A2112] text-[#F2D399]'
                    : 'border-white/[0.12] bg-[#191919] text-[#F5F2EA]'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>{formatDuration(remainingSeconds)}</span>
            </div>
            <button
              type="button"
              onClick={() => setConfirmSubmit(true)}
              className="ve-btn-gold inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 sm:px-4 text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Submit</span>
              <span className="sm:hidden">End</span>
            </button>
          </div>
        </div>
        {/* Progress hairline */}
        <div className="h-0.5 w-full bg-white/[0.06]">
          <div
            className="h-full bg-gradient-to-r from-[#B48F4B] via-[#C5A15D] to-[#E2C98E] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </header>

      {resumedBanner && (
        <div className="mx-auto mt-4 w-full max-w-[1280px] px-4 sm:px-6">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#C5A15D]/35 bg-[#1B170F] px-4 py-2.5 text-xs text-[#E2C98E]">
            <span>Active session resumed. Your saved answers and server countdown were restored.</span>
            <button
              type="button"
              onClick={() => setResumedBanner(false)}
              className="text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
              aria-label="Dismiss banner"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main CBT Split */}
      <div className="mx-auto grid w-full max-w-[1280px] flex-1 grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-12 pb-24 lg:pb-8">
        <main className="lg:col-span-8">
          <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-5 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4 text-xs text-[#A6A198]">
              <span className="font-mono">
                Question <strong className="text-[#F5F2EA] tabular-nums">{currentIndex + 1}</strong> /{' '}
                {paper.questions.length} ·{' '}
                <span className="font-sans">
                  {currentQuestion.subject} · {currentQuestion.topic}
                </span>
              </span>
              <button
                type="button"
                onClick={() =>
                  setFlagged((prev) => ({
                    ...prev,
                    [currentQuestion.id]: !prev[currentQuestion.id],
                  }))
                }
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  flagged[currentQuestion.id]
                    ? 'border-[#D9A44A]/50 bg-[#2A2112] text-[#F2D399]'
                    : 'border-white/[0.1] bg-[#191919] text-[#A6A198] hover:border-white/[0.2] hover:text-[#F5F2EA]'
                }`}
              >
                <Flag className="h-3.5 w-3.5" />
                {flagged[currentQuestion.id] ? 'Flagged' : 'Mark for review'}
              </button>
            </div>

            {currentQuestion.passage && (
              <div className="mt-5 rounded-xl border border-white/[0.08] bg-[#191919] p-4 text-sm leading-relaxed text-[#D8D1C2]">
                {currentQuestion.passage}
              </div>
            )}

            <p className="mt-6 text-base sm:text-lg font-medium leading-relaxed text-[#F5F2EA]">
              {currentQuestion.stem}
            </p>

            <div className="mt-6 space-y-3">
              {currentQuestion.options.map((opt, idx) => {
                const selected = currentSelected === idx;
                return (
                  <button
                    key={`${currentQuestion.id}-${idx}`}
                    type="button"
                    onClick={() => setAnswers((prev) => ({ ...prev, [currentQuestion.id]: idx }))}
                    className={`flex w-full items-start gap-3.5 rounded-xl border p-4 text-left text-sm transition-colors cursor-pointer ${
                      selected
                        ? 'border-[#C5A15D] bg-[#C5A15D]/14 text-[#F5F2EA]'
                        : 'border-white/[0.08] bg-[#191919] text-[#D8D1C2] hover:border-white/[0.18] hover:bg-[#202020]'
                    }`}
                  >
                    <span
                      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-semibold ${
                        selected
                          ? 'bg-[#C5A15D] text-[#080808]'
                          : 'border border-white/[0.14] bg-[#111111] text-[#D8D1C2]'
                      }`}
                    >
                      {OPTION_LETTERS[idx]}
                    </span>
                    <span className="pt-1 leading-snug">{opt}</span>
                  </button>
                );
              })}
            </div>

            <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] pt-5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={currentIndex === 0}
                  onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                  className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium disabled:opacity-35 cursor-pointer"
                >
                  <ArrowLeft className="h-4 w-4" />
                  Previous
                </button>
                {typeof currentSelected === 'number' && (
                  <button
                    type="button"
                    onClick={() =>
                      setAnswers((prev) => {
                        const next = { ...prev };
                        delete next[currentQuestion.id];
                        return next;
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-full px-3 py-2 text-xs font-medium text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Clear
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (currentIndex < paper.questions.length - 1) {
                    setCurrentIndex((i) => i + 1);
                  } else {
                    setConfirmSubmit(true);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#C5A15D]/40 bg-[#202020] px-5 py-2 text-sm font-medium text-[#F5F2EA] transition-colors hover:border-[#C5A15D] hover:text-[#E2C98E] cursor-pointer"
              >
                {currentIndex < paper.questions.length - 1 ? 'Next Question' : 'Review & Submit'}
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </main>

        {/* Desktop Question Palette */}
        <aside className="hidden lg:block lg:col-span-4">
          <div className="sticky top-24 rounded-2xl border border-white/[0.08] bg-[#111111] p-5">
            {NavigatorPanel}
          </div>
        </aside>
      </div>

      {/* Mobile Bottom Navigator Bar */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white/[0.08] bg-[#111111]/95 px-4 py-3 backdrop-blur-md lg:hidden">
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          className="flex w-full items-center justify-between rounded-full border border-white/[0.12] bg-[#191919] px-4 py-2.5 text-xs font-medium text-[#F5F2EA] cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <Grid className="h-4 w-4 text-[#E2C98E]" />
            Question navigator ({answeredCount}/{paper.questions.length})
          </span>
          <span className="font-mono text-[#E2C98E]">Q{currentIndex + 1}</span>
        </button>
      </div>

      {/* Mobile Navigator Drawer */}
      {mobileNavOpen && (
        <div className="ve-backdrop-enter fixed inset-0 z-50 flex items-end bg-[#080808]/80 backdrop-blur-sm lg:hidden">
          <div className="ve-obsidian-card w-full rounded-t-3xl p-6 max-h-[80vh] overflow-y-auto">
            <div className="mb-4 flex items-center justify-between">
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#E2C98E]">
                Jump to question
              </span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="rounded-full p-1 text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
                aria-label="Close navigator"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {NavigatorPanel}
          </div>
        </div>
      )}

      {/* Confirm Submit Modal */}
      {confirmSubmit && (
        <div className="ve-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-[#080808]/80 p-4 backdrop-blur-md">
          <div className="ve-obsidian-card ve-modal-enter w-full max-w-md rounded-2xl p-6 shadow-2xl">
            <h3 className="font-display text-lg font-semibold text-[#F5F2EA]">Submit examination?</h3>
            <p className="mt-2 text-sm leading-relaxed text-[#A6A198]">
              You have answered <strong className="text-[#F5F2EA]">{answeredCount}</strong> of{' '}
              <strong className="text-[#F5F2EA]">{paper.questions.length}</strong> questions.
              {flaggedCount > 0 && ` ${flaggedCount} question(s) are still flagged for review.`}
              {paper.questions.length - answeredCount > 0 && ' Unanswered items receive zero marks.'}
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmSubmit(false)}
                className="ve-btn-ghost rounded-full px-4 py-2 text-sm font-medium cursor-pointer"
              >
                Keep Reviewing
              </button>
              <button
                type="button"
                onClick={() => void executeSubmission()}
                className="ve-btn-gold rounded-full px-5 py-2 text-sm font-semibold cursor-pointer"
              >
                Confirm Submit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
