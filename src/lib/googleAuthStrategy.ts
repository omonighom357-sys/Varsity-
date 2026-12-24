export type GoogleAuthMethod = 'popup' | 'redirect';

export interface AuthEnvironment {
  userAgent: string;
  isMobile: boolean;
  isAndroid: boolean;
  isIOS: boolean;
  isInAppBrowser: boolean;
  isStandalonePWA: boolean;
  isIframe: boolean;
  isOnline: boolean;
  hostname: string;
}

export interface MappedAuthError {
  code: string;
  userMessage: string | null;
  developerDiagnostic: string | null;
  silent: boolean;
  canRetry: boolean;
  offerPopupFallback: boolean;
  offerRedirectFallback: boolean;
}

export function detectAuthEnvironment(overrides?: Partial<AuthEnvironment>): AuthEnvironment {
  const hasWindow = typeof window !== 'undefined';
  const ua = overrides?.userAgent ?? (hasWindow ? window.navigator.userAgent || '' : '');
  const uaLower = ua.toLowerCase();

  const isAndroid = overrides?.isAndroid ?? /android/i.test(ua);
  const isIOS = overrides?.isIOS ?? /iphone|ipad|ipod/i.test(ua);
  const isMobile =
    overrides?.isMobile ??
    (isAndroid || isIOS || /mobile|windows phone|iemobile|opera mini/i.test(uaLower));

  // Common embedded mobile WebViews / in-app browsers where popups routinely fail
  const isInAppBrowser =
    overrides?.isInAppBrowser ??
    /; wv\)|\bwv\b|fbav|fban|instagram|line\/|micromessenger|tiktok|snapchat|gsa\//i.test(uaLower);

  let isStandalonePWA = overrides?.isStandalonePWA ?? false;
  if (overrides?.isStandalonePWA === undefined && hasWindow) {
    const mediaStandalone =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches;
    const iosStandalone =
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    isStandalonePWA = Boolean(mediaStandalone || iosStandalone);
  }

  let isIframe = overrides?.isIframe ?? false;
  if (overrides?.isIframe === undefined && hasWindow) {
    try {
      isIframe = window.self !== window.top;
    } catch {
      isIframe = true;
    }
  }

  const isOnline =
    overrides?.isOnline ?? (typeof navigator !== 'undefined' ? navigator.onLine !== false : true);
  const hostname = overrides?.hostname ?? (hasWindow ? window.location.hostname || '' : '');

  return {
    userAgent: ua,
    isMobile,
    isAndroid,
    isIOS,
    isInAppBrowser,
    isStandalonePWA,
    isIframe,
    isOnline,
    hostname,
  };
}

/**
 * Selects Google authentication transport based on browser capabilities:
 * - Inside cross-origin iframes: always popup (Google blocks OAuth inside iframes).
 * - Mobile browsers / standalone PWAs / in-app WebViews: redirect (avoids mobile popup restrictions).
 * - Desktop browsers (Chrome, Firefox, Edge, Safari): popup (with automatic redirect fallback if blocked).
 */
export function selectGoogleAuthMethod(env: AuthEnvironment): GoogleAuthMethod {
  if (env.isIframe) {
    return 'popup';
  }
  if (env.isMobile || env.isStandalonePWA || env.isInAppBrowser) {
    return 'redirect';
  }
  return 'popup';
}

export function shouldFallbackFromPopupToRedirect(errorCode: string, env: AuthEnvironment): boolean {
  if (env.isIframe) return false;
  return (
    errorCode === 'auth/popup-blocked' ||
    errorCode === 'auth/operation-not-supported-in-this-environment'
  );
}

export function extractFirebaseErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.trim()) {
      return code.trim();
    }
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const match = msg.match(/\((auth\/[a-z0-9\-]+)\)/i) || msg.match(/\b(auth\/[a-z0-9\-]+)\b/i);
  return match ? match[1].toLowerCase() : 'auth/unknown';
}

export function mapFirebaseAuthError(
  error: unknown,
  context: { method?: GoogleAuthMethod; isIframe?: boolean; hostname?: string } = {},
): MappedAuthError {
  const code = extractFirebaseErrorCode(error);
  const host = context.hostname || 'current domain';

  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/user-cancelled':
    case 'auth/redirect-cancelled-by-user':
      return {
        code,
        userMessage: null,
        developerDiagnostic: null,
        silent: true,
        canRetry: false,
        offerPopupFallback: false,
        offerRedirectFallback: false,
      };

    case 'auth/popup-blocked':
      return {
        code,
        userMessage: context.isIframe
          ? 'Your browser blocked the Google sign-in window. Please allow popups for this site and tap Sign In again.'
          : 'Your browser blocked the Google sign-in popup. Allow popups in your browser settings or continue with full-page redirect sign-in.',
        developerDiagnostic: null,
        silent: false,
        canRetry: true,
        offerPopupFallback: false,
        offerRedirectFallback: !context.isIframe,
      };

    case 'auth/operation-not-supported-in-this-environment':
      return {
        code,
        userMessage: context.isIframe
          ? 'Popup authentication is restricted in this embedded view. Open VARSITY EDGE directly in your browser tab and try again.'
          : 'This browser environment cannot open a sign-in popup. Continuing with full-page Google sign-in is recommended.',
        developerDiagnostic: `Firebase Auth (${code}) on method=${context.method || 'popup'}, isIframe=${Boolean(context.isIframe)}.`,
        silent: false,
        canRetry: true,
        offerPopupFallback: false,
        offerRedirectFallback: !context.isIframe,
      };

    case 'auth/network-request-failed':
    case 'auth/timeout':
      return {
        code,
        userMessage: 'Network interruption during Google sign-in. Check your internet connection and tap Retry.',
        developerDiagnostic: `Network failure (${code}) communicating with Firebase Auth.`,
        silent: false,
        canRetry: true,
        offerPopupFallback: false,
        offerRedirectFallback: false,
      };

    case 'auth/unauthorized-domain':
      return {
        code,
        userMessage: context.hostname
          ? `Google sign-in is not yet enabled for this web address (${context.hostname}). Please try again later or contact support.`
          : 'Google sign-in is not yet enabled for this web address. Please try again later or contact support.',
        developerDiagnostic: `Unauthorized OAuth domain "${host}". Add it in Firebase Console -> Authentication -> Settings -> Authorized domains.`,
        silent: false,
        canRetry: false,
        offerPopupFallback: false,
        offerRedirectFallback: false,
      };

    case 'auth/operation-not-allowed':
    case 'auth/invalid-api-key':
    case 'auth/app-not-authorized':
    case 'auth/configuration-not-found':
      return {
        code,
        userMessage:
          'Google sign-in could not be initialized due to an authentication configuration issue. Please try again shortly.',
        developerDiagnostic: `Firebase Auth configuration error (${code}). Verify Google sign-in provider and OAuth client settings in Firebase Console.`,
        silent: false,
        canRetry: false,
        offerPopupFallback: false,
        offerRedirectFallback: false,
      };

    case 'auth/web-storage-unsupported':
      return {
        code,
        userMessage:
          'Browser storage or cookies required for Google sign-in are disabled. Enable cookies (or exit private mode) and try again.',
        developerDiagnostic: `Browser storage unsupported (${code}).`,
        silent: false,
        canRetry: true,
        offerPopupFallback: false,
        offerRedirectFallback: false,
      };

    case 'auth/account-exists-with-different-credential':
      return {
        code,
        userMessage:
          'An account with this email already exists using a different sign-in method. Sign in with your existing method first.',
        developerDiagnostic: null,
        silent: false,
        canRetry: false,
        offerPopupFallback: false,
        offerRedirectFallback: false,
      };

    case 'auth/user-disabled':
      return {
        code,
        userMessage: 'This account has been disabled. Please contact VARSITY EDGE support.',
        developerDiagnostic: null,
        silent: false,
        canRetry: false,
        offerPopupFallback: false,
        offerRedirectFallback: false,
      };

    case 'auth/too-many-requests':
      return {
        code,
        userMessage: 'Too many sign-in attempts in a short time. Please wait a minute and try again.',
        developerDiagnostic: null,
        silent: false,
        canRetry: true,
        offerPopupFallback: false,
        offerRedirectFallback: false,
      };

    default:
      return {
        code,
        userMessage: 'Google sign-in could not be completed right now. Please try again.',
        developerDiagnostic: `Unhandled Firebase Google sign-in error (${code}).`,
        silent: false,
        canRetry: true,
        offerPopupFallback: context.method === 'redirect',
        offerRedirectFallback: !context.isIframe && context.method === 'popup',
      };
  }
}

const REDIRECT_PENDING_KEY = 've_google_redirect_pending_v1';
const REDIRECT_TTL_MS = 10 * 60 * 1000;

export function markRedirectSignInPending(nowMs = Date.now()): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(REDIRECT_PENDING_KEY, JSON.stringify({ startedAtMs: nowMs }));
  } catch {
    // sessionStorage unavailable in restricted private modes
  }
}

export function consumeRedirectSignInPending(nowMs = Date.now()): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.sessionStorage.getItem(REDIRECT_PENDING_KEY);
    if (!raw) return false;
    window.sessionStorage.removeItem(REDIRECT_PENDING_KEY);
    const parsed = JSON.parse(raw) as { startedAtMs?: number };
    return (
      typeof parsed?.startedAtMs === 'number' &&
      nowMs >= parsed.startedAtMs &&
      nowMs - parsed.startedAtMs <= REDIRECT_TTL_MS
    );
  } catch {
    return false;
  }
}
