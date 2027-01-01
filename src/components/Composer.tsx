import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { ArrowDownToLine, ClipboardPaste, Ellipsis, FileText, ImagePlus, Layers, ListOrdered, Maximize2, Minimize2, Minus, Play, Replace, RotateCcw, SkipForward, Sparkles, Square, Trash2, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { cn } from '@/lib/cn';
import { activeH3References, activeH3RefMods } from '@/lib/pipelines';
import { detectSplitMode, looksNumbered, parsePromptText, type PromptSplitMode } from '@/lib/promptFile';
import { applyReplaceRules } from '@/lib/promptReplace';
import { useExpand } from '@/services/expand';
import { cancelAll, cancelJob, generate, generateBatch, interruptRunning } from '@/services/generation';
import { activeReplaceRules, usePromptReplace } from '@/services/promptReplace';
import { useRuntime, useStudio } from '@/store/studio';
import { badgeColor, PROFILE_META } from './hooks';
import { H3ComposerRefsBar, uploadH3References } from './H3References';
import { DiffText, PromptReplaceDialog, ReplaceRulesEditor } from './PromptReplaceModal';
import { guardH3Generate, H3RefModRefineBanner } from './RefModConflict';
import { PromptBox } from './RightDeck';
import { Button, FieldLabel, IconButton, NumberInput, Segmented, Tip, Toggle } from './ui/primitives';

export type Tool = 'settings' | 'refmods' | 'denoise' | 'interrogate' | 'expand' | 'preferences';

/** In-memory store so an imported `.txt` batch survives switching tabs (e.g. Create <-> Settings on mobile). */
interface PromptBatchState {
  file: { name: string; raw: string } | null;
  splitMode: PromptSplitMode;
  stripNum: boolean;
  stripEquals: boolean;
  runsEach: number;
  excluded: number[];
  set: (patch: Partial<PromptBatchState>) => void;
  clear: () => void;
}

const usePromptBatch = create<PromptBatchState>()((set) => ({
  file: null,
  splitMode: 'lines',
  stripNum: true,
  stripEquals: true,
  runsEach: 1,
  excluded: [],
  set: (patch) => set(patch),
  clear: () => set({ file: null, excluded: [] }),
}));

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
  const activeRefCount = profile === 'h3' ? activeH3References(h3.references).length : 0;
  const activeModList = profile === 'h3' ? activeH3RefMods(h3.refMods) : [];
  const activeModCount = activeModList.length;
  const engineShort = PROFILE_META[profile].short;
  const h3Head =
    activeModCount > 0 && activeRefCount > 0
      ? `H3 · ${activeRefCount}r+${activeModCount}m`
      : activeModCount === 1
        ? `H3 · ${activeModList[0].label?.trim() || activeModList[0].name.split('/').pop()}`
        : activeModCount > 1
          ? `H3 · ${activeModCount} mods`
          : activeRefCount > 0
            ? `H3 · ${activeRefCount} ref${activeRefCount === 1 ? '' : 's'}`
            : 'H3 IMAGE';
  const pipelineSummary =
    profile === 'krea2'
      ? `KREA 2 · ${variant === 'turbo' ? 'Turbo' : 'RAW'}`
      : [h3Head, h3.refine && 'K2', h3.kandinskySr && `SR ${h3.srScale ?? '2x'}`].filter(Boolean).join(' → ');
  const jobs = useRuntime((s) => s.jobs);
  const connection = useRuntime((s) => s.connection);
  const remaining = useRuntime((s) => s.queueRemaining);
  const setPrompt = useStudio((s) => s.setPrompt);
  const notify = useRuntime((s) => s.notify);

  const [showNeg, setShowNeg] = useState(false);
  const [expandedBox, setExpandedBox] = useState(false);
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [txtOpen, setTxtOpen] = useState(false);
  const [txtDrag, setTxtDrag] = useState(false);
  const [pasteMode, setPasteMode] = useState(false);
  const [batchReplaceOpen, setBatchReplaceOpen] = useState(false);
  const [applyBatchRules, setApplyBatchRules] = useState(true);
  const [replaceModalOpen, setReplaceModalOpen] = useState(false);
  const [replaceModalTab, setReplaceModalTab] = useState<'queue' | 'global'>('queue');
  const [expandedItems, setExpandedItems] = useState<Set<number>>(() => new Set());
  const fileInput = useRef<HTMLInputElement>(null);
  const refFileInput = useRef<HTMLInputElement>(null);

  const replaceRules = usePromptReplace((s) => s.rules);
  const globalAutoApply = usePromptReplace((s) => s.autoApply);
  const activeRules = useMemo(() => activeReplaceRules(replaceRules), [replaceRules]);

  const openReplacer = (initialTab: 'queue' | 'global' = 'queue') => {
    setReplaceModalTab(initialTab);
    setReplaceModalOpen(true);
  };

  const batchState = usePromptBatch();
  const excludedSet = useMemo(() => new Set(batchState.excluded), [batchState.excluded]);

  const parsedPrompts = useMemo(
    () =>
      batchState.file
        ? parsePromptText(batchState.file.raw, {
            mode: batchState.splitMode,
            stripNumbering: batchState.stripNum,
            stripEquals: batchState.stripEquals,
          })
        : [],
    [batchState.file, batchState.splitMode, batchState.stripNum, batchState.stripEquals],
  );
  const activePrompts = useMemo(
    () =>
      parsedPrompts
        .map((rawText, idx) => {
          const res = applyBatchRules && activeRules.length > 0 ? applyReplaceRules(rawText, activeRules) : null;
          return {
            rawText,
            text: res ? res.text : rawText,
            changed: Boolean(res?.changed),
            replacements: res?.replacements ?? 0,
            idx,
          };
        })
        .filter((item) => !excludedSet.has(item.idx)),
    [parsedPrompts, excludedSet, applyBatchRules, activeRules],
  );
  const batchMatchedCount = useMemo(() => activePrompts.filter((p) => p.changed).length, [activePrompts]);
  const batchTotalSwaps = useMemo(() => activePrompts.reduce((n, p) => n + p.replacements, 0), [activePrompts]);

  const applyRawText = (name: string, raw: string) => {
    const detected = detectSplitMode(raw);
    const rawItems = parsePromptText(raw, { mode: detected, stripNumbering: false, stripEquals: true });
    batchState.set({
      file: { name, raw },
      splitMode: detected,
      stripNum: looksNumbered(rawItems),
      stripEquals: true,
      excluded: [],
    });
    setExpandedItems(new Set());
    setPasteMode(false);
    setTxtOpen(true);
    if (!rawItems.length) notify('error', `${name} contains no prompts`);
  };

  const loadTxtFile = async (f?: File | null) => {
    if (!f) return;
    if (!/\.(txt|md)$/i.test(f.name) && f.type && !f.type.startsWith('text/')) {
      notify('error', 'Drop or choose a .txt prompt file');
      return;
    }
    applyRawText(f.name, await f.text());
  };

  const runBatch = (promptsToQueue?: string[]) => {
    const list = promptsToQueue ?? activePrompts.map((p) => p.text);
    if (!list.length || offline || busy) return;
    setTxtOpen(false);
    // Avoid double-applying global rules when the .txt batch already previewed & applied the active rules
    const alreadyReplaced = applyBatchRules && activeRules.length > 0;
    guardH3Generate(async () => {
      setBusy(true);
      onGenerate?.();
      await generateBatch(list, promptsToQueue ? 1 : batchState.runsEach, { skipGlobalReplace: alreadyReplaced });
      setBusy(false);
    });
  };

  const mine = useMemo(
    () =>
      Object.values(jobs)
        .filter((j) => j.status === 'queued' || j.status === 'running')
        .sort((a, b) => (a.status === 'running' ? -1 : b.status === 'running' ? 1 : a.queuedAt - b.queuedAt)),
    [jobs],
  );
  const offline = connection !== 'open';
  const negIgnored = cfg <= 1 || profile === 'h3' || (profile === 'krea2' && variant === 'turbo');

  const run = () => {
    if (offline || busy) return;
    guardH3Generate(async () => {
      setBusy(true);
      onGenerate?.();
      await generate(count);
      setBusy(false);
    });
  };
  // Ctrl+Enter anywhere outside dialogs = the Generate button; a held key counts once
  const runNow = useRef(run);
  useEffect(() => void (runNow.current = run));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || (e.target as HTMLElement)?.closest?.('[role=dialog]')) return;
      e.preventDefault();
      if (!e.repeat) void runNow.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleItemExpand = (idx: number) =>
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });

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
          const files = [...e.dataTransfer.files];
          const imgs = profile === 'h3' ? files.filter((x) => x.type.startsWith('image/')) : [];
          if (imgs.length) {
            e.preventDefault();
            setTxtDrag(false);
            void uploadH3References(imgs);
            return;
          }
          const f = files.find((x) => /\.(txt|md)$/i.test(x.name) || x.type.startsWith('text/'));
          if (f) {
            e.preventDefault();
            setTxtDrag(false);
            void loadTxtFile(f);
          } else {
            setTxtDrag(false);
          }
        }}
        className={cn(
          'glass mx-auto max-w-4xl rounded-[22px] transition-colors',
          profile === 'krea2' ? '!border-k2/30 focus-within:!border-k2/55' : '!border-h3/30 focus-within:!border-h3/55',
          txtDrag && '!border-sr/70 ring-1 ring-sr/40',
        )}
      >
        <div className="relative px-3.5 pt-2.5">
          <div className="pr-14">
            <PromptBox
              which="positive"
              label="Prompt"
              rows={expandedBox ? 9 : 2}
              bare
              autoGrow
              maxHeightPx={expandedBox ? 400 : 160}
              budget={4096}
            />
          </div>
          <div className="absolute right-2.5 top-2 flex items-center gap-0.5">
            {positive && (
              <IconButton label="Clear prompt" onClick={() => setPrompt('positive', '')} className="size-6 text-ink-500 hover:text-ink-200">
                <X className="size-3.5" />
              </IconButton>
            )}
            <IconButton
              label={expandedBox ? 'Compact prompt box' : 'Expand prompt box'}
              onClick={() => setExpandedBox((v) => !v)}
              className="size-6 text-ink-500 hover:text-ink-200"
            >
              {expandedBox ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
            </IconButton>
          </div>
        </div>
        {showNeg && (
          <div className={cn('mx-3.5 border-t border-ink-800 pt-1.5', negIgnored && 'opacity-60')}>
            <PromptBox which="negative" label={negIgnored ? 'Negative prompt (unused at cfg 1)' : 'Negative prompt'} rows={1} bare autoGrow maxHeightPx={110} />
          </div>
        )}
        {profile === 'h3' && (
          <>
            <input
              ref={refFileInput}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files?.length) void uploadH3References(e.target.files);
                e.target.value = '';
              }}
            />
            <H3ComposerRefsBar />
            <H3RefModRefineBanner compact />
          </>
        )}
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5 pt-1.5">
          {profile === 'h3' && (
            <>
              <Chip
                active={activeModCount > 0}
                onClick={() => onTool('refmods')}
                title="Browse saved character RefMods or create from AI-Toolkit datasets"
              >
                <Layers className="size-3.5 text-h3" />
                <span>RefMods</span>
                {activeModCount > 0 && (
                  <span className="rounded bg-h3/25 px-1 py-px font-mono text-[10px] text-h3">{activeModCount}</span>
                )}
              </Chip>
              <Chip
                active={activeRefCount > 0}
                onClick={() => refFileInput.current?.click()}
                title="Add reference images for H3 (<Picture 1>, <Picture 2>, …) — or drag & drop images here"
              >
                <ImagePlus className="size-3.5 text-h3" />
                <span>+ Refs</span>
                {activeRefCount > 0 && (
                  <span className="rounded bg-h3/25 px-1 py-px font-mono text-[10px] text-h3">{activeRefCount}</span>
                )}
              </Chip>
            </>
          )}
          <Chip
            onClick={() => {
              if (positive.trim()) useExpand.setState({ seed: positive, lastSyncedPrompt: positive });
              onTool('expand');
            }}
            title={
              profile === 'h3'
                ? activeRefCount > 0
                  ? `Expand into a MiniMax H3 multi-reference prompt (${activeRefCount} active ref${activeRefCount === 1 ? '' : 's'})`
                  : 'Expand into a MiniMax H3 Image prompt'
                : 'Turn this prompt into a full Krea 2 prompt (Expand)'
            }
          >
            <Sparkles className="size-3.5" /> Expand
          </Chip>

          {globalAutoApply && activeRules.length > 0 && (
            <Chip
              active
              onClick={() => openReplacer('global')}
              title="Global Word Replacer is auto-applying rules to new runs — click to edit or turn off"
              className="border-amber-400/50 bg-amber-400/12 text-amber-300 hover:border-amber-400/75 hover:text-amber-200"
            >
              <Replace className="size-3.5" />
              <span>Replace</span>
              <span className="rounded bg-amber-400/25 px-1 py-px font-mono text-[10px] text-amber-200">{activeRules.length}</span>
            </Chip>
          )}

          <Popover.Root>
            <Popover.Trigger asChild>
              <Chip active={showNeg || activePrompts.length > 0} title="Negative prompt, Word Replacer & .txt batch queue">
                <Ellipsis className="size-3.5" />
                {activePrompts.length > 0 && (
                  <span className="rounded bg-white/15 px-1 py-px font-mono text-[10px] text-ink-100">{activePrompts.length}</span>
                )}
              </Chip>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content side="top" align="start" sideOffset={8} className="glass z-50 w-56 space-y-1 rounded-xl p-1.5 shadow-2xl">
                <button
                  type="button"
                  onClick={() => setShowNeg((v) => !v)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12px] text-ink-200 hover:bg-white/[0.06]"
                >
                  <span className="flex items-center gap-2">
                    <Minus className="size-3.5 text-ink-400" /> Negative prompt
                  </span>
                  <span className="font-mono text-[10.5px] text-ink-500">{showNeg ? 'on' : negIgnored ? 'unused' : 'off'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTxtOpen(true)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12px] text-ink-200 hover:bg-white/[0.06]"
                >
                  <span className="flex items-center gap-2">
                    <FileText className="size-3.5 text-ink-400" /> Batch from .txt
                  </span>
                  {activePrompts.length > 0 && <span className="font-mono text-[10.5px] text-ink-300">{activePrompts.length}</span>}
                </button>
                <button
                  type="button"
                  onClick={() => openReplacer('queue')}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12px] text-ink-200 hover:bg-white/[0.06]"
                >
                  <span className="flex items-center gap-2">
                    <Replace className="size-3.5 text-accent" /> Word Replacer
                  </span>
                  <span className={cn('font-mono text-[10.5px]', globalAutoApply && activeRules.length > 0 ? 'text-amber-300' : 'text-ink-500')}>
                    {globalAutoApply && activeRules.length > 0 ? `auto · ${activeRules.length}` : activeRules.length > 0 ? `${activeRules.length}` : 'queue'}
                  </span>
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          <PromptReplaceDialog open={replaceModalOpen} onOpenChange={setReplaceModalOpen} initialTab={replaceModalTab} />

          <Dialog.Root open={txtOpen} onOpenChange={setTxtOpen}>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
              <Dialog.Content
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
                className="glass fixed left-1/2 top-1/2 z-50 flex max-h-[85dvh] w-[min(680px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl bg-ink-900/95 shadow-2xl focus:outline-none"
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
                {/* Sticky Header */}
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ink-800/90 px-4 py-3">
                  <div className="min-w-0">
                    <Dialog.Title className="flex items-center gap-2 text-[14px] font-semibold text-ink-100">
                      <FileText className="size-4 shrink-0 text-sr" />
                      <span className="truncate">{batchState.file ? batchState.file.name : 'Batch Queue from .txt Prompts'}</span>
                    </Dialog.Title>
                    <Dialog.Description className="mt-0.5 text-[11.5px] text-ink-400">
                      {batchState.file
                        ? `${activePrompts.length} of ${parsedPrompts.length} prompt${parsedPrompts.length === 1 ? '' : 's'} active`
                        : 'Upload, drop, or paste a generated .txt list to queue all prompts in order.'}
                    </Dialog.Description>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
                      <Upload className="size-3.5" /> {batchState.file ? 'Replace .txt' : 'Choose .txt'}
                    </Button>
                    <Button size="sm" variant={pasteMode ? 'primary' : 'ghost'} onClick={() => setPasteMode((v) => !v)}>
                      <ClipboardPaste className="size-3.5" /> {pasteMode ? 'Preview' : 'Paste / Edit'}
                    </Button>
                    {batchState.file && (
                      <IconButton label="Clear loaded prompts" onClick={() => (batchState.clear(), setPasteMode(false))}>
                        <Trash2 className="size-3.5" />
                      </IconButton>
                    )}
                    <Dialog.Close asChild>
                      <IconButton label="Close">
                        <X className="size-4" />
                      </IconButton>
                    </Dialog.Close>
                  </div>
                </div>

                {/* Parse Controls Bar */}
                {batchState.file && !pasteMode && (
                  <div className="shrink-0 space-y-2.5 border-b border-ink-800/80 bg-ink-950/40 px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <div className="flex items-center gap-2">
                        <span className="text-[11.5px] text-ink-400">Split:</span>
                        <Segmented<PromptSplitMode>
                          size="sm"
                          value={batchState.splitMode}
                          onChange={(m) => batchState.set({ splitMode: m, excluded: [] })}
                          options={[
                            { value: 'lines', label: 'Lines' },
                            { value: 'paragraphs', label: 'Blank line' },
                            { value: 'divider', label: '--- / ===' },
                          ]}
                        />
                      </div>
                      <Toggle checked={batchState.stripEquals} onChange={(v) => batchState.set({ stripEquals: v, excluded: [] })} label="Strip === headers" />
                      <Toggle checked={batchState.stripNum} onChange={(v) => batchState.set({ stripNum: v })} label="Strip 1. / -" />
                      <Button
                        size="sm"
                        variant={batchReplaceOpen || batchMatchedCount > 0 ? 'outline' : 'ghost'}
                        className={cn('h-7 px-2 text-[11px]', batchMatchedCount > 0 && 'border-emerald-500/45 bg-emerald-500/10 text-emerald-300')}
                        onClick={() => setBatchReplaceOpen((v) => !v)}
                      >
                        <Replace className="size-3.5" />
                        Find &amp; Replace
                        {batchMatchedCount > 0 && <span className="font-mono text-[10px]">({batchMatchedCount})</span>}
                      </Button>
                      {batchState.excluded.length > 0 && (
                        <Button size="sm" variant="ghost" className="ml-auto h-6 px-2 text-[11px]" onClick={() => batchState.set({ excluded: [] })}>
                          <RotateCcw className="size-3" /> Restore {batchState.excluded.length} removed
                        </Button>
                      )}
                    </div>
                    {batchReplaceOpen && (
                      <div className="space-y-2 rounded-xl border border-white/[0.08] bg-ink-900/75 p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Toggle checked={applyBatchRules} onChange={setApplyBatchRules} label="Apply active Find → Replace rules to this batch" />
                          {batchMatchedCount > 0 && (
                            <span className="font-mono text-[10.5px] text-emerald-300">
                              {batchMatchedCount}/{activePrompts.length} matched · {batchTotalSwaps} swap{batchTotalSwaps === 1 ? '' : 's'}
                            </span>
                          )}
                        </div>
                        <ReplaceRulesEditor compact />
                      </div>
                    )}
                  </div>
                )}

                {/* Scrollable Body (flex-auto + min-h-0 sizes naturally when short, and scrolls reliably when capped by max-h-[85dvh]) */}
                <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain p-4">
                  {!batchState.file && !pasteMode ? (
                    <div className="space-y-3">
                      <button
                        type="button"
                        onClick={() => fileInput.current?.click()}
                        className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-ink-700 bg-ink-950/60 py-10 text-[13px] text-ink-300 transition-colors hover:border-ink-500 hover:bg-ink-900/60 hover:text-ink-100"
                      >
                        <Upload className="size-6 text-ink-400" />
                        <span>Click to choose a .txt file, or drag &amp; drop it here</span>
                        <span className="text-[11.5px] text-ink-500">Supports one per line, blank-line paragraphs, and --- / === filename === blocks</span>
                      </button>
                      <div className="flex justify-center">
                        <Button size="sm" variant="ghost" onClick={() => setPasteMode(true)}>
                          <ClipboardPaste className="size-3.5" /> Or paste raw prompts directly
                        </Button>
                      </div>
                    </div>
                  ) : pasteMode ? (
                    <div className="space-y-2.5">
                      <FieldLabel hint="separate by lines, blank lines, --- or === header ===">Raw prompt text</FieldLabel>
                      <textarea
                        autoFocus
                        rows={12}
                        value={batchState.file?.raw ?? ''}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const name = batchState.file?.name ?? 'pasted-prompts.txt';
                          const detected = detectSplitMode(raw);
                          const rawItems = parsePromptText(raw, { mode: detected, stripNumbering: false, stripEquals: true });
                          batchState.set({
                            file: raw ? { name, raw } : null,
                            splitMode: detected,
                            stripNum: looksNumbered(rawItems),
                            excluded: [],
                          });
                        }}
                        placeholder={'=== image_01.jpg ===\nFirst generated prompt...\n\n=== image_02.jpg ===\nSecond generated prompt...'}
                        spellCheck={false}
                        className="block max-h-[48dvh] w-full resize-y overflow-y-auto overscroll-contain rounded-xl border border-ink-700 bg-ink-950 px-3 py-2.5 font-mono text-[12px] leading-relaxed text-ink-100 outline-none placeholder:text-ink-500 focus:border-ink-500"
                      />
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[11px] text-ink-400">Detected {parsedPrompts.length} prompt{parsedPrompts.length === 1 ? '' : 's'}</span>
                        <Button size="sm" variant="primary" disabled={!parsedPrompts.length} onClick={() => setPasteMode(false)}>
                          Done · Preview {parsedPrompts.length}
                        </Button>
                      </div>
                    </div>
                  ) : activePrompts.length === 0 ? (
                    <p className="rounded-xl border border-ink-800 bg-ink-950/60 px-4 py-10 text-center text-[12.5px] text-ink-400">
                      No prompts matched. Try switching the Split mode above or click Paste / Edit to inspect the raw text.
                    </p>
                  ) : (
                    <ol className="space-y-2">
                      {activePrompts.map(({ rawText, text, changed, replacements, idx }, order) => {
                        const isOpen = expandedItems.has(idx);
                        return (
                          <li
                            key={idx}
                            className={cn(
                              'group rounded-xl border p-2.5 transition-colors',
                              changed ? 'border-emerald-500/30 bg-emerald-500/[0.04] hover:border-emerald-500/50' : 'border-ink-800 bg-ink-950/70 hover:border-ink-700',
                            )}
                          >
                            <div className="flex items-start gap-2.5">
                              <span className="mt-0.5 shrink-0 rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[10.5px] text-ink-300">#{order + 1}</span>
                              <button
                                type="button"
                                onClick={() => toggleItemExpand(idx)}
                                title={isOpen ? 'Collapse preview' : 'Expand full prompt'}
                                className="min-w-0 flex-1 text-left"
                              >
                                <span className={cn('block text-[12.5px] leading-relaxed text-ink-200', !isOpen && 'line-clamp-3')}>
                                  {changed ? <DiffText before={rawText} after={text} /> : text}
                                </span>
                                {changed && (
                                  <span className="mt-1 inline-block font-mono text-[10px] text-emerald-300">
                                    {replacements} swap{replacements === 1 ? '' : 's'}
                                  </span>
                                )}
                              </button>
                              <div className="flex shrink-0 items-center gap-0.5">
                                <IconButton
                                  label="Load into composer"
                                  onClick={() => {
                                    setPrompt('positive', text);
                                    setTxtOpen(false);
                                    notify('info', `Loaded prompt #${order + 1} into composer`);
                                  }}
                                >
                                  <ArrowDownToLine className="size-3.5" />
                                </IconButton>
                                <IconButton
                                  label="Queue just this prompt"
                                  disabled={offline || busy}
                                  onClick={() => void runBatch([text])}
                                >
                                  <Play className="size-3 fill-current" />
                                </IconButton>
                                <IconButton
                                  label={`Remove prompt #${order + 1}`}
                                  onClick={() => batchState.set({ excluded: [...batchState.excluded, idx] })}
                                  className="hover:text-danger"
                                >
                                  <X className="size-3.5" />
                                </IconButton>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>

                {/* Sticky Footer */}
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-ink-800/90 bg-ink-950/60 px-4 py-3">
                  <div className="flex items-center gap-2 text-[11.5px] text-ink-400">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-2 py-0.5 font-mono text-[10.5px] text-ink-200">
                      <span className="size-1.5 rounded-full" style={{ background: PROFILE_META[profile].color }} />
                      {pipelineSummary}
                    </span>
                    <span className="font-mono text-[11px]">
                      {width}×{height}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1.5 text-[11.5px] text-ink-400">
                      <span>Runs each</span>
                      <NumberInput
                        value={batchState.runsEach}
                        onChange={(c) => batchState.set({ runsEach: Math.max(1, Math.min(32, Math.round(c))) })}
                        min={1}
                        max={32}
                        className="h-7 w-12 text-center"
                        aria-label="Runs per prompt"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={!activePrompts.length || offline || busy}
                      onClick={() => void runBatch()}
                      style={{ background: PROFILE_META[profile].color }}
                      className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-[12.5px] font-semibold text-ink-950 transition-all hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40 pointer-coarse:h-10"
                    >
                      <Play className="size-3.5 fill-current" /> Queue all · {engineShort} ({activePrompts.length * batchState.runsEach})
                    </button>
                  </div>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>

          <Chip
            onClick={() => onTool('settings')}
            title="Active engine and dimensions — click to open Settings"
            className={cn(
              'max-sm:hidden font-semibold',
              profile === 'krea2' ? 'border-k2/45 bg-k2/12 text-k2 hover:border-k2/70 hover:text-k2' : 'border-h3/45 bg-h3/12 text-h3 hover:border-h3/70 hover:text-h3',
            )}
          >
            <span className="size-2 shrink-0 rounded-full" style={{ background: PROFILE_META[profile].color }} />
            <span className="font-mono text-[11px]">{pipelineSummary}</span>
            <span className="opacity-50">·</span>
            <span className="font-mono text-[11px] text-ink-200 font-normal">
              {width}×{height}
              {batch > 1 ? ` ×${batch}` : ''}
            </span>
          </Chip>
          <span className="ml-auto flex items-center gap-1.5">
            <NumberInput value={count} onChange={(c) => setCount(Math.max(1, Math.min(32, Math.round(c))))} min={1} max={32} className="h-8 w-10 text-center pointer-coarse:h-10" aria-label="Runs to queue" />
            {mine.length === 0 && remaining > 1 && (
              <Tip label={`Inspect or Find & Replace words across ${remaining - 1} pending ComfyUI queue jobs`}>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 px-2.5 font-mono text-[11px] pointer-coarse:h-10"
                  onClick={() => openReplacer('queue')}
                >
                  <Replace className="size-3.5 text-accent" />
                  <span>{remaining}</span>
                </Button>
              </Tip>
            )}
            {mine.length === 1 && (
              <Tip label="Interrupt the running job (Esc)">
                <Button variant="ghost" className="size-8 px-0 pointer-coarse:size-10" onClick={() => void cancelAll()} aria-label="Cancel">
                  <Square className="size-3.5 fill-current" />
                </Button>
              </Tip>
            )}
            {mine.length > 1 && (
              <Popover.Root>
                <Popover.Trigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1.5 px-2.5 font-mono text-[11px] pointer-coarse:h-10"
                    title="Inspect queue: find & replace words, skip current job, cancel individual items, or clear all"
                  >
                    <ListOrdered className="size-3.5" />
                    <span>{mine.length}</span>
                  </Button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content side="top" align="end" sideOffset={8} collisionPadding={12} className="glass z-50 w-84 max-w-[calc(100vw-24px)] space-y-2.5 rounded-xl p-3 shadow-2xl">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-[12px] font-semibold text-ink-100">Queue ({mine.length})</span>
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-[11px] text-accent hover:text-accent"
                          onClick={() => openReplacer('queue')}
                          title="Find & Replace words across all pending queued prompts"
                        >
                          <Replace className="size-3" /> Replace
                        </Button>
                        {mine.some((j) => j.status === 'running') && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => void interruptRunning()}
                            title="Skip only the currently running job and move to the next queued job"
                          >
                            <SkipForward className="size-3" /> Skip
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-[11px] text-danger hover:text-danger"
                          onClick={() => void cancelAll()}
                        >
                          <Square className="size-2.5 fill-current" /> Clear
                        </Button>
                      </div>
                    </div>
                    <ol className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
                      {mine.map((j, idx) => {
                        const running = j.status === 'running';
                        const b = j.badge ?? j.kind.toUpperCase();
                        return (
                          <li
                            key={j.promptId}
                            className={cn(
                              'flex items-center gap-2 rounded-lg border px-2 py-1.5 text-[11.5px]',
                              running ? 'border-white/20 bg-white/[0.06]' : 'border-white/[0.07] bg-ink-950/70',
                            )}
                          >
                            <span
                              className={cn('size-1.5 shrink-0 rounded-full', running && 'animate-pulse')}
                              style={{ background: badgeColor(b) }}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 font-mono text-[10px]">
                                <span className="font-semibold" style={{ color: badgeColor(b) }}>
                                  {b}
                                </span>
                                <span className="text-ink-500">
                                  {running ? (j.max > 0 ? `${j.value}/${j.max}` : 'running') : `#${idx + 1} queued`}
                                </span>
                              </div>
                              <p className="truncate text-[11px] text-ink-300" title={j.promptPreview}>
                                {j.promptPreview || j.nodeTitle || j.kind}
                              </p>
                            </div>
                            <IconButton
                              label={running ? 'Skip running job' : `Cancel queued job #${idx + 1}`}
                              onClick={() => void cancelJob(j.promptId)}
                              className="size-6 shrink-0 hover:text-danger"
                            >
                              <X className="size-3.5" />
                            </IconButton>
                          </li>
                        );
                      })}
                    </ol>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            )}
            <button
              type="button"
              onClick={run}
              disabled={offline || busy}
              title={`Generate with ${PROFILE_META[profile].label} (Ctrl+Enter)`}
              style={{ background: PROFILE_META[profile].color }}
              className="relative inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-4 text-[12.5px] font-semibold text-ink-950 shadow-sm transition-all hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40 pointer-coarse:h-10"
            >
              <span>Generate · {engineShort}</span>
              {count > 1 && <span className="font-mono text-[11.5px] opacity-75">×{count}</span>}
              {(mine.length > 0 || remaining > 0) && (
                <span className="absolute -right-1.5 -top-1.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full border border-ink-900 bg-ink-100 px-1 font-mono text-[10px] font-bold text-ink-950">
                  {Math.max(mine.length, remaining)}
                </span>
              )}
            </button>
          </span>
        </div>
        {offline && <p className="px-4 pb-2.5 text-[11.5px] text-danger">ComfyUI is not connected ({connection}).</p>}
      </div>
    </div>
  );
}
