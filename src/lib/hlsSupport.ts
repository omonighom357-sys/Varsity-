/**
 * Honest browser HLS playback capability checks.
 * Never claims HLS works in browsers that lack native MPEG-URL playback without an HLS engine.
 */

export interface MediaPlaybackCompatibility {
  isHls: boolean;
  canPlayDirectly: boolean;
  requiresHlsEngine: boolean;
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

export function detectMediaPlaybackCompatibility(
  playbackUrl: string | null | undefined,
  provider?: string,
): MediaPlaybackCompatibility {
  if (!playbackUrl || provider === 'external_embed') {
    return { isHls: false, canPlayDirectly: Boolean(playbackUrl), requiresHlsEngine: false, message: null };
  }
  const hls = isHlsStreamUrl(playbackUrl);
  if (!hls) {
    return { isHls: false, canPlayDirectly: true, requiresHlsEngine: false, message: null };
  }
  const native = canBrowserPlayHlsNatively();
  if (native) {
    return { isHls: true, canPlayDirectly: true, requiresHlsEngine: false, message: null };
  }
  return {
    isHls: true,
    canPlayDirectly: false,
    requiresHlsEngine: true,
    message:
      'This browser does not support native HLS (.m3u8) video playback without an external player engine (e.g., hls.js or a provider embed). Open this session in Safari or ask your instructor for an embed/MP4 replay.',
  };
}
