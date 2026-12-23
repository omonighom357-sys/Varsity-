import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { checkAdminStatus, syncUserProfile } from '../lib/db';
import { BOOTSTRAP_ADMIN_EMAIL, auth, googleProvider } from '../lib/firebase';
import type { UserProfile } from '../types';

interface AuthContextValue {
  user: User | null;
  profile: UserProfile | null;
  authReady: boolean;
  isAdmin: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<boolean>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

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
    } catch {
      setAuthError('Unable to load your profile right now. Please try refreshing.');
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setUser(fbUser);
      if (fbUser) {
        void loadProfileFor(fbUser).finally(() => setAuthReady(true));
      } else {
        setProfile(null);
        setIsAdmin(false);
        setAuthReady(true);
      }
    });
    return unsub;
  }, [loadProfileFor]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Sign-in cancelled.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError('Google sign-in could not be completed. Please allow popups and try again.');
      }
      return false;
    }
  }, []);

  const logout = useCallback(async () => {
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
        authError,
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
