import { useEffect, useMemo, useSyncExternalStore } from 'react';

/** True below Tailwind's md breakpoint (phones). */
export const useIsMobile = () => useMediaQuery('(max-width: 767px)');

export function useMediaQuery(q: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = matchMedia(q);
      mq.addEventListener('change', cb);
      return () => mq.removeEventListener('change', cb);
    },
    () => matchMedia(q).matches,
  );
}
import { comboOptions } from '@/services/comfyClient';
import { useRuntime } from '@/store/studio';
import type { ProfileId } from '@/types/comfy';

export function useCombo(nodeClass: string, input: string): string[] {
  const info = useRuntime((s) => s.objectInfo);
  return useMemo(() => comboOptions(info, nodeClass, input), [info, nodeClass, input]);
}

export const PROFILE_META: Record<ProfileId, { label: string; sub: string; color: string; short: string }> = {
  krea2: { label: 'Krea 2', sub: 'K2 · RAW / Turbo', color: 'var(--color-k2)', short: 'K2' },
  h3: { label: 'H3 Image', sub: 'MiniMax H3 · 4 MP', color: 'var(--color-h3)', short: 'H3' },
};

export const badgeColor = (badge: string) =>
  badge.startsWith('K2')
    ? 'var(--color-k2)'
    : badge.startsWith('H3')
      ? 'var(--color-h3)'
      : badge === 'UPSCALE' || badge === 'KANDINSKY-SR'
        ? 'var(--color-sr)'
        : 'var(--color-std)';

/** Folder heuristics so each profile's pickers lead with the right files. */
export const isKrea2File = (n: string) => /krea|(^|[\\/])kr2/i.test(n);
export const isH3File = (n: string) => /h3/i.test(n);

/** Files in a paste. Text on its way into a text field stays text: Excel, for one, copies a picture along with it. */
export const pastedFiles = ({ clipboardData: d, target }: ClipboardEvent): File[] =>
  !d || (d.types.includes('text/plain') && (target as Element).closest('textarea, input:not([type=radio])')) ? [] : [...d.files];

/** Hands pasted files to `take` while the panel is open. */
export function usePasteFiles(take: (files: File[]) => void) {
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = pastedFiles(e);
      if (!files.length) return;
      e.preventDefault();
      take(files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);
}

/** While `active`, Esc runs `close` instead of cancelling the renders. An open menu, dialog or name field gets the key first. */
export function useEscape(active: boolean, close: () => void) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      close();
    };
    // on document: after the menus' own handlers, before the global Esc on window
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active]);
}
