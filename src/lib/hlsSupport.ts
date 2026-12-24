import Hls from 'hls.js';

/**
 * Browser HLS playback capability checks with real hls.js MSE support.
 * Distinguishes Safari/WebKit native HLS, hls.js MSE playback, direct MP4/embed, and unsupported browsers.
 */

export type MediaPlaybackEngine = 'native' | 'hls.js' | 'direct' | 'embed' | 'unsupported';

export interface MediaPlaybackCompatibility {
  isHls: boolean;
  canPlayDirectly: boolean;
  requiresHlsEngine: boolean;
  hlsJsSupported: boolean;
  playbackEngine: MediaPlaybackEngine;
  message: string | null;
}

export function isHlsStreamUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return /\.m3u8$/i.test(parsed.pathname) || parsed.searchParams.get('format')?.toLowerCase() === 'hls';
  } catch {
    return /\.m3u8(\?|$)/i.test(url);
  }
}

export function canBrowserPlayHlsNatively(): boolean {
  if (typeof document === 'undefined') return false;
  const video = document.createElement('video');
  const support = video.canPlayType('application/vnd.apple.mpegurl');
  return support === 'probably' || support === 'maybe';
}

export function canUseHlsJs(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return typeof Hls?.isSupported === 'function' && Hls.isSupported();
  } catch {
    return false;
  }
}

export function detectMediaPlaybackCompatibility(
  playbackUrl: string | null | undefined,
  provider?: string,
  options?: { nativeSupported?: boolean; hlsJsSupported?: boolean },
): MediaPlaybackCompatibility {
  if (!playbackUrl) {
    return {
      isHls: false,
      canPlayDirectly: false,
      requiresHlsEngine: false,
      hlsJsSupported: false,
      playbackEngine: 'unsupported',
      message: null,
    };
  }
  if (provider === 'external_embed') {
    return {
      isHls: false,
      canPlayDirectly: true,
      requiresHlsEngine: false,
      hlsJsSupported: false,
      playbackEngine: 'embed',
      message: null,
    };
  }
  const hls = isHlsStreamUrl(playbackUrl);
  if (!hls) {
    return {
      isHls: false,
      canPlayDirectly: true,
      requiresHlsEngine: false,
      hlsJsSupported: false,
      playbackEngine: 'direct',
      message: null,
    };
  }

  const native = options?.nativeSupported ?? canBrowserPlayHlsNatively();
  if (native) {
    return {
      isHls: true,
      canPlayDirectly: true,
      requiresHlsEngine: false,
      hlsJsSupported: false,
      playbackEngine: 'native',
      message: null,
    };
  }

  const hlsJs = options?.hlsJsSupported ?? canUseHlsJs();
  if (hlsJs) {
    return {
      isHls: true,
      canPlayDirectly: true,
      requiresHlsEngine: true,
      hlsJsSupported: true,
      playbackEngine: 'hls.js',
      message: null,
    };
  }

  return {
    isHls: true,
    canPlayDirectly: false,
    requiresHlsEngine: true,
    hlsJsSupported: false,
    playbackEngine: 'unsupported',
    message:
      'This browser supports neither native HLS (.m3u8) nor MediaSource Extensions for hls.js. Open this session in a modern browser or ask your instructor for an embed/MP4 replay.',
  };
}
