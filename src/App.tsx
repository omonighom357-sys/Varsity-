import React, { useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './components/AuthContext';
import { BrandSymbol } from './components/BrandMark';
import { CBTEngine } from './components/CBTEngine';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator } from './components/PWAControls';
import { PortalApp } from './components/PortalApp';
import { PublicSite } from './components/PublicSite';
import {
  INITIAL_COURSES,
  INITIAL_EXAMINATIONS,
  INITIAL_INSTRUCTORS,
  INITIAL_LESSONS,
  INITIAL_LIVE_SESSIONS,
  INITIAL_PLANS,
  INITIAL_PROGRAMMES,
} from './lib/catalog';
import {
  fetchCourseLessons,
  fetchLiveSessions,
  fetchPublicCourses,
  fetchPublicExams,
  fetchPublicInstructors,
  fetchPublicPlans,
  fetchPublicProgrammes,
} from './lib/db';
import type {
  Course,
  Examination,
  InstructorProfile,
  Lesson,
  LiveSession,
  PortalView,
  Programme,
  SubscriptionPlan,
} from './types';

function extractPaymentRefFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const ref =
      params.get('payment_ref') ||
      params.get('trxref') ||
      params.get('reference') ||
      '';
    return /^[a-zA-Z0-9_\-]{4,160}$/.test(ref.trim()) ? ref.trim() : null;
  } catch {
    return null;
  }
}

function AppInner() {
  const {
    user,
    profile,
    authReady,
    isAdmin,
    isSigningIn,
    authError,
    authDiagnostic,
    redirectSignedIn,
    clearRedirectSignedIn,
    clearAuthError,
    signInWithGoogle,
    logout,
    refreshProfile,
  } = useAuth();
  const [pendingPaymentRef, setPendingPaymentRef] = useState<string | null>(() =>
    extractPaymentRefFromUrl(),
  );
  const [mode, setMode] = useState<'public' | 'portal' | 'cbt'>('public');
  const [portalView, setPortalView] = useState<PortalView>('dashboard');
  const [activeExamId, setActiveExamId] = useState<string>('exam-jamb-math-mock');

  const [programmes, setProgrammes] = useState<Programme[]>(INITIAL_PROGRAMMES);
  const [courses, setCourses] = useState<Course[]>(INITIAL_COURSES);
  const [lessons, setLessons] = useState<Lesson[]>(INITIAL_LESSONS);
  const [exams, setExams] = useState<Examination[]>(INITIAL_EXAMINATIONS);
  const [plans, setPlans] = useState<SubscriptionPlan[]>(INITIAL_PLANS);
  const [instructors, setInstructors] = useState<InstructorProfile[]>(INITIAL_INSTRUCTORS);
  const [liveSessions, setLiveSessions] = useState<LiveSession[]>(INITIAL_LIVE_SESSIONS);

  const loadCatalog = useCallback(async () => {
    const [p, c, l, e, pl, ins, ls] = await Promise.all([
      fetchPublicProgrammes(),
      fetchPublicCourses(),
      fetchCourseLessons(),
      fetchPublicExams(),
      fetchPublicPlans(),
      fetchPublicInstructors(),
      fetchLiveSessions(),
    ]);
    setProgrammes(p);
    setCourses(c);
    setLessons(l);
    setExams(e);
    setPlans(pl);
    setInstructors(ins);
    setLiveSessions(ls);
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    if (pendingPaymentRef && user && profile) {
      setPortalView('subscription');
      setMode('portal');
    }
  }, [pendingPaymentRef, user, profile]);

  useEffect(() => {
    if (redirectSignedIn && user && profile) {
      setPortalView(pendingPaymentRef ? 'subscription' : 'dashboard');
      setMode('portal');
      clearRedirectSignedIn();
    }
  }, [redirectSignedIn, user, profile, pendingPaymentRef, clearRedirectSignedIn]);

  const handleSignIn = async (preferredMethod: 'auto' | 'popup' | 'redirect' = 'auto') => {
    const ok = await signInWithGoogle(preferredMethod);
    if (ok) {
      setPortalView(pendingPaymentRef ? 'subscription' : 'dashboard');
      setMode('portal');
    }
  };

  if (!authReady) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-5 bg-[#080808]">
        <BrandSymbol variant="dark" size={42} />
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-white/10 border-t-[#C5A15D]" />
      </div>
    );
  }

  if (mode === 'cbt') {
    return (
      <>
        <CBTEngine
          examId={activeExamId}
          userId={user?.uid}
          onExit={() => setMode(user && profile ? 'portal' : 'public')}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (mode === 'portal' && user && profile) {
    return (
      <>
        <PortalApp
          profile={profile}
          isAdmin={isAdmin}
          programmes={programmes}
          courses={courses}
          lessons={lessons}
          exams={exams}
          plans={plans}
          liveSessions={liveSessions}
          instructors={instructors}
          initialView={portalView}
          pendingPaymentRef={pendingPaymentRef}
          onPaymentRefHandled={() => setPendingPaymentRef(null)}
          onStartExam={(examId) => {
            setActiveExamId(examId);
            setMode('cbt');
          }}
          onRefreshCatalog={() => void loadCatalog()}
          onRefreshProfile={() => void refreshProfile()}
          onBackToPublic={() => setMode('public')}
          onLogout={async () => {
            await logout();
            setMode('public');
          }}
        />
        <OfflineIndicator />
      </>
    );
  }

  return (
    <>
      <PublicSite
        programmes={programmes}
        courses={courses}
        plans={plans}
        instructors={instructors}
        liveSessions={liveSessions}
        isSignedIn={Boolean(user && profile)}
        isSigningIn={isSigningIn}
        onSignIn={(method) => void handleSignIn(method)}
        onOpenPortal={(targetView) => {
          if (targetView) setPortalView(targetView as PortalView);
          setMode('portal');
        }}
        onTryCBT={(examId) => {
          setActiveExamId(examId);
          setMode('cbt');
        }}
        authError={authError}
        authDiagnostic={authDiagnostic}
        onClearAuthError={clearAuthError}
      />
      <OfflineIndicator />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AppInner />
      </AuthProvider>
    </ErrorBoundary>
  );
}
