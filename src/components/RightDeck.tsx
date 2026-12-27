import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, Dice5, Eye, EyeOff, GripVertical, Layers, Lock, Monitor, Plus, Repeat, Smartphone, Tablet, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { effectiveLoras } from '@/lib/pipelines';
import { ASPECTS, SCREENS, SIZE_STEP, dimsForAspect, estimateTokens, matchAspect, screenSize, snap, adjustEmphasis } from '@/lib/text';
import { useStudio } from '@/store/studio';
import type { GenerationRequest, LoraSlot, ProfileId, SeedMode } from '@/types/comfy';
import { PROFILE_META, isH3File, isKrea2File, useCombo } from './hooks';
import { Button, FieldLabel, IconButton, ModelPicker, NumberInput, Section, Segmented, SliderField, Toggle } from './ui/primitives';

// ------------------------------------------------------------------ prompts

/** `bare`: borderless, no label row (the composer). Auto-grows with content when `autoGrow` is true. */
export function PromptBox({
  which,
  label,
  rows,
  budget,
  bare = false,
  autoGrow = false,
  maxHeightPx = 220,
}: {
  which: 'positive' | 'negative';
  label: string;
  rows: number;
  budget?: number;
  bare?: boolean;
  autoGrow?: boolean;
  maxHeightPx?: number;
}) {
  const text = useStudio((s) => s[which]);
  const setPrompt = useStudio((s) => s.setPrompt);
  const ref = useRef<HTMLTextAreaElement>(null);
  const pendingSel = useRef<[number, number] | null>(null);
  const userResized = useRef(false);
  const lastAutoH = useRef(0);
  const tokens = estimateTokens(text);

  useEffect(() => {
    if (pendingSel.current && ref.current) {
      ref.current.setSelectionRange(...pendingSel.current);
      pendingSel.current = null;
    }
  });

  useEffect(() => {
    userResized.current = false;
  }, [maxHeightPx, rows]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !autoGrow) return;
    if (!text) userResized.current = false;
    if (userResized.current) return;
    const cap = Math.min(maxHeightPx, Math.max(160, Math.floor(window.innerHeight * 0.55)));
    el.style.height = 'auto';
    const nextH = Math.min(el.scrollHeight, cap);
    el.style.height = `${nextH}px`;
    lastAutoH.current = nextH;
  }, [text, autoGrow, maxHeightPx, rows]);

  const onPointerUp = () => {
    const el = ref.current;
    if (!el || !autoGrow || lastAutoH.current <= 0) return;
    if (Math.abs(el.offsetHeight - lastAutoH.current) > 6) {
      userResized.current = true;
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const t = e.currentTarget;
      const r = adjustEmphasis(t.value, t.selectionStart, t.selectionEnd, e.key === 'ArrowUp' ? 0.1 : -0.1);
      pendingSel.current = [r.selStart, r.selEnd];
      setPrompt(which, r.text);
    }
  };

  return (
    <div>
      {!bare && (
        <FieldLabel
          hint={
            <span className={cn(budget && tokens > budget && 'text-danger')}>
              ≈{tokens.toLocaleString()}
              {budget ? ` / ${budget.toLocaleString()}` : ''} tok
            </span>
          }
        >
          {label}
        </FieldLabel>
      )}
      <textarea
        aria-label={label}
        ref={ref}
        value={text}
        rows={rows}
        onChange={(e) => setPrompt(which, e.target.value)}
        onKeyDown={onKeyDown}
        onPointerUp={onPointerUp}
        spellCheck={false}
        style={autoGrow ? { maxHeight: '60dvh' } : undefined}
        placeholder={which === 'positive' ? 'Describe what you want to create…' : 'What to avoid'}
        className={cn(
          'block w-full text-ink-100 outline-none placeholder:text-ink-500',
          bare
            ? cn(rows > 1 ? 'min-h-[60px]' : 'min-h-[32px]', 'resize-y overflow-y-auto overscroll-contain bg-transparent px-1 py-1 text-[14px] leading-relaxed')
            : 'resize-y rounded-lg border border-ink-700 bg-ink-950 px-3 py-2.5 text-[13px] leading-relaxed focus:border-ink-500',
        )}
      />
    </div>
  );
}

// -------------------------------------------------------------- LoRA stack

/** `inRefine`: drawn inside the Krea 2 refine card instead of as its own section. */
export function LoraStack({ inRefine = false }: { inRefine?: boolean; note?: string }) {
  const profile = useStudio((s) => s.profile);
  const target = inRefine ? 'krea2' : profile;
  const loras = useStudio((s) => s.loras[target]);
  const addLora = useStudio((s) => s.addLora);
  const reorder = useStudio((s) => s.reorderLoras);
  const krea2 = useStudio((s) => s.krea2);
  const injected = useMemo(
    () => effectiveLoras({ profile: inRefine ? 'krea2' : profile, krea2: inRefine ? { ...krea2, variant: 'turbo' } : krea2, loras: [] } as unknown as GenerationRequest),
    [profile, krea2, inRefine],
  );
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = loras.findIndex((l) => l.id === e.active.id);
    const to = loras.findIndex((l) => l.id === e.over!.id);
    if (from >= 0 && to >= 0) reorder(from, to, target);
  };
  const activeCount = loras.filter((l) => l.enabled && l.name).length + injected.length;
  const add = (
    <Button size="sm" variant="ghost" onClick={() => addLora('', target)} className="h-6 px-2 text-[11.5px]">
      <Plus className="size-3" /> Add
    </Button>
  );

  const body = (
    <div className="space-y-1.5">
      {injected.map((l) => (
        <div key={l.id} className="flex items-center gap-2 rounded-md border border-dashed border-white/10 px-2.5 py-1.5 text-[11.5px] text-ink-400">
          <Lock className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{l.name.replace(/^.*[\\/]/, '').replace(/\.safetensors$/, '')}</span>
          <span className="font-mono text-[10.5px]">{l.strengthModel.toFixed(2)}</span>
        </div>
      ))}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={loras.map((l) => l.id)} strategy={verticalListSortingStrategy}>
          {loras.map((l, i) => (
            <LoraRow key={l.id} slot={l} index={i + injected.length} target={target} inRefine={inRefine} />
          ))}
        </SortableContext>
      </DndContext>
      {loras.length === 0 && (
        <button
          type="button"
          onClick={() => addLora('', target)}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-white/10 py-3 text-[11.5px] text-ink-500 hover:border-white/20 hover:text-ink-300"
        >
          <Layers className="size-3.5" /> Add a LoRA
        </button>
      )}
    </div>
  );

  if (inRefine)
    return (
      <div className="pt-1">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11.5px] font-medium text-ink-300">Krea 2 LoRAs {activeCount > 0 ? `(${activeCount})` : ''}</span>
          {add}
        </div>
        {body}
      </div>
    );
  return (
    <Section
      title="LoRAs"
      defaultOpen={activeCount > 0}
      summary={<span className="font-mono text-[10.5px] text-ink-500">{activeCount > 0 ? `${activeCount} active` : 'none'}</span>}
      right={add}
    >
      {body}
    </Section>
  );
}

function LoraRow({ slot, index, target, inRefine }: { slot: LoraSlot; index: number; target: ProfileId; inRefine: boolean }) {
  const store = useStudio((s) => s.updateLora);
  const drop = useStudio((s) => s.removeLora);
  const update = (id: string, patch: Partial<LoraSlot>) => store(id, patch, target);
  const remove = (id: string) => drop(id, target);
  const profile = target;
  const all = useCombo('LoraLoader', 'lora_name');
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: slot.id });
  const filter = inRefine ? undefined : profile === 'h3' ? isH3File : isKrea2File;
  const accent = PROFILE_META[profile].color;

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'rounded-lg border bg-ink-900/70 p-2 transition-opacity',
        isDragging ? 'z-10 border-white/25 shadow-xl' : 'border-white/[0.07]',
        !slot.enabled && 'opacity-45',
      )}
    >
      <div className="flex items-center gap-1.5">
        <button type="button" {...attributes} {...listeners} aria-label="Drag to reorder" className="cursor-grab touch-none rounded p-0.5 text-ink-500 hover:text-ink-300 active:cursor-grabbing">
          <GripVertical className="size-3.5" />
        </button>
        <span className="w-3.5 font-mono text-[10.5px] text-ink-500">{index + 1}</span>
        <div className="min-w-0 flex-1">
          <ModelPicker value={slot.name} options={all} onChange={(name) => update(slot.id, { name })} placeholder="Choose LoRA…" filter={filter} className="h-7" />
        </div>
        <IconButton label={slot.enabled ? 'Bypass' : 'Enable'} onClick={() => update(slot.id, { enabled: !slot.enabled })} className="size-6">
          {slot.enabled ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
        </IconButton>
        <IconButton label="Remove" onClick={() => remove(slot.id)} className="size-6 hover:text-danger">
          <X className="size-3" />
        </IconButton>
      </div>
      <div className="mt-2 pl-5">
        <SliderField label="Strength" value={slot.strengthModel} onChange={(v) => update(slot.id, { strengthModel: v })} min={-2} max={2} step={0.05} accent={accent} disabled={!slot.enabled} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- sampling

export function SamplingControls() {
  const s = useStudio((st) => st.sampling[st.profile]);
  const profile = useStudio((st) => st.profile);
  const update = useStudio((st) => st.updateSampling);
  const samplers = useCombo('KSampler', 'sampler_name');
  const schedulers = useCombo('KSampler', 'scheduler');
  const turbo = useStudio((st) => st.profile === 'krea2' && st.krea2.variant === 'turbo');
  const accent = PROFILE_META[profile].color;

  return (
    <div className="space-y-3">
      <div>
        <FieldLabel>Seed</FieldLabel>
        <div className="flex gap-1.5">
          <NumberInput value={s.seed} onChange={(seed) => update({ seed: Math.floor(seed) })} min={0} max={2 ** 50} aria-label="Seed" className="h-8 flex-1" />
          <Segmented<SeedMode>
            value={s.seedMode}
            onChange={(seedMode) => update({ seedMode })}
            options={[
              { value: 'random', label: <Dice5 className="mx-auto size-3.5" />, title: 'Random each run' },
              { value: 'fixed', label: <Lock className="mx-auto size-3.5" />, title: 'Fixed' },
              { value: 'increment', label: <Repeat className="mx-auto size-3.5" />, title: 'Increment after each run' },
            ]}
          />
        </div>
      </div>
      <SliderField label="Steps" hint={turbo ? '1–8' : undefined} value={s.steps} onChange={(steps) => update({ steps: Math.round(steps) })} min={1} max={turbo ? 12 : 80} step={1} accent={accent} />
      <SliderField label="CFG" value={s.cfg} onChange={(cfg) => update({ cfg })} min={turbo ? 1 : 0} max={turbo ? 2 : 12} step={0.1} accent={accent} />
      <SliderField
        label="Shift"
        hint={s.shift === 0 ? 'auto' : 'AuraFlow'}
        value={s.shift}
        onChange={(shift) => update({ shift })}
        min={0}
        max={12}
        step={0.1}
        accent={accent}
      />
      <div className="grid grid-cols-2 gap-2">
        <div>
          <FieldLabel>Sampler</FieldLabel>
          <ModelPicker value={s.sampler} options={samplers.length ? samplers : [s.sampler]} onChange={(sampler) => update({ sampler })} />
        </div>
        <div>
          <FieldLabel>Scheduler</FieldLabel>
          <ModelPicker value={s.scheduler} options={schedulers.length ? schedulers : [s.scheduler]} onChange={(scheduler) => update({ scheduler })} />
        </div>
      </div>
      <Toggle checked={s.kitchenAttention} onChange={(kitchenAttention) => update({ kitchenAttention })} label="Comfy-kitchen INT8 attention" />
    </div>
  );
}

// -------------------------------------------------------------- dimensions

export function DimensionsPanel() {
  const s = useStudio((st) => st.sampling[st.profile]);
  const step = useStudio((st) => SIZE_STEP[st.profile]);
  const update = useStudio((st) => st.updateSampling);
  const mp = useStudio((st) => st.megapixels);
  const setMp = useStudio((st) => st.setMegapixels);
  const [linked, setLinked] = useState(true);
  const [showCustom, setShowCustom] = useState(false);
  const current = matchAspect(s.width, s.height);

  const pick = (aw: number, ah: number, megapixels = mp) => update(dimsForAspect(aw, ah, megapixels, step));
  const onMp = (v: number) => {
    setMp(v);
    // from the exact ratio when there is one: rounded sides would drift further with every slider step
    const a = ASPECTS.find((x) => x.id === current);
    if (linked) pick(a?.w ?? s.width, a?.h ?? s.height, v);
  };
  const side = (v: number) => Math.min(16384, Math.max(256, snap(v, step)));
  const onSide = (which: 'width' | 'height', v: number) => {
    const a = side(v);
    if (!linked) return update({ [which]: a });
    const b = side((mp * 1048576) / a);
    update(which === 'width' ? { width: a, height: b } : { width: b, height: a });
  };
  useEffect(() => {
    const actual = Math.max(0.25, Math.round(((s.width * s.height) / 1048576) * 4) / 4);
    if (Math.abs(actual - mp) >= 0.25) setMp(actual);
  }, [s.width, s.height]);

  return (
    <Section
      title="Size"
      defaultOpen
      summary={
        <span className="font-mono text-[10.5px] text-ink-400">
          {s.width}×{s.height}
          {s.batch > 1 ? ` · ×${s.batch}` : ''}
        </span>
      }
      right={
        <span className="font-mono text-[10.5px] text-ink-400">
          {s.width}×{s.height} · {((s.width * s.height) / 1048576).toFixed(1)} MP
        </span>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Aspect ratio">
          {ASPECTS.map((a) => (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={current === a.id}
              onClick={() => pick(a.w, a.h)}
              className={cn(
                'flex h-7 items-center gap-1.5 rounded-lg border px-2 font-mono text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                current === a.id ? 'border-white/30 bg-white/10 text-ink-100' : 'border-white/[0.08] text-ink-400 hover:border-white/20 hover:text-ink-200',
              )}
            >
              <span className="inline-block border border-current" style={{ width: (9 * a.w) / Math.max(a.w, a.h) + 2, height: (9 * a.h) / Math.max(a.w, a.h) + 2 }} />
              {a.id}
            </button>
          ))}
        </div>

        <SliderField label="Resolution" hint={mp > 16 ? 'high VRAM' : undefined} value={mp} onChange={onMp} min={0.5} max={24} step={0.25} format={(v) => `${v} MP`} />

        <button
          type="button"
          onClick={() => setShowCustom((v) => !v)}
          className="flex items-center gap-1 text-[11px] text-ink-400 hover:text-ink-200"
        >
          <ChevronDown className={cn('size-3 transition-transform', !showCustom && '-rotate-90')} />
          Custom dimensions, screens &amp; batch
        </button>

        {showCustom && (
          <div className="space-y-3 rounded-lg border border-white/[0.06] bg-ink-950/50 p-2.5">
            <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Screen size">
              {SCREENS.map((d) => {
                const { width, height } = screenSize(d.native, step);
                const on = (s.width === width && s.height === height) || (s.width === height && s.height === width);
                const Icon = d.id === 'monitor' ? Monitor : d.id === 'tablet' ? Tablet : Smartphone;
                return (
                  <button
                    key={d.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    title={`${d.title}: ${width}×${height}`}
                    onClick={() => update({ width, height })}
                    className={cn(
                      'flex flex-col items-center gap-0.5 rounded-lg border px-1.5 py-1.5 transition-colors',
                      on ? 'border-white/30 bg-white/10 text-ink-100' : 'border-white/[0.08] text-ink-400 hover:border-white/20',
                    )}
                  >
                    <span className="flex items-center gap-1 text-[11px] font-medium">
                      <Icon className="size-3" />
                      {d.label}
                    </span>
                    <span className="font-mono text-[10px] opacity-65">
                      {width}×{height}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-[1fr_auto_1fr_auto] items-end gap-1.5">
              <div>
                <FieldLabel>Width</FieldLabel>
                <NumberInput value={s.width} onChange={(w) => onSide('width', w)} min={256} max={16384} step={step} aria-label="Width" />
              </div>
              <IconButton label="Swap" onClick={() => update({ width: s.height, height: s.width })}>
                <Repeat className="size-3.5 rotate-90" />
              </IconButton>
              <div>
                <FieldLabel>Height</FieldLabel>
                <NumberInput value={s.height} onChange={(h) => onSide('height', h)} min={256} max={16384} step={step} aria-label="Height" />
              </div>
              <div>
                <FieldLabel>Batch</FieldLabel>
                <NumberInput value={s.batch} onChange={(batch) => update({ batch: Math.max(1, Math.round(batch)) })} min={1} max={8} className="w-11" aria-label="Batch size" />
              </div>
            </div>
            <label className="flex items-center gap-2 text-[11px] text-ink-500">
              <input type="checkbox" checked={linked} onChange={(e) => setLinked(e.target.checked)} className="accent-[var(--color-accent)]" />
              Lock total megapixels when editing width/height
            </label>
          </div>
        )}
      </div>
    </Section>
  );
}
