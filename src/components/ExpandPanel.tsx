import { ArrowDownToLine, Copy, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { copyText } from '@/lib/browser';
import { cn } from '@/lib/cn';
import { activeH3References } from '@/lib/pipelines';
import {
  BREAK_WORDS,
  cancelExpandJob,
  clearExpandQueue,
  countWords,
  expand,
  type ExpandMode,
  H3_BREAK_WORDS,
  H3_MAX_WORDS,
  MAX_WORDS,
  resolveExpandMode,
  type ResolvedExpandMode,
  selectExpandJob,
  useExpand,
} from '@/services/expand';
import { captionerLabel, interrogatorOptions, isLmStudioModel, pickCaptioner, refreshQwen38Status, useInterrogate } from '@/services/interrogate';
import { useRuntime, useStudio } from '@/store/studio';
import { useCombo } from './hooks';
import { ModelRadios, WorkQueueList } from './InterrogatePanel';
import { Thumb } from './Thumb';
import { Button, FieldLabel, Section, Segmented } from './ui/primitives';

const MODE_LABELS: Record<ResolvedExpandMode, string> = {
  krea2: 'Krea 2',
  'h3-t2i': 'H3 T2I',
  'h3-ref': 'H3 Ref / Edit',
};

/** Short seed in, one composed prompt out (Krea 2, MiniMax H3 T2I, or MiniMax H3 Multi-Reference / Edit). */
export function ExpandPanel({ onUse }: { onUse: () => void }) {
  const { seed, result, mode, status, error, startedAt, queue, activeJobId } = useExpand();
  const profile = useStudio((s) => s.profile);
  const h3Refs = useStudio((s) => s.h3.references ?? []);
  const updateRef = useStudio((s) => s.updateH3Reference);
  const activeRefs = useMemo(() => activeH3References(h3Refs), [h3Refs]);
  const resolved = resolveExpandMode(mode, profile, activeRefs.length);

  const captioner = useInterrogate((s) => s.captioner);
  const qwen38Available = useInterrogate((s) => s.qwen38Available);
  const clips = useCombo('CLIPLoader', 'clip_name');
  const models = useMemo(() => interrogatorOptions(clips, qwen38Available).map((c) => c.clip_name), [clips, qwen38Available]);
  const activeModel = useMemo(() => pickCaptioner(clips, captioner, qwen38Available)?.clip_name, [clips, captioner, qwen38Available]);
  const active = !!activeModel;
  const lmTag = activeModel && isLmStudioModel(activeModel) ? ` (${captionerLabel(activeModel)})` : '';
  const positive = useStudio((s) => s.positive);
  const setPrompt = useStudio((s) => s.setPrompt);
  const notify = useRuntime((s) => s.notify);
  const working = status === 'running' || status === 'queued';
  const activeQueueCount = queue.filter((j) => j.status === 'queued' || j.status === 'running').length;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    void refreshQwen38Status();
  }, []);
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [working]);

  const run = () => active && seed.trim() && void expand();
  const words = countWords(result);
  const maxWords = resolved === 'krea2' ? MAX_WORDS : H3_MAX_WORDS;
  const breakWords = resolved === 'krea2' ? BREAK_WORDS : H3_BREAK_WORDS;
  const use = (append: boolean) => {
    setPrompt('positive', append && positive.trim() ? `${positive.trim()}\n\n${result}` : result);
    notify('info', append ? 'Expanded prompt appended' : 'Expanded prompt set as the prompt');
    onUse();
  };

  return (
    <Section title="Expand prompt" className="border-b-0">
      <div className="space-y-3">
        <div>
          <FieldLabel
            hint={
              mode === 'auto'
                ? `${MODE_LABELS[resolved]}${resolved === 'h3-ref' ? ` · ${activeRefs.length} ref${activeRefs.length === 1 ? '' : 's'}` : ''}`
                : MODE_LABELS[resolved]
            }
          >
            Prompting skill
          </FieldLabel>
          <Segmented<ExpandMode>
            className="w-full"
            size="sm"
            value={mode}
            onChange={(m) => useExpand.setState({ mode: m })}
            options={[
              { value: 'auto', label: 'Auto', title: 'Follows the active engine and loaded H3 references' },
              { value: 'krea2', label: 'Krea 2', title: 'Krea 2 cinematography prompt (≤250 words)' },
              { value: 'h3-t2i', label: 'H3 T2I', title: 'MiniMax H3 Image text-to-image skill' },
              { value: 'h3-ref', label: 'H3 Ref', title: 'MiniMax H3 Image multi-reference / edit (<Picture N> + <Subject N>)' },
            ]}
          />
        </div>

        {resolved === 'h3-ref' && (
          <div className="rounded-lg border border-h3/30 bg-h3/[0.06] p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10.5px] font-medium text-h3">
                H3 Reference Skill ({activeRefs.length} active)
              </span>
              <span className="font-mono text-[10px] text-ink-400">&lt;Picture N&gt; → &lt;Subject N&gt;</span>
            </div>
            {activeRefs.length > 0 ? (
              <div className="mt-2 space-y-1.5">
                {activeRefs.map((slot, idx) => (
                  <div key={slot.id} className="flex items-center gap-2 rounded-md border border-ink-800 bg-ink-950/80 p-1">
                    <Thumb image={slot.image} size={96} alt={slot.image.filename} className="size-7 shrink-0 rounded object-cover" />
                    <span className="shrink-0 font-mono text-[10.5px] text-h3">&lt;Picture {idx + 1}&gt;</span>
                    <input
                      value={slot.label ?? ''}
                      onChange={(e) => updateRef(slot.id, { label: e.target.value })}
                      placeholder={slot.image.filename}
                      aria-label={`Label for Picture ${idx + 1}`}
                      className="min-w-0 flex-1 bg-transparent px-1 text-[11.5px] text-ink-100 outline-none placeholder:text-ink-500"
                    />
                  </div>
                ))}
                <p className="text-[10.5px] leading-snug text-ink-400">
                  Optional labels help the expander map names (e.g. &ldquo;Obama&rdquo;, &ldquo;Trump&rdquo;) to each &lt;Picture N&gt;.
                </p>
              </div>
            ) : (
              <p className="mt-1.5 text-[11px] leading-snug text-ink-400">
                No H3 reference images attached yet. Add photos in Settings or drag them onto the Composer so the expander binds each &lt;Picture N&gt; automatically.
              </p>
            )}
          </div>
        )}

        <div>
          <FieldLabel hint="Ctrl+Enter queues">Seed</FieldLabel>
          <textarea
            value={seed}
            onChange={(e) => useExpand.setState({ seed: e.target.value })}
            onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && (e.preventDefault(), e.stopPropagation(), e.repeat || run())}
            rows={3}
            placeholder={
              resolved === 'h3-ref'
                ? 'Simple idea, e.g. obama laughing beside trump in a White House hallway'
                : 'A few words or a rough idea, e.g. a cozy cafe on a rainy night'
            }
            aria-label="Seed to expand"
            className="block w-full resize-y rounded-lg border border-ink-700 bg-ink-950 px-3 py-2.5 text-[13px] leading-relaxed text-ink-100 outline-none placeholder:text-ink-500 focus:border-ink-500"
          />
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Button variant="primary" size="sm" disabled={!active || !seed.trim()} onClick={run}>
              <Sparkles className="size-3.5" /> {activeQueueCount > 0 ? 'Queue expand' : result ? 'Expand again' : 'Expand'}
            </Button>
            <Button size="sm" variant="ghost" disabled={!positive.trim()} onClick={() => useExpand.setState({ seed: positive })} title="Copy the Create tab's prompt into the seed">
              <ArrowDownToLine className="size-3.5" /> From prompt
            </Button>
          </div>
        </div>

        {models.length > 1 && (
          <ModelRadios
            label="Model"
            hint="shared with Interrogate"
            models={models}
            active={activeModel}
            onPick={(name) => useInterrogate.setState({ captioner: name })}
          />
        )}

        <WorkQueueList
          items={queue.map((j) => ({ id: j.id, label: j.seed, model: j.model, status: j.status, error: j.error }))}
          activeId={activeJobId}
          onSelect={selectExpandJob}
          onCancel={(id) => void cancelExpandJob(id)}
          onClear={clearExpandQueue}
        />

        {!active && <p className="text-[11.5px] text-danger">No Qwen3.5 9B in models/text_encoders and LM Studio is unavailable.</p>}

        <div>
          <FieldLabel
            hint={
              working ? (
                `${((now - startedAt) / 1000).toFixed(0)} s`
              ) : result ? (
                <span
                  className={cn(words > breakWords ? 'text-danger' : words > maxWords && 'text-amber-300')}
                  title={
                    resolved === 'krea2'
                      ? `Keep it under ${MAX_WORDS} words: past ~${BREAK_WORDS} Krea 2 in ComfyUI breaks or degrades.`
                      : `H3 Image Qwen3-VL 32B handles structured prompts cleanly up to ~${H3_MAX_WORDS} words.`
                  }
                >
                  {words} words
                </span>
              ) : undefined
            }
          >
            {status === 'queued' ? `Queued${lmTag}…` : status === 'running' ? `Writing ${MODE_LABELS[resolved]}${lmTag}…` : 'Expanded prompt'}
          </FieldLabel>
          <div className="relative">
            <textarea
              value={result}
              onChange={(e) => useExpand.setState({ result: e.target.value })}
              rows={10}
              placeholder={
                working
                  ? ''
                  : resolved === 'h3-ref'
                    ? 'One 3-part H3 reference paragraph: <Picture N> -> <Subject N> definitions, target overview & preservation clauses, and changed/new details.'
                    : `One detailed paragraph, about 180–${maxWords} words.`
              }
              aria-label="Expanded prompt"
              className="block w-full resize-y rounded-lg border border-ink-700 bg-ink-950 px-3 py-2.5 text-[13px] leading-relaxed text-ink-100 outline-none placeholder:text-ink-500 focus:border-ink-500"
            />
            {working && <div className="shimmer pointer-events-none absolute inset-0 overflow-hidden rounded-lg" />}
          </div>
          {status === 'error' && (
            <p role="alert" className="mt-1.5 text-[11.5px] text-danger">
              {error}
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          <Button variant="primary" size="sm" disabled={!result.trim()} onClick={() => use(false)}>
            Use as prompt
          </Button>
          <Button size="sm" disabled={!result.trim()} onClick={() => use(true)}>
            Append
          </Button>
          <Button size="sm" variant="ghost" disabled={!result} onClick={() => copyText(result)}>
            <Copy className="size-3.5" /> Copy
          </Button>
        </div>
      </div>
    </Section>
  );
}
