import { ClipboardPaste, Copy, ImagePlus, RefreshCw, ScanText, Undo2, Wand2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { Thumb } from './Thumb';
import { estimateTokens } from '@/lib/text';
import {
  cancelInterrogateJob,
  captionerLabel,
  captionerSubLabel,
  clearInterrogateQueue,
  interrogate,
  interrogateFile,
  interrogatorOptions,
  isJoyCaption,
  isQwen38,
  modifyCaption,
  pickCaptioner,
  refreshQwen38Status,
  selectInterrogateJob,
  type TextWorkStatus,
  useInterrogate,
} from '@/services/interrogate';
import { useRuntime, useStudio } from '@/store/studio';
import { useCombo } from './hooks';
import { Button, FieldLabel, Section } from './ui/primitives';
import { copyText } from '@/lib/browser';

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

/** Model choice as a grid of radio cards (ComfyUI text-encoder files). */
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

/**
 * Picks an image (canvas selection, drop, browse or paste) and captions it automatically.
 * While this tab is open, selecting a filmstrip image interrogates that image.
 */
export function InterrogatePanel({ onUse }: { onUse: () => void }) {
  const { ref, status, task, caption, previous, error, startedAt, captioner, qwen38Available, queue, activeJobId, setCaption } = useInterrogate();
  const clips = useCombo('CLIPLoader', 'clip_name');
  const models = useMemo(() => interrogatorOptions(clips, qwen38Available).map((c) => c.clip_name), [clips, qwen38Available]);
  const active = useMemo(() => pickCaptioner(clips, captioner, qwen38Available)?.clip_name, [clips, captioner, qwen38Available]);
  const runningTag = isQwen38(active ?? '') ? ' (Qwen3.8 27B)' : isJoyCaption(active ?? '') ? ' (JoyCaption)' : '';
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
  const notify = useRuntime((s) => s.notify);
  const file = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [now, setNow] = useState(Date.now());

  const selected = history.find((h) => h.id === selectedId) ?? history[0];
  const selectedImg = selected?.images[0];

  // picking a filmstrip image only selects it (user's call, 2026-11-26); captioning it is a button
  const key = (r: { subfolder: string; filename: string } | null | undefined) => (r ? `${r.subfolder}/${r.filename}` : '');
  const canvasIsNew = !!selectedImg && key(selectedImg) !== key(ref);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
      if (f) {
        e.preventDefault();
        void interrogateFile(f);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [working]);

  const pick = (f?: File | null) => f && f.type.startsWith('image/') && void interrogateFile(f);
  const chooseModel = (name: string) => {
    useInterrogate.setState({ captioner: name });
    if (ref) void interrogate(ref);
  };
  const applyChange = () => change.trim() && ready && void modifyCaption(change);
  const use = (append: boolean) => {
    setPrompt('positive', append && positive.trim() ? `${positive.trim()}\n\n${caption}` : caption);
    notify('info', append ? 'Caption appended to the prompt' : 'Caption set as the prompt');
    onUse();
  };

  return (
    <Section title="Interrogate image" className="border-b-0">
      <div className="space-y-3">
        <button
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
        <p className="flex items-center gap-1.5 text-[11.5px] text-ink-500">
          <ClipboardPaste className="size-3" /> Ctrl+V pastes an image.
        </p>
        {canvasIsNew && (
          <Button size="sm" variant="outline" onClick={() => void interrogate(selectedImg)}>
            <ScanText className="size-3.5" /> {activeQueueCount > 0 ? 'Queue canvas image' : 'Caption the canvas image'}
          </Button>
        )}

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
              rows={9}
              placeholder={working ? '' : 'The prompt for the picked image appears here. You can also type or paste any prompt to modify it.'}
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
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), applyChange())}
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

        <div className="flex flex-wrap gap-1.5">
          <Button variant="primary" size="sm" disabled={!ready} onClick={() => use(false)}>
            Use as prompt
          </Button>
          <Button size="sm" disabled={!ready} onClick={() => use(true)}>
            Append
          </Button>
          <Button size="sm" variant="ghost" disabled={!caption} onClick={() => copyText(caption)}>
            <Copy className="size-3.5" /> Copy
          </Button>
          <Button size="sm" variant="ghost" disabled={!ref} onClick={() => ref && void interrogate(ref, true)}>
            <RefreshCw className="size-3.5" /> {activeQueueCount > 0 ? 'Queue again' : 'Re-run'}
          </Button>
        </div>
      </div>
    </Section>
  );
}
