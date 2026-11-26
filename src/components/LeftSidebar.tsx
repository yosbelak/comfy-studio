import { Bookmark, Image, Plus, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { KREA2_STYLES } from '@/lib/pipelines';
import { BUILTIN_PRESETS, type Preset } from '@/lib/presets';
import { useStudio } from '@/store/studio';
import type { Krea2Style, ProfileId } from '@/types/comfy';
import { isH3File, isKrea2File, PROFILE_META, useCombo } from './hooks';
import { LoraStack } from './RightDeck';
import { Button, FieldLabel, IconButton, ModelPicker, Section, Segmented, SliderField, Toggle } from './ui/primitives';

/** The chosen engine's own settings (models, refine) plus presets, for the settings drawer. */
export function EngineSettings() {
  const profile = useStudio((s) => s.profile);
  return (
    <>
      {profile === 'krea2' && <Krea2Panel />}
      {profile === 'h3' && <H3Panel />}
      {profile === 'h3' && <RefinePanel />}
    </>
  );
}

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
            className={cn(
              'flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-9',
              active ? 'bg-white/12 text-ink-100' : 'text-ink-400 hover:bg-white/5 hover:text-ink-200',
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
  const out = `${Math.round((size.width * h.refineScale) / 16) * 16}×${Math.round((size.height * h.refineScale) / 16) * 16}`;
  return (
    <Section title="Krea 2 refine">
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
            <SliderField label="Refine size" hint={`× first stage · ${out}`} value={h.refineScale} onChange={(refineScale) => update({ refineScale })} min={1} max={3} step={0.05} format={(v) => `×${v}`} accent={accent} />
            <LoraStack inRefine />
            <p className="text-[11.5px] text-ink-500">Encoder, VAE and turbo LoRA come from the Krea 2 engine; euler / simple, cfg 1.</p>
          </>
        )}
      </div>
    </Section>
  );
}

export function PresetList() {
  const profile = useStudio((s) => s.profile);
  const userPresets = useStudio((s) => s.userPresets);
  const applyPreset = useStudio((s) => s.applyPreset);
  const save = useStudio((s) => s.saveUserPreset);
  const del = useStudio((s) => s.deleteUserPreset);
  const [naming, setNaming] = useState<string | null>(null);
  const presets: Preset[] = [...BUILTIN_PRESETS, ...userPresets].filter((p) => p.profile === profile);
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
            onKeyDown={(e) => e.key === 'Escape' && setNaming(null)}
            placeholder="Preset name"
            className="h-7 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 text-[12px] outline-none focus:border-ink-500"
          />
          <Button size="sm" type="submit" variant="primary">
            Save
          </Button>
        </form>
      )}
      <div className="space-y-0.5">
        {presets.map((p) => (
          <div key={p.id} className="group relative">
            <button onClick={() => applyPreset(p)} className="w-full rounded-md px-2.5 py-2 text-left hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent">
              <span className="flex items-center gap-1.5 text-[12.5px] text-ink-200">
                {!p.builtin && <Bookmark className="size-3 text-accent" />}
                {p.label}
              </span>
              <span className="mt-0.5 block text-[11.5px] leading-snug text-ink-500">{p.description}</span>
            </button>
            {!p.builtin && (
              <IconButton label="Delete preset" className="absolute right-1 top-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" onClick={() => del(p.id)}>
                <Trash2 className="size-3.5" />
              </IconButton>
            )}
          </div>
        ))}
      </div>
    </Section>
  );
}
