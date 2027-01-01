import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowRight,
  Bookmark,
  Check,
  ClipboardPaste,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  Play,
  Plus,
  RefreshCw,
  Replace,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { copyText } from '@/lib/browser';
import { cn } from '@/lib/cn';
import {
  applyReplaceRules,
  compileRule,
  formatBulkRules,
  parseBulkRules,
  previewWordDiff,
  type ReplaceRule,
} from '@/lib/promptReplace';
import {
  activeReplaceRules,
  applyReplaceToLiveQueue,
  inspectLivePendingQueue,
  usePromptReplace,
  type LiveQueueSnapshot,
} from '@/services/promptReplace';
import { useRuntime, useStudio } from '@/store/studio';
import { badgeColor } from './hooks';
import { Button, IconButton, Segmented, Toggle } from './ui/primitives';

/** Word-level inline diff highlight showing removed vs added words. */
export function DiffText({ before, after, className }: { before: string; after: string; className?: string }) {
  const segs = useMemo(() => previewWordDiff(before, after), [before, after]);
  return (
    <span className={className}>
      {segs.map((s, i) =>
        s.kind === 'removed' ? (
          <del key={i} className="rounded bg-rose-500/20 px-0.5 text-rose-300 decoration-rose-400/80">
            {s.text}
          </del>
        ) : s.kind === 'added' ? (
          <ins key={i} className="rounded bg-emerald-500/20 px-0.5 text-emerald-200 no-underline">
            {s.text}
          </ins>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </span>
  );
}

/** Ordered Find -> Replace rule editor with presets, bulk `find => replace` paste, and Whole-word/Case/Regex flags. */
export function ReplaceRulesEditor({ compact = false }: { compact?: boolean }) {
  const {
    rules,
    presets,
    addRule,
    reorderRules,
    clearRules,
    importBulkRules,
    savePreset,
    loadPreset,
    deletePreset,
  } = usePromptReplace();
  const notify = useRuntime((s) => s.notify);

  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState('');

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = rules.findIndex((r) => r.id === e.active.id);
    const to = rules.findIndex((r) => r.id === e.over!.id);
    if (from >= 0 && to >= 0) reorderRules(from, to);
  };

  const validCount = useMemo(() => activeReplaceRules(rules).length, [rules]);
  const bulkParsedCount = useMemo(() => parseBulkRules(bulkText).length, [bulkText]);

  const doSavePreset = (e: React.FormEvent) => {
    e.preventDefault();
    if (!presetName.trim()) return;
    savePreset(presetName.trim());
    notify('info', `Saved rule preset "${presetName.trim()}"`);
    setPresetName('');
    setSavingPreset(false);
  };

  return (
    <div className="space-y-2.5">
      {/* Presets & Bulk Paste Toolbar */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="outline" onClick={() => addRule()}>
          <Plus className="size-3.5" /> Add rule
        </Button>
        <Button
          size="sm"
          variant={bulkOpen ? 'primary' : 'ghost'}
          onClick={() => {
            if (!bulkOpen && !bulkText && rules.length) setBulkText(formatBulkRules(rules));
            setBulkOpen((v) => !v);
          }}
        >
          <ClipboardPaste className="size-3.5" /> Bulk paste
        </Button>
        {rules.some((r) => r.find.trim()) && (
          <>
            <Button size="sm" variant="ghost" onClick={() => setSavingPreset((v) => !v)}>
              <Bookmark className="size-3.5" /> Save preset
            </Button>
            <Button
              size="sm"
              variant="ghost"
              title="Copy rules as find => replace lines"
              onClick={() => {
                void copyText(formatBulkRules(rules)).then(
                  () => notify('info', 'Copied rules to clipboard'),
                  (err: Error) => notify('error', err.message),
                );
              }}
            >
              <Copy className="size-3" />
            </Button>
            <Button size="sm" variant="ghost" className="ml-auto text-ink-400 hover:text-danger" onClick={clearRules}>
              <Trash2 className="size-3" /> Clear
            </Button>
          </>
        )}
      </div>

      {/* Saved Presets Strip */}
      {presets.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10.5px] text-ink-500">Presets:</span>
          {presets.map((p) => (
            <div key={p.id} className="inline-flex items-center overflow-hidden rounded-full border border-white/10 bg-ink-950/80 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  loadPreset(p.id, 'replace');
                  notify('info', `Loaded preset "${p.label}" (${p.rules.length} rules)`);
                }}
                title={`Load "${p.label}" (${p.rules.length} rules)`}
                className="flex items-center gap-1 px-2 py-0.5 text-ink-200 hover:bg-white/[0.08] hover:text-ink-100"
              >
                <Bookmark className="size-2.5 text-accent" />
                <span>{p.label}</span>
                <span className="font-mono text-[9.5px] text-ink-500">{p.rules.length}</span>
              </button>
              <button
                type="button"
                aria-label={`Append preset ${p.label}`}
                title={`Append "${p.label}" rules`}
                onClick={() => {
                  loadPreset(p.id, 'append');
                  notify('info', `Appended "${p.label}"`);
                }}
                className="border-l border-white/10 px-1.5 py-0.5 text-ink-400 hover:bg-white/[0.08] hover:text-ink-100"
              >
                <Plus className="size-2.5" />
              </button>
              <button
                type="button"
                aria-label={`Delete preset ${p.label}`}
                title="Delete preset"
                onClick={() => deletePreset(p.id)}
                className="border-l border-white/10 px-1.5 py-0.5 text-ink-500 hover:bg-danger/15 hover:text-danger"
              >
                <X className="size-2.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Save Preset Inline Form */}
      {savingPreset && (
        <form onSubmit={doSavePreset} className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-ink-950/70 p-2">
          <input
            autoFocus
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            placeholder="Preset name (e.g. Black Hair Swap)…"
            className="h-7 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2.5 text-[12px] text-ink-100 outline-none focus:border-ink-500"
          />
          <Button type="submit" size="sm" variant="primary" disabled={!presetName.trim()}>
            <Check className="size-3.5" /> Save ({validCount})
          </Button>
          <IconButton label="Cancel" onClick={() => setSavingPreset(false)} className="size-7">
            <X className="size-3.5" />
          </IconButton>
        </form>
      )}

      {/* Bulk Paste Box */}
      {bulkOpen && (
        <div className="space-y-2 rounded-xl border border-white/10 bg-ink-950/80 p-2.5">
          <p className="text-[11px] text-ink-400">
            One rule per line: <code className="font-mono text-ink-200">find =&gt; replace</code> (leave right side blank to delete). Supports{' '}
            <code className="font-mono text-ink-300">=&gt;</code>, <code className="font-mono text-ink-300">-&gt;</code>,{' '}
            <code className="font-mono text-ink-300">=</code>, or Tab.
          </p>
          <textarea
            rows={4}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={'blonde hair => jet-black bob\nstudio lighting => golden hour window light\nwatermark =>'}
            spellCheck={false}
            className="block w-full resize-y rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-ink-100 outline-none placeholder:text-ink-600 focus:border-ink-500"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10.5px] text-ink-500">
              {bulkParsedCount} rule{bulkParsedCount === 1 ? '' : 's'} detected
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={!bulkParsedCount}
                onClick={() => {
                  const n = importBulkRules(bulkText, 'append');
                  notify('info', `Added ${n} replace rule${n === 1 ? '' : 's'}`);
                  setBulkOpen(false);
                }}
              >
                Append ({bulkParsedCount})
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!bulkParsedCount}
                onClick={() => {
                  const n = importBulkRules(bulkText, 'replace');
                  notify('info', `Loaded ${n} replace rule${n === 1 ? '' : 's'}`);
                  setBulkOpen(false);
                }}
              >
                Replace list
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Ordered Rules Stack */}
      {rules.length === 0 ? (
        <button
          type="button"
          onClick={() => addRule()}
          className={cn(
            'flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-ink-700 bg-ink-950/40 text-[12px] text-ink-400 transition-colors hover:border-ink-500 hover:text-ink-200',
            compact ? 'py-3' : 'py-5',
          )}
        >
          <Replace className="size-4 text-accent" />
          <span>Add a Find → Replace rule (or use Bulk paste)</span>
        </button>
      ) : (
        <div className={cn('space-y-1.5', compact && 'max-h-48 overflow-y-auto pr-0.5')}>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={rules.map((r) => r.id)} strategy={verticalListSortingStrategy}>
              {rules.map((rule) => (
                <RuleRow key={rule.id} rule={rule} />
              ))}
            </SortableContext>
          </DndContext>
        </div>
      )}
    </div>
  );
}

function RuleRow({ rule }: { rule: ReplaceRule }) {
  const updateRule = usePromptReplace((s) => s.updateRule);
  const toggleRule = usePromptReplace((s) => s.toggleRule);
  const removeRule = usePromptReplace((s) => s.removeRule);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: rule.id });

  const compiled = useMemo(() => (rule.find ? compileRule(rule) : { re: null }), [rule]);

  const flagBtn = (active: boolean) =>
    cn(
      'flex h-7 items-center justify-center rounded border px-1.5 font-mono text-[10.5px] font-semibold transition-colors',
      active ? 'border-accent/60 bg-accent/18 text-accent' : 'border-white/10 text-ink-500 hover:border-white/25 hover:text-ink-300',
    );

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'rounded-lg border bg-ink-950/75 p-1.5 transition-opacity',
        isDragging ? 'z-10 border-accent/60 shadow-xl' : compiled.error ? 'border-danger/60' : 'border-white/[0.08]',
        !rule.enabled && 'opacity-45',
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label="Drag to reorder rule"
          className="cursor-grab touch-none rounded p-0.5 text-ink-500 hover:text-ink-300 active:cursor-grabbing"
        >
          <GripVertical className="size-3.5" />
        </button>
        <IconButton label={rule.enabled ? 'Bypass rule' : 'Enable rule'} onClick={() => toggleRule(rule.id)} className="size-6 shrink-0">
          {rule.enabled ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
        </IconButton>
        <input
          value={rule.find}
          onChange={(e) => updateRule(rule.id, { find: e.target.value })}
          placeholder="Find word / phrase…"
          aria-label="Find text"
          spellCheck={false}
          className="h-7 min-w-[110px] flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 text-[12px] text-ink-100 outline-none placeholder:text-ink-500 focus:border-ink-500"
        />
        <ArrowRight className="size-3.5 shrink-0 text-ink-500" />
        <input
          value={rule.replace}
          onChange={(e) => updateRule(rule.id, { replace: e.target.value })}
          placeholder="Replace (blank = delete)"
          aria-label="Replacement text"
          spellCheck={false}
          className="h-7 min-w-[110px] flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 text-[12px] text-ink-100 outline-none placeholder:text-ink-500 focus:border-ink-500"
        />
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={rule.regex}
            aria-pressed={rule.wholeWord && !rule.regex}
            title="Whole word match (prevents 'man' from matching inside 'woman')"
            onClick={() => updateRule(rule.id, { wholeWord: !rule.wholeWord })}
            className={cn(flagBtn(rule.wholeWord && !rule.regex), rule.regex && 'opacity-30')}
          >
            \b
          </button>
          <button
            type="button"
            aria-pressed={rule.caseSensitive}
            title="Match case"
            onClick={() => updateRule(rule.id, { caseSensitive: !rule.caseSensitive })}
            className={flagBtn(rule.caseSensitive)}
          >
            Aa
          </button>
          <button
            type="button"
            aria-pressed={rule.regex}
            title="Regular expression (supports $1 capture groups)"
            onClick={() => updateRule(rule.id, { regex: !rule.regex })}
            className={flagBtn(rule.regex)}
          >
            .*
          </button>
          <IconButton label="Delete rule" onClick={() => removeRule(rule.id)} className="size-6 hover:text-danger">
            <X className="size-3.5" />
          </IconButton>
        </div>
      </div>
      {compiled.error && <p className="mt-1 pl-8 font-mono text-[10.5px] text-danger">{compiled.error}</p>}
    </div>
  );
}

/**
 * Full Batch Word Prompt Replacer modal:
 * - Manage ordered Find -> Replace rules, presets & bulk paste
 * - Tab 1: Live ComfyUI Queue preview + 1-click apply across ALL pending ComfyUI jobs (leaving running job untouched)
 * - Tab 2: Global Auto-Apply settings (new runs + optional Denoise captions) + 1-click apply to current Composer prompt
 */
export function PromptReplaceDialog({
  open,
  onOpenChange,
  initialTab = 'queue',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: 'queue' | 'global';
}) {
  const { rules, autoApply, includeDenoise, set } = usePromptReplace();
  const positive = useStudio((s) => s.positive);
  const setPrompt = useStudio((s) => s.setPrompt);
  const offline = useRuntime((s) => s.connection !== 'open');
  const notify = useRuntime((s) => s.notify);

  const [tab, setTab] = useState<'queue' | 'global'>(initialTab);
  const [changedOnly, setChangedOnly] = useState(true);
  const [snapshot, setSnapshot] = useState<LiveQueueSnapshot | null>(null);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [applying, setApplying] = useState(false);
  const [queueErr, setQueueErr] = useState('');

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const activeRules = useMemo(() => activeReplaceRules(rules), [rules]);

  const refreshQueue = useCallback(async () => {
    if (offline) return;
    setLoadingQueue(true);
    setQueueErr('');
    try {
      const snap = await inspectLivePendingQueue(usePromptReplace.getState().rules);
      setSnapshot(snap);
    } catch (e) {
      setQueueErr((e as Error).message);
    } finally {
      setLoadingQueue(false);
    }
  }, [offline]);

  // Fetch queue when opening modal or switching to Live Queue tab
  useEffect(() => {
    if (open && tab === 'queue') void refreshQueue();
  }, [open, tab, refreshQueue]);

  // Re-evaluate live diff preview immediately whenever rules change (without re-fetching /queue on every keystroke)
  const previewQueue = useMemo(() => {
    if (!snapshot) return null;
    let matchedJobs = 0;
    let totalReplacements = 0;
    const items = snapshot.items.map((it) => {
      const res = applyReplaceRules(it.before, activeRules);
      if (res.changed) {
        matchedJobs += 1;
        totalReplacements += res.replacements;
      }
      return {
        ...it,
        after: res.text,
        replacements: res.replacements,
        changed: res.changed,
      };
    });
    return { ...snapshot, items, matchedJobs, totalReplacements };
  }, [snapshot, activeRules]);

  const composerPreview = useMemo(() => applyReplaceRules(positive, activeRules), [positive, activeRules]);

  const visibleQueueItems = useMemo(() => {
    if (!previewQueue) return [];
    return changedOnly ? previewQueue.items.filter((i) => i.changed) : previewQueue.items;
  }, [previewQueue, changedOnly]);

  const runLiveReplace = async () => {
    if (offline || applying || !activeRules.length) return;
    setApplying(true);
    await applyReplaceToLiveQueue(rules);
    await refreshQueue();
    setApplying(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Content className="glass fixed left-1/2 top-1/2 z-50 flex max-h-[88dvh] w-[min(740px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl bg-ink-900/95 shadow-2xl focus:outline-none">
          {/* Header */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ink-800/90 px-4 py-3">
            <div className="min-w-0">
              <Dialog.Title className="flex items-center gap-2 text-[14px] font-semibold text-ink-100">
                <Replace className="size-4 shrink-0 text-accent" />
                <span>Batch Word Prompt Replacer</span>
                {activeRules.length > 0 && (
                  <span className="rounded-full bg-accent/18 px-2 py-0.5 font-mono text-[10px] font-semibold text-accent">
                    {activeRules.length} active
                  </span>
                )}
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-[11.5px] text-ink-400">
                Bulk Find &amp; Replace across pending ComfyUI queue jobs, `.txt` batches, and optionally every new run.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <IconButton label="Close">
                <X className="size-4" />
              </IconButton>
            </Dialog.Close>
          </div>

          {/* Rules Editor (always visible at top, scrollable if many rules) */}
          <div className="shrink-0 border-b border-ink-800/80 bg-ink-950/35 px-4 py-3">
            <ReplaceRulesEditor compact />
          </div>

          {/* Mode Tabs */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-ink-800/80 px-4 py-2">
            <Segmented<'queue' | 'global'>
              size="sm"
              value={tab}
              onChange={setTab}
              options={[
                {
                  value: 'queue',
                  label: previewQueue ? `Live Pending Queue (${previewQueue.items.length})` : 'Live Pending Queue',
                },
                {
                  value: 'global',
                  label: autoApply ? 'Global Auto-Apply · ON' : 'Global Auto-Apply',
                },
              ]}
            />
            {tab === 'queue' && (
              <div className="flex items-center gap-1.5">
                <Segmented<'changed' | 'all'>
                  size="sm"
                  value={changedOnly ? 'changed' : 'all'}
                  onChange={(v) => setChangedOnly(v === 'changed')}
                  options={[
                    { value: 'changed', label: `Matched (${previewQueue?.matchedJobs ?? 0})` },
                    { value: 'all', label: `All (${previewQueue?.items.length ?? 0})` },
                  ]}
                />
                <IconButton label="Refresh ComfyUI queue" onClick={() => void refreshQueue()} disabled={loadingQueue || offline} className="size-7">
                  <RefreshCw className={cn('size-3.5', loadingQueue && 'animate-spin')} />
                </IconButton>
              </div>
            )}
          </div>

          {/* Scrollable Body */}
          <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain p-4">
            {tab === 'queue' ? (
              offline ? (
                <p className="rounded-xl border border-danger/40 bg-danger/10 px-4 py-6 text-center text-[12px] text-danger">
                  ComfyUI is offline — connect to inspect or update pending queue jobs.
                </p>
              ) : queueErr ? (
                <p className="rounded-xl border border-danger/40 bg-danger/10 px-4 py-6 text-center text-[12px] text-danger">
                  {queueErr}
                </p>
              ) : loadingQueue && !previewQueue ? (
                <p className="py-10 text-center text-[12.5px] text-ink-500">Reading ComfyUI pending queue…</p>
              ) : !previewQueue || previewQueue.items.length === 0 ? (
                <div className="rounded-xl border border-dashed border-ink-700 bg-ink-950/50 px-4 py-10 text-center text-[12.5px] text-ink-400">
                  No pending jobs waiting in ComfyUI&apos;s queue.
                  {previewQueue?.runningCount ? (
                    <span className="mt-1 block text-[11px] text-ink-500">
                      ({previewQueue.runningCount} job currently running — running jobs are never interrupted.)
                    </span>
                  ) : null}
                </div>
              ) : visibleQueueItems.length === 0 ? (
                <div className="rounded-xl border border-dashed border-ink-700 bg-ink-950/50 px-4 py-10 text-center text-[12.5px] text-ink-400">
                  {activeRules.length === 0
                    ? `${previewQueue.items.length} pending job${previewQueue.items.length === 1 ? '' : 's'} waiting. Add a Find → Replace rule above to preview matches.`
                    : `None of the ${previewQueue.items.length} pending jobs matched your active rules.`}
                </div>
              ) : (
                <ol className="space-y-2">
                  {visibleQueueItems.slice(0, 150).map((item, idx) => (
                    <li
                      key={item.promptId}
                      className={cn(
                        'rounded-xl border p-2.5 text-[12px]',
                        item.changed ? 'border-emerald-500/30 bg-emerald-500/[0.04]' : 'border-ink-800 bg-ink-950/60',
                      )}
                    >
                      <div className="mb-1 flex items-center gap-2 font-mono text-[10.5px]">
                        <span className="rounded bg-ink-800 px-1.5 py-px text-ink-300">#{idx + 1}</span>
                        <span className="font-semibold" style={{ color: badgeColor(item.badge) }}>
                          {item.badge}
                        </span>
                        <span className="rounded border border-white/10 px-1.5 py-px text-[9.5px] text-ink-400">
                          {item.isStudio ? 'Studio' : 'External / Pre-reload'}
                        </span>
                        {item.changed && (
                          <span className="ml-auto text-emerald-300">
                            {item.replacements} swap{item.replacements === 1 ? '' : 's'}
                          </span>
                        )}
                      </div>
                      <p className="leading-relaxed text-ink-200">
                        {item.before ? (
                          <DiffText before={item.before} after={item.after} />
                        ) : (
                          <span className="italic text-ink-500">(No positive text prompt node)</span>
                        )}
                      </p>
                    </li>
                  ))}
                  {visibleQueueItems.length > 150 && (
                    <li className="py-2 text-center font-mono text-[11px] text-ink-500">
                      Showing first 150 of {visibleQueueItems.length} items — Apply updates all {previewQueue.matchedJobs} matching pending jobs.
                    </li>
                  )}
                </ol>
              )
            ) : (
              <div className="space-y-4">
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-ink-950/65 p-3.5">
                  <Toggle
                    checked={autoApply}
                    onChange={(v) => set({ autoApply: v })}
                    label="Auto-apply active rules to every new run (Generate & .txt Batch)"
                  />
                  <p className="text-[11.5px] leading-snug text-ink-400">
                    When enabled, an amber <code className="font-mono text-amber-300">Replace · N</code> chip stays visible in the Composer so you always know rules are active. Negative prompts are never modified.
                  </p>
                  <div className={cn('border-t border-white/[0.06] pt-2.5', !autoApply && 'opacity-45')}>
                    <Toggle
                      checked={includeDenoise}
                      disabled={!autoApply}
                      onChange={(v) => set({ includeDenoise: v })}
                      label="Also apply rules to Krea 2 Denoise image captions"
                    />
                  </div>
                </div>

                {/* Live Composer Prompt Preview */}
                <div className="space-y-2 rounded-xl border border-white/[0.08] bg-ink-950/65 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-ink-200">Current Composer prompt preview</span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!composerPreview.changed}
                      onClick={() => {
                        setPrompt('positive', composerPreview.text);
                        notify('info', `Applied ${composerPreview.replacements} replacement${composerPreview.replacements === 1 ? '' : 's'} to Composer prompt`);
                      }}
                    >
                      <Check className="size-3.5" /> Apply to Composer now
                    </Button>
                  </div>
                  <div className="rounded-lg border border-ink-800 bg-ink-900/80 p-2.5 text-[12.5px] leading-relaxed text-ink-200">
                    {positive.trim() ? (
                      <DiffText before={positive} after={composerPreview.text} />
                    ) : (
                      <span className="italic text-ink-500">Composer prompt is empty.</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Sticky Footer */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-ink-800/90 bg-ink-950/60 px-4 py-3">
            <span className="font-mono text-[11px] text-ink-400">
              {tab === 'queue'
                ? previewQueue
                  ? `${previewQueue.matchedJobs} of ${previewQueue.items.length} pending matched (${previewQueue.totalReplacements} swaps)${previewQueue.runningCount ? ' · running untouched' : ''}`
                  : 'Inspecting ComfyUI queue…'
                : autoApply
                  ? `Global Auto-Apply ON (${activeRules.length} rule${activeRules.length === 1 ? '' : 's'})`
                  : 'Global Auto-Apply OFF'}
            </span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
                Close
              </Button>
              {tab === 'queue' && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={offline || applying || !previewQueue || previewQueue.matchedJobs === 0}
                  onClick={() => void runLiveReplace()}
                >
                  <Play className="size-3.5 fill-current" />
                  {applying
                    ? 'Updating queue…'
                    : `Update ${previewQueue?.matchedJobs ?? 0} Pending Job${previewQueue?.matchedJobs === 1 ? '' : 's'}`}
                </Button>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
