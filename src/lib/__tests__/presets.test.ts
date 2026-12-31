import { describe, expect, it, vi } from 'vitest';
import { buildKandinskyUpscalePrompt, buildPrompt, pickKandinskySR, profileBadge } from '@/lib/pipelines';
import { BUILTIN_PRESETS } from '@/lib/presets';
import { validateGraph } from '@/lib/workflowMutator';

// the persisted store needs a working localStorage before it is imported (Node's own is not usable here)
vi.hoisted(() => {
  const m = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, String(v)), removeItem: (k: string) => m.delete(k) },
  });
});
const { useStudio } = await import('@/store/studio');

const preset = (id: string) => BUILTIN_PRESETS.find((p) => p.id === id)!;

describe('benchmark presets', () => {
  it('sets the target size and keeps the aspect ratio as close as H3 can render it', () => {
    useStudio.setState((s) => ({ sampling: { ...s.sampling, h3: { ...s.sampling.h3, width: 1536, height: 2048 } } }));
    useStudio.getState().applyPreset(preset('h3-k2-best'));
    const s = useStudio.getState();
    expect(s.profile).toBe('h3');
    expect(s.megapixels).toBe(4);
    expect(s.h3).toMatchObject({ refine: true, refineDenoise: 0.5, refineSteps: 4, refineScale: 1 });
    expect(s.sampling.h3).toMatchObject({ width: 1760, height: 2368 }); // 3:4 at 4 MP is 1774×2365
  });

  it('only Krea 2 and H3 presets are left', () => {
    expect(new Set(BUILTIN_PRESETS.map((p) => p.profile))).toEqual(new Set(['krea2', 'h3']));
  });

  it('builds a valid native 4->16 MP H3 -> Krea 2 + Kandinsky 2x graph (no unnecessary pre-scale)', () => {
    useStudio.getState().applyPreset(preset('h3-k2-sr-4mp'));
    const req = useStudio.getState().buildRequest();
    const { prompt, issues } = buildPrompt(req, 42);
    expect(issues).toEqual([]);
    expect(profileBadge(req)).toBe('H3-K2-SR');
    expect(prompt.k2_decode?.class_type).toBe('VAEDecode');
    expect(prompt.sr_pre).toBeUndefined();
    expect(prompt.sr_upscale?.class_type).toBe('KandinskyImageSRUpscale');
    expect(prompt.sr_upscale?.inputs.scale).toBe('2x');
    expect(prompt.sr_upscale?.inputs.image).toEqual(['k2_decode', 0]);
    expect(prompt.sr_down?.class_type).toBe('ImageScaleToTotalPixels');
    expect(prompt.k2_save?.inputs.images).toEqual(['sr_down', 0]);
  });

  it('builds a native 16 MP Master Kandinsky 2x c4 graph without downsize', () => {
    useStudio.getState().applyPreset(preset('h3-k2-sr-16mp'));
    const req = useStudio.getState().buildRequest();
    const { prompt, issues } = buildPrompt(req, 42);
    expect(issues).toEqual([]);
    expect(prompt.sr_pre).toBeUndefined();
    expect(prompt.sr_upscale?.inputs.scale).toBe('2x');
    expect(prompt.sr_upscale?.inputs.creativity).toBe(4);
    expect(prompt.sr_down).toBeUndefined();
    expect(prompt.k2_save?.inputs.images).toEqual(['sr_upscale', 0]);
  });

  it('defaults H3 Kandinsky downsizeEnabled to true when omitted and honors false', () => {
    useStudio.getState().applyPreset(preset('h3-k2-sr-4mp'));
    const reqUndef = useStudio.getState().buildRequest();
    delete reqUndef.h3.downsizeEnabled;
    const gUndef = buildPrompt(reqUndef, 42);
    expect(gUndef.issues).toEqual([]);
    expect(gUndef.prompt.sr_down).toBeDefined();

    const reqOff = useStudio.getState().buildRequest();
    reqOff.h3.downsizeEnabled = false;
    const gOff = buildPrompt(reqOff, 42);
    expect(gOff.issues).toEqual([]);
    expect(gOff.prompt.sr_down).toBeUndefined();
    expect(gOff.prompt.k2_save?.inputs.images).toEqual(['sr_upscale', 0]);
  });

  it('restores refineLoras into krea2 stack via restoreFromResult', () => {
    useStudio.getState().applyPreset(preset('h3-k2-best'));
    const refineSlot = { id: 'r1', name: 'KR2\\test.safetensors', strengthModel: 0.8, strengthClip: 0, enabled: true };
    const req = { ...useStudio.getState().buildRequest(), refineLoras: [refineSlot] };
    useStudio.setState((s) => ({ loras: { ...s.loras, krea2: [] } }));
    useStudio.getState().restoreFromResult({
      id: 'res1',
      promptId: 'p1',
      images: [{ filename: 'a.png', subfolder: '', type: 'output' }],
      profile: 'h3',
      badge: 'H3-K2',
      createdAt: Date.now(),
      durationMs: 1000,
      request: req,
      apiPrompt: {},
    });
    expect(useStudio.getState().loras.krea2).toEqual([refineSlot]);
  });

  it('builds a valid standalone Kandinsky ImageSR 2.0 canvas upscale graph', () => {
    const picked = pickKandinskySR(
      ['kandinsky-sr\\kandinsky_image_sr_2.0_bf16.safetensors', 'kandinsky-sr\\kandinsky_image_sr_2.0_int8_convrot.safetensors'],
      ['krea2RealVae_v10.safetensors', 'ae.safetensors'],
    );
    expect(picked).toEqual({
      model: 'kandinsky-sr\\kandinsky_image_sr_2.0_int8_convrot.safetensors',
      vae: 'ae.safetensors',
    });
    const g = buildKandinskyUpscalePrompt({ filename: 'test.png', subfolder: '', type: 'output' }, picked!, {
      scale: '4x',
      creativity: 6,
      downsizeEnabled: true,
      downsizeMp: 4,
    });
    expect(validateGraph(g)).toEqual([]);
    expect(g.sr_upscale?.inputs.scale).toBe('4x');
    expect(g.sr_upscale?.inputs.creativity).toBe(6);
    expect(g.save?.inputs.images).toEqual(['sr_down', 0]);
  });

  it('uses tiled VAE and smart pre-scale for high-res (12.6 MP) H3 -> Krea 2 + Kandinsky 4x', () => {
    useStudio.getState().applyPreset(preset('h3-k2-sr-4mp'));
    useStudio.getState().updateH3({ srScale: '4x' });
    useStudio.getState().updateSampling({ width: 3040, height: 4160 }, 'h3');
    const req = useStudio.getState().buildRequest();
    const { prompt, issues } = buildPrompt(req, 42);
    expect(issues).toEqual([]);
    expect(prompt.decode?.class_type).toBe('VAEDecodeTiled');
    expect(prompt.k2_latent?.class_type).toBe('VAEEncodeTiled');
    expect(prompt.k2_decode?.class_type).toBe('VAEDecodeTiled');
    expect(prompt.sr_pre?.class_type).toBe('ImageScaleToTotalPixels');
    expect(prompt.sr_pre?.inputs.megapixels).toBe(1);
    expect(prompt.sr_upscale?.inputs.image).toEqual(['sr_pre', 0]);
  });

  it('a preset without a size leaves the size alone', () => {
    const before = useStudio.getState().sampling.krea2;
    useStudio.getState().applyPreset(preset('k2-raw-quality'));
    const after = useStudio.getState().sampling.krea2;
    expect([after.width, after.height]).toEqual([before.width, before.height]);
  });

  it('provides RefMod-safe Kandinsky 2x 16 MP Master preset with Krea 2 refine disabled', () => {
    useStudio.getState().applyPreset(preset('h3-ref-sr-16mp'));
    const req = useStudio.getState().buildRequest();
    expect(req.h3).toMatchObject({ refine: false, kandinskySr: true, srScale: '2x', srCreativity: 4, downsizeEnabled: false });
    const { prompt, issues } = buildPrompt(req, 42);
    expect(issues).toEqual([]);
    expect(prompt.k2_sampler).toBeUndefined();
    expect(prompt.sr_upscale?.inputs.scale).toBe('2x');
    expect(prompt.sr_down).toBeUndefined();
  });
});
