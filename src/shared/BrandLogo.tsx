import { useId } from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
}

/**
 * Geometric CVMatch brand mark: a clean CV document paired with an overlapping
 * precision match lens and 4-point AI spark in Vibrant Orange.
 */
export function BrandLogo({ size = 32, className = '' }: BrandLogoProps) {
  const gradientId = useId();

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={gradientId} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#C2410C" />
          <stop offset="50%" stopColor="#EA580C" />
          <stop offset="100%" stopColor="#F97316" />
        </linearGradient>
      </defs>

      <rect x="2" y="2" width="60" height="60" rx="16" fill={`url(#${gradientId})`} />

      <rect x="15" y="13" width="26" height="34" rx="5" fill="#FFFFFF" />
      <rect x="20" y="20" width="15" height="3.2" rx="1.6" fill="#EA580C" />
      <rect x="20" y="26.5" width="12" height="3" rx="1.5" fill="#FB923C" />
      <rect x="20" y="33" width="9" height="3" rx="1.5" fill="#FDBA74" />

      <circle cx="43" cy="42" r="12.5" fill="#C2410C" />
      <circle cx="43" cy="42" r="10.2" fill="#EA580C" stroke="#FFFFFF" strokeWidth="2.8" />
      <path
        d="M43 35.5 L44.9 40.1 L49.5 42 L44.9 43.9 L43 48.5 L41.1 43.9 L36.5 42 L41.1 40.1 Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}
