import { ArrowRight, Bookmark, Check, Image, Plus, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { activeH3References, kandinskyInputCapMp, KREA2_STYLES } from '@/lib/pipelines';
import { BUILTIN_PRESETS, type Preset } from '@/lib/presets';
import { useRuntime, useStudio } from '@/store/studio';
import type { Krea2Style, ProfileId } from '@/types/comfy';
import { isH3File, isKrea2File, PROFILE_META, useCombo } from './hooks';
import { H3ReferencesPanel } from './H3References';
import { LoraStack } from './RightDeck';
import { Button, FieldLabel, IconButton, ModelPicker, Section, Segmented, SliderField, Toggle } from './ui/primitives';

/** The chosen engine's own settings (models, refine) plus presets, for the settings drawer. */
export function EngineSettings() {
  const profile = useStudio((s) => s.profile);
  return (
    <>
      {profile === 'krea2' && <Krea2Panel />}
      {profile === 'h3' && (
        <>
          <H3PipelineStrip />
          <H3ReferencesPanel />
          <H3Panel />
          <RefinePanel />
          <H3KandinskyPanel />
        </>
      )}
    </>
  );
}

/** Compact interactive pipeline flow bar shown at the top of multi-stage engines. */
function PipelineStrip({
  steps,
}: {
  steps: { label: string; sub?: string; active: boolean; color: string; onToggle?: () => void; title?: string }[];
}) {
  return (
    <div className="border-b border-ink-800/80 bg-ink-950/40 px-3.5 py-2.5">
      <div className="flex flex-wrap items-center gap-1">
        {steps.map((st, i) => {
          const Tag = st.onToggle ? 'button' : 'span';
          return (
            <div key={st.label} className="inline-flex items-center gap-1">
              {i > 0 && <ArrowRight className="size-3 shrink-0 text-ink-600" />}
              <Tag
                type={st.onToggle ? 'button' : undefined}
                onClick={st.onToggle}
                title={st.title ?? (st.onToggle ? `Click to ${st.active ? 'disable' : 'enable'} ${st.label}` : undefined)}
                aria-pressed={st.onToggle ? st.active : undefined}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[10.5px] leading-none transition-colors',
                  st.onToggle && 'cursor-pointer hover:border-white/25 focus-visible:outline-2 focus-visible:outline-accent',
                  st.active ? 'border-white/15 bg-white/[0.07] text-ink-100' : 'border-dashed border-ink-700/90 text-ink-500 hover:text-ink-300',
                )}
              >
                <span className="size-1.5 shrink-0 rounded-full" style={{ background: st.active ? st.color : 'var(--color-ink-600)' }} />
                <span>{st.label}</span>
                {st.sub && <span className="opacity-65">{st.sub}</span>}
              </Tag>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function H3PipelineStrip() {
  const h = useStudio((s) => s.h3);
  const update = useStudio((s) => s.updateH3);
  const refCount = activeH3References(h.references).length;
  return (
    <PipelineStrip
      steps={[
        ...(refCount > 0 ? [{ label: 'Refs', sub: `${refCount}`, active: true, color: 'var(--color-h3)', title: `${refCount} active reference image${refCount === 1 ? '' : 's'} (<Picture 1>${refCount > 1 ? `–<Picture ${refCount}>` : ''})` }] : []),
        { label: 'H3', active: true, color: 'var(--color-h3)' },
        {
          label: 'Krea 2',
          sub: h.refine ? `${h.refineDenoise}` : 'off',
          active: h.refine,
          color: 'var(--color-k2)',
          onToggle: () => update({ refine: !h.refine }),
        },
        {
          label: 'Kandinsky',
          sub: h.kandinskySr ? `${h.srScale ?? '2x'}·c${h.srCreativity ?? 6}` : 'off',
          active: !!h.kandinskySr,
          color: 'var(--color-sr)',
          onToggle: () => update({ kandinskySr: !h.kandinskySr }),
        },
      ]}
    />
  );
}

const StageBadge = ({ active, text, color }: { active: boolean; text: string; color?: string }) => (
  <span
    className={cn(
      'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px]',
      active ? 'border-white/15 bg-white/[0.06] text-ink-200' : 'border-ink-800 text-ink-500',
    )}
  >
    <span className="size-1.5 rounded-full" style={{ background: active ? (color ?? 'var(--color-accent)') : 'var(--color-ink-600)' }} />
    {text}
  </span>
);

const ENGINE_ICONS: Record<ProfileId, typeof Zap> = { krea2: Zap, h3: Image };

/** Engine switch as a row of pills (top bar on desktop, top of the settings view on phones). */
export function EnginePills({ className }: { className?: string }) {
  const profile = useStudio((s) => s.profile);
  const setProfile = useStudio((s) => s.setProfile);
  return (
    <div role="radiogroup" aria-label="Model engine" className={cn('glass flex items-center gap-0.5 rounded-xl p-1', className)}>
      {(Object.keys(PROFILE_META) as ProfileId[]).map((id) => {
        const m = PROFILE_META[id];
        const Icon = ENGINE_ICONS[id];
        const active = profile === id;
        return (
          <button
            key={id}
            role="radio"
            aria-checked={active}
            title={m.sub}
            onClick={() => setProfile(id)}
            style={active ? { boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${m.color} 38%, transparent)` } : undefined}
            className={cn(
              'flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-9 max-md:gap-1 max-md:px-1.5 max-md:text-[11.5px]',
              active ? 'bg-white/10 text-ink-100' : 'text-ink-400 hover:bg-white/5 hover:text-ink-200',
            )}
          >
            <Icon className="size-3.5 shrink-0" style={{ color: active ? m.color : undefined }} />
            {m.label}
          </button>
        );
      })}
    </div>
  );
}

function Krea2Panel() {
  const k = useStudio((s) => s.krea2);
  const update = useStudio((s) => s.updateKrea2);
  const applyPreset = useStudio((s) => s.applyPreset);
  const unets = useCombo('UNETLoader', 'unet_name');
  const clips = useCombo('CLIPLoader', 'clip_name');
  const vaes = useCombo('VAELoader', 'vae_name');
  const loras = useCombo('LoraLoaderModelOnly', 'lora_name');
  const setVariant = (v: 'raw' | 'turbo') => {
    const p = BUILTIN_PRESETS.find((x) => x.id === (v === 'turbo' ? 'k2-turbo-8' : 'k2-raw-quality'))!;
    // the variant switch changes how it samples, not the image size
    applyPreset({ ...p, megapixels: undefined });
  };
  return (
    <Section title="Krea 2 pipeline">
      <div className="space-y-3">
        <div>
          <FieldLabel hint={k.variant === 'turbo' ? '1–8 steps · cfg 1' : '25–40 steps · cfg 3.5–5'}>Variant</FieldLabel>
          <Segmented
            className="w-full"
            value={k.variant}
            onChange={setVariant}
            options={[
              { value: 'raw', label: 'RAW' },
              { value: 'turbo', label: 'Turbo' },
            ]}
          />
        </div>
        <div>
          <FieldLabel>Diffusion model</FieldLabel>
          <ModelPicker value={k.unet} options={unets} onChange={(unet) => update({ unet })} filter={isKrea2File} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <FieldLabel>Text encoder</FieldLabel>
            <ModelPicker value={k.textEncoder} options={clips} onChange={(textEncoder) => update({ textEncoder })} />
          </div>
          <div>
            <FieldLabel>VAE</FieldLabel>
            <ModelPicker value={k.vae} options={vaes} onChange={(vae) => update({ vae })} />
          </div>
        </div>
        {k.variant === 'turbo' && (
          <div>
            <FieldLabel hint="injected first">Distill LoRA</FieldLabel>
            <ModelPicker
              value={k.turboLora}
              options={loras}
              onChange={(turboLora) => update({ turboLora })}
              allowNone="None (model is distilled)"
              filter={(n) => /turbo|step|lightning|dmd/i.test(n) && isKrea2File(n)}
            />
            {k.turboLora && (
              <div className="mt-2">
                <SliderField label="Strength" value={k.turboLoraStrength} onChange={(turboLoraStrength) => update({ turboLoraStrength })} min={0} max={2} step={0.05} accent="var(--color-k2)" />
              </div>
            )}
          </div>
        )}
        <div>
          <FieldLabel hint="appended to prompt">Style</FieldLabel>
          <div className="grid grid-cols-2 gap-1.5">
            {(Object.keys(KREA2_STYLES) as Krea2Style[]).map((id) => (
              <button
                key={id}
                aria-pressed={k.stylePreset === id}
                onClick={() => update({ stylePreset: k.stylePreset === id ? null : id })}
                className={cn(
                  'h-8 rounded-md border text-[12px] transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                  k.stylePreset === id ? 'border-k2/60 bg-k2/10 text-k2' : 'border-ink-700 text-ink-300 hover:border-ink-600',
                )}
              >
                {KREA2_STYLES[id].label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Section>
  );
}

function H3Panel() {
  const h = useStudio((s) => s.h3);
  const update = useStudio((s) => s.updateH3);
  const unets = useCombo('UNETLoader', 'unet_name');
  const clips = useCombo('CLIPLoader', 'clip_name');
  const vaes = useCombo('VAELoader', 'vae_name');
  return (
    <Section title="H3 Image modules">
      <div className="space-y-3">
        <div>
          <FieldLabel>Diffusion model</FieldLabel>
          <ModelPicker value={h.unet} options={unets} onChange={(unet) => update({ unet })} filter={isH3File} />
        </div>
        <div>
          <FieldLabel hint="Qwen3-VL 32B · type minimax">Text encoder</FieldLabel>
          <ModelPicker value={h.textEncoder} options={clips} onChange={(textEncoder) => update({ textEncoder })} filter={(n) => /minimax|h3/i.test(n)} />
        </div>
        <div>
          <FieldLabel>VAE</FieldLabel>
          <ModelPicker value={h.vae} options={vaes} onChange={(vae) => update({ vae })} filter={isH3File} />
        </div>
        <p className="text-[11.5px] text-ink-500">Tuned for about 4 MP (2048×2048); smaller sizes lose detail. The negative prompt is not used (cfg 1, zeroed).</p>
      </div>
    </Section>
  );
}

/** Krea 2 img2img pass over the H3 render; the LoRA stack moves to this stage. */
function RefinePanel() {
  const h = useStudio((s) => s.h3);
  const update = useStudio((s) => s.updateH3);
  const k = useStudio((s) => s.krea2);
  const updateKrea2 = useStudio((s) => s.updateKrea2);
  const size = useStudio((s) => s.sampling.h3);
  const unets = useCombo('UNETLoader', 'unet_name');
  const accent = 'var(--color-k2)';
  const outW = Math.round((size.width * h.refineScale) / 16) * 16;
  const outH = Math.round((size.height * h.refineScale) / 16) * 16;
  const outMp = (outW * outH) / 1048576;
  const out = `${outW}×${outH}`;
  return (
    <Section
      title="Krea 2 refine"
      defaultOpen={h.refine}
      summary={<StageBadge active={h.refine} text={h.refine ? `${h.refineDenoise} · ${h.refineSteps}st` : 'off'} color="var(--color-k2)" />}
    >
      <div className="space-y-3">
        <Toggle checked={h.refine} onChange={(refine) => update({ refine })} label={`Refine the ${PROFILE_META.h3.label} image with Krea 2`} />
        {h.refine && (
          <>
            <div>
              <FieldLabel>Krea 2 model</FieldLabel>
              <ModelPicker value={k.unet} options={unets} onChange={(unet) => updateKrea2({ unet })} filter={isKrea2File} />
            </div>
            <SliderField label="Denoise" hint="how much Krea 2 repaints" value={h.refineDenoise} onChange={(refineDenoise) => update({ refineDenoise })} min={0.05} max={1} step={0.05} accent={accent} />
            <SliderField label="Steps" value={h.refineSteps} onChange={(refineSteps) => update({ refineSteps: Math.round(refineSteps) })} min={1} max={12} step={1} accent={accent} />
            <SliderField label="Refine size" hint={`× first stage · ${out}`} value={h.refineScale} onChange={(refineScale) => update({ refineScale })} min={0.5} max={3} step={0.05} format={(v) => `×${v}`} accent={accent} />
            {outMp > 4.2 && (
              <p className="text-[11px] leading-snug text-amber-300/90">
                Krea 2 refine is running at {outMp.toFixed(1)} MP — past 4 MP it gets much slower. Lower Dimensions or set Refine size below ×1 for faster renders.
              </p>
            )}
            <LoraStack inRefine />
            <p className="text-[11.5px] text-ink-500">Encoder, VAE and turbo LoRA come from the Krea 2 engine; euler / simple, cfg 1.</p>
          </>
        )}
      </div>
    </Section>
  );
}

/** Shared Kandinsky ImageSR 2.0 controls for both H3 Image and Realism Pro. */
function KandinskySrFields({
  enabled,
  toggleLabel,
  srModel,
  srVae,
  srScale,
  srCreativity,
  downsizeEnabled,
  downsizeMp,
  onChange,
}: {
  enabled: boolean;
  toggleLabel: string;
  srModel: string;
  srVae: string;
  srScale: '2x' | '4x';
  srCreativity: number;
  downsizeEnabled: boolean;
  downsizeMp: number;
  onChange: (patch: {
    enabled?: boolean;
    srModel?: string;
    srVae?: string;
    srScale?: '2x' | '4x';
    srCreativity?: number;
    downsizeEnabled?: boolean;
    downsizeMp?: number;
  }) => void;
}) {
  const vaes = useCombo('VAELoader', 'vae_name');
  const srModels = useCombo('KandinskyImageSRLoader', 'model');
  const hasNode = useRuntime((s) => !s.objectInfo || !!s.objectInfo.KandinskyImageSRUpscale);
  const accent = 'var(--color-sr)';

  return (
    <div className="space-y-3">
      {!hasNode && <p className="text-[11.5px] text-danger">ComfyUI-KandinskySR is not installed on this server.</p>}
      <Toggle checked={enabled} onChange={(v) => onChange({ enabled: v })} disabled={!hasNode && !enabled} label={toggleLabel} />
      {enabled && (
        <>
          <div>
            <FieldLabel>Kandinsky SR model</FieldLabel>
            <ModelPicker value={srModel} options={srModels.length ? srModels : [srModel]} onChange={(m) => onChange({ srModel: m })} />
          </div>
          <div>
            <FieldLabel hint="FLUX.1 ae.safetensors">SR VAE</FieldLabel>
            <ModelPicker value={srVae} options={vaes} onChange={(v) => onChange({ srVae: v })} />
          </div>
          <div>
            <FieldLabel hint="Kandinsky SR 2.0">Scale</FieldLabel>
            <Segmented<'2x' | '4x'>
              className="w-full"
              value={srScale}
              onChange={(v) => onChange({ srScale: v })}
              options={[
                { value: '2x', label: '2x' },
                { value: '4x', label: '4x (Beast)' },
              ]}
            />
          </div>
          <SliderField label="Creativity" hint="0 faithful · 6–8 crisp detail" value={srCreativity} onChange={(v) => onChange({ srCreativity: Math.round(v) })} min={0} max={8} step={1} accent={accent} />
          <Toggle checked={downsizeEnabled} onChange={(v) => onChange({ downsizeEnabled: v })} label="Downsize final output" />
          {downsizeEnabled && (
            <SliderField label="Final size" value={downsizeMp} onChange={(v) => onChange({ downsizeMp: v })} min={1} max={16} step={0.5} format={(v) => `${v} MP`} accent={accent} />
          )}
          <p className="text-[11px] leading-snug text-ink-500">
            Inputs above {kandinskyInputCapMp(srScale, downsizeEnabled, downsizeMp)} MP are auto pre-scaled before {srScale} SR so Kandinsky stays fast (~16–24 MP internal).
          </p>
        </>
      )}
    </div>
  );
}

/** Optional Kandinsky ImageSR 2.0 pass after H3 (or after H3 -> Krea 2 refine). */
function H3KandinskyPanel() {
  const h = useStudio((s) => s.h3);
  const update = useStudio((s) => s.updateH3);
  const srScale = h.srScale ?? '2x';
  const srCreativity = h.srCreativity ?? 6;
  const downsizeEnabled = h.downsizeEnabled ?? true;
  const downsizeMp = h.downsizeMp ?? 4;
  return (
    <Section
      title="Kandinsky ImageSR 2.0"
      defaultOpen={!!h.kandinskySr}
      summary={
        <StageBadge
          active={!!h.kandinskySr}
          text={h.kandinskySr ? `${srScale} · c${srCreativity}${downsizeEnabled ? ` → ${downsizeMp}MP` : ''}` : 'off'}
          color="var(--color-sr)"
        />
      }
    >
      <KandinskySrFields
        enabled={!!h.kandinskySr}
        toggleLabel={`Sharpen / upscale ${h.refine ? 'after Krea 2 refine' : 'after H3'}`}
        srModel={h.srModel ?? 'kandinsky-sr\\kandinsky_image_sr_2.0_int8_convrot.safetensors'}
        srVae={h.srVae ?? 'ae.safetensors'}
        srScale={srScale}
        srCreativity={srCreativity}
        downsizeEnabled={downsizeEnabled}
        downsizeMp={downsizeMp}
        onChange={({ enabled, ...rest }) => update({ ...(enabled !== undefined ? { kandinskySr: enabled } : {}), ...rest })}
      />
    </Section>
  );
}

function presetMatches(p: Preset, s: ReturnType<typeof useStudio.getState>): boolean {
  if (p.profile !== s.profile) return false;
  const samp = s.sampling[p.profile];
  if (p.sampling) {
    for (const [k, v] of Object.entries(p.sampling)) {
      if (v !== undefined && samp[k as keyof typeof samp] !== v) return false;
    }
  }
  if (p.krea2) {
    if (p.krea2.variant !== undefined && s.krea2.variant !== p.krea2.variant) return false;
    if (p.krea2.turboLora !== undefined && s.krea2.turboLora !== p.krea2.turboLora) return false;
  }
  if (p.h3) {
    if (p.h3.refine !== undefined && s.h3.refine !== p.h3.refine) return false;
    if (p.h3.kandinskySr !== undefined && !!s.h3.kandinskySr !== !!p.h3.kandinskySr) return false;
    if (p.h3.kandinskySr) {
      if (p.h3.srScale !== undefined && (s.h3.srScale ?? '2x') !== p.h3.srScale) return false;
      if (p.h3.srCreativity !== undefined && (s.h3.srCreativity ?? 6) !== p.h3.srCreativity) return false;
      if (p.h3.downsizeEnabled !== undefined && (s.h3.downsizeEnabled ?? true) !== p.h3.downsizeEnabled) return false;
      if (p.h3.downsizeEnabled && p.h3.downsizeMp !== undefined && (s.h3.downsizeMp ?? 4) !== p.h3.downsizeMp) return false;
    }
  }
  if (p.megapixels !== undefined) {
    const actualMp = (samp.width * samp.height) / 1048576;
    if (Math.abs(actualMp - p.megapixels) > 0.45) return false;
  }
  return true;
}

function deriveUserTags(p: Preset): string[] {
  const tags: string[] = [];
  if (p.sampling?.steps) tags.push(`${p.sampling.steps} st`);
  if (p.profile === 'krea2' && p.krea2?.variant) tags.push(p.krea2.variant === 'turbo' ? 'Turbo' : 'RAW');
  if (p.profile === 'h3') {
    if (p.h3?.refine) tags.push('H3 → K2');
    if (p.h3?.kandinskySr) tags.push(`SR ${p.h3.srScale ?? '2x'} · c${p.h3.srCreativity ?? 6}`);
  }
  return tags;
}

function tagStyle(tag: string): string {
  if (/^SR\b/i.test(tag)) return 'border-sr/30 bg-sr/10 text-sr';
  if (/K2|Turbo|RAW/i.test(tag)) return 'border-k2/30 bg-k2/10 text-k2';
  if (/^H3/i.test(tag)) return 'border-h3/30 bg-h3/10 text-h3';
  return 'border-white/10 bg-white/[0.04] text-ink-300';
}

export function PresetList() {
  const state = useStudio();
  const { profile, userPresets, applyPreset, saveUserPreset: save, deleteUserPreset: del } = state;
  const [naming, setNaming] = useState<string | null>(null);
  const presets: Preset[] = [...BUILTIN_PRESETS, ...userPresets].filter((p) => p.profile === profile);
  const accent = PROFILE_META[profile].color;
  return (
    <Section
      title="Presets"
      className="border-b-0"
      right={
        <IconButton label="Save current settings as a preset" onClick={() => setNaming('')}>
          <Plus className="size-3.5" />
        </IconButton>
      }
    >
      {naming !== null && (
        <form
          className="mb-2.5 flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (naming.trim()) save(naming.trim());
            setNaming(null);
          }}
        >
          <input
            autoFocus
            value={naming}
            onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setNaming(null)}
            placeholder="Preset name"
            className="h-7 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 text-[12px] outline-none focus:border-ink-500"
          />
          <Button size="sm" type="submit" variant="primary">
            Save
          </Button>
        </form>
      )}
      <div className="space-y-2">
        {presets.map((p) => {
          const active = presetMatches(p, state);
          const tags = p.tags ?? deriveUserTags(p);
          return (
            <div key={p.id} className="group relative">
              <button
                onClick={() => applyPreset(p)}
                aria-pressed={active}
                style={active ? { borderColor: `color-mix(in srgb, ${accent} 55%, transparent)` } : undefined}
                className={cn(
                  'w-full rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                  active
                    ? 'bg-white/[0.06] shadow-[0_1px_0_rgb(255_255_255/0.04)_inset]'
                    : 'border-ink-800 bg-ink-950/60 hover:border-ink-700 hover:bg-ink-900/80',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-ink-100">
                    {!p.builtin && <Bookmark className="size-3 shrink-0 text-accent" />}
                    <span className="truncate">{p.label}</span>
                  </span>
                  {active && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 font-mono text-[9.5px] font-medium" style={{ color: accent, background: `color-mix(in srgb, ${accent} 14%, transparent)` }}>
                      <Check className="size-2.5" /> Active
                    </span>
                  )}
                </div>
                {tags.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {tags.map((t) => (
                      <span key={t} className={cn('rounded-md border px-1.5 py-0.5 font-mono text-[10px] leading-none', tagStyle(t))}>
                        {t}
                      </span>
                    ))}
                  </div>
                )}
                <span className="mt-1.5 block text-[11.5px] leading-snug text-ink-400">{p.description}</span>
              </button>
              {!p.builtin && (
                <IconButton label="Delete preset" className="absolute right-1.5 top-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" onClick={() => del(p.id)}>
                  <Trash2 className="size-3.5" />
                </IconButton>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}
