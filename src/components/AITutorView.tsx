import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  Lock,
  MessageSquare,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { getAuthHeaders } from '../lib/firebase';
import type { ExamAttemptRecord, SubscriptionPlan, UserProfile } from '../types';

interface TutorMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
}

interface TutorThread {
  id: string;
  subject: string;
  title: string;
  messages: TutorMessage[];
  updatedAt: string;
}

interface AITutorViewProps {
  profile: UserProfile;
  isEntitled: boolean;
  attempts: ExamAttemptRecord[];
  plans: SubscriptionPlan[];
  onGoToSubscription: () => void;
}

const SUBJECTS = ['Mathematics', 'Physics', 'Chemistry', 'Use of English', 'General UTME'];

const STARTER_PROMPTS: Record<string, string[]> = {
  Mathematics: [
    'Explain how to find the sum and product of quadratic roots quickly.',
    'Give me 3 steps to solve UTME differentiation problems.',
  ],
  Physics: [
    'How do I calculate equivalent resistance in mixed parallel circuits?',
    'Explain Snell’s law with a worked refraction example.',
  ],
  Chemistry: [
    'Walk me through mole-to-mass stoichiometry in 3 steps.',
    'How do I identify functional groups in IUPAC naming?',
  ],
  'Use of English': [
    'Explain concord rules that appear most often in JAMB.',
    'How do I distinguish vowel sounds quickly in Oral English?',
  ],
  'General UTME': [
    'How should I pace my time across four UTME subjects?',
    'Build a focused 7-day revision plan before a mock exam.',
  ],
};

function storageKey(uid: string): string {
  return `ve_obsidian_tutor_threads_${uid}`;
}

export const AITutorView: React.FC<AITutorViewProps> = ({
  profile,
  isEntitled,
  attempts,
  plans,
  onGoToSubscription,
}) => {
  const [threads, setThreads] = useState<TutorThread[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey(profile.uid));
      return raw ? (JSON.parse(raw) as TutorThread[]) : [];
    } catch {
      return [];
    }
  });
  const [activeThreadId, setActiveThreadId] = useState<string>('');
  const [subject, setSubject] = useState<string>('Mathematics');
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  const weakTopics = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const a of attempts) {
      for (const t of a.weakTopics || []) counts[t] = (counts[t] || 0) + 1;
    }
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([t]) => t);
  }, [attempts]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey(profile.uid), JSON.stringify(threads.slice(0, 20)));
    } catch {
      // Ignore storage quota errors on constrained devices
    }
  }, [threads, profile.uid]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [threads, activeThreadId, loading]);

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;

  const eligiblePlans = useMemo(
    () => plans.filter((p) => p.aiTutorAccess || p.priceNgn >= 10000),
    [plans],
  );

  // Entitlement Upgrade Gate — strictly never grants unauthorized access
  if (!isEntitled) {
    return (
      <div className="mx-auto max-w-4xl space-y-6 ve-enter ve-stagger-1">
        <div className="ve-obsidian-card relative overflow-hidden rounded-3xl p-8 sm:p-12">
          <div className="pointer-events-none absolute inset-x-12 top-0 h-px ve-gold-hairline" />
          <div className="pointer-events-none absolute -top-24 left-1/2 h-48 w-96 -translate-x-1/2 rounded-full bg-[#C5A15D]/10 blur-3xl" />

          <div className="relative flex flex-col items-start gap-6 md:flex-row md:items-center md:justify-between">
            <div className="max-w-xl">
              <div className="inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.16em] text-[#E2C98E]">
                <Lock className="h-3.5 w-3.5" />
                Included with Standard &amp; Distinction Plans
              </div>
              <h1 className="mt-3 font-display text-3xl font-semibold tracking-tight text-[#F5F2EA] text-balance sm:text-4xl">
                Personalised AI Academic Tutor
              </h1>
              <p className="mt-3 text-sm leading-relaxed text-[#A6A198] sm:text-base">
                Work through challenging UTME, WAEC, and NECO topics step-by-step with subject-focused explanations,
                worked derivations, and revision drills tailored to your weak topics.
              </p>

              <div className="mt-6 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onGoToSubscription}
                  className="ve-btn-gold inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold cursor-pointer"
                >
                  Upgrade to Unlock AI Tutor
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="ve-obsidian-panel w-full rounded-2xl p-6 md:w-72 shrink-0">
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#C5A15D]">What unlocks</p>
              <ul className="mt-4 space-y-3 text-sm text-[#D8D1C2]">
                <li className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#E2C98E]" />
                  <span>Step-by-step worked derivations</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#E2C98E]" />
                  <span>Subject-locked revision threads</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#E2C98E]" />
                  <span>Targeted drills for weak CBT topics</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#E2C98E]" />
                  <span>Saved conversation history</span>
                </li>
              </ul>
              {eligiblePlans.length > 0 && (
                <p className="mt-5 border-t border-white/[0.08] pt-4 text-xs text-[#A6A198]">
                  Available on <span className="text-[#F5F2EA]">{eligiblePlans.map((p) => p.name).join(' & ')}</span>.
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="ve-obsidian-panel rounded-2xl p-5">
            <BookOpen className="h-4 w-4 text-[#C5A15D]" />
            <h3 className="mt-3 text-sm font-semibold text-[#F5F2EA]">Syllabus Aligned</h3>
            <p className="mt-1 text-xs leading-relaxed text-[#A6A198]">
              Structured around Nigerian UTME Mathematics, Physics, Chemistry, and Use of English.
            </p>
          </div>
          <div className="ve-obsidian-panel rounded-2xl p-5">
            <ShieldCheck className="h-4 w-4 text-[#C5A15D]" />
            <h3 className="mt-3 text-sm font-semibold text-[#F5F2EA]">Entitlement Protected</h3>
            <p className="mt-1 text-xs leading-relaxed text-[#A6A198]">
              Your current plan ({profile.subscriptionPlan || 'Free Tier'}) does not include AI Tutor access.
            </p>
          </div>
          <div className="ve-obsidian-panel rounded-2xl p-5">
            <MessageSquare className="h-4 w-4 text-[#C5A15D]" />
            <h3 className="mt-3 text-sm font-semibold text-[#F5F2EA]">Instant Clarification</h3>
            <p className="mt-1 text-xs leading-relaxed text-[#A6A198]">
              Ask follow-up questions anytime between live instructor clinics and mock exams.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const startNewThread = () => {
    setActiveThreadId('');
    setErrorMsg('');
    setInput('');
  };

  const deleteThread = (id: string) => {
    setThreads((prev) => prev.filter((t) => t.id !== id));
    if (activeThreadId === id) setActiveThreadId('');
  };

  const sendPrompt = async (rawPrompt: string) => {
    const clean = rawPrompt.trim();
    if (!clean || loading) return;
    setErrorMsg('');
    setInput('');

    const userMsg: TutorMessage = {
      id: `m-${Date.now()}-u`,
      role: 'user',
      text: clean,
      createdAt: new Date().toISOString(),
    };

    let targetId = activeThreadId;
    let conversationForApi: Array<{ role: string; text: string }> = [];

    if (!targetId) {
      targetId = `thread-${Date.now()}`;
      const newThread: TutorThread = {
        id: targetId,
        subject,
        title: clean.slice(0, 48),
        messages: [userMsg],
        updatedAt: new Date().toISOString(),
      };
      conversationForApi = [{ role: 'user', text: clean }];
      setThreads((prev) => [newThread, ...prev]);
      setActiveThreadId(targetId);
    } else {
      const existing = threads.find((t) => t.id === targetId);
      conversationForApi = [...(existing?.messages || []), userMsg].map((m) => ({ role: m.role, text: m.text }));
      setThreads((prev) =>
        prev.map((t) =>
          t.id === targetId
            ? { ...t, messages: [...t.messages, userMsg], updatedAt: new Date().toISOString() }
            : t,
        ),
      );
    }

    setLoading(true);
    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch('/api/ai-tutor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          subject: activeThread?.subject || subject,
          studentName: profile.displayName.split(' ')[0],
          targetScore: profile.targetScore ?? 300,
          messages: conversationForApi,
        }),
      });
      const { ApiHttpError, ApiResponseParseError, parseApiJsonResponse } = await import('../lib/apiClient');
      const data = await parseApiJsonResponse<{ reply?: string; error?: string; code?: string }>(
        res,
        '/api/ai-tutor',
      );
      if (!data.reply) {
        setErrorMsg('Could not reach the tutor right now. Please try again.');
        return;
      }
      const replyMsg: TutorMessage = {
        id: `m-${Date.now()}-a`,
        role: 'assistant',
        text: data.reply,
        createdAt: new Date().toISOString(),
      };
      setThreads((prev) =>
        prev.map((t) =>
          t.id === targetId
            ? { ...t, messages: [...t.messages, replyMsg], updatedAt: new Date().toISOString() }
            : t,
        ),
      );
    } catch (err) {
      const { ApiHttpError, ApiResponseParseError } = await import('../lib/apiClient');
      if (err instanceof ApiHttpError) {
        if (err.status === 401) {
          setErrorMsg('Please sign in again to continue using the AI Academic Tutor.');
        } else if (err.status === 403 && err.code === 'SUBSCRIPTION_EXPIRED') {
          setErrorMsg('Your subscription has expired. Renew your plan to continue using the AI Tutor.');
        } else {
          setErrorMsg(err.message || 'Could not reach the tutor right now. Please try again.');
        }
      } else if (err instanceof ApiResponseParseError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('Network issue while contacting the AI Tutor. Please check your connection and try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const copyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(''), 1800);
    } catch {
      // Clipboard optional
    }
  };

  const prompts = STARTER_PROMPTS[activeThread?.subject || subject] || STARTER_PROMPTS['General UTME'];

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 ve-enter ve-stagger-1">
      {/* Left Conversation History */}
      <aside className="ve-obsidian-panel flex flex-col rounded-2xl p-4 lg:col-span-4 xl:col-span-3 lg:h-[calc(100vh-148px)]">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.07]">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#A6A198]">Sessions</span>
          <button
            type="button"
            onClick={startNewThread}
            className="ve-btn-ghost inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 text-[#E2C98E]" />
            New
          </button>
        </div>

        <div className="mt-3 flex-1 space-y-1.5 overflow-y-auto pr-1 max-h-56 lg:max-h-none">
          {threads.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-[#7D786F]">
              Start a conversation to keep your study notes saved here.
            </p>
          ) : (
            threads.map((t) => {
              const active = t.id === activeThreadId;
              return (
                <div
                  key={t.id}
                  className={`group flex items-start justify-between gap-2 rounded-xl border px-3 py-2.5 transition-colors ${
                    active
                      ? 'border-[#C5A15D]/40 bg-[#C5A15D]/12 text-[#F5F2EA]'
                      : 'border-transparent bg-transparent text-[#A6A198] hover:bg-[#191919] hover:text-[#F5F2EA]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveThreadId(t.id);
                      setSubject(t.subject);
                      setErrorMsg('');
                    }}
                    className="min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <p className="truncate text-xs font-medium">{t.title}</p>
                    <p className="mt-0.5 font-mono text-[10px] text-[#C5A15D]/85">{t.subject}</p>
                  </button>
                  <button
                    type="button"
                    aria-label="Delete conversation"
                    onClick={() => deleteThread(t.id)}
                    className="rounded p-1 text-[#7D786F] opacity-0 transition-opacity group-hover:opacity-100 hover:text-[#D66363] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Conversation Stage */}
      <section className="ve-obsidian-card relative flex min-h-[540px] flex-col overflow-hidden rounded-2xl lg:col-span-8 xl:col-span-9 lg:h-[calc(100vh-148px)]">
        <div className="pointer-events-none absolute inset-x-10 top-0 h-px ve-gold-hairline" />

        {/* Header + Subject Selector */}
        <div className="flex flex-col gap-3 border-b border-white/[0.07] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="font-display text-lg font-semibold text-[#F5F2EA]">AI Academic Tutor</h1>
            <p className="text-xs text-[#A6A198]">
              Subject focus: <span className="text-[#E2C98E]">{activeThread?.subject || subject}</span> · Target {profile.targetScore ?? 300}/400
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {SUBJECTS.map((s) => {
              const selected = (activeThread?.subject || subject) === s;
              return (
                <button
                  key={s}
                  type="button"
                  disabled={Boolean(activeThread)}
                  onClick={() => setSubject(s)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-default ${
                    selected
                      ? 'bg-[#C5A15D] text-[#080808] font-semibold'
                      : 'border border-white/[0.1] bg-[#141414] text-[#A6A198] hover:border-[#C5A15D]/40 hover:text-[#F5F2EA] disabled:opacity-45'
                  }`}
                >
                  {s === 'Use of English' ? 'English' : s === 'General UTME' ? 'General' : s}
                </button>
              );
            })}
          </div>
        </div>

        {/* Messages Stream */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-6">
          {!activeThread ? (
            <div className="mx-auto flex max-w-xl flex-col items-center justify-center py-8 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[#C5A15D]/35 bg-[#C5A15D]/12 text-[#E2C98E]">
                <MessageSquare className="h-5 w-5" />
              </div>
              <h2 className="mt-5 font-display text-xl font-semibold text-[#F5F2EA]">
                What would you like to master today?
              </h2>
              <p className="mt-2 text-sm text-[#A6A198]">
                Ask for step-by-step worked derivations, formula summaries, or quick practice checks.
              </p>

              <div className="mt-6 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
                {prompts.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => void sendPrompt(p)}
                    className="ve-obsidian-panel rounded-xl p-3.5 text-left text-xs leading-relaxed text-[#D8D1C2] transition-colors hover:border-[#C5A15D]/40 hover:bg-[#202020] cursor-pointer"
                  >
                    {p}
                  </button>
                ))}
                {weakTopics.slice(0, 2).map((topic) => (
                  <button
                    key={topic}
                    type="button"
                    onClick={() => void sendPrompt(`Help me revise ${topic} from my recent CBT results with a short worked example.`)}
                    className="ve-obsidian-panel rounded-xl border-[#C5A15D]/25 p-3.5 text-left text-xs leading-relaxed text-[#E2C98E] transition-colors hover:border-[#C5A15D]/55 hover:bg-[#202020] cursor-pointer"
                  >
                    Revise weak topic: {topic}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            activeThread.messages.map((m) => (
              <div
                key={m.id}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'} ve-view-enter`}
              >
                <div
                  className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-relaxed sm:max-w-[78%] ${
                    m.role === 'user'
                      ? 'bg-[#C5A15D] text-[#080808] font-medium'
                      : 'border border-white/[0.08] bg-[#141414] text-[#F5F2EA]'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{m.text}</p>
                  {m.role === 'assistant' && (
                    <div className="mt-2.5 flex items-center justify-end">
                      <button
                        type="button"
                        onClick={() => void copyMessage(m.id, m.text)}
                        className="inline-flex items-center gap-1 text-[11px] text-[#A6A198] hover:text-[#E2C98E] cursor-pointer"
                      >
                        {copiedId === m.id ? <Check className="h-3 w-3 text-[#4EA87C]" /> : <Copy className="h-3 w-3" />}
                        {copiedId === m.id ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}

          {loading && (
            <div className="flex justify-start">
              <div className="inline-flex items-center gap-2 rounded-2xl border border-white/[0.08] bg-[#141414] px-4 py-3 text-xs text-[#A6A198]">
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/10 border-t-[#C5A15D]" />
                Preparing step-by-step explanation...
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-[#D66363]/35 bg-[#2A1515] px-4 py-3 text-xs text-[#F5B4B4]">
              {errorMsg}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendPrompt(input);
          }}
          className="border-t border-white/[0.07] bg-[#141414]/80 p-4"
        >
          <div className="flex items-end gap-2.5">
            <textarea
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendPrompt(input);
                }
              }}
              placeholder="Ask a question about formulas, past questions, or revision strategy..."
              className="ve-input max-h-32 flex-1 resize-none rounded-xl px-4 py-3 text-sm"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              aria-label="Send message"
              className="ve-btn-gold inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-xl cursor-pointer"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </form>
      </section>
    </div>
  );
};
