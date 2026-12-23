import React, { useEffect, useState } from 'react';
import { Download, WifiOff, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return { isInstallable: Boolean(deferredPrompt), isInstalled, isIOS, install };
}

export const PWAInstallButton: React.FC<{ compact?: boolean; variant?: 'light' | 'dark' }> = ({
  compact = false,
  variant = 'light',
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled || (!isInstallable && !isIOS)) {
    return null;
  }

  const isDark = variant === 'dark';
  const sizeClasses = compact ? 'px-3 py-1.5 text-xs' : 'px-4 py-2 text-sm';

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={`inline-flex items-center justify-center gap-2 rounded-full border font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${sizeClasses} ${
          isDark
            ? 'border-[#C5A15D]/35 bg-[#C5A15D]/10 text-[#E2C98E] hover:border-[#E2C98E]/60 hover:bg-[#C5A15D]/18'
            : 'border-[#C5A15D]/45 bg-[#C5A15D]/10 text-[#8C6E34] hover:bg-[#C5A15D]/20'
        }`}
      >
        <Download className="h-3.5 w-3.5" />
        Install App
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowIOSGuide(true)}
        className={`inline-flex items-center justify-center gap-2 rounded-full border font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${sizeClasses} ${
          isDark
            ? 'border-white/15 bg-transparent text-[#D8D1C2] hover:border-[#C5A15D]/45 hover:text-[#E2C98E]'
            : 'border-[#D8D1C2] bg-[#FCFBF7] text-[#080808] hover:border-[#C5A15D]'
        }`}
      >
        <Download className="h-3.5 w-3.5" />
        Add to Home
      </button>
      {showIOSGuide && (
        <div className="ve-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-[#080808]/80 backdrop-blur-md p-4">
          <div className="ve-obsidian-card ve-modal-enter relative w-full max-w-sm overflow-hidden rounded-2xl p-6 shadow-2xl">
            <div className="pointer-events-none absolute inset-x-8 top-0 h-px ve-gold-hairline" />
            <div className="flex items-start justify-between gap-4">
              <h3 className="font-display text-lg font-semibold text-[#F5F2EA]">Install on iPhone or iPad</h3>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="Close install guide"
                className="rounded-full p-1 text-[#A6A198] hover:bg-[#202020] hover:text-[#F5F2EA] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-[#A6A198]">
              1. Tap the <strong className="text-[#F5F2EA]">Share</strong> icon in the Safari toolbar.
              <br />
              2. Scroll down and tap <strong className="text-[#F5F2EA]">Add to Home Screen</strong>.
            </p>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="ve-btn-gold mt-5 w-full rounded-full px-4 py-2.5 text-sm font-semibold cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-full border border-[#C5A15D]/40 bg-[#171717] px-4 py-2 text-xs font-medium text-[#E2C98E] shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 text-[#C5A15D]" />
      <span>Offline mode — viewing cached content. Exam submission requires connectivity.</span>
    </div>
  );
};
