import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { checkAdminStatus, syncUserProfile } from '../lib/db';
import { BOOTSTRAP_ADMIN_EMAIL, auth, googleProvider } from '../lib/firebase';
import {
  consumeRedirectSignInPending,
  detectAuthEnvironment,
  mapFirebaseAuthError,
  markRedirectSignInPending,
  selectGoogleAuthMethod,
  shouldFallbackFromPopupToRedirect,
  type GoogleAuthMethod,
} from '../lib/googleAuthStrategy';
import type { UserProfile } from '../types';

export interface AuthDiagnosticState {
  code?: string;
  hostname?: string;
  canRetry: boolean;
  offerPopupFallback: boolean;
  offerRedirectFallback: boolean;
}

interface AuthContextValue {
  user: User | null;
  profile: UserProfile | null;
  authReady: boolean;
  isAdmin: boolean;
  isSigningIn: boolean;
  authError: string | null;
  authDiagnostic: AuthDiagnosticState | null;
  redirectSignedIn: boolean;
  clearRedirectSignedIn: () => void;
  clearAuthError: () => void;
  signInWithGoogle: (preferredMethod?: 'auto' | GoogleAuthMethod) => Promise<boolean>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Ensure getRedirectResult runs once per browser page load even across remounts
let redirectCheckPromise: Promise<{ user: User | null; error: unknown | null }> | null = null;
function resolveInitialRedirectOnce(): Promise<{ user: User | null; error: unknown | null }> {
  if (!redirectCheckPromise) {
    redirectCheckPromise = getRedirectResult(auth)
      .then((cred) => ({ user: cred?.user ?? null, error: null }))
      .catch((error: unknown) => ({ user: null, error }));
  }
  return redirectCheckPromise;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authDiagnostic, setAuthDiagnostic] = useState<AuthDiagnosticState | null>(null);
  const [redirectSignedIn, setRedirectSignedIn] = useState(false);
  const inFlightSignInRef = useRef(false);

  const loadProfileFor = useCallback(async (fbUser: User) => {
    try {
      const synced = await syncUserProfile({
        uid: fbUser.uid,
        displayName: fbUser.displayName || 'Student',
        email: fbUser.email || '',
        photoURL: fbUser.photoURL || undefined,
        emailVerified: fbUser.emailVerified,
      });
      const adminFlag =
        (fbUser.emailVerified && fbUser.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) ||
        (await checkAdminStatus(fbUser.uid, fbUser.email, fbUser.emailVerified));
      setProfile(synced);
      setIsAdmin(adminFlag);
      setAuthError(null);
      setAuthDiagnostic(null);
    } catch {
      setAuthError('Unable to load your profile right now. Please try refreshing.');
      setAuthDiagnostic({ canRetry: true, offerPopupFallback: false, offerRedirectFallback: false });
    }
  }, []);

  useEffect(() => {
    let active = true;
    let firstAuthStateSettled = false;
    let redirectCheckSettled = false;
    let redirectReturnedUser: User | null = null;
    const hadPendingRedirect = consumeRedirectSignInPending();

    const maybeFinishReady = (latestUser: User | null) => {
      if (!active || !firstAuthStateSettled || !redirectCheckSettled) return;
      if (hadPendingRedirect && !redirectReturnedUser && !latestUser) {
        setAuthError((prev) =>
          prev ??
          'Google sign-in did not complete after returning to the app. If your browser blocks cross-site cookies, tap Try Popup Sign-In below.',
        );
        setAuthDiagnostic((prev) =>
          prev ?? {
            code: 'auth/redirect-state-missing',
            canRetry: true,
            offerPopupFallback: true,
            offerRedirectFallback: false,
          },
        );
      }
      setAuthReady(true);
    };

    resolveInitialRedirectOnce().then(({ user: redirUser, error }) => {
      if (!active) return;
      redirectCheckSettled = true;
      redirectReturnedUser = redirUser;
      if (redirUser) {
        setRedirectSignedIn(true);
        setAuthError(null);
        setAuthDiagnostic(null);
      } else if (error) {
        const env = detectAuthEnvironment();
        const mapped = mapFirebaseAuthError(error, {
          method: 'redirect',
          isIframe: env.isIframe,
          hostname: env.hostname,
        });
        if (mapped.developerDiagnostic) {
          console.error('[auth-redirect]', mapped.developerDiagnostic);
        }
        if (!mapped.silent && mapped.userMessage) {
          setAuthError(mapped.userMessage);
          setAuthDiagnostic({
            code: mapped.code,
            hostname: env.hostname || undefined,
            canRetry: mapped.canRetry,
            offerPopupFallback: mapped.offerPopupFallback,
            offerRedirectFallback: mapped.offerRedirectFallback,
          });
        }
      }
      maybeFinishReady(auth.currentUser);
    });

    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (!active) return;
      setUser(fbUser);
      if (fbUser) {
        if (hadPendingRedirect) {
          setRedirectSignedIn(true);
        }
        void loadProfileFor(fbUser).finally(() => {
          if (!active) return;
          firstAuthStateSettled = true;
          maybeFinishReady(fbUser);
        });
      } else {
        setProfile(null);
        setIsAdmin(false);
        firstAuthStateSettled = true;
        maybeFinishReady(null);
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [loadProfileFor]);

  const clearAuthError = useCallback(() => {
    setAuthError(null);
    setAuthDiagnostic(null);
  }, []);

  const clearRedirectSignedIn = useCallback(() => {
    setRedirectSignedIn(false);
  }, []);

  const signInWithGoogle = useCallback(async (preferredMethod: 'auto' | GoogleAuthMethod = 'auto') => {
    if (inFlightSignInRef.current) return false;
    inFlightSignInRef.current = true;
    setIsSigningIn(true);
    setAuthError(null);
    setAuthDiagnostic(null);

    const env = detectAuthEnvironment();
    if (!env.isOnline) {
      setAuthError('You appear to be offline. Reconnect to the internet and tap Retry.');
      setAuthDiagnostic({
        code: 'auth/network-request-failed',
        canRetry: true,
        offerPopupFallback: false,
        offerRedirectFallback: false,
      });
      inFlightSignInRef.current = false;
      setIsSigningIn(false);
      return false;
    }

    const method: GoogleAuthMethod =
      preferredMethod === 'auto'
        ? selectGoogleAuthMethod(env)
        : preferredMethod === 'redirect' && env.isIframe
          ? 'popup'
          : preferredMethod;

    try {
      if (method === 'redirect') {
        markRedirectSignInPending();
        await signInWithRedirect(auth, googleProvider);
        return false;
      }

      await signInWithPopup(auth, googleProvider);
      return true;
    } catch (error) {
      if (method === 'redirect') {
        consumeRedirectSignInPending();
      }
      const mapped = mapFirebaseAuthError(error, {
        method,
        isIframe: env.isIframe,
        hostname: env.hostname,
      });

      // Automatic seamless fallback from blocked popup -> redirect on top-level browsers
      if (
        method === 'popup' &&
        preferredMethod === 'auto' &&
        shouldFallbackFromPopupToRedirect(mapped.code, env)
      ) {
        try {
          markRedirectSignInPending();
          await signInWithRedirect(auth, googleProvider);
          return false;
        } catch (redirError) {
          consumeRedirectSignInPending();
          const redirMapped = mapFirebaseAuthError(redirError, {
            method: 'redirect',
            isIframe: env.isIframe,
            hostname: env.hostname,
          });
          if (redirMapped.developerDiagnostic) {
            console.error('[auth-redirect-fallback]', redirMapped.developerDiagnostic);
          }
          if (!redirMapped.silent && redirMapped.userMessage) {
            setAuthError(redirMapped.userMessage);
            setAuthDiagnostic({
              code: redirMapped.code,
              hostname: env.hostname || undefined,
              canRetry: redirMapped.canRetry,
              offerPopupFallback: redirMapped.offerPopupFallback,
              offerRedirectFallback: redirMapped.offerRedirectFallback,
            });
          }
          return false;
        }
      }

      if (mapped.developerDiagnostic) {
        console.error('[auth-google]', mapped.developerDiagnostic);
      }
      if (!mapped.silent && mapped.userMessage) {
        setAuthError(mapped.userMessage);
        setAuthDiagnostic({
          code: mapped.code,
          hostname: env.hostname || undefined,
          canRetry: mapped.canRetry,
          offerPopupFallback: mapped.offerPopupFallback,
          offerRedirectFallback: mapped.offerRedirectFallback,
        });
      }
      return false;
    } finally {
      inFlightSignInRef.current = false;
      setIsSigningIn(false);
    }
  }, []);

  const logout = useCallback(async () => {
    consumeRedirectSignInPending();
    setRedirectSignedIn(false);
    setAuthError(null);
    setAuthDiagnostic(null);
    await signOut(auth);
    setProfile(null);
    setIsAdmin(false);
  }, []);

  const refreshProfile = useCallback(async () => {
    if (auth.currentUser) {
      await loadProfileFor(auth.currentUser);
    }
  }, [loadProfileFor]);

  return (
    <AuthContext.Provider
      value={{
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
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
