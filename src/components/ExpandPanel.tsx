import { ArrowDownToLine, Copy, Layers, Play, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { copyText } from '@/lib/browser';
import { cn } from '@/lib/cn';
import { activeH3References, activeH3RefMods, refModTagsFor } from '@/lib/pipelines';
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
import { generate } from '@/services/generation';
import { captionerLabel, interrogatorOptions, isLmStudioModel, pickCaptioner, refreshQwen38Status, useInterrogate } from '@/services/interrogate';
import { useRefModLibrary } from '@/services/refmods';
import { useRuntime, useStudio } from '@/store/studio';
import { H3ReferencesManager } from './H3References';
import { PROFILE_META, useCombo } from './hooks';
import { ModelRadios, WorkQueueList } from './InterrogatePanel';
import { guardH3Generate, H3RefModRefineBanner } from './RefModConflict';
import { insertRefModTag, RefModThumb } from './RefModsPanel';
import { Button, FieldLabel, Section, Segmented, Toggle } from './ui/primitives';

const MODE_LABELS: Record<ResolvedExpandMode, string> = {
  krea2: 'Krea 2',
  'h3-t2i': 'H3 T2I',
  'h3-ref': 'H3 Ref / Edit',
};

type H3SkillChoice = 'auto' | 'h3-t2i' | 'h3-ref';

/**
 * Short seed in, one composed prompt out:
 * - Auto-syncs to the active engine: Krea 2 locks cleanly to Krea 2 cinematography (no H3 reference UI);
 *   H3 Image shares the live H3ReferencesManager and auto-switches between H3 T2I and H3 Ref (<Picture N>).
 * - Pre-fills `seed` from the current Composer prompt whenever opened (without overwriting manual seed edits).
 * - Supports "Auto-generate when done" PLUS one-click "Use & Generate" once expansion finishes.
 */
export function ExpandPanel({ onUse, onGenerate, onOpenRefMods }: { onUse: () => void; onGenerate?: () => void; onOpenRefMods?: () => void }) {
  const { seed, lastSyncedPrompt, result, mode, autoGenerate, status, error, startedAt, queue, activeJobId } = useExpand();
  const profile = useStudio((s) => s.profile);
  const engineShort = PROFILE_META[profile].short;
  const h3Refs = useStudio((s) => s.h3.references ?? []);
  const h3RefMods = useStudio((s) => s.h3.refMods ?? []);
  const refModBindTags = useStudio((s) => Boolean(s.h3.refModBindTags));
  const updateH3 = useStudio((s) => s.updateH3);
  const datasetsDir = useRefModLibrary((s) => s.datasetsDir);
  const activeRefs = useMemo(() => activeH3References(h3Refs), [h3Refs]);
  const activeMods = useMemo(() => activeH3RefMods(h3RefMods), [h3RefMods]);
  const modsUsingTags = activeMods.length > 0 && refModBindTags && activeRefs.length === 0;
  const modTags = useMemo(() => refModTagsFor(h3RefMods, activeRefs.length), [h3RefMods, activeRefs.length]);
  const resolved = resolveExpandMode(mode, profile, activeRefs.length, activeMods.length, modsUsingTags);
  const h3Choice: H3SkillChoice = mode === 'h3-t2i' || mode === 'h3-ref' ? mode : 'auto';

  const captioner = useInterrogate((s) => s.captioner);
  const qwen38Available = useInterrogate((s) => s.qwen38Available);
  const clips = useCombo('CLIPLoader', 'clip_name');
  const models = useMemo(() => interrogatorOptions(clips, qwen38Available).map((c) => c.clip_name), [clips, qwen38Available]);
  const activeModel = useMemo(() => pickCaptioner(clips, captioner, qwen38Available)?.clip_name, [clips, captioner, qwen38Available]);
  const active = !!activeModel;
  const lmTag = activeModel && isLmStudioModel(activeModel) ? ` (${captionerLabel(activeModel)})` : '';

  const positive = useStudio((s) => s.positive);
  const setPrompt = useStudio((s) => s.setPrompt);
  const offline = useRuntime((s) => s.connection !== 'open');
  const notify = useRuntime((s) => s.notify);
  const working = status === 'running' || status === 'queued';
  const activeQueueCount = queue.filter((j) => j.status === 'queued' || j.status === 'running').length;
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    void refreshQwen38Status();
  }, []);

  // Pre-fill the Composer's current prompt when Expand opens, unless the user explicitly typed a different custom seed
  useEffect(() => {
    const cur = positive.trim();
    if (!cur) return;
    const st = useExpand.getState();
    if (!st.seed.trim() || st.seed.trim() === st.lastSyncedPrompt.trim()) {
      if (st.seed !== positive || st.lastSyncedPrompt !== positive) {
        useExpand.setState({ seed: positive, lastSyncedPrompt: positive });
      }
    }
  }, [positive]);

  // If the user switches to Krea 2 while Expand had an H3 mode stored, reset mode to 'auto' cleanly
  useEffect(() => {
    if (profile === 'krea2' && mode !== 'auto' && mode !== 'krea2') {
      useExpand.setState({ mode: 'auto' });
    }
  }, [profile, mode]);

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
    const next = append && positive.trim() ? `${positive.trim()}\n\n${result}` : result;
    setPrompt('positive', next);
    useExpand.setState({ lastSyncedPrompt: next });
    notify('info', append ? 'Expanded prompt appended' : 'Expanded prompt set as the prompt');
    onUse();
  };

  const useAndGenerate = () => {
    if (!result.trim() || offline) return;
    guardH3Generate(() => {
      setPrompt('positive', result);
      useExpand.setState({ lastSyncedPrompt: result });
      onGenerate?.();
      onUse();
      void generate(1);
    });
  };

  const promptDiffersFromSeed = !!positive.trim() && positive.trim() !== seed.trim();

  return (
    <Section
      title="Expand prompt"
      className="border-b-0"
      right={
        <span
          className={cn(
            'rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold',
            profile === 'krea2' ? 'border-k2/45 bg-k2/12 text-k2' : 'border-h3/45 bg-h3/12 text-h3',
          )}
        >
          {MODE_LABELS[resolved]}
          {resolved === 'h3-ref' && activeRefs.length > 0 ? ` · ${activeRefs.length}` : ''}
        </span>
      }
    >
      <div className="space-y-3">
        {profile === 'h3' && (
          <div className="space-y-2.5 rounded-xl border border-h3/25 bg-h3/[0.05] p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] font-medium text-h3">
                {activeMods.length > 0 && activeRefs.length === 0
                  ? modsUsingTags
                    ? `RefMods (${activeMods.length} · <Video N>)`
                    : `RefMods (${activeMods.length} · Direct Apply)`
                  : activeRefs.length > 0
                    ? `References (${activeRefs.length} active → H3 Ref)`
                    : 'References (none → H3 T2I)'}
              </span>
              <Segmented<H3SkillChoice>
                size="sm"
                value={h3Choice}
                onChange={(m) => useExpand.setState({ mode: m as ExpandMode })}
                options={[
                  { value: 'auto', label: 'Auto', title: 'Automatically uses H3 Ref when references or tagged RefMods are active, otherwise H3 T2I' },
                  { value: 'h3-t2i', label: 'T2I', title: 'Force H3 Text-to-Image skill' },
                  { value: 'h3-ref', label: 'Ref', title: 'Force H3 Multi-Reference (<Picture N> / <Video N> -> <Subject N>) skill' },
                ]}
              />
            </div>

            {activeMods.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-h3/25 bg-ink-950/70 p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-mono text-[10.5px] font-medium text-h3">
                    <Layers className="size-3" /> Active RefMods ({activeMods.length})
                  </span>
                  {onOpenRefMods && (
                    <button type="button" onClick={onOpenRefMods} className="text-[10.5px] text-ink-400 hover:text-h3">
                      Manage…
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {activeMods.map((mod) => {
                    const display = mod.label?.trim() || mod.name.split('/').pop() || mod.name;
                    const tag = modsUsingTags ? modTags.get(mod.id) : undefined;
                    return (
                      <div key={mod.id} className="flex items-center gap-1.5 rounded-full border border-h3/35 bg-h3/10 py-0.5 pl-0.5 pr-2 text-[11px]">
                        <RefModThumb name={mod.name} source="refmod" datasetsDir={datasetsDir} size={64} className="size-5 rounded-full" />
                        {tag && (
                          <button type="button" onClick={() => insertRefModTag(tag)} className="font-mono text-[10px] font-semibold text-h3 hover:underline">
                            {tag}
                          </button>
                        )}
                        <span className="max-w-24 truncate text-ink-100">{display}</span>
                      </div>
                    );
                  })}
                </div>
                {activeRefs.length === 0 && (
                  <Toggle
                    checked={refModBindTags}
                    onChange={(v) => updateH3({ refModBindTags: v })}
                    label="Bind <Video N> tags (best for 2+ characters)"
                  />
                )}
              </div>
            )}

            <H3ReferencesManager compact />
            <H3RefModRefineBanner />
          </div>
        )}

        <div>
          <FieldLabel
            hint={
              seed.trim() && seed.trim() === lastSyncedPrompt.trim() && seed.trim() === positive.trim()
                ? 'synced with prompt · Ctrl+Enter'
                : 'Ctrl+Enter queues'
            }
          >
            Seed idea
          </FieldLabel>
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
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Button variant="primary" size="sm" disabled={!active || !seed.trim()} onClick={run}>
              <Sparkles className="size-3.5" /> {activeQueueCount > 0 ? 'Queue expand' : result ? 'Expand again' : 'Expand'}
            </Button>
            {promptDiffersFromSeed && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => useExpand.setState({ seed: positive, lastSyncedPrompt: positive })}
                title="Pull the Composer's current prompt into Seed"
              >
                <ArrowDownToLine className="size-3.5" /> This prompt
              </Button>
            )}
          </div>
          <div className="mt-2.5">
            <Toggle
              checked={autoGenerate}
              onChange={(v) => useExpand.setState({ autoGenerate: v })}
              label={`Auto-generate (${engineShort}) when done`}
            />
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
              rows={9}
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

        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <button
            type="button"
            disabled={!result.trim() || offline}
            onClick={useAndGenerate}
            style={{ background: PROFILE_META[profile].color }}
            className="inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-3 text-[12px] font-semibold text-ink-950 transition-all hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40 pointer-coarse:h-9"
          >
            <Play className="size-3 fill-current" /> Use &amp; Generate · {engineShort}
          </button>
          <Button size="sm" disabled={!result.trim()} onClick={() => use(false)}>
            Use as prompt
          </Button>
          <Button size="sm" variant="ghost" disabled={!result.trim()} onClick={() => use(true)}>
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
