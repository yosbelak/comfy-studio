import { Maximize2, Minus, Sparkles, Square } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { composePositive } from '@/lib/pipelines';
import { estimateTokens } from '@/lib/text';
import { useExpand } from '@/services/expand';
import { cancelAll, generate } from '@/services/generation';
import { useRuntime, useStudio } from '@/store/studio';
import { PromptBox } from './RightDeck';
import { Button, NumberInput, Tip } from './ui/primitives';

export type Tool = 'settings' | 'denoise' | 'interrogate' | 'expand' | 'preferences';

function Chip({ active, className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      {...p}
      aria-pressed={active}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[12px] transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 pointer-coarse:h-9',
        active ? 'border-white/20 bg-white/10 text-ink-100' : 'border-white/10 text-ink-300 hover:border-white/20 hover:text-ink-100',
        className,
      )}
    />
  );
}

/** Prompt + Generate under the canvas: the one place a render starts from. */
export function Composer({ onTool, onGenerate }: { onTool: (t: Tool) => void; onGenerate?: () => void }) {
  const profile = useStudio((s) => s.profile);
  const positive = useStudio((s) => s.positive);
  const cfg = useStudio((s) => s.sampling[s.profile].cfg);
  const variant = useStudio((s) => s.krea2.variant);
  const { width, height, batch } = useStudio((s) => s.sampling[s.profile]);
  const extras = useStudio((s) => composePositive(s.buildRequest()).length - s.positive.trim().length);
  const jobs = useRuntime((s) => s.jobs);
  const connection = useRuntime((s) => s.connection);
  const remaining = useRuntime((s) => s.queueRemaining);
  const [showNeg, setShowNeg] = useState(false);
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const mine = Object.values(jobs).filter((j) => j.status === 'queued' || j.status === 'running');
  const offline = connection !== 'open';
  const negIgnored = cfg <= 1 || profile === 'h3' || (profile === 'krea2' && variant === 'turbo');
  const tokens = estimateTokens(positive);

  const run = async () => {
    setBusy(true);
    onGenerate?.();
    await generate(count);
    setBusy(false);
  };

  return (
    <div className="shrink-0 px-4 pb-3 pt-2 max-md:px-2 max-md:pb-2">
      <div className="glass mx-auto max-w-3xl rounded-[22px] transition-colors focus-within:border-white/15">
        <div className="px-3 pt-2.5">
          <PromptBox which="positive" label="Prompt" rows={2} bare budget={4096} />
        </div>
        {showNeg && (
          <div className={cn('mx-3 border-t border-ink-800 pt-1.5', negIgnored && 'opacity-60')}>
            <PromptBox which="negative" label={negIgnored ? 'Negative prompt (unused at cfg 1)' : 'Negative prompt'} rows={1} bare />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5 pt-1.5">
          <Chip active={showNeg} onClick={() => setShowNeg((v) => !v)} title={negIgnored ? 'Unused at cfg 1 / with zeroed negatives' : undefined}>
            <Minus className="size-3.5" /> Negative
          </Chip>
          <Chip
            disabled={!positive.trim()}
            onClick={() => (useExpand.setState({ seed: positive }), onTool('expand'))}
            title="Turn this prompt into a full Krea 2 prompt (Expand)"
          >
            <Sparkles className="size-3.5" /> Expand
          </Chip>
          <Chip onClick={() => onTool('settings')} title="Size and batch are in Settings → Dimensions">
            <Maximize2 className="size-3.5" />
            <span className="font-mono text-[11.5px]">
              {width}×{height}
              {batch > 1 ? ` ×${batch}` : ''}
            </span>
          </Chip>
          <span className="ml-auto flex items-center gap-1.5">
            <span className="font-mono text-[11px] text-ink-500 max-sm:hidden" title={extras > 2 ? `+${extras} characters added at submit (caption / style)` : undefined}>
              {tokens} tok{extras > 2 ? ` +${extras}` : ''}
            </span>
            <NumberInput value={count} onChange={(c) => setCount(Math.max(1, Math.min(32, Math.round(c))))} min={1} max={32} className="h-8 w-11 text-center pointer-coarse:h-10" aria-label="Runs to queue" />
            {mine.length > 0 && (
              <Tip label="Interrupt the running job and drop the studio's queued jobs (Esc)">
                <Button variant="ghost" className="size-8 px-0 pointer-coarse:size-10" onClick={cancelAll} aria-label="Cancel">
                  <Square className="size-3.5 fill-current" />
                </Button>
              </Tip>
            )}
            <Button variant="primary" className="relative h-8 rounded-xl px-4 pointer-coarse:h-10" onClick={run} disabled={offline || busy} title="Ctrl+Enter">
              Generate{count > 1 && <span className="font-mono text-[11.5px] opacity-60">×{count}</span>}
              {(mine.length > 0 || remaining > 0) && (
                <span className="absolute -right-1.5 -top-1.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full border border-ink-900 bg-ink-300 px-1 font-mono text-[10px] font-semibold text-ink-950">
                  {Math.max(mine.length, remaining)}
                </span>
              )}
            </Button>
          </span>
        </div>
        {offline && <p className="px-4 pb-2.5 text-[11.5px] text-danger">ComfyUI is not connected ({connection}).</p>}
      </div>
    </div>
  );
}
