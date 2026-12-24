import React, { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Layers,
  Menu,
  ShieldCheck,
  X,
} from 'lucide-react';
import { ASSETS, FAQS } from '../lib/catalog';
import { formatNgn } from '../lib/db';
import type {
  Course,
  InstructorProfile,
  LiveSession,
  Programme,
  SubscriptionPlan,
} from '../types';
import { BrandMark } from './BrandMark';
import type { AuthDiagnosticState } from './AuthContext';
import { PWAInstallButton } from './PWAControls';

interface PublicSiteProps {
  programmes: Programme[];
  courses: Course[];
  plans: SubscriptionPlan[];
  instructors: InstructorProfile[];
  liveSessions: LiveSession[];
  isSignedIn: boolean;
  isSigningIn?: boolean;
  onSignIn: (method?: 'auto' | 'popup' | 'redirect') => void;
  onOpenPortal: (view?: string) => void;
  onTryCBT: (examId: string) => void;
  authError?: string | null;
  authDiagnostic?: AuthDiagnosticState | null;
  onClearAuthError?: () => void;
}

export const CourseMedia: React.FC<{ course: Course; className?: string }> = ({ course, className = 'aspect-[4/3]' }) => {
  const [imgError, setImgError] = useState(false);

  if (course.thumbnailUrl && !imgError) {
    return (
      <div className={`relative overflow-hidden bg-[#171717] ${className}`}>
        <img
          src={course.thumbnailUrl}
          alt={course.title}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="h-full w-full object-cover brightness-[0.92] contrast-[1.04] transition-transform duration-300 group-hover:scale-[1.03]"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#080808]/35 via-transparent to-transparent" />
      </div>
    );
  }

  return (
    <div className={`relative flex flex-col justify-between overflow-hidden bg-[#141414] p-6 text-[#F5F2EA] ${className}`}>
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px ve-gold-hairline" />
      <div className="flex items-center justify-between text-xs text-[#E2C98E]">
        <span className="font-medium tracking-wide">{course.subject}</span>
        <BookOpen className="h-4 w-4 text-[#C5A15D]" />
      </div>
      <div>
        <div className="font-mono text-2xl font-medium tracking-tight text-[#F5F2EA] tabular-nums">
          {course.lessonCount ?? 0} lessons
        </div>
        <p className="mt-1 text-xs text-[#A6A198]">Structured syllabus notes &amp; oral drills</p>
      </div>
    </div>
  );
};

/**
 * Minimal architectural ascending perspective graphic inspired by the
 * Ascending Edge emblem and precision chamfered champagne-gold planes.
 */
const AscendingGeometry: React.FC = () => (
  <svg
    viewBox="0 0 640 160"
    fill="none"
    aria-hidden="true"
    className="w-full max-w-[640px] opacity-85"
  >
    <defs>
      <linearGradient id="ve-plane-gold" x1="120" y1="140" x2="540" y2="20" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#C5A15D" stopOpacity="0.06" />
        <stop offset="55%" stopColor="#C5A15D" stopOpacity="0.28" />
        <stop offset="100%" stopColor="#E2C98E" stopOpacity="0.58" />
      </linearGradient>
      <linearGradient id="ve-stroke-gold" x1="80" y1="140" x2="580" y2="20" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#A6A198" stopOpacity="0.08" />
        <stop offset="55%" stopColor="#C5A15D" stopOpacity="0.4" />
        <stop offset="100%" stopColor="#E2C98E" stopOpacity="0.72" />
      </linearGradient>
    </defs>
    {/* Descending left ghost steps */}
    {[0, 1, 2, 3, 4].map((i) => {
      const x = 60 + i * 44;
      const y = 104 - i * 11;
      return (
        <polygon
          key={`l-${i}`}
          points={`${x},${y} ${x + 36},${y - 10} ${x + 64},${y - 1} ${x + 28},${y + 9}`}
          stroke="#A6A198"
          strokeOpacity={0.07 + i * 0.03}
          strokeWidth="1"
        />
      );
    })}
    {/* Ascending right champagne-gold steps */}
    {[0, 1, 2, 3, 4, 5].map((i) => {
      const x = 232 + i * 56;
      const y = 128 - i * 16;
      return (
        <polygon
          key={`r-${i}`}
          points={`${x},${y} ${x + 48},${y - 12} ${x + 80},${y - 2} ${x + 32},${y + 10}`}
          fill="url(#ve-plane-gold)"
          fillOpacity={0.28 + i * 0.13}
          stroke="url(#ve-stroke-gold)"
          strokeWidth="1"
        />
      );
    })}
  </svg>
);

export const PublicSite: React.FC<PublicSiteProps> = ({
  programmes,
  courses,
  plans,
  instructors,
  liveSessions,
  isSignedIn,
  isSigningIn = false,
  onSignIn,
  onOpenPortal,
  onTryCBT,
  authError,
  authDiagnostic,
  onClearAuthError,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [legalDoc, setLegalDoc] = useState<'terms' | 'privacy' | 'about' | null>(null);
  const [contactSent, setContactSent] = useState(false);
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactMsg, setContactMsg] = useState('');
  const [contactError, setContactError] = useState('');
  const [heroImgError, setHeroImgError] = useState(false);
  const [instImgError, setInstImgError] = useState(false);

  const handleContactSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactName.trim() || !contactEmail.includes('@') || contactMsg.trim().length < 10) {
      setContactError('Please enter your name, a valid email address, and a brief message (at least 10 characters).');
      return;
    }
    setContactError('');
    setContactSent(true);
    setContactName('');
    setContactEmail('');
    setContactMsg('');
  };

  return (
    <div className="min-h-screen bg-[#080808] text-[#F5F2EA]">
      {/* Strict 3-Zone Top Bar — Ultra-Minimal Obsidian Glass */}
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#080808]/82 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-8 px-5 sm:px-8">
          <a href="#top" className="inline-flex items-center whitespace-nowrap shrink-0" aria-label="VARSITY EDGE Home">
            <BrandMark variant="dark" size={25} />
          </a>

          <nav className="hidden md:flex items-center gap-8 text-[13px] font-medium tracking-[0.01em] text-[#A6A198]">
            <a href="#programmes" className="hover:text-[#F5F2EA] transition-colors whitespace-nowrap shrink-0">Programmes</a>
            <a href="#subjects" className="hover:text-[#F5F2EA] transition-colors whitespace-nowrap shrink-0">Subjects</a>
            <a href="#pricing" className="hover:text-[#F5F2EA] transition-colors whitespace-nowrap shrink-0">Pricing</a>
            <a href="#live" className="hover:text-[#F5F2EA] transition-colors whitespace-nowrap shrink-0">Live Classes</a>
            <a href="#instructors" className="hover:text-[#F5F2EA] transition-colors whitespace-nowrap shrink-0">Instructors</a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              disabled={!isSignedIn && isSigningIn}
              onClick={() => (isSignedIn ? onOpenPortal('dashboard') : onSignIn('auto'))}
              className="ve-btn-gold rounded-full px-5 py-2 text-[13px] font-semibold tracking-[0.01em] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
            >
              {isSignedIn ? 'Open Portal' : isSigningIn ? 'Signing In...' : 'Sign In'}
            </button>
            <button
              type="button"
              aria-label="Toggle menu"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/15 text-[#F5F2EA] hover:border-[#C5A15D]/40 hover:bg-white/5 md:hidden cursor-pointer"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="border-t border-white/[0.08] bg-[#111111] px-5 py-5 md:hidden">
            <nav className="flex flex-col gap-3 text-sm font-medium text-[#D8D1C2]">
              <a href="#programmes" onClick={() => setMobileMenuOpen(false)} className="py-1.5 hover:text-[#E2C98E]">Programmes</a>
              <a href="#subjects" onClick={() => setMobileMenuOpen(false)} className="py-1.5 hover:text-[#E2C98E]">Subjects</a>
              <a href="#pricing" onClick={() => setMobileMenuOpen(false)} className="py-1.5 hover:text-[#E2C98E]">Pricing</a>
              <a href="#live" onClick={() => setMobileMenuOpen(false)} className="py-1.5 hover:text-[#E2C98E]">Live Classes</a>
              <a href="#instructors" onClick={() => setMobileMenuOpen(false)} className="py-1.5 hover:text-[#E2C98E]">Instructors</a>
              <a href="#faq" onClick={() => setMobileMenuOpen(false)} className="py-1.5 hover:text-[#E2C98E]">FAQ</a>
              <a href="#contact" onClick={() => setMobileMenuOpen(false)} className="py-1.5 hover:text-[#E2C98E]">Contact</a>
              <div className="pt-3 border-t border-white/[0.08]">
                <PWAInstallButton compact variant="dark" />
              </div>
            </nav>
          </div>
        )}
      </header>

      <main id="top">
        {authError && (
          <div className="mx-auto max-w-[1280px] px-5 pt-5 sm:px-8">
            <div
              role="alert"
              className="flex flex-col gap-3 rounded-xl border border-[#B83A3A]/45 bg-[#1B1010] px-4 py-3.5 text-sm text-[#F5C6C6] sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="space-y-1">
                <span>{authError}</span>
                {authDiagnostic?.code === 'auth/unauthorized-domain' && authDiagnostic.hostname && (
                  <p className="font-mono text-[11px] text-[#E2C98E]">
                    Active web address: {authDiagnostic.hostname}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {authDiagnostic?.offerPopupFallback && (
                  <button
                    type="button"
                    disabled={isSigningIn}
                    onClick={() => onSignIn('popup')}
                    className="rounded-full border border-[#C5A15D]/50 bg-[#C5A15D]/15 px-3.5 py-1.5 text-xs font-semibold text-[#E2C98E] hover:bg-[#C5A15D]/25 cursor-pointer disabled:opacity-60"
                  >
                    Try Popup Sign-In
                  </button>
                )}
                {authDiagnostic?.offerRedirectFallback && (
                  <button
                    type="button"
                    disabled={isSigningIn}
                    onClick={() => onSignIn('redirect')}
                    className="rounded-full border border-[#C5A15D]/50 bg-[#C5A15D]/15 px-3.5 py-1.5 text-xs font-semibold text-[#E2C98E] hover:bg-[#C5A15D]/25 cursor-pointer disabled:opacity-60"
                  >
                    Continue with Redirect
                  </button>
                )}
                {authDiagnostic?.canRetry && (
                  <button
                    type="button"
                    disabled={isSigningIn}
                    onClick={() => onSignIn('auto')}
                    className="rounded-full border border-white/15 px-3.5 py-1.5 text-xs font-medium text-[#F5F2EA] hover:border-[#C5A15D]/40 cursor-pointer disabled:opacity-60"
                  >
                    Retry
                  </button>
                )}
                {onClearAuthError && (
                  <button
                    type="button"
                    onClick={onClearAuthError}
                    aria-label="Dismiss authentication message"
                    className="rounded-full p-1 text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Hero Section — Monumental Obsidian Keynote + Architectural Framing */}
        <section className="relative overflow-hidden border-b border-white/[0.08] bg-[#080808] ve-hero-obsidian ve-subtle-lattice">
          <div className="mx-auto max-w-[1280px] px-5 pb-16 pt-16 sm:px-8 lg:pb-24 lg:pt-24">
            <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12 lg:gap-14">
              <div className="lg:col-span-6">
                <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#C5A15D]">
                  Nigeria · JAMB UTME · WAEC &amp; NECO Ready
                </p>
                <h1 className="mt-5 text-balance font-display text-[clamp(2.5rem,4.7vw,4.1rem)] font-semibold leading-[1.04] tracking-[-0.03em] text-[#F5F2EA]">
                  Precision learning for high-stakes exams.
                </h1>
                <p className="mt-6 max-w-lg text-[16px] leading-[1.68] text-[#A6A198]">
                  Syllabus-aligned video instruction, realistic computer-based mock examinations graded on the server, live problem-solving clinics, and honest academic analytics—crafted without distraction.
                </p>

                <div className="mt-9 flex flex-wrap items-center gap-3.5">
                  <button
                    type="button"
                    disabled={!isSignedIn && isSigningIn}
                    onClick={() => (isSignedIn ? onOpenPortal('dashboard') : onSignIn('auto'))}
                    className="ve-btn-gold inline-flex items-center gap-2 rounded-full px-7 py-3.5 text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                  >
                    {isSignedIn ? 'Open Student Portal' : isSigningIn ? 'Connecting to Google...' : 'Start Free with Google'}
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onTryCBT('exam-jamb-math-mock')}
                    className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-transparent px-6 py-3.5 text-sm font-medium text-[#F5F2EA] transition-colors hover:border-[#C5A15D]/50 hover:text-[#E2C98E] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Try Mathematics CBT
                  </button>
                  <PWAInstallButton variant="dark" />
                </div>

                <div className="mt-9 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#A6A198]">
                  <span>Role-based student &amp; admin portals</span>
                  <span aria-hidden="true" className="text-[#C5A15D]/60">·</span>
                  <span>Installable mobile PWA</span>
                  <span aria-hidden="true" className="text-[#C5A15D]/60">·</span>
                  <span>Paystack NGN billing ready</span>
                </div>
              </div>

              <div className="lg:col-span-6">
                {/* Smoked-glass architectural media frame with whisper-thin gold crest */}
                <div className="relative overflow-hidden rounded-[22px] border border-white/[0.12] bg-[#141414] p-2">
                  <div className="pointer-events-none absolute inset-x-10 top-0 h-px ve-gold-hairline" />
                  <div className="relative aspect-[16/11] overflow-hidden rounded-[16px] bg-[#171717]">
                    {!heroImgError ? (
                      <>
                        <img
                          src={ASSETS.heroStudents}
                          alt="Nigerian students preparing for university entrance examinations"
                          referrerPolicy="no-referrer"
                          onError={() => setHeroImgError(true)}
                          className="h-full w-full object-cover brightness-[0.86] contrast-[1.06]"
                        />
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#080808]/65 via-transparent to-[#080808]/15" />
                      </>
                    ) : (
                      <div className="flex h-full flex-col justify-end bg-[#171717] p-8 text-[#F5F2EA]">
                        <p className="font-display text-lg font-semibold">Built for Nigerian examination excellence</p>
                        <p className="mt-1 font-mono text-xs text-[#C5A15D]">JAMB UTME · WAEC SSCE · NECO</p>
                      </div>
                    )}
                    <div className="absolute inset-x-5 bottom-4 flex items-end justify-between gap-4">
                      <div>
                        <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#E2C98E]">
                          Unified Learning System
                        </p>
                        <p className="mt-0.5 font-display text-sm font-medium text-[#F5F2EA]">
                          Video · CBT Engine · Live Clinics
                        </p>
                      </div>
                      <span className="font-mono text-[11px] text-[#F5F2EA]/80 tabular-nums">
                        2027 Cycle
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Minimal ascending perspective horizon linework echoing Reference 3 */}
            <div className="mt-14 hidden items-end justify-between border-t border-white/[0.08] pt-8 lg:flex">
              <div className="max-w-xs">
                <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-[#C5A15D]">
                  Built to endure
                </p>
                <p className="mt-2 text-xs leading-relaxed text-[#A6A198]">
                  A disciplined digital academy engineered for focus, speed, and measurable academic ascent.
                </p>
              </div>
              <AscendingGeometry />
            </div>
          </div>

          {/* 4-Column Architectural Proof Strip */}
          <div className="border-t border-white/[0.08] bg-[#0F0F0F]">
            <div className="mx-auto grid max-w-[1280px] grid-cols-2 divide-x divide-y divide-white/[0.08] sm:grid-cols-4 sm:divide-y-0">
              <div className="px-5 py-7 sm:px-8">
                <div className="font-mono text-2xl font-medium text-[#F5F2EA] tabular-nums">4 Core</div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#A6A198]">UTME subjects active with full topic hierarchies</p>
              </div>
              <div className="px-5 py-7 sm:px-8">
                <div className="font-mono text-2xl font-medium text-[#F5F2EA] tabular-nums">26+</div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#A6A198]">Server-graded CBT questions with explanations</p>
              </div>
              <div className="px-5 py-7 sm:px-8">
                <div className="font-mono text-2xl font-medium text-[#E2C98E] tabular-nums">₦4,500</div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#A6A198]">Starting monthly plan with flexible upgrades</p>
              </div>
              <div className="px-5 py-7 sm:px-8">
                <div className="font-mono text-2xl font-medium text-[#F5F2EA] tabular-nums">3 Tracks</div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#A6A198]">JAMB UTME, WAEC SSCE, and NECO architecture</p>
              </div>
            </div>
          </div>
        </section>

        {/* Programmes & Hierarchy */}
        <section id="programmes" className="bg-[#080808] py-20 lg:py-28">
          <div className="mx-auto max-w-[1280px] px-5 sm:px-8">
            <div className="max-w-2xl">
              <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#C5A15D]">
                Curriculum Architecture
              </p>
              <h2 className="mt-3 text-balance font-display text-3xl font-semibold tracking-[-0.025em] text-[#F5F2EA] sm:text-4xl">
                Examination programmes built on a timeless hierarchy.
              </h2>
              <p className="mt-4 text-base leading-[1.68] text-[#A6A198]">
                Every lesson moves cleanly from Programme to Subject, Course, Topic, Chapter, and Lesson so candidates revise systematically and new exam boards launch seamlessly.
              </p>
            </div>

            <div className="mt-10 flex flex-wrap items-center gap-3 border-y border-white/[0.08] py-5 text-xs font-medium text-[#D8D1C2]">
              <Layers className="h-4 w-4 text-[#C5A15D]" />
              <span>Programme</span>
              <span className="text-[#5C584F]">/</span>
              <span>Subject</span>
              <span className="text-[#5C584F]">/</span>
              <span>Course</span>
              <span className="text-[#5C584F]">/</span>
              <span>Topic</span>
              <span className="text-[#5C584F]">/</span>
              <span>Chapter</span>
              <span className="text-[#5C584F]">/</span>
              <span className="text-[#E2C98E]">Lesson &amp; CBT Drill</span>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-3">
              {programmes.map((prog, idx) => (
                <div
                  key={prog.id}
                  className="group relative flex flex-col justify-between rounded-2xl border border-white/[0.09] bg-[#121212] p-7 transition-colors duration-200 hover:border-[#C5A15D]/40 hover:bg-[#171717]"
                >
                  <div className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-[#C5A15D]/0 to-transparent transition-opacity duration-200 group-hover:via-[#C5A15D]/45" />
                  <div>
                    <div className="flex items-center justify-between text-xs text-[#A6A198]">
                      <span className="font-mono font-medium tracking-[0.06em] text-[#C5A15D]">0{idx + 1} · {prog.code}</span>
                      <span>{prog.isActive ? 'Available' : 'Upcoming'}</span>
                    </div>
                    <h3 className="mt-6 font-display text-xl font-semibold tracking-[-0.015em] text-[#F5F2EA]">{prog.name}</h3>
                    <p className="mt-3 text-sm leading-relaxed text-[#A6A198]">{prog.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => (isSignedIn ? onOpenPortal('courses') : onSignIn())}
                    className="mt-8 inline-flex items-center gap-2 text-sm font-medium text-[#E2C98E] transition-colors hover:text-[#F5F2EA] cursor-pointer"
                  >
                    Explore curriculum
                    <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Featured Subjects & Courses */}
        <section id="subjects" className="border-y border-white/[0.08] bg-[#111111] py-20 lg:py-28">
          <div className="mx-auto max-w-[1280px] px-5 sm:px-8">
            <div className="flex flex-col justify-between gap-6 sm:flex-row sm:items-end">
              <div className="max-w-xl">
                <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#C5A15D]">
                  Core Catalogue
                </p>
                <h2 className="mt-3 text-balance font-display text-3xl font-semibold tracking-[-0.025em] text-[#F5F2EA] sm:text-4xl">
                  UTME subjects ready to master.
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-[#A6A198]">
                  Every course includes structured video lessons with saved playback position, revision sheets, and matched practice examinations.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onTryCBT('exam-jamb-full-mock')}
                className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-transparent px-5 py-2.5 text-sm font-medium text-[#F5F2EA] transition-colors hover:border-[#C5A15D]/50 hover:text-[#E2C98E] whitespace-nowrap shrink-0 cursor-pointer"
              >
                Take Multi-Subject Mock
              </button>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {courses.map((course) => (
                <div
                  key={course.id}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-white/[0.09] bg-[#171717] transition-colors duration-200 hover:border-[#C5A15D]/40"
                >
                  <CourseMedia course={course} />
                  <div className="flex flex-1 flex-col p-5">
                    <div className="flex items-center gap-2 text-xs text-[#A6A198]">
                      <span>{course.subject}</span>
                      <span aria-hidden="true" className="text-[#C5A15D]/60">·</span>
                      <span className="font-mono tabular-nums">{course.lessonCount ?? 0} lessons</span>
                    </div>
                    <h3 className="mt-2.5 font-display text-base font-semibold text-[#F5F2EA]">{course.title}</h3>
                    <p className="mt-2 flex-1 text-sm leading-relaxed text-[#A6A198]">{course.description}</p>
                    <div className="mt-5 flex items-center justify-between border-t border-white/[0.08] pt-4 text-xs text-[#A6A198]">
                      <span className="truncate">{course.instructorName}</span>
                      <button
                        type="button"
                        onClick={() => (isSignedIn ? onOpenPortal('video-lessons') : onSignIn())}
                        className="font-medium text-[#E2C98E] hover:text-[#F5F2EA] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Start →
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Subscription Packages */}
        <section id="pricing" className="bg-[#080808] py-20 lg:py-28">
          <div className="mx-auto max-w-[1280px] px-5 sm:px-8">
            <div className="max-w-2xl">
              <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#C5A15D]">
                Membership Plans
              </p>
              <h2 className="mt-3 text-balance font-display text-3xl font-semibold tracking-[-0.025em] text-[#F5F2EA] sm:text-4xl">
                Transparent packages for every candidate.
              </h2>
              <p className="mt-4 text-base leading-[1.68] text-[#A6A198]">
                Managed dynamically by administrators and billed securely via Paystack with server-side transaction verification.
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-3">
              {plans.map((plan) => (
                <div
                  key={plan.id}
                  className={`relative flex flex-col justify-between rounded-2xl border p-8 transition-colors duration-200 ${
                    plan.isPopular
                      ? 'border-[#C5A15D]/55 bg-[#171717]'
                      : 'border-white/[0.09] bg-[#121212] hover:border-[#C5A15D]/35'
                  }`}
                >
                  {plan.isPopular && (
                    <div className="pointer-events-none absolute inset-x-8 top-0 h-px ve-gold-hairline" />
                  )}
                  <div>
                    <div className="flex items-center justify-between gap-2 text-xs text-[#A6A198]">
                      <span>{plan.audience || 'Flexible candidate plan'}</span>
                      {plan.isPopular && (
                        <span className="font-mono text-[11px] font-medium uppercase tracking-[0.08em] text-[#E2C98E]">
                          Recommended
                        </span>
                      )}
                    </div>
                    <h3 className="mt-4 font-display text-2xl font-semibold tracking-[-0.015em] text-[#F5F2EA]">{plan.name}</h3>
                    <div className="mt-5 flex items-baseline gap-2">
                      <span className="font-mono text-3xl font-medium text-[#F5F2EA] tabular-nums">
                        {formatNgn(plan.priceNgn)}
                      </span>
                      <span className="font-mono text-xs text-[#A6A198] tabular-nums">/ {plan.durationDays} days</span>
                    </div>
                    <p className="mt-3 text-sm leading-relaxed text-[#A6A198]">{plan.description}</p>

                    <ul className="mt-7 space-y-3 border-t border-white/[0.08] pt-6 text-sm text-[#D8D1C2]">
                      <li className="flex items-center gap-3">
                        <Check className={`h-4 w-4 shrink-0 ${plan.cbtAccess !== false ? 'text-[#C5A15D]' : 'text-[#4D4A44]'}`} />
                        <span>{plan.cbtAccess !== false ? 'Topical CBT Practice Engine' : 'Limited CBT sample access'}</span>
                      </li>
                      <li className="flex items-center gap-3">
                        <Check className={`h-4 w-4 shrink-0 ${plan.mockAccess ? 'text-[#C5A15D]' : 'text-[#4D4A44]'}`} />
                        <span className={plan.mockAccess ? '' : 'text-[#6E6A62]'}>Full timed mock examinations</span>
                      </li>
                      <li className="flex items-center gap-3">
                        <Check className={`h-4 w-4 shrink-0 ${plan.liveClassAccess ? 'text-[#C5A15D]' : 'text-[#4D4A44]'}`} />
                        <span className={plan.liveClassAccess ? '' : 'text-[#6E6A62]'}>Live teaching &amp; Q&amp;A clinics</span>
                      </li>
                      <li className="flex items-center gap-3">
                        <Check className={`h-4 w-4 shrink-0 ${plan.materialAccess !== false ? 'text-[#C5A15D]' : 'text-[#4D4A44]'}`} />
                        <span>Downloadable revision sheets &amp; PDFs</span>
                      </li>
                    </ul>
                  </div>

                  <button
                    type="button"
                    onClick={() => (isSignedIn ? onOpenPortal('subscription') : onSignIn())}
                    className={`mt-9 w-full rounded-full px-5 py-3 text-sm font-semibold transition-colors cursor-pointer ${
                      plan.isPopular
                        ? 've-btn-gold'
                        : 'border border-white/15 bg-transparent text-[#F5F2EA] hover:border-[#C5A15D]/50 hover:text-[#E2C98E]'
                    }`}
                  >
                    Choose {plan.name}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Live Classes */}
        <section id="live" className="border-y border-white/[0.08] bg-[#111111] py-20 lg:py-28">
          <div className="mx-auto max-w-[1280px] px-5 sm:px-8">
            <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
              <div className="lg:col-span-4">
                <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#C5A15D]">
                  Live Instruction
                </p>
                <h2 className="mt-3 text-balance font-display text-3xl font-semibold tracking-[-0.025em] text-[#F5F2EA]">
                  Scheduled live classes &amp; clinics.
                </h2>
                <p className="mt-4 text-sm leading-relaxed text-[#A6A198]">
                  Authorised students join interactive online teaching sessions with live chat, Q&amp;A queues, and a digital whiteboard.
                </p>
                <div className="mt-6 flex items-center gap-2 text-xs text-[#A6A198]">
                  <ShieldCheck className="h-4 w-4 text-[#C5A15D]" />
                  <span>Backend-authorised room entry</span>
                </div>
              </div>

              <div className="divide-y divide-white/[0.08] border-y border-white/[0.08] lg:col-span-8">
                {liveSessions.map((session) => (
                  <div key={session.id} className="flex flex-col justify-between gap-4 py-6 sm:flex-row sm:items-center">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#A6A198]">
                        <span className="font-medium text-[#E2C98E]">{session.subject}</span>
                        <span aria-hidden="true" className="text-[#C5A15D]/50">·</span>
                        <span>{session.status === 'live' ? 'In session now' : session.status === 'ended' ? 'Recording' : 'Scheduled'}</span>
                        <span aria-hidden="true" className="text-[#C5A15D]/50">·</span>
                        <span className="font-mono tabular-nums">{session.durationMinutes} min</span>
                      </div>
                      <h3 className="mt-1.5 font-display text-base font-semibold text-[#F5F2EA]">{session.title}</h3>
                      <p className="mt-1.5 flex flex-wrap items-center gap-3.5 text-xs text-[#A6A198]">
                        <span>{session.instructorName}</span>
                        <span className="inline-flex items-center gap-1.5">
                          <Calendar className="h-3.5 w-3.5 text-[#C5A15D]/80" />
                          {new Date(session.scheduledStart).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}
                        </span>
                        <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                          <Clock className="h-3.5 w-3.5 text-[#C5A15D]/80" />
                          {new Date(session.scheduledStart).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => (isSignedIn ? onOpenPortal('live-classes') : onSignIn())}
                      className="rounded-full border border-white/15 bg-transparent px-5 py-2 text-xs font-medium text-[#F5F2EA] transition-colors hover:border-[#C5A15D]/50 hover:text-[#E2C98E] whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {session.status === 'live' ? 'Join Classroom' : 'Reserve Seat'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Instructors */}
        <section id="instructors" className="bg-[#080808] py-20 lg:py-28">
          <div className="mx-auto max-w-[1280px] px-5 sm:px-8">
            <div className="max-w-2xl">
              <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#C5A15D]">
                Faculty
              </p>
              <h2 className="mt-3 text-balance font-display text-3xl font-semibold tracking-[-0.025em] text-[#F5F2EA] sm:text-4xl">
                Taught by experienced Nigerian educators.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#A6A198]">
                Built to support our founding lead instructor alongside a growing faculty across sciences, languages, and humanities.
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-12">
              {instructors[0] && (
                <div className="grid grid-cols-1 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#141414] sm:grid-cols-5 md:col-span-6">
                  <div className="aspect-square bg-[#171717] sm:col-span-2 sm:aspect-auto">
                    {instructors[0].photoUrl && !instImgError ? (
                      <img
                        src={instructors[0].photoUrl}
                        alt={instructors[0].name}
                        referrerPolicy="no-referrer"
                        onError={() => setInstImgError(true)}
                        className="h-full w-full object-cover object-top brightness-[0.94] contrast-[1.03]"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center bg-[#171717] font-display text-xl font-semibold text-[#C5A15D]">
                        CO
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col justify-center p-7 sm:col-span-3">
                    <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#C5A15D]">{instructors[0].title}</p>
                    <h3 className="mt-2 font-display text-xl font-semibold text-[#F5F2EA]">{instructors[0].name}</h3>
                    <p className="mt-1 text-xs text-[#A6A198]">{instructors[0].credentials}</p>
                    <p className="mt-4 text-sm leading-relaxed text-[#D8D1C2]/85">{instructors[0].bio}</p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 md:col-span-6">
                {instructors.slice(1).map((inst) => (
                  <div key={inst.id} className="rounded-2xl border border-white/[0.09] bg-[#141414] p-6 transition-colors hover:border-[#C5A15D]/35">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="font-display text-base font-semibold text-[#F5F2EA]">{inst.name}</h3>
                        <p className="text-xs text-[#A6A198]">{inst.title} · {inst.specialty}</p>
                      </div>
                      <span className="font-mono text-xs text-[#C5A15D] tabular-nums">{inst.subjectsCount ?? 1} subjects</span>
                    </div>
                    <p className="mt-2.5 text-sm leading-relaxed text-[#A6A198]">{inst.bio}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* FAQ & Contact */}
        <section id="faq" className="border-t border-white/[0.08] bg-[#111111] py-20 lg:py-28">
          <div className="mx-auto grid max-w-[1280px] grid-cols-1 gap-14 px-5 sm:px-8 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#C5A15D]">
                Details
              </p>
              <h2 className="mt-3 font-display text-3xl font-semibold tracking-[-0.025em] text-[#F5F2EA]">
                Frequently asked questions.
              </h2>
              <div className="mt-8 divide-y divide-white/[0.08] border-y border-white/[0.08]">
                {FAQS.map((item, i) => (
                  <div key={item.q}>
                    <button
                      type="button"
                      onClick={() => setOpenFaq(openFaq === i ? null : i)}
                      className="flex w-full items-center justify-between gap-4 py-5 text-left text-sm font-medium text-[#F5F2EA] transition-colors hover:text-[#E2C98E] cursor-pointer"
                    >
                      <span>{item.q}</span>
                      {openFaq === i ? (
                        <ChevronUp className="h-4 w-4 shrink-0 text-[#C5A15D]" />
                      ) : (
                        <ChevronDown className="h-4 w-4 shrink-0 text-[#A6A198]" />
                      )}
                    </button>
                    {openFaq === i && (
                      <p className="pb-5 text-sm leading-relaxed text-[#A6A198]">{item.a}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div id="contact" className="lg:col-span-5">
              <div className="relative rounded-2xl border border-white/[0.10] bg-[#171717] p-7 sm:p-8">
                <div className="pointer-events-none absolute inset-x-8 top-0 h-px ve-gold-hairline" />
                <h2 className="font-display text-xl font-semibold text-[#F5F2EA]">Contact academic support</h2>
                <p className="mt-1.5 text-sm text-[#A6A198]">
                  Questions about subscriptions, schools, or exam schedules? Send a message to our desk.
                </p>

                {contactSent ? (
                  <div className="mt-6 rounded-xl border border-[#2F7D57]/40 bg-[#2F7D57]/12 p-4 text-sm text-[#C7E9D6]">
                    Thank you. Your enquiry has been recorded. Our academic support desk responds within one business day.
                  </div>
                ) : (
                  <form onSubmit={handleContactSubmit} className="mt-6 space-y-4">
                    <div>
                      <label htmlFor="c-name" className="block text-xs font-medium text-[#D8D1C2]">Full name</label>
                      <input
                        id="c-name"
                        type="text"
                        value={contactName}
                        onChange={(e) => setContactName(e.target.value)}
                        placeholder="e.g. Zainab Ibrahim"
                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0D0D0D] px-4 py-2.5 text-sm text-[#F5F2EA] placeholder:text-[#6E6A62] focus:border-[#C5A15D] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="c-email" className="block text-xs font-medium text-[#D8D1C2]">Email address</label>
                      <input
                        id="c-email"
                        type="email"
                        value={contactEmail}
                        onChange={(e) => setContactEmail(e.target.value)}
                        placeholder="candidate@example.com"
                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0D0D0D] px-4 py-2.5 text-sm text-[#F5F2EA] placeholder:text-[#6E6A62] focus:border-[#C5A15D] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="c-msg" className="block text-xs font-medium text-[#D8D1C2]">Message</label>
                      <textarea
                        id="c-msg"
                        rows={3}
                        value={contactMsg}
                        onChange={(e) => setContactMsg(e.target.value)}
                        placeholder="How can we help you prepare?"
                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0D0D0D] px-4 py-2.5 text-sm text-[#F5F2EA] placeholder:text-[#6E6A62] focus:border-[#C5A15D] focus:outline-none"
                      />
                    </div>
                    {contactError && <p className="text-xs text-[#E88A8A]">{contactError}</p>}
                    <button
                      type="submit"
                      className="ve-btn-gold w-full rounded-full px-5 py-3 text-sm font-semibold cursor-pointer"
                    >
                      Send message
                    </button>
                  </form>
                )}
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Obsidian Footer */}
      <footer className="border-t border-white/[0.08] bg-[#080808] py-12">
        <div className="mx-auto flex max-w-[1280px] flex-col items-start justify-between gap-6 px-5 sm:flex-row sm:items-center sm:px-8">
          <div>
            <BrandMark variant="dark" size={23} />
            <p className="mt-2.5 text-xs text-[#A6A198]">
              © {new Date().getFullYear()} VARSITY EDGE Digital Learning Platform · Lagos, Nigeria
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-6 text-xs font-medium text-[#A6A198]">
            <button type="button" onClick={() => setLegalDoc('about')} className="hover:text-[#F5F2EA] transition-colors cursor-pointer">About</button>
            <button type="button" onClick={() => setLegalDoc('terms')} className="hover:text-[#F5F2EA] transition-colors cursor-pointer">Terms &amp; Conditions</button>
            <button type="button" onClick={() => setLegalDoc('privacy')} className="hover:text-[#F5F2EA] transition-colors cursor-pointer">Privacy Policy</button>
            <a href="#faq" className="hover:text-[#F5F2EA] transition-colors">FAQ</a>
            <a href="#contact" className="hover:text-[#F5F2EA] transition-colors">Support</a>
          </div>
        </div>
      </footer>

      {legalDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#080808]/80 backdrop-blur-md p-4">
          <div className="relative max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-white/[0.12] bg-[#171717] p-7 text-[#F5F2EA] shadow-2xl">
            <div className="pointer-events-none absolute inset-x-8 top-0 h-px ve-gold-hairline" />
            <div className="flex items-start justify-between gap-4">
              <h3 className="font-display text-lg font-semibold text-[#F5F2EA]">
                {legalDoc === 'about' && 'About VARSITY EDGE'}
                {legalDoc === 'terms' && 'Terms & Conditions'}
                {legalDoc === 'privacy' && 'Privacy Policy'}
              </h3>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setLegalDoc(null)}
                className="rounded-full p-1.5 text-[#A6A198] hover:bg-white/10 hover:text-[#F5F2EA] cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-sm leading-relaxed text-[#D8D1C2]/85">
              {legalDoc === 'about' && (
                <>
                  <p>VARSITY EDGE is a digital learning and computer-based examination institution designed for Nigerian students preparing for JAMB UTME, WAEC SSCE, and NECO examinations.</p>
                  <p>Our mission is to combine structured teaching, rigorous examination simulations, and honest academic analytics so candidates know exactly what to revise before exam day.</p>
                </>
              )}
              {legalDoc === 'terms' && (
                <>
                  <p>Accounts are personal and may not be shared or resold. Subscriptions grant time-bound access to the included programmes, video lessons, live classes, and CBT examinations configured for that package.</p>
                  <p>All examination attempts are validated and graded on the server. Attempting to scrape protected question banks or bypass access controls may result in account suspension.</p>
                </>
              )}
              {legalDoc === 'privacy' && (
                <>
                  <p>We store only the identity and academic records required to deliver your lessons, track viewing progress, grade examinations, and process verified subscriptions.</p>
                  <p>Student email addresses and phone numbers are isolated behind role-based security rules and are never exposed publicly to other learners.</p>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => setLegalDoc(null)}
              className="ve-btn-gold mt-7 w-full rounded-full py-2.5 text-sm font-semibold cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
