import { Bookmark, Check, Image, Plus, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { activeH3RefMods, KREA2_STYLES } from '@/lib/pipelines';
import { BUILTIN_PRESETS, type Preset } from '@/lib/presets';
import { useRuntime, useStudio } from '@/store/studio';
import type { Krea2Style, ProfileId } from '@/types/comfy';
import { isH3File, isKrea2File, PROFILE_META, useCombo } from './hooks';
import { H3ReferencesPanel } from './H3References';
import { H3RefModRefineBanner } from './RefModConflict';
import { H3RefModsSettingsSection } from './RefModsPanel';
import { DimensionsPanel, LoraStack, SamplingControls } from './RightDeck';
import { Button, FieldLabel, IconButton, ModelPicker, Section, Segmented, SliderField, Toggle } from './ui/primitives';

/** Clean, progressive-disclosure settings layout: Presets -> Size -> Engine controls -> LoRAs -> Advanced. */
export function EngineSettings({ onOpenRefMods }: { onOpenRefMods?: () => void }) {
  const profile = useStudio((s) => s.profile);
  return (
    <>
      <PresetList />
      <DimensionsPanel />
      {profile === 'h3' && (
        <>
          <H3RefModsSettingsSection onOpenRefMods={onOpenRefMods} />
          <H3ReferencesPanel />
          <H3EnhancePanel />
        </>
      )}
      {profile === 'krea2' && <Krea2StylePanel />}
      <LoraStack />
      <AdvancedPanel />
    </>
  );
}

const ENGINE_ICONS: Record<ProfileId, typeof Zap> = { krea2: Zap, h3: Image };

/** Engine switch as a high-contrast color-coded segmented pill in the top bar (amber = Krea 2, violet = H3 Image). */
export function EnginePills({ className }: { className?: string }) {
  const profile = useStudio((s) => s.profile);
  const setProfile = useStudio((s) => s.setProfile);
  return (
    <div role="radiogroup" aria-label="Model engine" className={cn('glass flex items-center gap-1 rounded-xl p-1', className)}>
      {(Object.keys(PROFILE_META) as ProfileId[]).map((id) => {
        const m = PROFILE_META[id];
        const Icon = ENGINE_ICONS[id];
        const active = profile === id;
        const activeStyle =
          id === 'krea2'
            ? 'border-k2/65 bg-k2/20 text-k2 shadow-[0_0_18px_-5px_rgba(224,164,106,0.55)]'
            : 'border-h3/65 bg-h3/20 text-h3 shadow-[0_0_18px_-5px_rgba(169,154,240,0.55)]';
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={active}
            title={m.sub}
            onClick={() => setProfile(id)}
            className={cn(
              'flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-[12px] font-semibold transition-all focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-9 max-md:gap-1 max-md:px-2 max-md:text-[11.5px]',
              active ? activeStyle : 'border-transparent text-ink-400 hover:bg-white/5 hover:text-ink-200',
            )}
          >
            <Icon className="size-3.5 shrink-0" />
            <span>{m.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Krea 2 quick controls: Turbo/RAW variant + Style preset. Technical model pickers live in Advanced. */
function Krea2StylePanel() {
  const k = useStudio((s) => s.krea2);
  const update = useStudio((s) => s.updateKrea2);
  const applyPreset = useStudio((s) => s.applyPreset);
  const setVariant = (v: 'raw' | 'turbo') => {
    const p = BUILTIN_PRESETS.find((x) => x.id === (v === 'turbo' ? 'k2-turbo-8' : 'k2-raw-quality'))!;
    applyPreset({ ...p, megapixels: undefined });
  };
  return (
    <Section
      title="Style & Mode"
      defaultOpen
      summary={<span className="font-mono text-[10.5px] text-ink-400">{k.variant === 'turbo' ? 'Turbo' : 'RAW'}{k.stylePreset ? ` · ${KREA2_STYLES[k.stylePreset].label}` : ''}</span>}
    >
      <div className="space-y-3">
        <Segmented
          className="w-full"
          size="sm"
          value={k.variant}
          onChange={setVariant}
          options={[
            { value: 'turbo', label: 'Turbo (fast)' },
            { value: 'raw', label: 'RAW (quality)' },
          ]}
        />
        <div className="grid grid-cols-2 gap-1.5">
          {(Object.keys(KREA2_STYLES) as Krea2Style[]).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={k.stylePreset === id}
              onClick={() => update({ stylePreset: k.stylePreset === id ? null : id })}
              className={cn(
                'h-7 rounded-lg border text-[11.5px] transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                k.stylePreset === id ? 'border-k2/60 bg-k2/10 text-k2' : 'border-white/[0.08] text-ink-300 hover:border-white/20',
              )}
            >
              {KREA2_STYLES[id].label}
            </button>
          ))}
        </div>
      </div>
    </Section>
  );
}

/** Unified Enhance section for H3: Kandinsky ImageSR 2.0 + optional Krea 2 refine in one calm card. */
function H3EnhancePanel() {
  const h = useStudio((s) => s.h3);
  const update = useStudio((s) => s.updateH3);
  const hasSrNode = useRuntime((s) => !s.objectInfo || !!s.objectInfo.KandinskyImageSRUpscale);

  const srScale = h.srScale ?? '2x';
  const srCreativity = h.srCreativity ?? 6;
  const downsizeEnabled = h.downsizeEnabled ?? true;
  const downsizeMp = h.downsizeMp ?? 4;

  const summaryParts = [
    h.kandinskySr && `SR ${srScale}`,
    h.refine && `K2 ${h.refineDenoise}`,
  ].filter(Boolean);

  return (
    <Section
      title="Enhance"
      defaultOpen={!!h.kandinskySr || h.refine}
      summary={
        <span className={cn('font-mono text-[10.5px]', summaryParts.length ? 'text-sr' : 'text-ink-500')}>
          {summaryParts.length ? summaryParts.join(' · ') : 'off'}
        </span>
      }
    >
      <div className="space-y-3">
        {/* Kandinsky ImageSR 2.0 */}
        <div className="space-y-2.5">
          <Toggle
            checked={!!h.kandinskySr}
            onChange={(kandinskySr) => update({ kandinskySr })}
            disabled={!hasSrNode && !h.kandinskySr}
            label="Kandinsky SR 2.0 upscale"
          />
          {!hasSrNode && <p className="text-[11px] text-danger">ComfyUI-KandinskySR is not installed.</p>}
          {h.kandinskySr && (
            <div className="space-y-2.5 rounded-lg border border-white/[0.06] bg-ink-950/50 p-2.5">
              <Segmented<'2x' | '4x'>
                className="w-full"
                size="sm"
                value={srScale}
                onChange={(v) => update({ srScale: v })}
                options={[
                  { value: '2x', label: '2x' },
                  { value: '4x', label: '4x' },
                ]}
              />
              <SliderField
                label="Creativity"
                value={srCreativity}
                onChange={(v) => update({ srCreativity: Math.round(v) })}
                min={0}
                max={8}
                step={1}
                accent="var(--color-sr)"
              />
              <Toggle checked={downsizeEnabled} onChange={(v) => update({ downsizeEnabled: v })} label="Downsize final output" />
              {downsizeEnabled && (
                <SliderField
                  label="Final size"
                  value={downsizeMp}
                  onChange={(v) => update({ downsizeMp: v })}
                  min={1}
                  max={16}
                  step={0.5}
                  format={(v) => `${v} MP`}
                  accent="var(--color-sr)"
                />
              )}
            </div>
          )}
        </div>

        {/* Optional Krea 2 refine */}
        <div className="space-y-2.5 border-t border-white/[0.06] pt-3">
          <Toggle checked={h.refine} onChange={(refine) => update({ refine })} label="Krea 2 skin & detail refine" />
          <H3RefModRefineBanner />
          {h.refine && (
            <div className="space-y-2.5 rounded-lg border border-white/[0.06] bg-ink-950/50 p-2.5">
              <SliderField label="Denoise" value={h.refineDenoise} onChange={(refineDenoise) => update({ refineDenoise })} min={0.05} max={1} step={0.05} accent="var(--color-k2)" />
              <SliderField label="Steps" value={h.refineSteps} onChange={(refineSteps) => update({ refineSteps: Math.round(refineSteps) })} min={1} max={12} step={1} accent="var(--color-k2)" />
              <SliderField label="Scale" value={h.refineScale} onChange={(refineScale) => update({ refineScale })} min={0.5} max={3} step={0.05} format={(v) => `×${v}`} accent="var(--color-k2)" />
              <LoraStack inRefine />
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}

/** Collapsed-by-default Advanced section holding model files, encoders, VAEs, and fine sampling knobs. */
function AdvancedPanel() {
  const profile = useStudio((s) => s.profile);
  const samp = useStudio((s) => s.sampling[s.profile]);
  const k = useStudio((s) => s.krea2);
  const h = useStudio((s) => s.h3);
  const updateKrea2 = useStudio((s) => s.updateKrea2);
  const updateH3 = useStudio((s) => s.updateH3);

  const unets = useCombo('UNETLoader', 'unet_name');
  const clips = useCombo('CLIPLoader', 'clip_name');
  const vaes = useCombo('VAELoader', 'vae_name');
  const loras = useCombo('LoraLoaderModelOnly', 'lora_name');
  const srModels = useCombo('KandinskyImageSRLoader', 'model');

  return (
    <Section
      title="Models & Sampling"
      defaultOpen={false}
      className="border-b-0"
      summary={
        <span className="font-mono text-[10.5px] text-ink-500">
          {samp.steps}st · {samp.sampler}
        </span>
      }
    >
      <div className="space-y-4">
        {profile === 'krea2' ? (
          <div className="space-y-2.5">
            <div>
              <FieldLabel>Diffusion model</FieldLabel>
              <ModelPicker value={k.unet} options={unets} onChange={(unet) => updateKrea2({ unet })} filter={isKrea2File} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <FieldLabel>Text encoder</FieldLabel>
                <ModelPicker value={k.textEncoder} options={clips} onChange={(textEncoder) => updateKrea2({ textEncoder })} />
              </div>
              <div>
                <FieldLabel>VAE</FieldLabel>
                <ModelPicker value={k.vae} options={vaes} onChange={(vae) => updateKrea2({ vae })} />
              </div>
            </div>
            {k.variant === 'turbo' && (
              <div>
                <FieldLabel>Distill LoRA</FieldLabel>
                <ModelPicker
                  value={k.turboLora}
                  options={loras}
                  onChange={(turboLora) => updateKrea2({ turboLora })}
                  allowNone="None (model is distilled)"
                  filter={(n) => /turbo|step|lightning|dmd/i.test(n) && isKrea2File(n)}
                />
                {k.turboLora && (
                  <div className="mt-2">
                    <SliderField label="Strength" value={k.turboLoraStrength} onChange={(turboLoraStrength) => updateKrea2({ turboLoraStrength })} min={0} max={2} step={0.05} accent="var(--color-k2)" />
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            <div>
              <FieldLabel>H3 model</FieldLabel>
              <ModelPicker value={h.unet} options={unets} onChange={(unet) => updateH3({ unet })} filter={isH3File} />
            </div>
            <div>
              <FieldLabel hint="Qwen3-VL 32B">Text encoder</FieldLabel>
              <ModelPicker value={h.textEncoder} options={clips} onChange={(textEncoder) => updateH3({ textEncoder })} filter={(n) => /minimax|h3/i.test(n)} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <FieldLabel>H3 Image VAE</FieldLabel>
                <ModelPicker value={h.vae} options={vaes} onChange={(vae) => updateH3({ vae })} filter={isH3File} />
              </div>
              <div>
                <FieldLabel hint="RefMods">H3 Video VAE</FieldLabel>
                <ModelPicker
                  value={h.videoVae ?? 'minimax_h3_video_vae_int8_convrot.safetensors'}
                  options={vaes}
                  onChange={(videoVae) => updateH3({ videoVae })}
                  filter={(n) => isH3File(n) && /video/i.test(n)}
                />
              </div>
            </div>
            {h.refine && (
              <div>
                <FieldLabel>Krea 2 refine model</FieldLabel>
                <ModelPicker value={k.unet} options={unets} onChange={(unet) => updateKrea2({ unet })} filter={isKrea2File} />
              </div>
            )}
            {h.kandinskySr && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <FieldLabel>Kandinsky SR</FieldLabel>
                  <ModelPicker
                    value={h.srModel ?? 'kandinsky-sr\\kandinsky_image_sr_2.0_int8_convrot.safetensors'}
                    options={srModels.length ? srModels : [h.srModel ?? 'kandinsky-sr\\kandinsky_image_sr_2.0_int8_convrot.safetensors']}
                    onChange={(srModel) => updateH3({ srModel })}
                  />
                </div>
                <div>
                  <FieldLabel>SR VAE</FieldLabel>
                  <ModelPicker value={h.srVae ?? 'ae.safetensors'} options={vaes} onChange={(srVae) => updateH3({ srVae })} />
                </div>
              </div>
            )}
          </div>
        )}

        <div className="border-t border-white/[0.06] pt-3">
          <SamplingControls />
        </div>
      </div>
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

export function PresetList() {
  const state = useStudio();
  const { profile, userPresets, applyPreset, saveUserPreset: save, deleteUserPreset: del } = state;
  const [naming, setNaming] = useState<string | null>(null);
  const presets: Preset[] = [...BUILTIN_PRESETS, ...userPresets].filter((p) => p.profile === profile);
  const accent = PROFILE_META[profile].color;
  const activePreset = presets.find((p) => presetMatches(p, state));
  const hasActiveRefMods = profile === 'h3' && activeH3RefMods(state.h3.refMods).length > 0;

  return (
    <Section
      title="Preset"
      defaultOpen
      summary={activePreset ? <span className="truncate font-mono text-[10.5px] text-ink-400">{activePreset.label}</span> : undefined}
      right={
        <IconButton label="Save current settings as a preset" onClick={() => setNaming('')} className="size-6">
          <Plus className="size-3.5" />
        </IconButton>
      }
    >
      {naming !== null && (
        <form
          className="mb-2 flex gap-1.5"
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
            onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), setNaming(null))}
            placeholder="Preset name"
            className="h-7 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 text-[12px] outline-none focus:border-ink-500"
          />
          <Button size="sm" type="submit" variant="primary">
            Save
          </Button>
        </form>
      )}
      <div className="space-y-1.5">
        {presets.map((p) => {
          const active = presetMatches(p, state);
          return (
            <div key={p.id} className="group relative">
              <button
                type="button"
                onClick={() => applyPreset(p)}
                aria-pressed={active}
                title={p.description}
                style={active ? { borderColor: `color-mix(in srgb, ${accent} 50%, transparent)` } : undefined}
                className={cn(
                  'w-full rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                  active
                    ? 'bg-white/[0.06]'
                    : 'border-white/[0.06] bg-ink-950/40 hover:border-white/15 hover:bg-white/[0.03]',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-ink-100">
                    {!p.builtin && <Bookmark className="size-3 shrink-0 text-accent" />}
                    <span className="truncate">{p.label}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {hasActiveRefMods && (
                      <span
                        className={cn(
                          'rounded px-1.5 py-px font-mono text-[9.5px]',
                          p.h3?.refine ? 'bg-amber-400/15 text-amber-300' : 'bg-h3/18 text-h3',
                        )}
                      >
                        {p.h3?.refine ? 'K2 refine' : 'RefMod-safe'}
                      </span>
                    )}
                    {active && <Check className="size-3.5 shrink-0" style={{ color: accent }} />}
                  </span>
                </div>
                <span className="mt-0.5 block line-clamp-1 text-[11px] text-ink-400">{p.description}</span>
              </button>
              {!p.builtin && (
                <IconButton
                  label="Delete preset"
                  className="absolute right-1.5 top-1.5 size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                  onClick={() => del(p.id)}
                >
                  <Trash2 className="size-3" />
                </IconButton>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}
