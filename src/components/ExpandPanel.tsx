import { ArrowDownToLine, Copy, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { copyText } from '@/lib/browser';
import { cn } from '@/lib/cn';
import { BREAK_WORDS, countWords, expand, MAX_WORDS, useExpand } from '@/services/expand';
import { interrogatorOptions } from '@/services/interrogate';
import { useRuntime, useStudio } from '@/store/studio';
import { useCombo } from './hooks';
import { Button, FieldLabel, Section } from './ui/primitives';

/** Short seed in, one composed Krea 2 prompt out (capped at 250 words). */
export function ExpandPanel({ onUse }: { onUse: () => void }) {
  const { seed, result, status, error, startedAt } = useExpand();
  const active = interrogatorOptions(useCombo('CLIPLoader', 'clip_name')).length > 0;
  const positive = useStudio((s) => s.positive);
  const setPrompt = useStudio((s) => s.setPrompt);
  const notify = useRuntime((s) => s.notify);
  const busy = status === 'running';
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [busy]);

  const run = () => active && seed.trim() && !busy && void expand();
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
          <FieldLabel hint="Ctrl+Enter expands">Seed</FieldLabel>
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
            <Button variant="primary" size="sm" disabled={!active || !seed.trim() || busy} onClick={run}>
              <Sparkles className="size-3.5" /> {result ? 'Expand again' : 'Expand'}
            </Button>
            <Button size="sm" variant="ghost" disabled={!positive.trim() || busy} onClick={() => useExpand.setState({ seed: positive })} title="Copy the Create tab's prompt into the seed">
              <ArrowDownToLine className="size-3.5" /> From prompt
            </Button>
          </div>
        </div>

        {!active && <p className="text-[11.5px] text-danger">No Qwen3.5 9B in models/text_encoders. Expand uses the same model as Interrogate.</p>}

        <div>
          <FieldLabel
            hint={
              busy ? (
                `${((now - startedAt) / 1000).toFixed(0)} s`
              ) : result ? (
                <span className={cn(words > BREAK_WORDS ? 'text-danger' : words > MAX_WORDS && 'text-amber-300')} title={`Keep it under ${MAX_WORDS} words: past ~${BREAK_WORDS} Krea 2 in ComfyUI breaks or degrades.`}>
                  {words} words
                </span>
              ) : undefined
            }
          >
            {busy ? 'Writing prompt…' : 'Expanded prompt'}
          </FieldLabel>
          <div className="relative">
            <textarea
              value={result}
              onChange={(e) => useExpand.setState({ result: e.target.value })}
              rows={10}
              readOnly={busy}
              placeholder={busy ? '' : `One cinematic paragraph, about 180–${MAX_WORDS} words.`}
              aria-label="Expanded prompt"
              className="block w-full resize-y rounded-lg border border-ink-700 bg-ink-950 px-3 py-2.5 text-[13px] leading-relaxed text-ink-100 outline-none placeholder:text-ink-500 focus:border-ink-500"
            />
            {busy && <div className="shimmer pointer-events-none absolute inset-0 overflow-hidden rounded-lg" />}
          </div>
          {status === 'error' && (
            <p role="alert" className="mt-1.5 text-[11.5px] text-danger">
              {error}
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          <Button variant="primary" size="sm" disabled={busy || !result.trim()} onClick={() => use(false)}>
            Use as prompt
          </Button>
          <Button size="sm" disabled={busy || !result.trim()} onClick={() => use(true)}>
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
