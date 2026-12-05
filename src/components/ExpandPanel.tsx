import { ArrowDownToLine, Copy, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { copyText } from '@/lib/browser';
import { cn } from '@/lib/cn';
import { BREAK_WORDS, cancelExpandJob, clearExpandQueue, countWords, expand, MAX_WORDS, selectExpandJob, useExpand } from '@/services/expand';
import { expanderOptions, isQwen38, pickExpander, refreshQwen38Status, useInterrogate } from '@/services/interrogate';
import { useRuntime, useStudio } from '@/store/studio';
import { useCombo } from './hooks';
import { ModelRadios, WorkQueueList } from './InterrogatePanel';
import { Button, FieldLabel, Section } from './ui/primitives';

/** Short seed in, one composed Krea 2 prompt out (capped at 250 words). */
export function ExpandPanel({ onUse }: { onUse: () => void }) {
  const { seed, result, status, error, startedAt, queue, activeJobId } = useExpand();
  const captioner = useInterrogate((s) => s.captioner);
  const qwen38Available = useInterrogate((s) => s.qwen38Available);
  const clips = useCombo('CLIPLoader', 'clip_name');
  const models = useMemo(() => expanderOptions(clips, qwen38Available).map((c) => c.clip_name), [clips, qwen38Available]);
  const activeModel = useMemo(() => pickExpander(clips, captioner, qwen38Available)?.clip_name, [clips, captioner, qwen38Available]);
  const active = !!activeModel;
  const usingQwen38 = isQwen38(activeModel ?? '');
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
  const use = (append: boolean) => {
    setPrompt('positive', append && positive.trim() ? `${positive.trim()}\n\n${result}` : result);
    notify('info', append ? 'Expanded prompt appended' : 'Expanded prompt set as the prompt');
    onUse();
  };

  return (
    <Section title="Expand prompt" className="border-b-0">
      <div className="space-y-3">
        <div>
          <FieldLabel hint="Ctrl+Enter queues">Seed</FieldLabel>
          <textarea
            value={seed}
            onChange={(e) => useExpand.setState({ seed: e.target.value })}
            onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && (e.preventDefault(), e.stopPropagation(), run())}
            rows={3}
            placeholder="A few words or a rough idea, e.g. a cozy cafe on a rainy night"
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

        {!active && <p className="text-[11.5px] text-danger">No Qwen3.5 9B in models/text_encoders and LM Studio Qwen3.8 27B is unavailable.</p>}

        <div>
          <FieldLabel
            hint={
              working ? (
                `${((now - startedAt) / 1000).toFixed(0)} s`
              ) : result ? (
                <span className={cn(words > BREAK_WORDS ? 'text-danger' : words > MAX_WORDS && 'text-amber-300')} title={`Keep it under ${MAX_WORDS} words: past ~${BREAK_WORDS} Krea 2 in ComfyUI breaks or degrades.`}>
                  {words} words
                </span>
              ) : undefined
            }
          >
            {status === 'queued'
              ? usingQwen38
                ? 'Queued (Qwen3.8 27B)…'
                : 'Queued…'
              : status === 'running'
                ? usingQwen38
                  ? 'Writing prompt (Qwen3.8 27B)…'
                  : 'Writing prompt…'
                : 'Expanded prompt'}
          </FieldLabel>
          <div className="relative">
            <textarea
              value={result}
              onChange={(e) => useExpand.setState({ result: e.target.value })}
              rows={10}
              placeholder={working ? '' : `One cinematic paragraph, about 180–${MAX_WORDS} words.`}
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
