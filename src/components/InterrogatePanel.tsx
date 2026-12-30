import { ClipboardPaste, Copy, Image as ImageIcon, ImagePlus, Play, RefreshCw, ScanText, Undo2, Wand2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { copyText } from '@/lib/browser';
import { cn } from '@/lib/cn';
import { estimateTokens } from '@/lib/text';
import { generate } from '@/services/generation';
import {
  cancelInterrogateJob,
  captionerLabel,
  captionerSubLabel,
  clearInterrogateQueue,
  interrogate,
  interrogateFile,
  interrogatorOptions,
  isLmStudioModel,
  modifyCaption,
  pickCaptioner,
  refreshQwen38Status,
  selectInterrogateJob,
  type TextWorkStatus,
  useInterrogate,
} from '@/services/interrogate';
import { useRuntime, useStudio } from '@/store/studio';
import type { ImageRef } from '@/types/comfy';
import { PROFILE_META, useCombo, usePasteFiles } from './hooks';
import { guardH3Generate } from './RefModConflict';
import { Thumb } from './Thumb';
import { Button, FieldLabel, Section, Toggle } from './ui/primitives';

export interface WorkQueueItem {
  id: string;
  label: string;
  model: string;
  status: TextWorkStatus;
  error?: string;
}

const STATUS_DOT: Record<TextWorkStatus, string> = {
  queued: 'bg-ink-400',
  running: 'animate-pulse bg-accent',
  done: 'bg-emerald-400',
  error: 'bg-danger',
  interrupted: 'bg-ink-500',
};

const STATUS_TEXT: Record<TextWorkStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  done: 'Done',
  error: 'Error',
  interrupted: 'Stopped',
};

/** Compact queue list shared by Interrogate and Expand panels. */
export function WorkQueueList({
  items,
  activeId,
  onSelect,
  onCancel,
  onClear,
}: {
  items: WorkQueueItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onCancel: (id: string) => void;
  onClear: () => void;
}) {
  if (items.length === 0) return null;
  const activeCount = items.filter((i) => i.status === 'queued' || i.status === 'running').length;
  const hasFinished = items.some((i) => i.status !== 'queued' && i.status !== 'running');
  return (
    <div>
      <FieldLabel
        hint={
          <span className="flex items-center gap-2">
            {activeCount > 0 && <span>{activeCount} active</span>}
            {hasFinished && (
              <button type="button" onClick={onClear} className="text-ink-400 hover:text-ink-200">
                Clear
              </button>
            )}
          </span>
        }
      >
        Queue
      </FieldLabel>
      <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
        {items.map((item) => {
          const selected = item.id === activeId;
          const pending = item.status === 'queued' || item.status === 'running';
          return (
            <div
              key={item.id}
              className={cn(
                'flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11.5px] transition-colors',
                selected ? 'border-accent/60 bg-accent/10' : 'border-ink-800 bg-ink-950/70 hover:border-ink-700',
              )}
            >
              <button type="button" onClick={() => onSelect(item.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                <span className={cn('size-1.5 shrink-0 rounded-full', STATUS_DOT[item.status])} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ink-200">{item.label}</span>
                  <span className="block truncate font-mono text-[10px] text-ink-500">
                    {captionerLabel(item.model)} · {STATUS_TEXT[item.status]}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => onCancel(item.id)}
                title={pending ? 'Cancel job' : 'Remove from list'}
                aria-label={pending ? 'Cancel job' : 'Remove from list'}
                className="shrink-0 rounded p-0.5 text-ink-500 hover:bg-ink-800 hover:text-ink-200"
              >
                <X className="size-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Model choice as a grid of radio cards (ComfyUI text-encoder files + LM Studio VLMs). */
export function ModelRadios({ label, hint, models, active, disabled, onPick }: { label: string; hint?: string; models: string[]; active?: string | null; disabled?: boolean; onPick: (m: string) => void }) {
  return (
    <div>
      <FieldLabel hint={hint}>{label}</FieldLabel>
      <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label={`${label} model`}>
        {models.map((m) => {
          const on = m === active;
          return (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={on}
              title={m}
              disabled={disabled}
              onClick={() => onPick(m)}
              className={cn(
                'min-w-0 rounded-lg border px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 pointer-coarse:py-2.5',
                on ? 'border-accent/70 bg-accent/10 text-accent' : 'border-ink-700 text-ink-300 hover:border-ink-600',
              )}
            >
              <span className="block text-[11.5px] font-medium">{captionerLabel(m)}</span>
              <span className="block truncate font-mono text-[10px] opacity-60">{captionerSubLabel(m)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const refKey = (r: ImageRef | null | undefined) => (r ? `${r.type}/${r.subfolder}/${r.filename}` : '');

/**
 * Interrogate / prompt-enhance panel:
 * - Pre-fills the current canvas image by default when opened (without overwriting an explicit upload).
 * - Supports "Auto-generate when done" PLUS one-click "Use & Generate" once caption/modify completes.
 */
export function InterrogatePanel({ onUse, onGenerate }: { onUse: () => void; onGenerate?: () => void }) {
  const { ref, manualRef, autoGenerate, status, task, caption, previous, error, startedAt, captioner, qwen38Available, cache, queue, activeJobId, setCaption } = useInterrogate();
  const profile = useStudio((s) => s.profile);
  const engineShort = PROFILE_META[profile].short;
  const clips = useCombo('CLIPLoader', 'clip_name');
  const models = useMemo(() => interrogatorOptions(clips, qwen38Available).map((c) => c.clip_name), [clips, qwen38Available]);
  const active = useMemo(() => pickCaptioner(clips, captioner, qwen38Available)?.clip_name, [clips, captioner, qwen38Available]);
  const runningTag = active && isLmStudioModel(active) ? ` (${captionerLabel(active)})` : '';

  useEffect(() => {
    void refreshQwen38Status();
  }, []);

  const [change, setChange] = useState('');
  const working = status === 'running' || status === 'queued';
  const activeQueueCount = queue.filter((j) => j.status === 'queued' || j.status === 'running').length;
  const ready = !!caption.trim();

  const history = useStudio((s) => s.history);
  const setPrompt = useStudio((s) => s.setPrompt);
  const positive = useStudio((s) => s.positive);
  const selectedId = useRuntime((s) => s.selectedId);
  const offline = useRuntime((s) => s.connection !== 'open');
  const notify = useRuntime((s) => s.notify);
  const file = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [now, setNow] = useState(Date.now());

  const selected = history.find((h) => h.id === selectedId) ?? history[0];
  const selectedImg = selected?.images[0];

  // Pre-fill the current canvas image whenever Interrogate opens without an explicit manual image
  useEffect(() => {
    if (!selectedImg || working) return;
    if (!ref || (!manualRef && refKey(selectedImg) !== refKey(ref))) {
      const cached = active ? cache[`${active}|${refKey(selectedImg)}`] : undefined;
      useInterrogate.setState({
        ref: selectedImg,
        manualRef: false,
        status: cached ? 'done' : 'idle',
        caption: cached ?? '',
        previous: '',
        error: '',
        activeJobId: null,
      });
    }
  }, [selectedImg, ref, manualRef, working, active, cache]);

  const isCanvasImg = !!(ref && selectedImg && refKey(ref) === refKey(selectedImg));
  const canvasIsDifferent = !!(selectedImg && refKey(selectedImg) !== refKey(ref));

  const pick = (f?: File | null) => f && f.type.startsWith('image/') && void interrogateFile(f);
  usePasteFiles((files) => pick(files.find((f) => f.type.startsWith('image/'))));

  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [working]);

  const chooseModel = (name: string) => {
    const cached = ref ? cache[`${name}|${refKey(ref)}`] : undefined;
    useInterrogate.setState({
      captioner: name,
      ...(!working && cached !== undefined ? { caption: cached, status: 'done', error: '' } : {}),
    });
  };

  const selectCanvasImage = () => {
    if (!selectedImg) return;
    const cached = active ? cache[`${active}|${refKey(selectedImg)}`] : undefined;
    useInterrogate.setState({
      ref: selectedImg,
      manualRef: false,
      status: cached ? 'done' : 'idle',
      caption: cached ?? '',
      previous: '',
      error: '',
      activeJobId: null,
    });
  };

  const applyChange = () => change.trim() && ready && void modifyCaption(change);

  const use = (append: boolean) => {
    setPrompt('positive', append && positive.trim() ? `${positive.trim()}\n\n${caption}` : caption);
    notify('info', append ? 'Caption appended to the prompt' : 'Caption set as the prompt');
    onUse();
  };

  const useAndGenerate = () => {
    if (!ready || offline) return;
    guardH3Generate(() => {
      setPrompt('positive', caption);
      onGenerate?.();
      onUse();
      void generate(1);
    });
  };

  return (
    <Section
      title="Interrogate & Modify"
      className="border-b-0"
      right={
        isCanvasImg ? (
          <span className="rounded-full border border-white/15 bg-white/[0.06] px-2 py-0.5 font-mono text-[10px] text-ink-200">
            Canvas image
          </span>
        ) : undefined
      }
    >
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => file.current?.click()}
          onDragOver={(e) => (e.preventDefault(), setOver(true))}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            pick(e.dataTransfer.files[0]);
          }}
          className={cn(
            'checker relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-lg border border-dashed transition-colors focus-visible:outline-2 focus-visible:outline-accent',
            over ? 'border-accent' : 'border-ink-600 hover:border-ink-500',
          )}
        >
          {ref ? (
            <Thumb image={ref} size={768} alt="Image being interrogated" className="size-full object-contain" />
          ) : (
            <span className="flex flex-col items-center gap-2 text-[12px] text-ink-400">
              <ImagePlus className="size-5" />
              Drop, browse or paste an image
            </span>
          )}
        </button>
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => (pick(e.target.files?.[0]), (e.target.value = ''))} />

        <div className="flex flex-wrap items-center gap-1.5">
          {ref && (
            <Button
              size="sm"
              variant="primary"
              disabled={!active || offline}
              onClick={() => void interrogate(ref, ready)}
            >
              {ready ? <RefreshCw className="size-3.5" /> : <ScanText className="size-3.5" />}
              {activeQueueCount > 0 ? 'Queue caption' : ready ? 'Re-read image' : isCanvasImg ? 'Caption this image' : 'Caption image'}
            </Button>
          )}
          {canvasIsDifferent && (
            <Button size="sm" variant="outline" onClick={selectCanvasImage} title="Target the current canvas image">
              <ImageIcon className="size-3.5" /> This canvas
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => file.current?.click()}>
            <ImagePlus className="size-3.5" /> Browse
          </Button>
          <span className="ml-auto flex items-center gap-1 text-[11px] text-ink-500 max-sm:hidden">
            <ClipboardPaste className="size-3" /> Ctrl+V
          </span>
        </div>

        <Toggle
          checked={autoGenerate}
          onChange={(v) => useInterrogate.setState({ autoGenerate: v })}
          label={`Auto-generate (${engineShort}) when done`}
        />

        {models.length > 1 && <ModelRadios label="Interrogator" hint="bigger = more detail, slower" models={models} active={active} onPick={chooseModel} />}

        <WorkQueueList
          items={queue}
          activeId={activeJobId}
          onSelect={selectInterrogateJob}
          onCancel={(id) => void cancelInterrogateJob(id)}
          onClear={clearInterrogateQueue}
        />

        <div>
          <FieldLabel hint={working ? `${((now - startedAt) / 1000).toFixed(0)} s` : caption ? `≈${estimateTokens(caption)} tok` : undefined}>
            {status === 'queued'
              ? `Queued${runningTag}…`
              : status === 'running'
                ? task === 'modify'
                  ? `Rewriting prompt${runningTag}…`
                  : `Reading image${runningTag}…`
                : 'Caption'}
          </FieldLabel>
          <div className="relative">
            <textarea
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              rows={8}
              placeholder={working ? '' : 'Click Caption above (or drop/paste an image) to read its prompt, or type any prompt here to modify it below.'}
              className="block w-full resize-y rounded-lg border border-ink-700 bg-ink-950 px-3 py-2.5 text-[13px] leading-relaxed text-ink-100 outline-none placeholder:text-ink-500 focus:border-ink-500"
            />
            {working && <div className="shimmer pointer-events-none absolute inset-0 overflow-hidden rounded-lg" />}
          </div>
          {status === 'error' && <p role="alert" className="mt-1.5 text-[11.5px] text-danger">{error}</p>}
        </div>

        <div>
          <FieldLabel hint="Enter queues">Modify prompt</FieldLabel>
          <div className="flex gap-1.5">
            <input
              value={change}
              onChange={(e) => setChange(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), e.repeat || applyChange())}
              placeholder="e.g. she wears black shoes"
              aria-label="Change to apply to the prompt"
              className="min-w-0 flex-1 rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 text-[13px] text-ink-100 outline-none placeholder:text-ink-500 focus:border-ink-500 pointer-coarse:py-2.5"
            />
            <Button size="sm" disabled={!ready || !change.trim()} onClick={applyChange}>
              <Wand2 className="size-3.5" /> {activeQueueCount > 0 ? 'Queue' : 'Apply'}
            </Button>
            {previous && (
              <Button size="sm" variant="ghost" onClick={() => useInterrogate.setState({ caption: previous, previous: '', status: 'done', error: '' })} title="Restore the text before the last change">
                <Undo2 className="size-3.5" /> Undo
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <button
            type="button"
            disabled={!ready || offline}
            onClick={useAndGenerate}
            style={{ background: PROFILE_META[profile].color }}
            className="inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-3 text-[12px] font-semibold text-ink-950 transition-all hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40 pointer-coarse:h-9"
          >
            <Play className="size-3 fill-current" /> Use &amp; Generate · {engineShort}
          </button>
          <Button size="sm" disabled={!ready} onClick={() => use(false)}>
            Use as prompt
          </Button>
          <Button size="sm" variant="ghost" disabled={!ready} onClick={() => use(true)}>
            Append
          </Button>
          <Button size="sm" variant="ghost" disabled={!caption} onClick={() => copyText(caption)}>
            <Copy className="size-3.5" /> Copy
          </Button>
        </div>
      </div>
    </Section>
  );
}
