import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Film,
  ListChecks,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  PlaySquare,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatDuration, sanitizeSafeUrl, saveLessonProgress, toggleBookmark } from '../lib/db';
import {
  canAccessLesson,
  formatRequiredPlanLabel,
  type EntitlementSnapshot,
} from '../lib/entitlements';
import { getAuthHeaders } from '../lib/firebase';
import type { Bookmark as BookmarkType, Course, Lesson, LessonProgress, Programme } from '../types';
import { AnimatedProgressBar, EmptyState, RadialProgressRing } from './ObsidianPrimitives';

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const AUTOSAVE_INTERVAL_MS = 15_000;

interface LessonAccessPayload {
  authorized: boolean;
  lessonId: string;
  courseId: string;
  requiredPlan?: string;
  isFreePreview?: boolean;
  isPublished?: boolean;
  videoUrl?: string;
  resourceTitle?: string;
  resourceUrl?: string;
  learningObjectives?: string[];
  code?: string;
  error?: string;
}

/* ============================================================
   REUSABLE CUSTOM OBSIDIAN VIDEO STAGE (NO NATIVE CONTROLS)
   ============================================================ */
export interface LessonPlayerStageProps {
  lesson: Lesson;
  course?: Course;
  videoUrl: string;
  initialPositionSeconds?: number;
  autoSaveEnabled?: boolean;
  onSavePosition?: (positionSeconds: number, durationSeconds: number, completed: boolean) => Promise<void> | void;
  onEnded?: (durationSeconds: number) => void;
  statusBanner?: string;
}

export const LessonPlayerStage: React.FC<LessonPlayerStageProps> = ({
  lesson,
  course,
  videoUrl,
  initialPositionSeconds = 0,
  autoSaveEnabled = true,
  onSavePosition,
  onEnded,
  statusBanner,
}) => {
  const safeSrc = sanitizeSafeUrl(videoUrl, false);
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const restoredForLessonRef = useRef<string>('');
  const autoCompletedRef = useRef<boolean>(false);
  const lastSavedPosRef = useRef<number>(-1);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(Math.max(1, lesson.durationSeconds || 1));
  const [bufferedPct, setBufferedPct] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [resumeToast, setResumeToast] = useState('');
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);

  // Reset stage state cleanly when switching lessons or source URL
  useEffect(() => {
    setIsPlaying(false);
    setIsBuffering(false);
    setHasError(false);
    setCurrentTime(0);
    setBufferedPct(0);
    setDuration(Math.max(1, lesson.durationSeconds || 1));
    setControlsVisible(true);
    setShowSpeedMenu(false);
    setResumeToast('');
    restoredForLessonRef.current = '';
    autoCompletedRef.current = false;
    lastSavedPosRef.current = -1;
  }, [lesson.id, safeSrc, lesson.durationSeconds]);

  // Apply playback speed & volume whenever changed
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.playbackRate = speed;
  }, [speed]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.volume = volume;
    el.muted = isMuted || volume === 0;
  }, [volume, isMuted]);

  // Fullscreen listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement === containerRef.current));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (isPlaying) {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
        setShowSpeedMenu(false);
      }, 3000);
    }
  }, [isPlaying]);

  useEffect(() => {
    if (!isPlaying) {
      setControlsVisible(true);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    } else {
      revealControls();
    }
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [isPlaying, revealControls]);

  const flushProgress = useCallback(
    (force = false, completedOverride = false) => {
      if (!autoSaveEnabled || !onSavePosition || !safeSrc) return;
      const el = videoRef.current;
      const pos = el ? Math.floor(el.currentTime) : Math.floor(currentTime);
      const dur = el && Number.isFinite(el.duration) && el.duration > 0 ? Math.floor(el.duration) : duration;
      if (!force && Math.abs(pos - lastSavedPosRef.current) < 2 && !completedOverride) return;
      lastSavedPosRef.current = pos;
      const completed = completedOverride || (dur > 0 && pos / dur >= 0.9);
      void onSavePosition(pos, Math.max(1, dur), completed);
    },
    [autoSaveEnabled, onSavePosition, safeSrc, currentTime, duration],
  );

  // Automatic playback-position saving every 15 seconds while video plays
  useEffect(() => {
    if (!isPlaying || !autoSaveEnabled || !safeSrc || !onSavePosition) return;
    const id = window.setInterval(() => {
      flushProgress(false, false);
    }, AUTOSAVE_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [isPlaying, autoSaveEnabled, safeSrc, onSavePosition, flushProgress]);

  // Save on unmount / tab hidden
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && videoRef.current && videoRef.current.currentTime > 0) {
        flushProgress(true, false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (videoRef.current && videoRef.current.currentTime > 0) {
        flushProgress(true, false);
      }
    };
  }, [flushProgress]);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el || !safeSrc || hasError) return;
    if (el.paused) {
      el.play().catch(() => setHasError(true));
    } else {
      el.pause();
    }
    revealControls();
  }, [safeSrc, hasError, revealControls]);

  const seekTo = useCallback(
    (seconds: number) => {
      const el = videoRef.current;
      if (!el || !safeSrc) return;
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration;
      const clamped = Math.max(0, Math.min(dur, seconds));
      el.currentTime = clamped;
      setCurrentTime(clamped);
      revealControls();
    },
    [safeSrc, duration, revealControls],
  );

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      if (prev && volume === 0) setVolume(0.8);
      return !prev;
    });
    revealControls();
  }, [volume, revealControls]);

  const toggleFullscreen = useCallback(() => {
    const node = containerRef.current;
    if (!node) return;
    if (document.fullscreenElement === node) {
      void document.exitFullscreen?.();
    } else {
      void node.requestFullscreen?.();
    }
    revealControls();
  }, [revealControls]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!safeSrc) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === ' ' || e.key.toLowerCase() === 'k') {
      e.preventDefault();
      togglePlay();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      seekTo(currentTime - 10);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      seekTo(currentTime + 10);
    } else if (e.key.toLowerCase() === 'm') {
      e.preventDefault();
      toggleMute();
    } else if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      toggleFullscreen();
    }
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  // Honest studio card when no real video URL has been uploaded yet (no fake playback simulation)
  if (!safeSrc) {
    return (
      <div className="relative overflow-hidden rounded-2xl border border-white/[0.1] bg-[#080808] shadow-2xl">
        <div className="pointer-events-none absolute inset-x-12 top-0 h-px ve-gold-hairline" />
        <div className="pointer-events-none absolute -top-24 right-10 h-60 w-60 rounded-full bg-[#C5A15D]/8 blur-3xl" />

        <div className="relative flex aspect-video flex-col justify-between bg-gradient-to-br from-[#0A0A0A] via-[#131313] to-[#0C0B08] p-6 sm:p-10">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#E2C98E]">
              {course ? `${course.subject} · ` : ''}
              {lesson.topicTitle} · {lesson.chapterTitle}
            </span>
            {lesson.isFreePreview && (
              <span className="rounded-full border border-[#C5A15D]/35 bg-[#C5A15D]/12 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-[#E2C98E]">
                Free Preview
              </span>
            )}
          </div>

          <div className="my-auto max-w-xl">
            <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-[#C5A15D]/30 bg-[#C5A15D]/10 text-[#E2C98E]">
              <Film className="h-5 w-5" />
            </div>
            <h2 className="mt-4 font-display text-2xl font-semibold tracking-tight text-[#F5F2EA] text-balance sm:text-3xl">
              {lesson.title}
            </h2>
            {lesson.description && (
              <p className="mt-2.5 text-sm leading-relaxed text-[#A6A198]">{lesson.description}</p>
            )}
            <p className="mt-4 inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#171717]/90 px-3.5 py-2 font-mono text-xs text-[#D8D1C2]">
              <AlertCircle className="h-3.5 w-3.5 text-[#C5A15D]" />
              Video lecture upload pending. Review the learning objectives and revision resources below.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#A6A198]">
            <span>{course ? `Instructor · ${course.instructorName}` : 'VARSITY EDGE Curriculum'}</span>
            <span className="font-mono tabular-nums">Planned length · {formatDuration(lesson.durationSeconds)}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onMouseMove={revealControls}
      onTouchStart={revealControls}
      className="group relative aspect-video w-full overflow-hidden rounded-2xl border border-white/[0.12] bg-black shadow-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C5A15D]/60"
    >
      <video
        ref={videoRef}
        src={safeSrc}
        playsInline
        preload="metadata"
        onClick={togglePlay}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          const realDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : lesson.durationSeconds;
          setDuration(Math.max(1, realDur));
          el.playbackRate = speed;
          el.volume = volume;
          el.muted = isMuted;

          if (restoredForLessonRef.current !== lesson.id) {
            restoredForLessonRef.current = lesson.id;
            const target = Math.max(0, initialPositionSeconds);
            if (target >= 3 && target < realDur - 5) {
              el.currentTime = target;
              setCurrentTime(target);
              setResumeToast(`Resumed from ${formatDuration(target)}`);
              window.setTimeout(() => setResumeToast(''), 3200);
            }
          }
        }}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          const t = el.currentTime;
          const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration;
          setCurrentTime(t);
          if (el.buffered.length > 0 && dur > 0) {
            const end = el.buffered.end(el.buffered.length - 1);
            setBufferedPct(Math.min(100, (end / dur) * 100));
          }
          if (!autoCompletedRef.current && autoSaveEnabled && dur > 0 && t / dur >= 0.9) {
            autoCompletedRef.current = true;
            flushProgress(true, true);
          }
        }}
        onPlay={() => {
          setIsPlaying(true);
          setIsBuffering(false);
        }}
        onPause={() => {
          setIsPlaying(false);
          flushProgress(true, false);
        }}
        onWaiting={() => setIsBuffering(true)}
        onCanPlay={() => setIsBuffering(false)}
        onEnded={() => {
          setIsPlaying(false);
          autoCompletedRef.current = true;
          flushProgress(true, true);
          onEnded?.(duration);
        }}
        onError={() => {
          setIsPlaying(false);
          setIsBuffering(false);
          setHasError(true);
        }}
        className="h-full w-full cursor-pointer object-contain bg-black"
      />

      {/* Top Subtle Breadcrumb & Status Overlay */}
      <div
        className={`pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-3 bg-gradient-to-b from-black/80 via-black/35 to-transparent px-4 py-3.5 transition-opacity duration-300 sm:px-5 ${
          controlsVisible || !isPlaying ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div className="min-w-0">
          <p className="truncate font-mono text-[10px] uppercase tracking-[0.14em] text-[#E2C98E]">
            {course ? `${course.subject} · ` : ''}
            {lesson.topicTitle}
          </p>
          <p className="truncate font-display text-sm font-semibold text-[#F5F2EA] sm:text-base">{lesson.title}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {resumeToast && (
            <span className="rounded-full border border-[#C5A15D]/40 bg-[#080808]/85 px-2.5 py-1 font-mono text-[10px] text-[#E2C98E] backdrop-blur-md">
              {resumeToast}
            </span>
          )}
          {statusBanner && (
            <span className="rounded-full border border-white/[0.14] bg-[#080808]/80 px-2.5 py-1 font-mono text-[10px] text-[#D8D1C2] backdrop-blur-md">
              {statusBanner}
            </span>
          )}
        </div>
      </div>

      {/* Center Play Trigger / Buffering Spinner / Error State */}
      {hasError ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#080808]/92 px-6 text-center">
          <AlertCircle className="h-8 w-8 text-[#D66363]" />
          <p className="mt-3 font-display text-base font-semibold text-[#F5F2EA]">Unable to play video stream</p>
          <p className="mt-1 max-w-sm text-xs text-[#A6A198]">
            Verify that the video URL points to a reachable MP4/WebM stream with CORS access enabled.
          </p>
          <button
            type="button"
            onClick={() => {
              setHasError(false);
              videoRef.current?.load();
            }}
            className="ve-btn-gold mt-4 rounded-full px-5 py-2 text-xs font-semibold cursor-pointer"
          >
            Retry Playback
          </button>
        </div>
      ) : isBuffering ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full border border-[#C5A15D]/30 bg-black/70 backdrop-blur-md">
            <Loader2 className="h-6 w-6 animate-spin text-[#E2C98E]" />
          </div>
        </div>
      ) : !isPlaying ? (
        <button
          type="button"
          onClick={togglePlay}
          aria-label="Play video"
          className="absolute inset-0 m-auto flex h-16 w-16 items-center justify-center rounded-full border border-[#E2C98E]/45 bg-[#080808]/75 text-[#E2C98E] shadow-[0_0_40px_rgba(197,161,93,0.28)] backdrop-blur-md transition-transform duration-200 hover:scale-105 cursor-pointer"
        >
          <Play className="h-6 w-6 translate-x-0.5 fill-current" />
        </button>
      ) : null}

      {/* Unified Obsidian Control Deck */}
      <div
        className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#080808]/95 via-[#080808]/75 to-transparent px-3.5 pb-3.5 pt-10 transition-opacity duration-300 sm:px-5 sm:pb-4 ${
          controlsVisible || !isPlaying ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* Scrub Bar with Buffer Indicator */}
        <div className="relative flex h-5 items-center">
          <div className="absolute inset-x-0 h-1 overflow-hidden rounded-full bg-white/[0.16]">
            <div className="h-full bg-white/[0.24] transition-all" style={{ width: `${bufferedPct}%` }} />
          </div>
          <div
            className="pointer-events-none absolute left-0 h-1 rounded-full bg-gradient-to-r from-[#C5A15D] to-[#E2C98E]"
            style={{ width: `${progressPct}%` }}
          />
          <input
            type="range"
            aria-label="Seek video position"
            min={0}
            max={Math.max(1, duration)}
            step={0.1}
            value={Math.min(currentTime, duration)}
            onChange={(e) => seekTo(Number(e.target.value))}
            onMouseUp={() => flushProgress(true, false)}
            onTouchEnd={() => flushProgress(true, false)}
            className="relative z-10 h-5 w-full cursor-pointer appearance-none bg-transparent accent-[#E2C98E]"
          />
        </div>

        {/* Deck Controls Row */}
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[#C5A15D] text-[#080808] transition-colors hover:bg-[#E2C98E] cursor-pointer"
            >
              {isPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 translate-x-0.5 fill-current" />}
            </button>

            <button
              type="button"
              onClick={() => seekTo(currentTime - 10)}
              aria-label="Rewind 10 seconds"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#D8D1C2] transition-colors hover:bg-white/[0.1] hover:text-[#F5F2EA] cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => seekTo(currentTime + 10)}
              aria-label="Forward 10 seconds"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#D8D1C2] transition-colors hover:bg-white/[0.1] hover:text-[#F5F2EA] cursor-pointer"
            >
              <RotateCw className="h-4 w-4" />
            </button>

            {/* Volume Controls */}
            <div className="hidden items-center gap-1.5 sm:flex">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={isMuted || volume === 0 ? 'Unmute' : 'Mute'}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#D8D1C2] transition-colors hover:bg-white/[0.1] hover:text-[#F5F2EA] cursor-pointer"
              >
                {isMuted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>
              <input
                type="range"
                aria-label="Volume"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setVolume(next);
                  setIsMuted(next === 0);
                }}
                className="h-1 w-16 cursor-pointer accent-[#C5A15D]"
              />
            </div>

            <span className="ml-1 font-mono text-[11px] text-[#F5F2EA] tabular-nums sm:text-xs">
              {formatDuration(currentTime)} <span className="text-[#A6A198]">/ {formatDuration(duration)}</span>
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {/* Mute shortcut on small screens */}
            <button
              type="button"
              onClick={toggleMute}
              aria-label={isMuted || volume === 0 ? 'Unmute' : 'Mute'}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#D8D1C2] hover:bg-white/[0.1] sm:hidden cursor-pointer"
            >
              {isMuted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>

            {/* Speed Selector Menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowSpeedMenu((v) => !v)}
                className="rounded-lg border border-white/[0.14] bg-[#141414]/85 px-2.5 py-1 font-mono text-[11px] font-medium text-[#E2C98E] backdrop-blur-md transition-colors hover:border-[#C5A15D]/50 cursor-pointer"
              >
                {speed}x
              </button>
              {showSpeedMenu && (
                <div className="absolute bottom-full right-0 mb-2 overflow-hidden rounded-xl border border-white/[0.12] bg-[#121212]/95 py-1 shadow-2xl backdrop-blur-md">
                  {SPEED_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => {
                        setSpeed(opt);
                        setShowSpeedMenu(false);
                      }}
                      className={`block w-full px-4 py-1.5 text-left font-mono text-xs transition-colors cursor-pointer ${
                        speed === opt ? 'bg-[#C5A15D]/18 text-[#E2C98E]' : 'text-[#D8D1C2] hover:bg-white/[0.06]'
                      }`}
                    >
                      {opt}x
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.14] bg-[#141414]/85 text-[#D8D1C2] backdrop-blur-md transition-colors hover:border-[#C5A15D]/50 hover:text-[#F5F2EA] cursor-pointer"
            >
              {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ============================================================
   STUDENT VIDEO LEARNING ENGINE
   ============================================================ */
interface VideoPlayerProps {
  userId: string;
  programmes?: Programme[];
  courses: Course[];
  lessons: Lesson[];
  progressList: LessonProgress[];
  bookmarks: BookmarkType[];
  entitlements?: EntitlementSnapshot;
  initialCourseId?: string;
  onProgressUpdated: () => void;
  onBookmarkUpdated: () => void;
  onGoToSubscription?: () => void;
}

export const VideoLearningEngine: React.FC<VideoPlayerProps> = ({
  userId,
  programmes = [],
  courses,
  lessons,
  progressList,
  bookmarks,
  entitlements,
  initialCourseId,
  onProgressUpdated,
  onBookmarkUpdated,
  onGoToSubscription,
}) => {
  const [selectedCourseId, setSelectedCourseId] = useState(initialCourseId || courses[0]?.id || '');
  const [activeLessonId, setActiveLessonId] = useState<string>('');
  const [savingMsg, setSavingMsg] = useState('');
  const [collapsedTopics, setCollapsedTopics] = useState<Record<string, boolean>>({});
  const [accessState, setAccessState] = useState<{
    loading: boolean;
    authorized: boolean;
    videoUrl: string;
    resourceTitle: string;
    resourceUrl: string;
    error: string;
    code?: string;
  }>({
    loading: false,
    authorized: true,
    videoUrl: '',
    resourceTitle: '',
    resourceUrl: '',
    error: '',
  });

  useEffect(() => {
    if (initialCourseId && initialCourseId !== selectedCourseId) {
      setSelectedCourseId(initialCourseId);
    }
  }, [initialCourseId, selectedCourseId]);

  const activeCourse = courses.find((c) => c.id === selectedCourseId);
  const activeProgramme = activeCourse ? programmes.find((p) => p.id === activeCourse.programmeId) : undefined;

  const courseLessons = useMemo(
    () =>
      lessons
        .filter((l) => l.courseId === selectedCourseId && (entitlements?.isAdmin || l.isPublished !== false))
        .sort((a, b) => a.orderIndex - b.orderIndex),
    [lessons, selectedCourseId, entitlements?.isAdmin],
  );

  useEffect(() => {
    if (!courseLessons.find((l) => l.id === activeLessonId)) {
      setActiveLessonId(courseLessons[0]?.id || '');
    }
  }, [courseLessons, activeLessonId]);

  const activeLesson = courseLessons.find((l) => l.id === activeLessonId);
  const activeIndex = courseLessons.findIndex((l) => l.id === activeLessonId);
  const prevLesson = activeIndex > 0 ? courseLessons[activeIndex - 1] : null;
  const nextLesson = activeIndex >= 0 && activeIndex < courseLessons.length - 1 ? courseLessons[activeIndex + 1] : null;

  const progressMap = useMemo(() => {
    const map: Record<string, LessonProgress> = {};
    for (const p of progressList) map[p.lessonId] = p;
    return map;
  }, [progressList]);

  // Verify access on BOTH client and server before delivering lesson media URLs
  useEffect(() => {
    let cancelled = false;
    if (!activeLesson || !activeCourse) return;

    const clientAllowed = !entitlements || canAccessLesson(activeLesson, activeCourse, entitlements);
    if (!clientAllowed) {
      setAccessState({
        loading: false,
        authorized: false,
        videoUrl: '',
        resourceTitle: '',
        resourceUrl: '',
        code: entitlements?.isExpired ? 'SUBSCRIPTION_EXPIRED' : 'ENTITLEMENT_REQUIRED',
        error: entitlements?.isExpired
          ? 'Your subscription has expired. Renew your plan to unlock this lesson.'
          : `Upgrade to ${formatRequiredPlanLabel(activeCourse.requiredPlan)} to unlock full access to this course.`,
      });
      return;
    }

    setAccessState((prev) => ({ ...prev, loading: true, error: '' }));
    getAuthHeaders()
      .then((authHeaders) =>
        fetch(`/api/lessons/${encodeURIComponent(activeLesson.id)}/access`, {
          headers: authHeaders,
        }),
      )
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as LessonAccessPayload;
        if (cancelled) return;
        if (!res.ok || !data.authorized) {
          // Only fall back to clientAllowed for unseeded/newly-created Firestore lessons (404) when user is already entitled
          if (res.status === 404 && clientAllowed) {
            setAccessState({
              loading: false,
              authorized: true,
              videoUrl: sanitizeSafeUrl(activeLesson.videoUrl, false),
              resourceTitle: activeLesson.resourceTitle || '',
              resourceUrl: sanitizeSafeUrl(activeLesson.resourceUrl, true),
              error: '',
            });
            return;
          }
          setAccessState({
            loading: false,
            authorized: false,
            videoUrl: '',
            resourceTitle: '',
            resourceUrl: '',
            code: data.code,
            error: data.error || `This lesson requires ${formatRequiredPlanLabel(activeCourse.requiredPlan)}.`,
          });
          return;
        }
        setAccessState({
          loading: false,
          authorized: true,
          videoUrl: data.videoUrl || sanitizeSafeUrl(activeLesson.videoUrl, false),
          resourceTitle: data.resourceTitle || activeLesson.resourceTitle || '',
          resourceUrl: data.resourceUrl || sanitizeSafeUrl(activeLesson.resourceUrl, true),
          error: '',
        });
      })
      .catch(() => {
        if (cancelled) return;
        // Network issue: honor client entitlement check for already-loaded free previews / entitled lessons
        setAccessState({
          loading: false,
          authorized: clientAllowed,
          videoUrl: clientAllowed ? sanitizeSafeUrl(activeLesson.videoUrl, false) : '',
          resourceTitle: clientAllowed ? activeLesson.resourceTitle || '' : '',
          resourceUrl: clientAllowed ? sanitizeSafeUrl(activeLesson.resourceUrl, true) : '',
          error: clientAllowed ? '' : 'Unable to verify lesson access right now.',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [activeLesson?.id, activeCourse?.id, entitlements, activeLesson?.videoUrl, activeLesson?.resourceTitle, activeLesson?.resourceUrl]);

  // Group lessons by Topic -> Chapter for university-grade navigation
  const groupedCurriculum = useMemo(() => {
    const topicMap = new Map<string, Map<string, Lesson[]>>();
    for (const les of courseLessons) {
      const topic = les.topicTitle || 'General';
      const chapter = les.chapterTitle || 'Core Module';
      if (!topicMap.has(topic)) topicMap.set(topic, new Map());
      const chapMap = topicMap.get(topic)!;
      if (!chapMap.has(chapter)) chapMap.set(chapter, []);
      chapMap.get(chapter)!.push(les);
    }
    return Array.from(topicMap.entries()).map(([topic, chapMap]) => ({
      topic,
      chapters: Array.from(chapMap.entries()).map(([chapter, items]) => ({
        chapter,
        items,
      })),
    }));
  }, [courseLessons]);

  const persistProgress = useCallback(
    async (positionSeconds: number, durationSeconds: number, completed: boolean, silent = false) => {
      if (!activeLesson || !activeCourse || !accessState.authorized) return;
      if (!silent) setSavingMsg('Saving progress...');
      try {
        const existingCompleted = Boolean(progressMap[activeLesson.id]?.completed);
        await saveLessonProgress({
          userId,
          courseId: activeCourse.id,
          lessonId: activeLesson.id,
          lastPositionSeconds: positionSeconds,
          durationSeconds: Math.max(1, durationSeconds || activeLesson.durationSeconds),
          completed: completed || existingCompleted,
        });
        setSavingMsg(completed ? 'Lesson marked complete' : 'Progress saved');
        onProgressUpdated();
        window.setTimeout(() => setSavingMsg(''), 2200);
      } catch {
        setSavingMsg('Could not save progress right now');
      }
    },
    [activeLesson, activeCourse, accessState.authorized, progressMap, userId, onProgressUpdated],
  );

  const isBookmarked = activeLesson
    ? bookmarks.some((b) => b.itemType === 'lesson' && b.itemId === activeLesson.id)
    : false;

  const handleToggleBookmark = async () => {
    if (!activeLesson) return;
    await toggleBookmark(userId, 'lesson', activeLesson.id, activeLesson.title, isBookmarked);
    onBookmarkUpdated();
  };

  const courseCompletionPct = useMemo(() => {
    if (courseLessons.length === 0) return 0;
    const done = courseLessons.filter((l) => progressMap[l.id]?.completed).length;
    return Math.round((done / courseLessons.length) * 100);
  }, [courseLessons, progressMap]);

  const completedCount = useMemo(
    () => courseLessons.filter((l) => progressMap[l.id]?.completed).length,
    [courseLessons, progressMap],
  );

  const freePreviewLessons = useMemo(
    () => courseLessons.filter((l) => l.isFreePreview && l.id !== activeLesson?.id),
    [courseLessons, activeLesson?.id],
  );

  const activeProg = activeLesson ? progressMap[activeLesson.id] : undefined;
  const isResumable = Boolean(activeProg && !activeProg.completed && activeProg.lastPositionSeconds >= 3);
  const resourceHref = sanitizeSafeUrl(accessState.resourceUrl, true);
  const isExternalResource = resourceHref.startsWith('http://') || resourceHref.startsWith('https://') || resourceHref.startsWith('/');

  return (
    <div className="space-y-6 ve-enter ve-stagger-1">
      {/* Header & Course/Subject Selector */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#C5A15D]">
            {activeProgramme ? `${activeProgramme.name} · ` : ''}Digital Lecture Hall
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-[#F5F2EA] sm:text-3xl">
            My Lessons
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {courses.map((c) => {
            const cLessons = lessons.filter(
              (l) => l.courseId === c.id && (entitlements?.isAdmin || l.isPublished !== false),
            );
            const done = cLessons.filter((l) => progressMap[l.id]?.completed).length;
            const pct = cLessons.length > 0 ? Math.round((done / cLessons.length) * 100) : 0;
            const selected = c.id === selectedCourseId;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedCourseId(c.id)}
                className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                  selected
                    ? 'bg-[#C5A15D] text-[#080808] font-semibold'
                    : 'border border-white/[0.1] bg-[#161616] text-[#A6A198] hover:border-[#C5A15D]/40 hover:text-[#F5F2EA]'
                }`}
              >
                <span>{c.subject}</span>
                <span className={`font-mono text-[10px] tabular-nums ${selected ? 'text-[#080808]/75' : 'text-[#7D786F]'}`}>
                  {pct}%
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {activeLesson && activeCourse ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Primary Cinema Column */}
          <div className="space-y-5 lg:col-span-8">
            {/* Hierarchy Breadcrumb */}
            <nav aria-label="Lesson breadcrumb" className="flex flex-wrap items-center gap-1.5 text-xs text-[#A6A198]">
              <span className="text-[#D8D1C2]">{activeCourse.title}</span>
              <ChevronRight className="h-3.5 w-3.5 text-[#7D786F]" />
              <span>{activeCourse.subject}</span>
              <ChevronRight className="h-3.5 w-3.5 text-[#7D786F]" />
              <span>{activeLesson.topicTitle}</span>
              <ChevronRight className="h-3.5 w-3.5 text-[#7D786F]" />
              <span>{activeLesson.chapterTitle}</span>
            </nav>

            {/* Stage: Loading / Subscription Lock / Custom Player */}
            {accessState.loading ? (
              <div className="flex aspect-video flex-col items-center justify-center rounded-2xl border border-white/[0.1] bg-[#0B0B0B]">
                <Loader2 className="h-7 w-7 animate-spin text-[#C5A15D]" />
                <p className="mt-3 font-mono text-xs text-[#A6A198]">Verifying lesson access...</p>
              </div>
            ) : !accessState.authorized ? (
              <div className="relative overflow-hidden rounded-2xl border border-[#C5A15D]/30 bg-gradient-to-br from-[#0A0A0A] via-[#13110C] to-[#080808] p-6 sm:p-10 shadow-2xl">
                <div className="pointer-events-none absolute inset-x-10 top-0 h-px ve-gold-hairline" />
                <div className="pointer-events-none absolute -top-24 right-8 h-56 w-56 rounded-full bg-[#C5A15D]/12 blur-3xl" />

                <div className="relative max-w-xl">
                  <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-[#C5A15D]/40 bg-[#C5A15D]/14 text-[#E2C98E]">
                    <Lock className="h-5 w-5" />
                  </div>
                  <p className="mt-4 font-mono text-[11px] uppercase tracking-[0.16em] text-[#E2C98E]">
                    {accessState.code === 'SUBSCRIPTION_EXPIRED' ? 'Subscription Expired' : `${formatRequiredPlanLabel(activeCourse.requiredPlan)} Required`}
                  </p>
                  <h2 className="mt-2 font-display text-2xl font-semibold text-[#F5F2EA] sm:text-3xl">
                    {activeLesson.title}
                  </h2>
                  <p className="mt-3 text-sm leading-relaxed text-[#A6A198]">{accessState.error}</p>

                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    {onGoToSubscription && (
                      <button
                        type="button"
                        onClick={onGoToSubscription}
                        className="ve-btn-gold inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold cursor-pointer"
                      >
                        <Lock className="h-4 w-4" />
                        {accessState.code === 'SUBSCRIPTION_EXPIRED' ? 'Renew Subscription' : 'View Subscription Plans'}
                      </button>
                    )}
                    {freePreviewLessons[0] && (
                      <button
                        type="button"
                        onClick={() => setActiveLessonId(freePreviewLessons[0].id)}
                        className="ve-btn-ghost inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-medium cursor-pointer"
                      >
                        <Play className="h-3.5 w-3.5" />
                        Watch Free Preview
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <LessonPlayerStage
                lesson={activeLesson}
                course={activeCourse}
                videoUrl={accessState.videoUrl}
                initialPositionSeconds={isResumable ? activeProg?.lastPositionSeconds || 0 : 0}
                onSavePosition={(pos, dur, completed) => void persistProgress(pos, dur, completed, true)}
                onEnded={(dur) => {
                  void persistProgress(dur, dur, true, false);
                }}
                statusBanner={savingMsg || (activeProg?.completed ? 'Completed' : undefined)}
              />
            )}

            {/* Lesson Controls & Previous/Next Bar */}
            <div className="ve-obsidian-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4 sm:p-5">
              <div className="flex flex-wrap items-center gap-2.5">
                {accessState.authorized && (
                  <button
                    type="button"
                    onClick={() =>
                      void persistProgress(
                        activeProg?.lastPositionSeconds || 0,
                        activeLesson.durationSeconds,
                        true,
                        false,
                      )
                    }
                    className={`${activeProg?.completed ? 've-btn-ghost text-[#4EA87C]' : 've-btn-gold'} inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold cursor-pointer`}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {activeProg?.completed ? 'Completed' : 'Mark Complete'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleToggleBookmark()}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    isBookmarked
                      ? 'border-[#C5A15D]/55 bg-[#C5A15D]/14 text-[#E2C98E]'
                      : 'border-white/[0.12] bg-[#1D1D1D] text-[#D8D1C2] hover:border-[#C5A15D]/40'
                  }`}
                >
                  <Bookmark className="h-3.5 w-3.5" />
                  {isBookmarked ? 'Bookmarked' : 'Bookmark'}
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!prevLesson}
                  onClick={() => prevLesson && setActiveLessonId(prevLesson.id)}
                  className="ve-btn-ghost inline-flex items-center gap-1 rounded-full px-3.5 py-2 text-xs font-medium disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Prev
                </button>
                <button
                  type="button"
                  disabled={!nextLesson}
                  onClick={() => nextLesson && setActiveLessonId(nextLesson.id)}
                  className="ve-btn-ghost inline-flex items-center gap-1 rounded-full px-3.5 py-2 text-xs font-medium disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                >
                  Next <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Lesson Overview & Learning Objectives */}
            {accessState.authorized && (
              <div className="ve-obsidian-card rounded-2xl p-6 space-y-5">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="font-display text-lg font-semibold text-[#F5F2EA]">{activeLesson.title}</h2>
                    <span className="font-mono text-xs text-[#A6A198] tabular-nums">
                      {formatDuration(activeLesson.durationSeconds)} · {activeCourse.instructorName}
                    </span>
                  </div>
                  {activeLesson.description && (
                    <p className="mt-2 text-sm leading-relaxed text-[#A6A198]">{activeLesson.description}</p>
                  )}
                </div>

                <div className="border-t border-white/[0.07] pt-5">
                  <div className="flex items-center gap-2">
                    <ListChecks className="h-4 w-4 text-[#C5A15D]" />
                    <h3 className="font-display text-sm font-semibold text-[#F5F2EA]">Learning Objectives</h3>
                  </div>
                  {activeLesson.learningObjectives && activeLesson.learningObjectives.length > 0 ? (
                    <ul className="mt-3 space-y-2.5">
                      {activeLesson.learningObjectives.map((obj, idx) => (
                        <li key={idx} className="flex items-start gap-2.5 text-sm text-[#D8D1C2]">
                          <span className="mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[#C5A15D]/40 bg-[#C5A15D]/12 font-mono text-[9px] text-[#E2C98E]">
                            {idx + 1}
                          </span>
                          <span className="leading-relaxed">{obj}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-2 text-xs text-[#7D786F]">
                      Learning objectives have not been added for this lesson yet.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Structured Revision Resources */}
            {accessState.authorized && accessState.resourceTitle && (
              <div className="ve-obsidian-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#C5A15D]/25 bg-[#C5A15D]/10 text-[#E2C98E]">
                    <FileText className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[#F5F2EA]">{accessState.resourceTitle}</p>
                    <p className="text-xs text-[#A6A198]">
                      Revision resource · {activeLesson.topicTitle} · {activeLesson.chapterTitle}
                    </p>
                  </div>
                </div>
                {isExternalResource ? (
                  <a
                    href={resourceHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium"
                  >
                    Open Resource <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                ) : (
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#C5A15D]">Attached</span>
                )}
              </div>
            )}
          </div>

          {/* Right Curriculum Rail: Topic -> Chapter -> Lesson */}
          <aside className="ve-obsidian-card flex flex-col rounded-2xl p-5 lg:col-span-4 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6.5rem)]">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">{activeCourse.subject}</p>
                <h3 className="mt-0.5 truncate font-display text-sm font-semibold text-[#F5F2EA]">{activeCourse.title}</h3>
                <p className="mt-0.5 font-mono text-[11px] text-[#A6A198] tabular-nums">
                  {completedCount} of {courseLessons.length} completed
                </p>
              </div>
              <RadialProgressRing percent={courseCompletionPct} size={48} strokeWidth={3.5} />
            </div>

            <div className="mt-4">
              <AnimatedProgressBar percent={courseCompletionPct} />
            </div>

            <div className="mt-5 flex-1 space-y-3 overflow-y-auto pr-1">
              {groupedCurriculum.map(({ topic, chapters }) => {
                const isCollapsed = Boolean(collapsedTopics[topic]);
                return (
                  <div key={topic} className="overflow-hidden rounded-xl border border-white/[0.07] bg-[#101010]">
                    <button
                      type="button"
                      onClick={() => setCollapsedTopics((prev) => ({ ...prev, [topic]: !prev[topic] }))}
                      className="flex w-full items-center justify-between px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.03] cursor-pointer"
                    >
                      <span className="font-display text-xs font-semibold text-[#F5F2EA]">{topic}</span>
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 text-[#A6A198]" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 text-[#A6A198]" />
                      )}
                    </button>

                    {!isCollapsed && (
                      <div className="border-t border-white/[0.06] divide-y divide-white/[0.05]">
                        {chapters.map(({ chapter, items }) => (
                          <div key={chapter} className="px-2 py-2">
                            <p className="px-2 pb-1.5 font-mono text-[10px] uppercase tracking-wider text-[#7D786F]">
                              {chapter}
                            </p>
                            <div className="space-y-1">
                              {items.map((lesson) => {
                                const prog = progressMap[lesson.id];
                                const isActive = lesson.id === activeLesson.id;
                                const allowed = !entitlements || canAccessLesson(lesson, activeCourse, entitlements);
                                return (
                                  <button
                                    key={lesson.id}
                                    type="button"
                                    onClick={() => setActiveLessonId(lesson.id)}
                                    className={`flex w-full items-start justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                                      isActive ? 'bg-[#C5A15D]/14 ring-1 ring-[#C5A15D]/35' : 'hover:bg-white/[0.04]'
                                    }`}
                                  >
                                    <div className="min-w-0">
                                      <p className={`text-xs leading-snug ${isActive ? 'font-semibold text-[#E2C98E]' : 'font-medium text-[#F5F2EA]'}`}>
                                        {lesson.title}
                                      </p>
                                      <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[10px] text-[#7D786F] tabular-nums">
                                        <span>{formatDuration(lesson.durationSeconds)}</span>
                                        {!allowed ? (
                                          <span className="text-[#C5A15D]">Locked</span>
                                        ) : lesson.isFreePreview ? (
                                          <span className="text-[#E2C98E]">Preview</span>
                                        ) : null}
                                        {prog?.completed ? (
                                          <span className="text-[#4EA87C]">Completed</span>
                                        ) : prog?.percentComplete ? (
                                          <span>{prog.percentComplete}%</span>
                                        ) : null}
                                        {!lesson.isPublished && (
                                          <span className="text-[#D9A44A]">Draft</span>
                                        )}
                                      </div>
                                    </div>
                                    <div className="mt-0.5 shrink-0">
                                      {!allowed ? (
                                        <Lock className="h-3.5 w-3.5 text-[#C5A15D]" />
                                      ) : prog?.completed ? (
                                        <CheckCircle2 className="h-3.5 w-3.5 text-[#4EA87C]" />
                                      ) : (
                                        <Play className={`h-3 w-3 ${isActive ? 'text-[#E2C98E]' : 'text-[#7D786F]'}`} />
                                      )}
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        </div>
      ) : (
        <EmptyState
          icon={<PlaySquare className="h-5 w-5" />}
          title="No lesson selected"
          description="Choose a subject course above to open its structured video modules and revision notes."
        />
      )}
    </div>
  );
};
