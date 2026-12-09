import type { ActionKind, DerivedCheckActivity } from "@echo/contracts";
import type { OrbitActionTone, OrbitRingTone } from "./orbitTypes";

/** 12 vivid project hues used as deterministic fallbacks for grey/uncolored projects. */
export const OB_HUES = [
  "#ff6b3d",
  "#ffb000",
  "#10d67a",
  "#00b3ff",
  "#3d7bff",
  "#a64dff",
  "#ff3da6",
  "#14d1c4",
  "#84cc16",
  "#f43f5e",
  "#f59e0b",
  "#6366f1",
] as const;

/** Ring segment sort order matching mockup `SEG_RANK` (`ok` first, `wait` last). */
export const SEG_RANK: Record<OrbitRingTone, number> = {
  ok: 0,
  run: 1,
  you: 2,
  bad: 3,
  wait: 4,
};

/** Semantic vivid hues for Orbit Action & Goal Ring tones (unified with `mockup/css/orbit.css`). */
export const ORBIT_TONE_COLORS: Record<OrbitActionTone | OrbitRingTone, string> = {
  ask: "#ffb000",
  you: "#ffb000",
  bad: "#ff4322",
  ok: "#10d67a",
  run: "currentColor",
  wait: "#3d7bff",
};

/**
 * Theme-aware CSS ink variables for Orbit text labels so light mode never renders
 * low-contrast bright yellow/green text on light backgrounds.
 */
export const ORBIT_TONE_INK_VARS: Record<OrbitActionTone | OrbitRingTone, string> = {
  ask: "var(--ob-amber-ink)",
  you: "var(--ob-amber-ink)",
  bad: "var(--ob-red-ink)",
  ok: "var(--ob-green-ink)",
  wait: "var(--ob-blue-ink)",
  run: "var(--ob-fg)",
};

/**
 * High-contrast icon ink inside filled circular Orbit tone badges.
 * Uses crisp white on red (`bad`) and blue (`wait`) fills and dark ink on bright amber/green fills.
 */
export function orbitToneBadgeInk(tone: OrbitActionTone | OrbitRingTone): string {
  return tone === "bad" || tone === "wait" ? "#ffffff" : "#0b0b0b";
}

const VIVID_CACHE = new Map<string, string>();

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(v: number): number {
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
}

function normalizeHex(hex: string): string | null {
  const trimmed = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1]!;
    const g = trimmed[2]!;
    const b = trimmed[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return null;
}

/**
 * OKLab perceptual lightness & chroma booster from `mockup/js/orbit.js`.
 * Keeps greys unchanged (`chroma <= 0.04`), otherwise finds the purest in-gamut
 * sRGB color for the input hue within OKLab lightness `L in [0.62, 0.80]`.
 */
export function obVivid(hex: string): string {
  const cached = VIVID_CACHE.get(hex);
  if (cached !== undefined) return cached;

  const norm = normalizeHex(hex);
  if (norm === null) return hex;

  const r = srgbToLinear(Number.parseInt(norm.slice(1, 3), 16) / 255);
  const g = srgbToLinear(Number.parseInt(norm.slice(3, 5), 16) / 255);
  const b = srgbToLinear(Number.parseInt(norm.slice(5, 7), 16) / 255);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const h = Math.atan2(B, A);

  const cosH = Math.cos(h);
  const sinH = Math.sin(h);

  const toLinearRgb = (C: number, Lx = L): readonly [number, number, number] => {
    const a = C * cosH;
    const d = C * sinH;
    const l3 = (Lx + 0.3963377774 * a + 0.2158037573 * d) ** 3;
    const m3 = (Lx - 0.1055613458 * a - 0.0638541728 * d) ** 3;
    const s3 = (Lx - 0.0894841775 * a - 1.291485548 * d) ** 3;
    return [
      4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
      -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
      -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
    ];
  };

  const fits = (Lx: number, C: number): boolean => {
    const [cr, cg, cb] = toLinearRgb(C, Lx);
    return (
      cr > -0.0004 &&
      cr < 1.0004 &&
      cg > -0.0004 &&
      cg < 1.0004 &&
      cb > -0.0004 &&
      cb < 1.0004
    );
  };

  const most = (Lx: number): number => {
    let lo = 0;
    let hi = 0.42;
    for (let k = 0; k < 18; k += 1) {
      const mid = (lo + hi) / 2;
      if (fits(Lx, mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  };

  let bestL = 0.7;
  let bestC = 0;
  if (Math.hypot(A, B) > 0.04) {
    for (let Lx = 0.62; Lx < 0.8005; Lx += 0.01) {
      const C = most(Lx);
      if (C > bestC + 0.002) {
        bestL = Lx;
        bestC = C;
      }
    }
  }

  let out = hex;
  if (bestC > 0) {
    const [cr, cg, cb] = toLinearRgb(bestC, bestL);
    const toByte = (v: number): string =>
      Math.round(255 * clamp01(linearToSrgb(clamp01(v))))
        .toString(16)
        .padStart(2, "0");
    out = `#${toByte(cr)}${toByte(cg)}${toByte(cb)}`;
  }

  if (VIVID_CACHE.size > 512) VIVID_CACHE.clear();
  VIVID_CACHE.set(hex, out);
  return out;
}

/**
 * Resolves a project's vivid Orbit disc color from its Echo color, falling back
 * to a deterministic vivid hue from `OB_HUES` when the source color is grey/neutral.
 */
export function resolveOrbitProjectColor(
  id: string,
  name: string,
  rawColor: string | null | undefined,
  isLoose = false,
): string {
  if (isLoose) {
    return rawColor && rawColor.trim().length > 0 ? rawColor : "#71717a";
  }
  const hex = normalizeHex(rawColor || "#9ca3af") ?? "#9ca3af";
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  if (Math.max(r, g, b) - Math.min(r, g, b) > 24) {
    return obVivid(hex);
  }
  let h = 0;
  const seed = id || name || "";
  for (let i = 0; i < seed.length; i += 1) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const fallbackHex = OB_HUES[h % OB_HUES.length] ?? OB_HUES[0];
  return obVivid(fallbackHex);
}

/** Maps an Echo `ActionKind` to its visual `OrbitActionTone`. */
export function actionKindToTone(kind: ActionKind): OrbitActionTone {
  switch (kind) {
    case "approval":
      return "ask";
    case "failed":
      return "bad";
    case "review":
      return "ok";
    case "input":
      return "wait";
  }
}

/** Maps a `DerivedCheckActivity` to its Goal Ring `OrbitRingTone`. */
export function checkActivityToRingTone(activity: DerivedCheckActivity): OrbitRingTone {
  switch (activity) {
    case "met":
      return "ok";
    case "working":
      return "run";
    case "waiting_you":
      return "you";
    case "stopped":
      return "bad";
    case "finished_unproven":
    case "open":
      return "wait";
  }
}
