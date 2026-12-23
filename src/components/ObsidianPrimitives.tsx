import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Award, Check, Flame, Lock, Target, TrendingUp } from 'lucide-react';
import type { LiveSession } from '../types';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Smooth ease-out numerical counter strictly driven by real application values. */
export const AnimatedCounter: React.FC<{
  value: number;
  suffix?: string;
  prefix?: string;
  durationMs?: number;
  className?: string;
}> = ({ value, suffix = '', prefix = '', durationMs = 650, className = '' }) => {
  const [display, setDisplay] = useState<number>(() => (prefersReducedMotion() ? value : 0));
  const prevRef = useRef<number>(0);

  useEffect(() => {
    if (prefersReducedMotion()) {
      setDisplay(value);
      prevRef.current = value;
      return;
    }
    const start = prevRef.current;
    const diff = value - start;
    if (diff === 0) {
      setDisplay(value);
      return;
    }
    const startTime = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(start + diff * eased));
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        prevRef.current = value;
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [value, durationMs]);

  return (
    <span className={`tabular-nums ${className}`}>
      {prefix}
      {display}
      {suffix}
    </span>
  );
};

/** Delicate inline champagne-gold sparkline area graph inspired by Image 1. */
export const Sparkline: React.FC<{
  values: number[];
  height?: number;
  className?: string;
}> = ({ values, height = 28, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const gradId = `ve-spark-${uid}`;

  const { linePath, areaPath, lastPoint } = useMemo(() => {
    const pts = values.length >= 2 ? values : [0, 0];
    const min = Math.min(...pts);
    const max = Math.max(...pts);
    const span = max - min || 1;
    const w = 100;
    const h = height;
    const padTop = 4;
    const padBottom = 3;
    const usableH = h - padTop - padBottom;

    const coords = pts.map((v, i) => {
      const x = (i / (pts.length - 1)) * w;
      const y = h - padBottom - ((v - min) / span) * usableH;
      return { x, y };
    });

    const line = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const area = `${line} L${w},${h} L0,${h} Z`;
    return { linePath: line, areaPath: area, lastPoint: coords[coords.length - 1] };
  }, [values, height]);

  const hasSignal = values.length >= 2 && new Set(values).size > 1;

  return (
    <svg
      viewBox={`0 0 100 ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className={`w-full overflow-visible ${className}`}
      style={{ height }}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#C5A15D" stopOpacity={hasSignal ? 0.34 : 0.08} />
          <stop offset="100%" stopColor="#C5A15D" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={hasSignal ? '#C5A15D' : 'rgba(166,161,152,0.3)'}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      {hasSignal && lastPoint && (
        <circle cx={lastPoint.x} cy={lastPoint.y} r="2.2" fill="#E2C98E" />
      )}
    </svg>
  );
};

/** Animated circular SVG mastery progress ring inspired by Image 3. */
export const RadialProgressRing: React.FC<{
  percent: number;
  size?: number;
  strokeWidth?: number;
  label?: string;
  className?: string;
}> = ({ percent, size = 48, strokeWidth = 3.5, label, className = '' }) => {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const [offset, setOffset] = useState<number>(() => (prefersReducedMotion() ? circ * (1 - clamped / 100) : circ));

  useEffect(() => {
    const target = circ * (1 - clamped / 100);
    if (prefersReducedMotion()) {
      setOffset(target);
      return;
    }
    const id = requestAnimationFrame(() => setOffset(target));
    return () => cancelAnimationFrame(id);
  }, [circ, clamped]);

  return (
    <div className={`relative inline-flex shrink-0 items-center justify-center ${className}`} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="rgba(245,242,234,0.09)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={clamped >= 100 ? '#4EA87C' : '#C5A15D'}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 720ms cubic-bezier(0.16, 1, 0.3, 1)' }}
        />
      </svg>
      <span className="absolute font-mono text-[10px] font-semibold text-[#F5F2EA] tabular-nums">
        {label ?? `${clamped}%`}
      </span>
    </div>
  );
};

/** Semi-circular metallic Champagne Gold target readiness gauge inspired by Image 2. */
export const ReadinessArcGauge: React.FC<{
  avgPercent: number;
  targetScore: number;
  attemptsCount: number;
}> = ({ avgPercent, targetScore, attemptsCount }) => {
  const uid = useId().replace(/:/g, '');
  const gradId = `ve-arc-${uid}`;
  const clamped = Math.max(0, Math.min(100, avgPercent));
  const projectedUtme = attemptsCount > 0 ? Math.round((clamped / 100) * 400) : 0;
  const r = 74;
  const halfCirc = Math.PI * r;
  const [dashOffset, setDashOffset] = useState<number>(() =>
    prefersReducedMotion() ? halfCirc * (1 - clamped / 100) : halfCirc,
  );

  useEffect(() => {
    const target = halfCirc * (1 - clamped / 100);
    if (prefersReducedMotion()) {
      setDashOffset(target);
      return;
    }
    const id = requestAnimationFrame(() => setDashOffset(target));
    return () => cancelAnimationFrame(id);
  }, [halfCirc, clamped]);

  const gap = projectedUtme > 0 ? projectedUtme - targetScore : null;

  return (
    <div className="flex flex-col items-center">
      <div className="relative h-[108px] w-[196px]">
        <svg viewBox="0 0 196 112" className="h-full w-full overflow-visible">
          <defs>
            <linearGradient id={gradId} x1="16" y1="96" x2="180" y2="96" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#8C6E34" />
              <stop offset="55%" stopColor="#C5A15D" />
              <stop offset="100%" stopColor="#E2C98E" />
            </linearGradient>
          </defs>
          {/* Base track */}
          <path
            d="M24,96 A74,74 0 0,1 172,96"
            fill="none"
            stroke="rgba(245,242,234,0.09)"
            strokeWidth="10"
            strokeLinecap="round"
          />
          {/* Progress arc */}
          <path
            d="M24,96 A74,74 0 0,1 172,96"
            fill="none"
            stroke={`url(#${gradId})`}
            strokeWidth="10"
            strokeLinecap="round"
            strokeDasharray={halfCirc}
            strokeDashoffset={dashOffset}
            style={{ transition: 'stroke-dashoffset 820ms cubic-bezier(0.16, 1, 0.3, 1)' }}
          />
        </svg>
        <div className="absolute inset-x-0 bottom-1 flex flex-col items-center text-center">
          <span className="font-mono text-3xl font-semibold tracking-tight text-[#F5F2EA] tabular-nums">
            {attemptsCount > 0 ? <AnimatedCounter value={projectedUtme} /> : '—'}
          </span>
          <span className="mt-0.5 text-[11px] text-[#A6A198]">
            {attemptsCount > 0 ? 'Projected UTME pace / 400' : 'Complete a CBT to calibrate'}
          </span>
        </div>
      </div>

      <div className="mt-4 flex w-full items-center justify-between border-t border-white/[0.07] pt-3.5 text-xs">
        <div>
          <span className="text-[#A6A198]">Target</span>
          <p className="font-mono font-semibold text-[#F5F2EA] tabular-nums">{targetScore} / 400</p>
        </div>
        <div className="text-center">
          <span className="text-[#A6A198]">Average</span>
          <p className="font-mono font-semibold text-[#E2C98E] tabular-nums">{attemptsCount > 0 ? `${clamped}%` : '—'}</p>
        </div>
        <div className="text-right">
          <span className="text-[#A6A198]">Gap</span>
          <p
            className={`font-mono font-semibold tabular-nums ${
              gap === null ? 'text-[#A6A198]' : gap >= 0 ? 'text-[#4EA87C]' : 'text-[#D9A44A]'
            }`}
          >
            {gap === null ? '—' : gap >= 0 ? `+${gap}` : `${gap}`}
          </p>
        </div>
      </div>
    </div>
  );
};

/** GPU-composited progress bar using scaleX transition. */
export const AnimatedProgressBar: React.FC<{
  percent: number;
  className?: string;
  barClassName?: string;
  heightClass?: string;
}> = ({ percent, className = '', barClassName = '', heightClass = 'h-1.5' }) => {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className={`w-full overflow-hidden rounded-full bg-white/[0.08] ${heightClass} ${className}`}>
      <div
        className={`h-full rounded-full bg-gradient-to-r from-[#B48F4B] via-[#C5A15D] to-[#E2C98E] ve-progress-origin ${barClassName}`}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
};

/** Horizontal Academic Milestone Journey derived strictly from real student data (Image 3). */
export const MilestoneJourney: React.FC<{
  enrolledCount: number;
  completedLessons: number;
  attemptsCount: number;
  avgScore: number;
  streakDays: number;
}> = ({ enrolledCount, completedLessons, attemptsCount, avgScore, streakDays }) => {
  const milestones = [
    {
      id: 'enrol',
      label: 'Enrolled',
      sub: enrolledCount > 0 ? `${enrolledCount} course${enrolledCount > 1 ? 's' : ''}` : 'Pick a course',
      done: enrolledCount > 0,
      icon: <Target className="h-4 w-4" />,
    },
    {
      id: 'lesson',
      label: 'First Lesson',
      sub: completedLessons >= 1 ? `${completedLessons} done` : 'Watch 1 module',
      done: completedLessons >= 1,
      icon: <Check className="h-4 w-4" />,
    },
    {
      id: 'cbt',
      label: 'First CBT',
      sub: attemptsCount >= 1 ? `${attemptsCount} attempt${attemptsCount > 1 ? 's' : ''}` : 'Take 1 mock',
      done: attemptsCount >= 1,
      icon: <TrendingUp className="h-4 w-4" />,
    },
    {
      id: 'streak',
      label: 'Momentum',
      sub: streakDays >= 3 ? `${streakDays}-day streak` : '3 active days',
      done: streakDays >= 3,
      icon: <Flame className="h-4 w-4" />,
    },
    {
      id: 'distinction',
      label: 'Distinction',
      sub: avgScore >= 75 && attemptsCount >= 1 ? `${avgScore}% avg` : 'Reach 75% avg',
      done: avgScore >= 75 && attemptsCount >= 1,
      icon: <Award className="h-4 w-4" />,
    },
  ];

  const firstIncompleteIdx = milestones.findIndex((m) => !m.done);

  return (
    <div className="relative flex items-start justify-between gap-2 overflow-x-auto pb-1">
      {milestones.map((m, idx) => {
        const isCurrent = idx === firstIncompleteIdx;
        return (
          <div key={m.id} className="relative flex min-w-[92px] flex-1 flex-col items-center text-center">
            {idx < milestones.length - 1 && (
              <div
                aria-hidden="true"
                className={`absolute left-[calc(50%+20px)] right-[calc(-50%+20px)] top-5 h-px ${
                  m.done ? 'bg-[#C5A15D]/55' : 'bg-white/[0.08]'
                }`}
              />
            )}
            <div
              className={`relative z-10 flex h-10 w-10 items-center justify-center rounded-full border transition-all duration-300 ${
                m.done
                  ? 'border-[#C5A15D]/70 bg-[#C5A15D]/18 text-[#E2C98E]'
                  : isCurrent
                    ? 'border-[#C5A15D]/45 bg-[#202020] text-[#F5F2EA]'
                    : 'border-white/[0.09] bg-[#141414] text-[#7D786F]'
              }`}
            >
              {m.done || isCurrent ? m.icon : <Lock className="h-3.5 w-3.5" />}
            </div>
            <p className={`mt-2.5 text-xs font-medium whitespace-nowrap ${m.done ? 'text-[#E2C98E]' : isCurrent ? 'text-[#F5F2EA]' : 'text-[#A6A198]'}`}>
              {m.label}
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-[#7D786F] whitespace-nowrap">{m.sub}</p>
          </div>
        );
      })}
    </div>
  );
};

/** Horizontal 7-day calendar agenda strip inspired by Image 2, marking real live sessions. */
export const WeeklyDayStrip: React.FC<{ sessions: LiveSession[] }> = ({ sessions }) => {
  const days = useMemo(() => {
    const today = new Date();
    const sessionDayKeys = new Set(
      sessions.map((s) => {
        const d = new Date(s.scheduledStart);
        return Number.isNaN(d.getTime()) ? '' : d.toDateString();
      }),
    );
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(today);
      d.setDate(today.getDate() + i);
      return {
        key: d.toDateString(),
        weekday: d.toLocaleDateString('en-NG', { weekday: 'short' }),
        dayNum: d.getDate(),
        isToday: i === 0,
        hasSession: sessionDayKeys.has(d.toDateString()),
      };
    });
  }, [sessions]);

  return (
    <div className="grid grid-cols-7 gap-1.5">
      {days.map((d) => (
        <div
          key={d.key}
          className={`flex flex-col items-center justify-center rounded-xl border py-2 text-center transition-colors ${
            d.isToday
              ? 'border-[#C5A15D]/60 bg-[#C5A15D]/14 text-[#F5F2EA]'
              : d.hasSession
                ? 'border-white/[0.12] bg-[#202020] text-[#F5F2EA]'
                : 'border-transparent bg-transparent text-[#A6A198]'
          }`}
        >
          <span className="text-[10px] uppercase tracking-wider opacity-80">{d.weekday.slice(0, 3)}</span>
          <span className="mt-1 font-mono text-sm font-semibold tabular-nums">{d.dayNum}</span>
          <span
            aria-hidden="true"
            className={`mt-1 h-1 w-1 rounded-full ${d.hasSession ? 'bg-[#C5A15D]' : 'bg-transparent'}`}
          />
        </div>
      ))}
    </div>
  );
};

/** Intentionally designed Obsidian empty state. */
export const EmptyState: React.FC<{
  icon: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ icon, title, description, actionLabel, onAction }) => (
  <div className="ve-obsidian-panel flex flex-col items-center justify-center rounded-2xl px-6 py-12 text-center">
    <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[#C5A15D]/25 bg-[#C5A15D]/10 text-[#E2C98E]">
      {icon}
    </div>
    <h3 className="mt-4 font-display text-base font-semibold text-[#F5F2EA]">{title}</h3>
    <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-[#A6A198]">{description}</p>
    {actionLabel && onAction && (
      <button
        type="button"
        onClick={onAction}
        className="ve-btn-gold mt-5 rounded-full px-5 py-2 text-xs font-semibold cursor-pointer"
      >
        {actionLabel}
      </button>
    )}
  </div>
);
