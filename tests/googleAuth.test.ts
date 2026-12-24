import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  consumeRedirectSignInPending,
  detectAuthEnvironment,
  extractFirebaseErrorCode,
  mapFirebaseAuthError,
  markRedirectSignInPending,
  selectGoogleAuthMethod,
  shouldFallbackFromPopupToRedirect,
} from '../src/lib/googleAuthStrategy.ts';

describe('Google Auth Strategy — Desktop vs Android Mobile & Environment Selection', () => {
  it('selects popup for Desktop Chrome, Firefox, and Edge', () => {
    const desktopUAs = [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    ];
    for (const ua of desktopUAs) {
      const env = detectAuthEnvironment({
        userAgent: ua,
        isStandalonePWA: false,
        isIframe: false,
        isOnline: true,
        hostname: 'varsityedge.test',
      });
      assert.equal(env.isMobile, false);
      assert.equal(selectGoogleAuthMethod(env), 'popup');
    }
  });

  it('selects redirect for Android Chrome, restricted Android WebViews, iOS Safari, and Standalone PWAs', () => {
    const mobileUAs = [
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (Linux; Android 13; SM-A546B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
    ];
    for (const ua of mobileUAs) {
      const env = detectAuthEnvironment({
        userAgent: ua,
        isStandalonePWA: false,
        isIframe: false,
        isOnline: true,
        hostname: 'varsityedge.test',
      });
      assert.equal(env.isMobile, true);
      assert.equal(selectGoogleAuthMethod(env), 'redirect');
    }

    const standaloneDesktop = detectAuthEnvironment({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      isStandalonePWA: true,
      isIframe: false,
      isOnline: true,
      hostname: 'varsityedge.test',
    });
    assert.equal(selectGoogleAuthMethod(standaloneDesktop), 'redirect');
  });

  it('retains popup when embedded inside an iframe (preventing X-Frame-Options denial)', () => {
    const iframeMobile = detectAuthEnvironment({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
      isStandalonePWA: false,
      isIframe: true,
      isOnline: true,
      hostname: 'ais-dev-example.run.app',
    });
    assert.equal(selectGoogleAuthMethod(iframeMobile), 'popup');
    assert.equal(shouldFallbackFromPopupToRedirect('auth/popup-blocked', iframeMobile), false);
  });

  it('only falls back from popup to redirect on popup-blocked / unsupported outside iframes', () => {
    const topLevelDesktop = detectAuthEnvironment({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36',
      isStandalonePWA: false,
      isIframe: false,
      isOnline: true,
      hostname: 'varsityedge.test',
    });
    assert.equal(shouldFallbackFromPopupToRedirect('auth/popup-blocked', topLevelDesktop), true);
    assert.equal(
      shouldFallbackFromPopupToRedirect('auth/operation-not-supported-in-this-environment', topLevelDesktop),
      true,
    );
    assert.equal(shouldFallbackFromPopupToRedirect('auth/popup-closed-by-user', topLevelDesktop), false);
    assert.equal(shouldFallbackFromPopupToRedirect('auth/network-request-failed', topLevelDesktop), false);
    assert.equal(shouldFallbackFromPopupToRedirect('auth/unauthorized-domain', topLevelDesktop), false);
  });
});

describe('Google Auth Error Mapping — Actionable Diagnostics Without False Popup Blame', () => {
  it('handles user cancellation and duplicate popup suppression silently without alarming errors', () => {
    for (const code of [
      'auth/popup-closed-by-user',
      'auth/cancelled-popup-request',
      'auth/user-cancelled',
      'auth/redirect-cancelled-by-user',
    ]) {
      const mapped = mapFirebaseAuthError({ code, message: `Firebase: Error (${code}).` });
      assert.equal(mapped.silent, true);
      assert.equal(mapped.userMessage, null);
    }
  });

  it('maps popup-blocked, network-request-failed, unauthorized-domain, and config failures accurately', () => {
    const popupBlocked = mapFirebaseAuthError({ code: 'auth/popup-blocked' }, { method: 'popup', isIframe: false });
    assert.equal(popupBlocked.silent, false);
    assert.equal(popupBlocked.offerRedirectFallback, true);
    assert.match(popupBlocked.userMessage || '', /popup|redirect/i);

    const networkErr = mapFirebaseAuthError({ code: 'auth/network-request-failed' });
    assert.equal(networkErr.canRetry, true);
    assert.match(networkErr.userMessage || '', /network/i);
    assert.equal((networkErr.userMessage || '').toLowerCase().includes('allow popups'), false);

    const domainErr = mapFirebaseAuthError(
      { code: 'auth/unauthorized-domain' },
      { hostname: 'example.custom.edu' },
    );
    assert.equal(domainErr.canRetry, false);
    assert.match(domainErr.developerDiagnostic || '', /Authorized domains/i);
    assert.equal((domainErr.userMessage || '').toLowerCase().includes('allow popups'), false);

    const configErr = mapFirebaseAuthError({ code: 'auth/operation-not-allowed' });
    assert.match(configErr.developerDiagnostic || '', /auth\/operation-not-allowed/);
    assert.equal((configErr.userMessage || '').toLowerCase().includes('allow popups'), false);
    assert.equal((configErr.userMessage || '').includes('AIza'), false);

    assert.equal(
      extractFirebaseErrorCode(new Error('Firebase: Error (auth/web-storage-unsupported).')),
      'auth/web-storage-unsupported',
    );
  });
});

describe('Redirect State Persistence & Build/Config Guardrails', () => {
  it('tracks pending mobile redirect state across page reload and expires stale markers', () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    };
    try {
      const t0 = 1_700_000_000_000;
      markRedirectSignInPending(t0);
      assert.equal(consumeRedirectSignInPending(t0 + 5_000), true);
      // Consumed once -> second check returns false
      assert.equal(consumeRedirectSignInPending(t0 + 6_000), false);

      // Expired after 10 minutes
      markRedirectSignInPending(t0);
      assert.equal(consumeRedirectSignInPending(t0 + 11 * 60 * 1000), false);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('retains existing Firebase project config and Workbox /__/auth denylist', () => {
    const cfgRaw = fs.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8');
    const cfg = JSON.parse(cfgRaw) as { projectId?: string; authDomain?: string; firestoreDatabaseId?: string };
    assert.equal(cfg.projectId, 'gen-lang-client-0043390963');
    assert.equal(cfg.authDomain, 'gen-lang-client-0043390963.firebaseapp.com');
    assert.equal(cfg.firestoreDatabaseId, 'ai-studio-f6cbc1a2-b9ff-4a84-ad11-ef33487b0490');

    const viteCfg = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    assert.match(viteCfg, /navigateFallbackDenylist/);
    assert.match(viteCfg, /__\\\/auth/);
  });
});
