import * as Popover from '@radix-ui/react-popover';
import { FileText, Maximize2, Minus, Play, Sparkles, Square, Trash2, Upload, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { composePositive } from '@/lib/pipelines';
import { detectSplitMode, looksNumbered, parsePromptText, type PromptSplitMode } from '@/lib/promptFile';
import { estimateTokens } from '@/lib/text';
import { useExpand } from '@/services/expand';
import { cancelAll, generate, generateBatch } from '@/services/generation';
import { useRuntime, useStudio } from '@/store/studio';
import { PROFILE_META } from './hooks';
import { PromptBox } from './RightDeck';
import { Button, FieldLabel, IconButton, NumberInput, Segmented, Tip, Toggle } from './ui/primitives';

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
  const h3 = useStudio((s) => s.h3);
  const { width, height, batch } = useStudio((s) => s.sampling[s.profile]);
  const extras = useStudio((s) => composePositive(s.buildRequest()).length - s.positive.trim().length);
  const pipelineSummary =
    profile === 'krea2'
      ? `K2 ${variant === 'turbo' ? 'Turbo' : 'RAW'}`
      : ['H3', h3.refine && 'K2', h3.kandinskySr && `SR ${h3.srScale ?? '2x'}`].filter(Boolean).join(' → ');
  const jobs = useRuntime((s) => s.jobs);
  const connection = useRuntime((s) => s.connection);
  const remaining = useRuntime((s) => s.queueRemaining);
  const setPrompt = useStudio((s) => s.setPrompt);
  const notify = useRuntime((s) => s.notify);
  const [showNeg, setShowNeg] = useState(false);
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [txtOpen, setTxtOpen] = useState(false);
  const [txtDrag, setTxtDrag] = useState(false);
  const [txtFile, setTxtFile] = useState<{ name: string; raw: string } | null>(null);
  const [splitMode, setSplitMode] = useState<PromptSplitMode>('lines');
  const [stripNum, setStripNum] = useState(true);
  const [stripEquals, setStripEquals] = useState(true);
  const [excluded, setExcluded] = useState<Set<number>>(() => new Set());
  const fileInput = useRef<HTMLInputElement>(null);

  const parsedPrompts = useMemo(
    () => (txtFile ? parsePromptText(txtFile.raw, { mode: splitMode, stripNumbering: stripNum, stripEquals }) : []),
    [txtFile, splitMode, stripNum, stripEquals],
  );
  const activePrompts = useMemo(
    () => parsedPrompts.map((text, idx) => ({ text, idx })).filter((item) => !excluded.has(item.idx)),
    [parsedPrompts, excluded],
  );

  const loadTxtFile = async (f?: File | null) => {
    if (!f) return;
    if (!/\.(txt|md)$/i.test(f.name) && f.type && !f.type.startsWith('text/')) {
      notify('error', 'Drop or choose a .txt prompt file');
      return;
    }
    const raw = await f.text();
    const detected = detectSplitMode(raw);
    const rawItems = parsePromptText(raw, { mode: detected, stripNumbering: false, stripEquals: true });
    setTxtFile({ name: f.name, raw });
    setSplitMode(detected);
    setStripNum(looksNumbered(rawItems));
    setStripEquals(true);
    setExcluded(new Set());
    setTxtOpen(true);
    if (!rawItems.length) notify('error', `${f.name} contains no prompts`);
  };

  const clearTxt = () => {
    setTxtFile(null);
    setExcluded(new Set());
  };

  const runBatch = async () => {
    if (!activePrompts.length || offline || busy) return;
    setBusy(true);
    setTxtOpen(false);
    onGenerate?.();
    await generateBatch(
      activePrompts.map((p) => p.text),
      count,
    );
    setBusy(false);
  };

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
      <div
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setTxtDrag(true);
          }
        }}
        onDragLeave={() => setTxtDrag(false)}
        onDrop={(e) => {
          const f = [...e.dataTransfer.files].find((x) => /\.(txt|md)$/i.test(x.name) || x.type.startsWith('text/'));
          if (f) {
            e.preventDefault();
            setTxtDrag(false);
            void loadTxtFile(f);
          } else {
            setTxtDrag(false);
          }
        }}
        className={cn(
          'glass mx-auto max-w-3xl rounded-[22px] transition-colors focus-within:border-white/15',
          txtDrag && 'border-sr/70 ring-1 ring-sr/40',
        )}
      >
        <input
          ref={fileInput}
          type="file"
          accept=".txt,.md,text/plain"
          hidden
          onChange={(e) => {
            void loadTxtFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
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
          <Popover.Root open={txtOpen} onOpenChange={setTxtOpen}>
            <Popover.Trigger asChild>
              <Chip
                active={txtOpen || activePrompts.length > 0}
                title="Import or drop a generated .txt prompt list to preview and batch-queue"
              >
                <FileText className="size-3.5" />
                <span>.txt</span>
                {activePrompts.length > 0 && (
                  <span className="rounded bg-white/15 px-1 py-px font-mono text-[10px] text-ink-100">{activePrompts.length}</span>
                )}
              </Chip>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                side="top"
                align="start"
                sideOffset={10}
                collisionPadding={12}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) e.preventDefault();
                }}
                onDrop={(e) => {
                  const f = [...e.dataTransfer.files].find((x) => /\.(txt|md)$/i.test(x.name) || x.type.startsWith('text/'));
                  if (f) {
                    e.preventDefault();
                    void loadTxtFile(f);
                  }
                }}
                className="glass z-50 w-[min(420px,calc(100vw-24px))] space-y-3 rounded-2xl p-3.5 shadow-2xl"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-100">
                      <FileText className="size-3.5 text-ink-400" />
                      <span className="truncate">{txtFile ? txtFile.name : 'Import .txt prompts'}</span>
                    </div>
                    <p className="text-[11px] text-ink-500">
                      {txtFile ? `${activePrompts.length} prompt${activePrompts.length === 1 ? '' : 's'} ready · click any row to load into box` : 'Pick or drop a generated .txt file onto the composer'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
                      <Upload className="size-3.5" /> {txtFile ? 'Replace' : 'Choose .txt'}
                    </Button>
                    {txtFile && (
                      <IconButton label="Clear loaded .txt" onClick={clearTxt}>
                        <Trash2 className="size-3.5" />
                      </IconButton>
                    )}
                  </div>
                </div>

                {!txtFile ? (
                  <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    className="flex w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-ink-700 bg-ink-950/60 py-6 text-[12px] text-ink-400 transition-colors hover:border-ink-500 hover:text-ink-200"
                  >
                    <Upload className="size-4" />
                    <span>Click to choose a .txt file, or drop it here</span>
                    <span className="text-[11px] text-ink-500">One per line, blank-line paragraphs, or --- / === dividers</span>
                  </button>
                ) : (
                  <>
                    <div className="space-y-2">
                      <div>
                        <FieldLabel>Split prompts by</FieldLabel>
                        <Segmented<PromptSplitMode>
                          className="w-full"
                          size="sm"
                          value={splitMode}
                          onChange={(m) => (setSplitMode(m), setExcluded(new Set()))}
                          options={[
                            { value: 'lines', label: 'Lines' },
                            { value: 'paragraphs', label: 'Blank line' },
                            { value: 'divider', label: '--- / ===' },
                          ]}
                        />
                      </div>
                      <Toggle
                        checked={stripEquals}
                        onChange={(v) => setStripEquals(v)}
                        label="Strip === headers / dividers"
                      />
                      <Toggle
                        checked={stripNum}
                        onChange={(v) => setStripNum(v)}
                        label="Strip list numbering (1., -, Prompt 1:)"
                      />
                    </div>

                    {activePrompts.length === 0 ? (
                      <p className="rounded-lg border border-ink-800 bg-ink-950/60 px-3 py-4 text-center text-[11.5px] text-ink-500">
                        No prompts left. Switch split mode or reload the file.
                      </p>
                    ) : (
                      <ol className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
                        {activePrompts.map(({ text, idx }, order) => (
                          <li
                            key={idx}
                            className="group flex items-start gap-1.5 rounded-lg border border-ink-800 bg-ink-950/70 px-2 py-1.5 transition-colors hover:border-ink-700"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setPrompt('positive', text);
                                notify('info', `Loaded prompt #${order + 1} into composer`);
                              }}
                              title="Click to load into the prompt box"
                              className="flex min-w-0 flex-1 items-start gap-2 text-left"
                            >
                              <span className="mt-px shrink-0 font-mono text-[10.5px] text-ink-500">#{order + 1}</span>
                              <span className="line-clamp-2 text-[11.5px] leading-snug text-ink-200">{text}</span>
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove prompt #${order + 1}`}
                              title="Remove from batch"
                              onClick={() => setExcluded((prev) => new Set(prev).add(idx))}
                              className="shrink-0 rounded p-0.5 text-ink-500 opacity-60 hover:bg-ink-800 hover:text-ink-100 group-hover:opacity-100"
                            >
                              <X className="size-3" />
                            </button>
                          </li>
                        ))}
                      </ol>
                    )}

                    <div className="flex items-center justify-between gap-2 border-t border-ink-800/80 pt-2.5">
                      <span className="font-mono text-[11px] text-ink-400">
                        {activePrompts.length} × {count} = {activePrompts.length * count} run{activePrompts.length * count === 1 ? '' : 's'}
                      </span>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={!activePrompts.length || offline || busy}
                        onClick={() => void runBatch()}
                      >
                        <Play className="size-3 fill-current" /> Queue all ({activePrompts.length})
                      </Button>
                    </div>
                  </>
                )}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <Chip onClick={() => onTool('settings')} title="Active pipeline — click to open Settings">
            <span className="size-1.5 shrink-0 rounded-full" style={{ background: PROFILE_META[profile].color }} />
            <span className="font-mono text-[11px]">{pipelineSummary}</span>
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
