/** Prompt-editor helpers: emphasis weighting, token estimate, dimension snapping. */
import type { ProfileId } from '@/types/comfy';

export interface EmphasisEdit {
  text: string;
  selStart: number;
  selEnd: number;
}

const WEIGHTED = /\(([^()]+):(-?\d+(?:\.\d+)?)\)/g;

/**
 * Ctrl+Up / Ctrl+Down behaviour: wrap the selection (or the word under the caret) in
 * `(text:1.1)`, or adjust the weight if the caret is already inside a weighted group.
 * Weight 1.0 unwraps the group.
 */
export function adjustEmphasis(text: string, selStart: number, selEnd: number, delta: number): EmphasisEdit {
  // already inside "(...:w)"?
  for (const m of text.matchAll(WEIGHTED)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (selStart >= start && selEnd <= end) {
      const w = Math.round((parseFloat(m[2]) + delta) * 100) / 100;
      const inner = m[1];
      const replacement = Math.abs(w - 1) < 1e-9 ? inner : `(${inner}:${w.toFixed(2).replace(/0$/, '')})`;
      const next = text.slice(0, start) + replacement + text.slice(end);
      const innerStart = start + (replacement === inner ? 0 : 1);
      return { text: next, selStart: innerStart, selEnd: innerStart + inner.length };
    }
  }
  let s = selStart;
  let e = selEnd;
  if (s === e) {
    while (s > 0 && /[\w'-]/.test(text[s - 1])) s--;
    while (e < text.length && /[\w'-]/.test(text[e])) e++;
  }
  // trim whitespace from the selection
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  if (s === e) return { text, selStart, selEnd };
  const inner = text.slice(s, e);
  const w = Math.round((1 + delta) * 100) / 100;
  const wrapped = `(${inner}:${w.toFixed(2).replace(/0$/, '')})`;
  return { text: text.slice(0, s) + wrapped + text.slice(e), selStart: s + 1, selEnd: s + 1 + inner.length };
}

/**
 * Rough Qwen-tokenizer estimate (no tokenizer download): CJK ~1 token / char,
 * Latin text ~1 token per 4 chars, punctuation counted separately.
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = '';
  for (const ch of text) {
    if (/[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/.test(ch)) cjk++;
    else other += ch;
  }
  const words = other.match(/[A-Za-z0-9]+/g) ?? [];
  const latin = words.reduce((n, w) => n + Math.max(1, Math.ceil(w.length / 4.2)), 0);
  const punct = (other.match(/[^\sA-Za-z0-9]/g) ?? []).length;
  return Math.round(cjk * 1.0 + latin + punct * 0.6);
}

export const ASPECTS = [
  { id: '1:1', w: 1, h: 1 },
  { id: '16:9', w: 16, h: 9 },
  { id: '9:16', w: 9, h: 16 },
  { id: '4:3', w: 4, h: 3 },
  { id: '3:4', w: 3, h: 4 },
  { id: '3:2', w: 3, h: 2 },
  { id: '2:3', w: 2, h: 3 },
] as const;

/** Render time for cards: "8.1 s", "1 m 05 s", "1 h 02 m". */
export function fmtDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} m ${String(Math.round(s % 60)).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} m`;
}

export const snap = (v: number, m = 16) => Math.max(m, Math.round(v / m) * m);

/** Screen presets: native panel resolution in its usual orientation (Swap rotates it). */
export const SCREENS = [
  { id: 'monitor', label: '1440p', title: '1440p monitor', native: [2560, 1440] },
  { id: 'tablet', label: 'Tab S7+', title: 'Galaxy Tab S7+', native: [2800, 1752] },
  { id: 'phone-18-pro-max', label: 'iPhone 18 Pro Max', title: 'iPhone 18 Pro Max', native: [1320, 2868] },
  { id: 'phone', label: 'iPhone 15 Pro', title: 'iPhone 15 Pro', native: [1179, 2556] },
] as const;

/** Sides each engine can render: Krea 2 in steps of 16, the H3 node in steps of 32. */
export const SIZE_STEP: Record<ProfileId, number> = { krea2: 16, h3: 32 };

/** `s` with its sides set to the nearest ones `profile` can render. */
export const engineSize = <T extends { width: number; height: number }>(profile: ProfileId, s: T): T => ({
  ...s,
  width: snap(s.width, SIZE_STEP[profile]),
  height: snap(s.height, SIZE_STEP[profile]),
});

/** Render size for a screen: native pixels rounded up, so it covers the whole screen and only a few px are cropped. */
export const screenSize = (native: readonly [number, number], step = 16) => ({ width: Math.ceil(native[0] / step) * step, height: Math.ceil(native[1] / step) * step });

/** Dimensions for an aspect ratio at a target pixel count, both sides snapped to `multiple`. */
export function dimsForAspect(aw: number, ah: number, megapixels: number, multiple = 16): { width: number; height: number } {
  const px = megapixels * 1024 * 1024;
  const w = Math.sqrt((px * aw) / ah);
  return { width: snap(w, multiple), height: snap((w * ah) / aw, multiple) };
}

export function matchAspect(width: number, height: number): string | null {
  const r = width / height;
  const hit = ASPECTS.find((a) => Math.abs(a.w / a.h - r) < 0.02);
  return hit?.id ?? null;
}
