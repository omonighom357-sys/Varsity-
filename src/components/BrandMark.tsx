import React, { useId } from 'react';

interface BrandMarkProps {
  /** Surface context controlling text & emblem colours */
  variant?: 'dark' | 'light' | 'mono-white' | 'mono-dark';
  /** Render only the abstract Ascending Edge symbol */
  iconOnly?: boolean;
  /** Symbol pixel size */
  size?: number;
  className?: string;
}

/**
 * VARSITY EDGE — Concept A: The Ascending Edge
 * Abstract two-plane geometric prism with an intentional optical gap,
 * rendered in metallic Champagne Gold and Warm White / Obsidian Black.
 */
export const BrandSymbol: React.FC<{
  variant?: BrandMarkProps['variant'];
  size?: number;
  className?: string;
}> = ({ variant = 'dark', size = 28, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const rearGradId = `ve-rear-${uid}`;
  const frontGradId = `ve-front-${uid}`;

  const isMonoWhite = variant === 'mono-white';
  const isMonoDark = variant === 'mono-dark';
  const isLight = variant === 'light';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      {!isMonoWhite && !isMonoDark && (
        <defs>
          <linearGradient id={rearGradId} x1="12" y1="48" x2="46" y2="10" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={isLight ? '#8C6E34' : '#B48F4B'} />
            <stop offset="100%" stopColor={isLight ? '#C5A15D' : '#E2C98E'} />
          </linearGradient>
          <linearGradient id={frontGradId} x1="22" y1="50" x2="54" y2="24" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={isLight ? '#080808' : '#D8D1C2'} />
            <stop offset="100%" stopColor={isLight ? '#2E2B26' : '#F5F2EA'} />
          </linearGradient>
        </defs>
      )}
      {/* Rear ascending prism plane */}
      <path
        d="M10 47 L36 11 H47 L28 38 L10 47 Z"
        fill={isMonoWhite ? '#F5F2EA' : isMonoDark ? '#080808' : `url(#${rearGradId})`}
        opacity={isMonoWhite || isMonoDark ? 0.65 : 1}
      />
      {/* Forward ascending horizon edge separated by clean optical gap */}
      <path
        d="M23 50 L54 25 L45 50 H23 Z"
        fill={isMonoWhite ? '#F5F2EA' : isMonoDark ? '#080808' : `url(#${frontGradId})`}
      />
    </svg>
  );
};

export const BrandMark: React.FC<BrandMarkProps> = ({
  variant = 'dark',
  iconOnly = false,
  size = 28,
  className = '',
}) => {
  const isDarkSurface = variant === 'dark' || variant === 'mono-white';
  const varsityColor =
    variant === 'mono-white'
      ? 'text-[#F5F2EA]'
      : variant === 'mono-dark'
        ? 'text-[#080808]'
        : isDarkSurface
          ? 'text-[#F5F2EA]'
          : 'text-[#080808]';
  const edgeColor =
    variant === 'mono-white'
      ? 'text-[#F5F2EA]/80'
      : variant === 'mono-dark'
        ? 'text-[#080808]/75'
        : isDarkSurface
          ? 'text-[#E2C98E]'
          : 'text-[#8C6E34]';

  if (iconOnly) {
    return <BrandSymbol variant={variant} size={size} className={className} />;
  }

  return (
    <span className={`inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 select-none ${className}`}>
      <BrandSymbol variant={variant} size={size} />
      <span className="font-display text-[15px] font-semibold tracking-[0.14em] leading-none">
        <span className={varsityColor}>VARSITY</span>{' '}
        <span className={edgeColor}>EDGE</span>
      </span>
    </span>
  );
};
