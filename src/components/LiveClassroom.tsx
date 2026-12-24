import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Clock,
  Eraser,
  HelpCircle,
  Lock,
  Megaphone,
  MessageSquare,
  Pin,
  PlayCircle,
  Radio,
  RefreshCw,
  Send,
  ThumbsUp,
  Users,
  Video,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import Hls from 'hls.js';
import { canAccessLiveSession, formatRequiredPlanLabel, type EntitlementSnapshot } from '../lib/entitlements';
import { getAuthHeaders } from '../lib/firebase';
import { detectMediaPlaybackCompatibility } from '../lib/hlsSupport';
import type { LiveBroadcastProvider, LiveMessage, LiveSession } from '../types';

interface LiveClassroomProps {
  sessions: LiveSession[];
  userId: string;
  userName: string;
  entitlements?: EntitlementSnapshot;
  onGoToSubscription?: () => void;
}

interface PlaybackState {
  provider: LiveBroadcastProvider;
  configured: boolean;
  infrastructureState?: 'operational' | 'configured' | 'unavailable';
  playbackUrl: string | null;
  statusMessage: string;
}

interface ReplayState {
  sessionId: string;
  title: string;
  recordingTitle: string;
  durationSeconds: number;
  playbackUrl: string;
  provider: LiveBroadcastProvider;
}

interface HlsVideoStageProps {
  src: string;
  provider: LiveBroadcastProvider;
  title: string;
  autoPlay?: boolean;
  onError: () => void;
  className?: string;
}

const HlsVideoStage: React.FC<HlsVideoStageProps> = ({
  src,
  provider,
  title,
  autoPlay = false,
  onError,
  className = 'h-full w-full bg-black object-contain',
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const compat = useMemo(() => detectMediaPlaybackCompatibility(src, provider), [src, provider]);

  useEffect(() => {
    if (provider === 'external_embed') return;
    const video = videoRef.current;
    if (!video || !src) return;

    if (compat.playbackEngine === 'hls.js' && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
      });
      let fatalRecoveryAttempted = false;
      hls.loadSource(src);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (autoPlay) {
          void video.play().catch(() => {});
        }
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (!fatalRecoveryAttempted && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          fatalRecoveryAttempted = true;
          hls.startLoad();
          return;
        }
        if (!fatalRecoveryAttempted && data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          fatalRecoveryAttempted = true;
          hls.recoverMediaError();
          return;
        }
        onError();
      });
      return () => {
        hls.destroy();
      };
    }

    if (compat.playbackEngine === 'native' || compat.playbackEngine === 'direct') {
      video.src = src;
      if (autoPlay) {
        void video.play().catch(() => {});
      }
      return () => {
        video.removeAttribute('src');
        video.load();
      };
    }
  }, [src, provider, compat.playbackEngine, autoPlay, onError]);

  if (provider === 'external_embed') {
    return (
      <iframe
        src={src}
        title={title}
        className="h-full w-full border-0"
        allow="autoplay; fullscreen; picture-in-picture"
        sandbox="allow-scripts allow-same-origin allow-presentation"
      />
    );
  }

  return (
    <video
      ref={videoRef}
      controls
      playsInline
      autoPlay={autoPlay}
      onError={onError}
      className={className}
    />
  );
};

type ConnStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline';

export const LiveClassroom: React.FC<LiveClassroomProps> = ({
  sessions: initialSessions,
  userId,
  userName,
  entitlements,
  onGoToSubscription,
}) => {
  const [sessions, setSessions] = useState<LiveSession[]>(initialSessions);
  const [statusFilter, setStatusFilter] = useState<'all' | 'live' | 'scheduled' | 'ended'>('all');
  const [activeSession, setActiveSession] = useState<LiveSession | null>(null);
  const [playback, setPlayback] = useState<PlaybackState | null>(null);
  const [streamToken, setStreamToken] = useState<string>('');
  const [connStatus, setConnStatus] = useState<ConnStatus>('idle');
  const [messages, setMessages] = useState<LiveMessage[]>([]);
  const [feedTab, setFeedTab] = useState<'qa' | 'chat' | 'announcements'>('qa');
  const [accessNotice, setAccessNotice] = useState('');
  const [sendError, setSendError] = useState('');
  const [text, setText] = useState('');
  const [mediaError, setMediaError] = useState(false);
  const [showWhiteboard, setShowWhiteboard] = useState(false);
  const [darkBoard, setDarkBoard] = useState(true);
  const [replay, setReplay] = useState<ReplayState | null>(null);
  const [replayError, setReplayError] = useState(false);
  const [replayBusyId, setReplayBusyId] = useState<string | null>(null);
  const [joiningId, setJoiningId] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const sseRef = useRef<EventSource | null>(null);
  const heartbeatRef = useRef<number | null>(null);
  const activeIdRef = useRef<string | null>(null);

  const fetchServerSessions = useCallback(async () => {
    try {
      const res = await fetch('/api/live/sessions');
      if (!res.ok) return;
      const data = (await res.json()) as { sessions?: LiveSession[] };
      if (Array.isArray(data.sessions) && data.sessions.length > 0) {
        setSessions(data.sessions);
      }
    } catch {
      // fall back to initialSessions prop
    }
  }, []);

  useEffect(() => {
    void fetchServerSessions();
  }, [fetchServerSessions]);

  const cleanupRoomTimers = useCallback(() => {
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }
    if (heartbeatRef.current) {
      window.clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
    }
  }, []);

  const leaveRoom = useCallback(async () => {
    const sid = activeIdRef.current;
    cleanupRoomTimers();
    activeIdRef.current = null;
    setActiveSession(null);
    setPlayback(null);
    setStreamToken('');
    setConnStatus('idle');
    setMediaError(false);
    if (sid) {
      try {
        const headers = await getAuthHeaders();
        await fetch(`/api/live/sessions/${sid}/leave`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          keepalive: true,
        });
      } catch {
        // ignore network error on leave
      }
    }
    void fetchServerSessions();
  }, [cleanupRoomTimers, fetchServerSessions]);

  useEffect(() => {
    return () => {
      cleanupRoomTimers();
    };
  }, [cleanupRoomTimers]);

  const connectSse = useCallback(
    (sessionId: string, token: string) => {
      if (sseRef.current) sseRef.current.close();
      setConnStatus('connecting');
      const es = new EventSource(`/api/live/sessions/${sessionId}/events?streamToken=${encodeURIComponent(token)}`);
      sseRef.current = es;

      es.addEventListener('connected', () => {
        setConnStatus('connected');
      });
      es.addEventListener('session:updated', (evt) => {
        const updated = JSON.parse((evt as MessageEvent).data) as LiveSession;
        setActiveSession((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev));
        setSessions((prev) => prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s)));
      });
      es.addEventListener('audience:updated', (evt) => {
        const { activeViewerCount } = JSON.parse((evt as MessageEvent).data) as { activeViewerCount: number };
        setActiveSession((prev) => (prev ? { ...prev, activeViewerCount } : prev));
      });
      es.addEventListener('message:created', (evt) => {
        const msg = JSON.parse((evt as MessageEvent).data) as LiveMessage;
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      });
      es.addEventListener('message:updated', (evt) => {
        const msg = JSON.parse((evt as MessageEvent).data) as LiveMessage;
        setMessages((prev) => {
          if (msg.moderationStatus === 'hidden') return prev.filter((m) => m.id !== msg.id);
          return prev.some((m) => m.id === msg.id)
            ? prev.map((m) => (m.id === msg.id ? msg : m))
            : [...prev, msg];
        });
      });
      es.addEventListener('message:deleted', (evt) => {
        const { id } = JSON.parse((evt as MessageEvent).data) as { id: string };
        setMessages((prev) => prev.filter((m) => m.id !== id));
      });
      es.onerror = () => {
        setConnStatus(navigator.onLine ? 'reconnecting' : 'offline');
      };
    },
    [],
  );

  const joinRoom = async (session: LiveSession) => {
    setAccessNotice('');
    setSendError('');
    setMediaError(false);

    if (entitlements && !canAccessLiveSession(session, entitlements)) {
      setAccessNotice(
        entitlements.isExpired
          ? 'Your subscription has expired. Renew your plan to join live classrooms.'
          : `${session.title} requires ${formatRequiredPlanLabel(session.requiredPlan)} with Live Class access.`,
      );
      return;
    }

    setJoiningId(session.id);
    try {
      const authHeaders = await getAuthHeaders();
      const endpoint = `/api/live/sessions/${session.id}/join`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({}),
      });
      const { ApiHttpError, ApiResponseParseError, parseApiJsonResponse } = await import('../lib/apiClient');
      let data: {
        session?: LiveSession;
        playback?: PlaybackState;
        streamToken?: string;
        messages?: LiveMessage[];
        error?: string;
        code?: string;
      };
      try {
        data = await parseApiJsonResponse(res, endpoint);
      } catch (err) {
        if (err instanceof ApiHttpError) {
          setAccessNotice(
            err.status === 401
              ? 'Please sign in again to enter the live classroom.'
              : err.code === 'SUBSCRIPTION_EXPIRED'
                ? 'Your subscription has expired. Renew your plan to join live classrooms.'
                : err.message || 'Your current plan does not include access to this live classroom.',
          );
        } else if (err instanceof ApiResponseParseError) {
          setAccessNotice(err.message);
        } else {
          setAccessNotice('Could not verify classroom access right now. Please check your connection and try again.');
        }
        return;
      }

      const joined = data.session || session;
      setActiveSession(joined);
      activeIdRef.current = joined.id;
      setPlayback(data.playback || null);
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      if (data.streamToken) {
        setStreamToken(data.streamToken);
        connectSse(joined.id, data.streamToken);
      }

      // Server-authoritative attendance heartbeat every 30s (no client duration sent)
      if (heartbeatRef.current) window.clearInterval(heartbeatRef.current);
      heartbeatRef.current = window.setInterval(async () => {
        if (!activeIdRef.current) return;
        try {
          const h = await getAuthHeaders();
          await fetch(`/api/live/sessions/${activeIdRef.current}/heartbeat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...h },
          });
        } catch {
          // heartbeat retries next cycle
        }
      }, 30_000);
    } catch {
      setAccessNotice('Could not verify classroom access right now. Please check your connection and try again.');
    } finally {
      setJoiningId(null);
    }
  };

  const openReplay = async (session: LiveSession) => {
    setAccessNotice('');
    setReplayBusyId(session.id);
    try {
      const headers = await getAuthHeaders();
      const endpoint = `/api/live/sessions/${session.id}/recording`;
      const res = await fetch(endpoint, { headers });
      const { parseApiJsonResponse } = await import('../lib/apiClient');
      const data = await parseApiJsonResponse<{
        recording?: ReplayState;
        error?: string;
        code?: string;
      }>(res, endpoint);
      if (!data.recording) {
        setAccessNotice('Recording is not available for this session yet.');
        return;
      }
      setReplayError(false);
      setReplay(data.recording);
    } catch (err) {
      setAccessNotice(err instanceof Error ? err.message : 'Could not load classroom recording right now.');
    } finally {
      setReplayBusyId(null);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || !text.trim()) return;
    setSendError('');
    const kind = feedTab === 'qa' ? 'question' : 'chat';
    try {
      const headers = await getAuthHeaders();
      const endpoint = `/api/live/sessions/${activeSession.id}/messages`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ text: text.trim(), kind }),
      });
      const { parseApiJsonResponse } = await import('../lib/apiClient');
      const data = await parseApiJsonResponse<{ message?: LiveMessage; error?: string }>(res, endpoint);
      setText('');
      if (data.message) {
        setMessages((prev) => (prev.some((m) => m.id === data.message!.id) ? prev : [...prev, data.message!]));
      }
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Network error while sending message.');
    }
  };

  const handleUpvote = async (messageId: string) => {
    if (!activeSession) return;
    const headers = await getAuthHeaders();
    const res = await fetch(`/api/live/sessions/${activeSession.id}/messages/${messageId}/upvote`, {
      method: 'POST',
      headers,
    });
    if (res.ok) {
      const data = (await res.json()) as { message?: LiveMessage };
      if (data.message) {
        setMessages((prev) => prev.map((m) => (m.id === data.message!.id ? data.message! : m)));
      }
    }
  };

  useEffect(() => {
    if (!activeSession || !showWhiteboard || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = darkBoard ? '#111111' : '#F5F2EA';
    ctx.fillRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    ctx.fillStyle = darkBoard ? '#F5F2EA' : '#080808';
    ctx.font = '600 18px "Sora", sans-serif';
    ctx.fillText(`Study Whiteboard · ${activeSession.title}`, 24, 38);
    ctx.fillStyle = darkBoard ? '#A6A198' : '#4A463F';
    ctx.font = '13px "DM Sans", sans-serif';
    ctx.fillText('Scratchpad for worked equations and revision notes (local to your device).', 24, 62);
  }, [activeSession, showWhiteboard, darkBoard]);

  const drawPoint = (e: React.PointerEvent<HTMLCanvasElement>, start: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    ctx.strokeStyle = darkBoard ? '#E2C98E' : '#8C6E34';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    if (start) {
      ctx.beginPath();
      ctx.moveTo(x, y);
    } else if (drawingRef.current) {
      ctx.lineTo(x, y);
      ctx.stroke();
    }
  };

  const clearBoard = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = darkBoard ? '#111111' : '#F5F2EA';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  };

  const filteredSessions = useMemo(
    () => (statusFilter === 'all' ? sessions : sessions.filter((s) => s.status === statusFilter)),
    [sessions, statusFilter],
  );

  const visibleAnnouncements = useMemo(
    () => messages.filter((m) => m.kind === 'announcement' || m.isPinned),
    [messages],
  );
  const visibleFeedMessages = useMemo(() => {
    if (feedTab === 'announcements') return messages.filter((m) => m.kind === 'announcement');
    if (feedTab === 'qa') {
      return [...messages]
        .filter((m) => m.isQuestion || m.kind === 'question')
        .sort((a, b) => (b.upvotes || 0) - (a.upvotes || 0));
    }
    return messages.filter((m) => !m.isQuestion && m.kind !== 'question' && m.kind !== 'announcement');
  }, [messages, feedTab]);

  /* ============================================================
     ACTIVE CLASSROOM VIEW
     ============================================================ */
  if (activeSession) {
    const participation = activeSession.participation;
    const chatBlocked = feedTab === 'chat' && participation?.chatEnabled === false;
    const qaBlocked = feedTab === 'qa' && participation?.qaEnabled === false;
    const connBadge =
      connStatus === 'connected'
        ? { label: 'Live Sync', icon: <Wifi className="h-3 w-3" />, cls: 'text-[#4EA87C] border-[#4EA87C]/35 bg-[#13261D]' }
        : connStatus === 'reconnecting' || connStatus === 'connecting'
          ? { label: 'Reconnecting…', icon: <RefreshCw className="h-3 w-3 animate-spin" />, cls: 'text-[#F2D399] border-[#D9A44A]/35 bg-[#2A2112]' }
          : { label: 'Offline', icon: <WifiOff className="h-3 w-3" />, cls: 'text-[#F2B5AC] border-[#C76E60]/35 bg-[#2C1714]' };

    return (
      <div className="space-y-5 ve-enter ve-stagger-1">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
              <span className="text-[#E2C98E] uppercase">{activeSession.examBoard || 'JAMB'} · {activeSession.subject}</span>
              <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${connBadge.cls}`}>
                {connBadge.icon} {connBadge.label}
              </span>
              <span className="inline-flex items-center gap-1 text-[#A6A198]">
                <Users className="h-3 w-3 text-[#C5A15D]" />
                {activeSession.activeViewerCount ?? 1} in room
              </span>
            </div>
            <h1 className="mt-1 truncate font-display text-xl font-semibold text-[#F5F2EA] sm:text-2xl">
              {activeSession.title}
            </h1>
            <p className="text-xs text-[#A6A198]">Instructor · {activeSession.instructorName}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {connStatus !== 'connected' && streamToken && (
              <button
                type="button"
                onClick={() => connectSse(activeSession.id, streamToken)}
                className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Reconnect
              </button>
            )}
            <button
              type="button"
              onClick={() => void leaveRoom()}
              className="ve-btn-ghost rounded-full px-4 py-2 text-xs font-medium cursor-pointer"
            >
              Leave Classroom
            </button>
          </div>
        </div>

        {/* Pinned Instructor Announcement Banner */}
        {visibleAnnouncements.length > 0 && (
          <div className="flex items-start gap-2.5 rounded-2xl border border-[#C5A15D]/35 bg-[#C5A15D]/[0.08] px-4 py-3 text-xs text-[#E2C98E]">
            <Megaphone className="mt-0.5 h-4 w-4 shrink-0 text-[#C5A15D]" />
            <div className="min-w-0">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#C5A15D]">Instructor Notice</p>
              <p className="mt-0.5 text-[#F5F2EA]">{visibleAnnouncements[visibleAnnouncements.length - 1].text}</p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Broadcast Stage + Optional Study Whiteboard */}
          <div className="space-y-4 lg:col-span-8">
            <div className="ve-obsidian-card overflow-hidden rounded-3xl">
              <div className="relative aspect-[16/9] w-full bg-[#0B0B0B]">
                {(() => {
                  const mediaCompat = detectMediaPlaybackCompatibility(playback?.playbackUrl, playback?.provider);
                  if (playback?.configured && playback.playbackUrl && !mediaError && mediaCompat.canPlayDirectly) {
                    return (
                      <HlsVideoStage
                        src={playback.playbackUrl}
                        provider={playback.provider}
                        title={activeSession.title}
                        autoPlay
                        onError={() => setMediaError(true)}
                      />
                    );
                  }
                  return (
                    <div className="flex h-full w-full flex-col items-center justify-center p-8 text-center">
                      <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#C5A15D]/25 bg-[#C5A15D]/10 text-[#E2C98E]">
                        {mediaError || mediaCompat.requiresHlsEngine ? (
                          <AlertCircle className="h-6 w-6" />
                        ) : (
                          <Radio className="h-6 w-6" />
                        )}
                      </div>
                      <h2 className="mt-4 font-display text-lg font-semibold text-[#F5F2EA]">
                        {mediaError
                          ? 'Stream playback interrupted'
                          : mediaCompat.requiresHlsEngine && !mediaCompat.canPlayDirectly
                            ? 'HLS playback requires browser MSE support'
                            : activeSession.status === 'ended'
                              ? 'This live session has ended'
                              : playback?.infrastructureState === 'configured'
                                ? 'Broadcast configured — awaiting live signal'
                                : 'Broadcast transport unavailable'}
                      </h2>
                      <p className="mt-2 max-w-md text-xs leading-relaxed text-[#A6A198]">
                        {mediaError
                          ? 'The video feed could not be loaded. Reconnect or try again in a moment.'
                          : mediaCompat.requiresHlsEngine && mediaCompat.message
                            ? mediaCompat.message
                            : playback?.statusMessage ||
                              'Moderated Q&A, instructor announcements, attendance tracking, and your local study whiteboard are active below.'}
                      </p>
                      {mediaError && (
                        <button
                          type="button"
                          onClick={() => setMediaError(false)}
                          className="ve-btn-gold mt-4 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold cursor-pointer"
                        >
                          <RefreshCw className="h-3.5 w-3.5" /> Retry Stream
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] px-5 py-3 text-xs">
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#A6A198]">
                  One-to-Many Classroom · Status: {activeSession.status} · Media:{' '}
                  {playback?.infrastructureState === 'operational'
                    ? 'Operational'
                    : playback?.infrastructureState === 'configured'
                      ? 'Configured'
                      : 'Unavailable'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowWhiteboard((s) => !s)}
                  className="ve-btn-ghost rounded-full px-3 py-1 text-[11px] font-medium cursor-pointer"
                >
                  {showWhiteboard ? 'Hide Study Whiteboard' : 'Open Study Whiteboard'}
                </button>
              </div>
            </div>

            {showWhiteboard && (
              <div className="ve-obsidian-card rounded-2xl p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#F5F2EA]">Local Study Whiteboard</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDarkBoard((d) => !d)}
                      className="ve-btn-ghost rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
                    >
                      {darkBoard ? 'Light Board' : 'Dark Board'}
                    </button>
                    <button
                      type="button"
                      onClick={clearBoard}
                      className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
                    >
                      <Eraser className="h-3.5 w-3.5" /> Clear
                    </button>
                  </div>
                </div>
                <canvas
                  ref={canvasRef}
                  width={840}
                  height={400}
                  onPointerDown={(e) => {
                    drawingRef.current = true;
                    drawPoint(e, true);
                  }}
                  onPointerMove={(e) => drawPoint(e, false)}
                  onPointerUp={() => { drawingRef.current = false; }}
                  onPointerLeave={() => { drawingRef.current = false; }}
                  className="aspect-[16/9] w-full touch-none rounded-xl border border-white/[0.1] cursor-crosshair"
                />
              </div>
            )}
          </div>

          {/* Moderated Q&A / Chat / Announcements Rail */}
          <aside className="ve-obsidian-card flex flex-col rounded-3xl lg:col-span-4">
            <div className="grid grid-cols-3 border-b border-white/[0.07] p-1.5 gap-1">
              {([
                { id: 'qa', label: 'Q&A' },
                { id: 'chat', label: 'Chat' },
                { id: 'announcements', label: 'Notices' },
              ] as const).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setFeedTab(t.id)}
                  className={`rounded-xl py-2 text-xs font-medium transition-colors cursor-pointer ${
                    feedTab === t.id ? 'bg-[#C5A15D] text-[#080808] font-semibold' : 'text-[#A6A198] hover:text-[#F5F2EA]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto p-4 max-h-[420px]">
              {visibleFeedMessages.length === 0 ? (
                <p className="py-8 text-center text-xs text-[#A6A198]">
                  {feedTab === 'qa'
                    ? 'No academic questions yet. Submit yours below.'
                    : feedTab === 'announcements'
                      ? 'No instructor announcements posted yet.'
                      : 'No chat messages yet.'}
                </p>
              ) : (
                visibleFeedMessages.map((m) => {
                  const upvoted = (m.upvotedBy || []).includes(userId);
                  return (
                    <div
                      key={m.id}
                      className={`rounded-2xl border p-3 text-xs ${
                        m.moderationStatus === 'pending'
                          ? 'border-[#D9A44A]/35 bg-[#2A2112]/40'
                          : m.kind === 'announcement'
                            ? 'border-[#C5A15D]/35 bg-[#C5A15D]/[0.08]'
                            : 'border-white/[0.06] bg-[#141414]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#F5F2EA]">
                          {m.userName}
                          {m.role && m.role !== 'student' && (
                            <span className="ml-1.5 font-mono text-[9px] uppercase text-[#E2C98E]">{m.role}</span>
                          )}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {m.isPinned && <Pin className="h-3 w-3 text-[#C5A15D]" />}
                          {m.isAnswered && <CheckCircle2 className="h-3 w-3 text-[#4EA87C]" />}
                          {m.moderationStatus === 'pending' && (
                            <span className="font-mono text-[9px] text-[#F2D399]">Pending</span>
                          )}
                        </div>
                      </div>
                      <p className="mt-1.5 leading-relaxed text-[#D8D1C2]">{m.text}</p>
                      {(m.isQuestion || m.kind === 'question') && m.moderationStatus === 'visible' && (
                        <button
                          type="button"
                          onClick={() => void handleUpvote(m.id)}
                          className={`mt-2 inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                            upvoted
                              ? 'border-[#C5A15D]/50 bg-[#C5A15D]/15 text-[#E2C98E]'
                              : 'border-white/[0.08] bg-[#191919] text-[#A6A198] hover:text-[#F5F2EA]'
                          }`}
                        >
                          <ThumbsUp className="h-2.5 w-2.5" /> {m.upvotes || 0}
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {feedTab !== 'announcements' && (
              <form onSubmit={(e) => void handleSend(e)} className="space-y-2 border-t border-white/[0.07] p-3.5">
                {sendError && <p className="text-[11px] text-[#F2B5AC]">{sendError}</p>}
                {participation?.moderationRequired && (
                  <p className="text-[10px] text-[#A6A198]">
                    Moderation active — student submissions appear after instructor approval.
                  </p>
                )}
                {chatBlocked || qaBlocked ? (
                  <p className="py-1 text-center text-xs text-[#A6A198]">
                    {qaBlocked ? 'Questions are paused by the instructor.' : 'Chat is paused by the instructor.'}
                  </p>
                ) : (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      placeholder={
                        feedTab === 'qa'
                          ? `Ask ${activeSession.instructorName} a question...`
                          : `Message as ${userName}...`
                      }
                      maxLength={500}
                      className="ve-input flex-1 rounded-xl px-3.5 py-2 text-xs"
                    />
                    <button
                      type="submit"
                      aria-label="Send"
                      className="ve-btn-gold inline-flex items-center justify-center rounded-xl px-3.5 py-2 cursor-pointer"
                    >
                      {feedTab === 'qa' ? <HelpCircle className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                )}
              </form>
            )}
          </aside>
        </div>
      </div>
    );
  }

  /* ============================================================
     LOBBY / SCHEDULED, LIVE & COMPLETED SESSIONS
     ============================================================ */
  return (
    <div className="space-y-6 ve-enter ve-stagger-1">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F5F2EA] sm:text-3xl">
            Live Classes
          </h1>
          <p className="mt-1 text-sm text-[#A6A198]">
            Scheduled academic clinics with moderated Q&amp;A, instructor announcements, attendance tracking, and protected replays.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(['all', 'live', 'scheduled', 'ended'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                statusFilter === st
                  ? 'bg-[#C5A15D] text-[#080808] font-semibold'
                  : 'border border-white/[0.08] bg-[#141414] text-[#A6A198] hover:text-[#F5F2EA]'
              }`}
            >
              {st === 'all' ? 'All' : st === 'live' ? 'Live Now' : st === 'scheduled' ? 'Upcoming' : 'Completed'}
            </button>
          ))}
        </div>
      </div>

      {accessNotice && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#C5A15D]/35 bg-[#C5A15D]/10 px-4 py-3 text-xs text-[#E2C98E]">
          <span>{accessNotice}</span>
          {onGoToSubscription && (
            <button
              type="button"
              onClick={onGoToSubscription}
              className="ve-btn-gold rounded-full px-3.5 py-1.5 text-[11px] font-semibold cursor-pointer"
            >
              View Plans
            </button>
          )}
        </div>
      )}

      {/* Replay Modal */}
      {replay && (
        <div className="ve-obsidian-card rounded-3xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#E2C98E]">Authorized Replay</p>
              <h2 className="font-display text-lg font-semibold text-[#F5F2EA]">{replay.recordingTitle}</h2>
            </div>
            <button
              type="button"
              onClick={() => {
                setReplay(null);
                setReplayError(false);
              }}
              aria-label="Close replay"
              className="ve-btn-ghost inline-flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="aspect-[16/9] w-full overflow-hidden rounded-2xl bg-black">
            {(() => {
              const replayCompat = detectMediaPlaybackCompatibility(replay.playbackUrl, replay.provider);
              if (replayError || !replayCompat.canPlayDirectly) {
                return (
                  <div className="flex h-full w-full flex-col items-center justify-center p-6 text-center text-xs text-[#A6A198]">
                    <AlertCircle className="mb-2 h-6 w-6 text-[#E2C98E]" />
                    <p>
                      {replayError
                        ? 'Unable to load this recording right now. Please try again later.'
                        : replayCompat.message || 'Replay stream could not be initialized.'}
                    </p>
                  </div>
                );
              }
              return (
                <HlsVideoStage
                  src={replay.playbackUrl}
                  provider={replay.provider}
                  title={replay.recordingTitle}
                  onError={() => setReplayError(true)}
                />
              );
            })()}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
        {filteredSessions.length === 0 ? (
          <div className="ve-obsidian-card col-span-full rounded-2xl p-10 text-center text-sm text-[#A6A198]">
            <MessageSquare className="mx-auto mb-2 h-6 w-6 text-[#7D786F]" />
            No live classes in this category right now.
          </div>
        ) : (
          filteredSessions.map((session) => {
            const allowed = !entitlements || canAccessLiveSession(session, entitlements);
            return (
              <div
                key={session.id}
                className="ve-obsidian-card ve-obsidian-card-interactive relative flex flex-col justify-between overflow-hidden rounded-2xl p-6"
              >
                {session.status === 'live' && (
                  <div className="pointer-events-none absolute inset-x-8 top-0 h-px ve-gold-hairline" />
                )}
                <div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#E2C98E]">
                      {session.examBoard || 'JAMB'} · {session.subject}
                    </span>
                    <span
                      className={`font-mono text-[10px] ${
                        session.status === 'live' ? 'text-[#4EA87C]' : 'text-[#A6A198]'
                      }`}
                    >
                      {session.status === 'live'
                        ? `Live now${session.activeViewerCount ? ` · ${session.activeViewerCount}` : ''}`
                        : session.status === 'ended'
                          ? 'Completed'
                          : 'Scheduled'}
                    </span>
                  </div>
                  <h3 className="mt-3 font-display text-lg font-semibold text-[#F5F2EA]">{session.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#A6A198]">{session.description}</p>
                  <div className="mt-5 space-y-1.5 border-t border-white/[0.07] pt-4 text-xs text-[#A6A198]">
                    <p>
                      Instructor · <span className="text-[#F5F2EA]">{session.instructorName}</span>
                    </p>
                    <p className="flex items-center gap-4">
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar className="h-3.5 w-3.5 text-[#C5A15D]" />
                        {new Date(session.scheduledStart).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}
                      </span>
                      <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                        <Clock className="h-3.5 w-3.5 text-[#C5A15D]" />
                        {session.durationMinutes} min
                      </span>
                    </p>
                    {!allowed && (
                      <p className="inline-flex items-center gap-1.5 pt-1 font-mono text-[11px] text-[#E2C98E]">
                        <Lock className="h-3 w-3" />
                        Requires {formatRequiredPlanLabel(session.requiredPlan)}
                      </p>
                    )}
                  </div>
                </div>

                {!allowed ? (
                  <button
                    type="button"
                    onClick={() => (onGoToSubscription ? onGoToSubscription() : void joinRoom(session))}
                    className="ve-btn-ghost mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold cursor-pointer"
                  >
                    <Lock className="h-4 w-4" /> Upgrade to Join
                  </button>
                ) : session.status === 'ended' && session.recordingAvailable ? (
                  <button
                    type="button"
                    disabled={replayBusyId === session.id}
                    onClick={() => void openReplay(session)}
                    className="ve-btn-gold mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold cursor-pointer"
                  >
                    <PlayCircle className="h-4 w-4" />
                    {replayBusyId === session.id ? 'Authorizing...' : 'Watch Replay'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={joiningId === session.id}
                    onClick={() => void joinRoom(session)}
                    className="ve-btn-gold mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold cursor-pointer"
                  >
                    <Video className="h-4 w-4" />
                    {joiningId === session.id
                      ? 'Joining...'
                      : session.status === 'live'
                        ? 'Join Live Clinic'
                        : session.status === 'ended'
                          ? 'Open Class Archive'
                          : 'Enter Classroom'}
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
