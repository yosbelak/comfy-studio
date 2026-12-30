import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, Layers, Wand2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { create } from 'zustand';
import { cn } from '@/lib/cn';
import { detectDenoiseRefModConflict, detectH3RefModRefineConflict } from '@/lib/refmodConflict';
import { useRuntime, useStudio } from '@/store/studio';
import type { DenoisePicture } from '@/types/comfy';
import { Button, IconButton } from './ui/primitives';

export const GENTLE_DENOISE_STRENGTH = 0.2;

type PendingModal =
  | { kind: 'h3-refine'; run: () => void }
  | { kind: 'denoise'; list: DenoisePicture[]; run: () => void };

interface ConflictGuardState {
  suppressH3RefineConfirm: boolean;
  suppressDenoiseConfirm: boolean;
  pending: PendingModal | null;
  set: (patch: Partial<ConflictGuardState>) => void;
}

/** Ephemeral (session-only) reminder state: resets on page refresh. */
export const useConflictGuard = create<ConflictGuardState>()((set) => ({
  suppressH3RefineConfirm: false,
  suppressDenoiseConfirm: false,
  pending: null,
  set: (patch) => set(patch),
}));

/**
 * Guard any H3 Generate action: if both H3 RefMods and Krea 2 refine are ON (and not dismissed for this session),
 * opens the quick "Choose one" confirmation dialog instead of burning a conflicting render.
 */
export function guardH3Generate(run: () => void): void {
  const st = useStudio.getState();
  const conflict = detectH3RefModRefineConflict(st);
  if (conflict.hasConflict && !useConflictGuard.getState().suppressH3RefineConfirm) {
    useConflictGuard.setState({ pending: { kind: 'h3-refine', run } });
    return;
  }
  run();
}

/**
 * Guard Krea 2 Denoise runs: if any target picture was generated with RefMods OR H3 RefMods are currently active
 * (and not dismissed for this session), opens the quick confirmation dialog.
 */
export function guardDenoiseRun(list: DenoisePicture[], run: () => void): void {
  const st = useStudio.getState();
  const conflict = detectDenoiseRefModConflict(list, st.history, st.h3.refMods);
  if (conflict.hasConflict && !useConflictGuard.getState().suppressDenoiseConfirm) {
    useConflictGuard.setState({ pending: { kind: 'denoise', list, run } });
    return;
  }
  run();
}

function formatModList(names: string[]): string {
  if (!names.length) return 'RefMods';
  if (names.length <= 2) return names.join(', ');
  return `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
}

/** Inline amber warning shown whenever H3 has BOTH RefMods and Krea 2 refine enabled. */
export function H3RefModRefineBanner({ compact = false, className }: { compact?: boolean; className?: string }) {
  const profile = useStudio((s) => s.profile);
  const refine = useStudio((s) => s.h3.refine);
  const refineDenoise = useStudio((s) => s.h3.refineDenoise);
  const refMods = useStudio((s) => s.h3.refMods);
  const updateH3 = useStudio((s) => s.updateH3);
  const clearH3RefMods = useStudio((s) => s.clearH3RefMods);
  const notify = useRuntime((s) => s.notify);

  const conflict = useMemo(
    () => detectH3RefModRefineConflict({ profile, h3: { refine, refineDenoise, refMods } }),
    [profile, refine, refineDenoise, refMods],
  );

  if (!conflict.hasConflict) return null;

  const keepRefMods = () => {
    updateH3({ refine: false });
    notify('info', 'Disabled Krea 2 refine — keeping RefMods only');
  };
  const keepKrea2 = () => {
    clearH3RefMods();
    notify('info', 'Cleared RefMods — keeping Krea 2 refine only');
  };

  if (compact) {
    return (
      <div
        role="status"
        className={cn(
          'mx-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-amber-400/25 bg-amber-400/[0.07] px-2.5 py-1.5 text-[11px] text-amber-200',
          className,
        )}
      >
        <AlertTriangle className="size-3.5 shrink-0 text-amber-400" />
        <span className="min-w-0 flex-1 leading-snug">
          <strong className="font-semibold text-amber-100">Choose one:</strong> RefMods ({formatModList(conflict.modNames)}) + Krea 2 refine ({refineDenoise.toFixed(2)}) both ON — Krea 2 can overwrite RefMod faces.
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={keepRefMods}
            className="rounded-md border border-h3/50 bg-h3/20 px-2 py-0.5 text-[10.5px] font-semibold text-h3 transition-colors hover:bg-h3/30"
          >
            RefMods only
          </button>
          <button
            type="button"
            onClick={keepKrea2}
            className="rounded-md border border-k2/50 bg-k2/15 px-2 py-0.5 text-[10.5px] font-semibold text-k2 transition-colors hover:bg-k2/25"
          >
            Krea 2 only
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      className={cn('space-y-2 rounded-xl border border-amber-400/35 bg-amber-400/10 p-2.5 text-[11.5px] text-amber-100', className)}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-400" />
        <div className="min-w-0 space-y-0.5 leading-snug">
          <p className="font-semibold text-amber-100">Choose one: RefMods or Krea 2 refine</p>
          <p className="text-[11px] text-amber-200/85">
            Both <strong>{formatModList(conflict.modNames)}</strong> and Krea 2 refine (denoise {refineDenoise.toFixed(2)}) are ON. Krea 2 ignores H3 RefMods and can shift facial identity — use Kandinsky SR to sharpen instead.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5 pl-5">
        <button
          type="button"
          onClick={keepRefMods}
          className="inline-flex h-6 items-center gap-1 rounded-md border border-h3/55 bg-h3/20 px-2 text-[11px] font-semibold text-h3 transition-colors hover:bg-h3/30"
        >
          <Layers className="size-3" /> Keep RefMods only
        </button>
        <button
          type="button"
          onClick={keepKrea2}
          className="inline-flex h-6 items-center gap-1 rounded-md border border-k2/55 bg-k2/15 px-2 text-[11px] font-semibold text-k2 transition-colors hover:bg-k2/25"
        >
          <Wand2 className="size-3" /> Keep Krea 2 only
        </button>
      </div>
    </div>
  );
}

/** Inline amber warning shown inside the Denoise panel when RefMods are active or the target image used RefMods. */
export function DenoiseRefModBanner({ list, className }: { list: DenoisePicture[]; className?: string }) {
  const history = useStudio((s) => s.history);
  const refMods = useStudio((s) => s.h3.refMods);
  const denoise = useStudio((s) => s.img2img.denoise);
  const updateImg2Img = useStudio((s) => s.updateImg2Img);
  const clearH3RefMods = useStudio((s) => s.clearH3RefMods);
  const notify = useRuntime((s) => s.notify);

  const conflict = useMemo(() => detectDenoiseRefModConflict(list, history, refMods), [list, history, refMods]);

  if (!conflict.hasConflict) return null;

  const reason = conflict.fromTargetImages
    ? conflict.targetModCount > 1
      ? `${conflict.targetModCount} target images were generated with H3 RefMods${conflict.modNames.length ? ` (${formatModList(conflict.modNames)})` : ''}.`
      : `This target image was generated with H3 RefMod${conflict.modNames.length ? ` (${formatModList(conflict.modNames)})` : ''}.`
    : `H3 RefMod${conflict.modNames.length ? ` (${formatModList(conflict.modNames)})` : ''} is currently active.`;

  return (
    <div
      role="status"
      className={cn('space-y-2 rounded-xl border border-amber-400/35 bg-amber-400/10 p-2.5 text-[11.5px] text-amber-100', className)}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-400" />
        <div className="min-w-0 space-y-0.5 leading-snug">
          <p className="font-semibold text-amber-100">Choose one: RefMods or Krea 2 Denoise</p>
          <p className="text-[11px] text-amber-200/85">
            {reason} Krea 2 Denoise does not read H3 RefMods and will alter facial identity at higher denoise strengths.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5 pl-5">
        {denoise > GENTLE_DENOISE_STRENGTH + 0.001 && (
          <button
            type="button"
            onClick={() => {
              updateImg2Img({ denoise: GENTLE_DENOISE_STRENGTH });
              notify('info', `Denoise strength lowered to ${GENTLE_DENOISE_STRENGTH.toFixed(2)}`);
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-k2/55 bg-k2/15 px-2 text-[11px] font-semibold text-k2 transition-colors hover:bg-k2/25"
          >
            <Wand2 className="size-3" /> Gentle {GENTLE_DENOISE_STRENGTH.toFixed(2)} denoise
          </button>
        )}
        {conflict.fromActiveStack && (
          <button
            type="button"
            onClick={() => {
              clearH3RefMods();
              notify('info', 'Cleared active H3 RefMods');
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-white/15 bg-white/[0.06] px-2 text-[11px] font-medium text-ink-200 transition-colors hover:bg-white/10"
          >
            Clear H3 RefMods
          </button>
        )}
      </div>
    </div>
  );
}

/** Global confirmation modal mounted once in Studio.tsx for both H3 RefMod+Krea2 Refine and Denoise conflicts. */
export function RefModConflictDialogs() {
  const pending = useConflictGuard((s) => s.pending);
  const setGuard = useConflictGuard((s) => s.set);
  const [dontAsk, setDontAsk] = useState(false);

  const profile = useStudio((s) => s.profile);
  const h3 = useStudio((s) => s.h3);
  const history = useStudio((s) => s.history);
  const denoiseStrength = useStudio((s) => s.img2img.denoise);
  const updateH3 = useStudio((s) => s.updateH3);
  const clearH3RefMods = useStudio((s) => s.clearH3RefMods);
  const updateImg2Img = useStudio((s) => s.updateImg2Img);
  const notify = useRuntime((s) => s.notify);

  const close = () => {
    setDontAsk(false);
    setGuard({ pending: null });
  };

  if (!pending) return null;

  if (pending.kind === 'h3-refine') {
    const conflict = detectH3RefModRefineConflict({ profile, h3 });
    const runAction = pending.run;

    const keepRefModsAndRun = () => {
      updateH3({ refine: false });
      close();
      notify('info', 'Disabled Krea 2 refine — generating with RefMods only');
      runAction();
    };

    const keepKrea2AndRun = () => {
      clearH3RefMods();
      close();
      notify('info', 'Cleared RefMods — generating with Krea 2 refine only');
      runAction();
    };

    const runBothAnyway = () => {
      const suppress = dontAsk;
      setDontAsk(false);
      setGuard({ pending: null, ...(suppress ? { suppressH3RefineConfirm: true } : {}) });
      runAction();
    };

    return (
      <Dialog.Root open onOpenChange={(o) => !o && close()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
          <Dialog.Content className="glass fixed left-1/2 top-1/2 z-50 w-[min(460px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border border-amber-400/35 bg-ink-900/95 p-5 shadow-2xl focus:outline-none">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-400/15 text-amber-300">
                  <AlertTriangle className="size-4" />
                </span>
                <div>
                  <Dialog.Title className="text-[14.5px] font-semibold text-ink-100">
                    Choose one: RefMods or Krea 2 refine
                  </Dialog.Title>
                  <Dialog.Description className="mt-1 text-[12px] leading-relaxed text-ink-300">
                    You have <strong className="text-h3">{formatModList(conflict.modNames)}</strong> AND{' '}
                    <strong className="text-k2">Krea 2 refine (denoise {conflict.refineDenoise.toFixed(2)})</strong> both active. Krea 2 does not read H3 RefMods and will alter RefMod facial identity.
                  </Dialog.Description>
                </div>
              </div>
              <Dialog.Close asChild>
                <IconButton label="Close" onClick={close}>
                  <X className="size-4" />
                </IconButton>
              </Dialog.Close>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={keepRefModsAndRun}
                className="flex w-full items-center justify-between rounded-xl border border-h3/55 bg-h3/18 px-3.5 py-2.5 text-left transition-colors hover:bg-h3/28 focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span className="flex items-center gap-2 text-[12.5px] font-semibold text-h3">
                  <Layers className="size-4 shrink-0" /> Keep RefMods only
                </span>
                <span className="font-mono text-[10.5px] text-ink-300">Turns off Krea 2 refine</span>
              </button>

              <button
                type="button"
                onClick={keepKrea2AndRun}
                className="flex w-full items-center justify-between rounded-xl border border-k2/50 bg-k2/12 px-3.5 py-2.5 text-left transition-colors hover:bg-k2/20 focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span className="flex items-center gap-2 text-[12.5px] font-semibold text-k2">
                  <Wand2 className="size-4 shrink-0" /> Keep Krea 2 refine only
                </span>
                <span className="font-mono text-[10.5px] text-ink-300">Clears RefMods</span>
              </button>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-ink-400 hover:text-ink-200">
              <input
                type="checkbox"
                checked={dontAsk}
                onChange={(e) => setDontAsk(e.target.checked)}
                className="size-3.5 rounded border-ink-600 bg-ink-950 accent-amber-400"
              />
              Don&apos;t remind me again this session
            </label>

            <div className="flex items-center justify-end gap-2 border-t border-white/[0.06] pt-3">
              <Button size="sm" variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button size="sm" variant="outline" onClick={runBothAnyway}>
                Run both anyway
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  // Denoise tab confirmation modal
  const conflict = detectDenoiseRefModConflict(pending.list, history, h3.refMods);
  const runAction = pending.run;

  const gentleAndRun = () => {
    const suppress = dontAsk;
    updateImg2Img({ denoise: GENTLE_DENOISE_STRENGTH });
    setDontAsk(false);
    setGuard({ pending: null, ...(suppress ? { suppressDenoiseConfirm: true } : {}) });
    notify('info', `Denoise set to ${GENTLE_DENOISE_STRENGTH.toFixed(2)} — running Krea 2 Denoise`);
    runAction();
  };

  const runDenoiseAnyway = () => {
    const suppress = dontAsk;
    setDontAsk(false);
    setGuard({ pending: null, ...(suppress ? { suppressDenoiseConfirm: true } : {}) });
    runAction();
  };

  const reason = conflict.fromTargetImages
    ? `Your target ${conflict.targetModCount > 1 ? 'images were' : 'image was'} generated with H3 RefMod${conflict.modNames.length ? ` (${formatModList(conflict.modNames)})` : ''}.`
    : `H3 RefMod${conflict.modNames.length ? ` (${formatModList(conflict.modNames)})` : ''} is currently active in the studio.`;

  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Content className="glass fixed left-1/2 top-1/2 z-50 w-[min(460px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border border-amber-400/35 bg-ink-900/95 p-5 shadow-2xl focus:outline-none">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-400/15 text-amber-300">
                <AlertTriangle className="size-4" />
              </span>
              <div>
                <Dialog.Title className="text-[14.5px] font-semibold text-ink-100">
                  Choose one: RefMods or Krea 2 Denoise
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-[12px] leading-relaxed text-ink-300">
                  {reason} Running Krea 2 Denoise at <strong className="font-mono text-k2">{denoiseStrength.toFixed(2)}</strong> ignores H3 RefMods and may shift the character&apos;s face.
                </Dialog.Description>
              </div>
            </div>
            <Dialog.Close asChild>
              <IconButton label="Close" onClick={close}>
                <X className="size-4" />
              </IconButton>
            </Dialog.Close>
          </div>

          <div className="space-y-2">
            <button
              type="button"
              onClick={close}
              className="flex w-full items-center justify-between rounded-xl border border-h3/55 bg-h3/18 px-3.5 py-2.5 text-left transition-colors hover:bg-h3/28 focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span className="flex items-center gap-2 text-[12.5px] font-semibold text-h3">
                <Layers className="size-4 shrink-0" /> Cancel (keep RefMod)
              </span>
              <span className="font-mono text-[10.5px] text-ink-300">Skip Krea 2 Denoise</span>
            </button>

            <button
              type="button"
              onClick={gentleAndRun}
              className="flex w-full items-center justify-between rounded-xl border border-k2/50 bg-k2/12 px-3.5 py-2.5 text-left transition-colors hover:bg-k2/20 focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span className="flex items-center gap-2 text-[12.5px] font-semibold text-k2">
                <Wand2 className="size-4 shrink-0" /> Gentle {GENTLE_DENOISE_STRENGTH.toFixed(2)} denoise
              </span>
              <span className="font-mono text-[10.5px] text-ink-300">Lowers strength &amp; runs</span>
            </button>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-ink-400 hover:text-ink-200">
            <input
              type="checkbox"
              checked={dontAsk}
              onChange={(e) => setDontAsk(e.target.checked)}
              className="size-3.5 rounded border-ink-600 bg-ink-950 accent-amber-400"
            />
            Don&apos;t remind me again this session
          </label>

          <div className="flex items-center justify-end gap-2 border-t border-white/[0.06] pt-3">
            <Button size="sm" variant="outline" onClick={runDenoiseAnyway}>
              Denoise anyway ({denoiseStrength.toFixed(2)})
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
