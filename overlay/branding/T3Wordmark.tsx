import type { SVGProps } from "react";

/**
 * Echo mark replacing upstream's T3Wordmark (TRADEMARK.md compliance).
 * Geometry matches mockup/brand/echo-mark.svg with crisp 1px non-scaling-stroke
 * on the orbit and line-of-sight at small UI sizes, and currentColor ink for dark/light themes.
 */
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      viewBox="17 17 86 86"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="Echo"
    >
      <path d="M20 100L100 20" stroke="#ffb000" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      <path
        d="M95.85 42.25A40 40 0 1 1 77.75 24.15"
        stroke="currentColor"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
      />
      <rect x="80.28" y="23.72" width="16" height="16" fill="#3d7bff" />
      <path d="M60 44h16v16H60Z" fill="#ff4322" />
      <circle cx="60" cy="60" r="18" stroke="currentColor" strokeWidth="12" />
    </svg>
  );
}
