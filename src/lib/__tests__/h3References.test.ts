import { describe, expect, it, vi } from 'vitest';
import { activeH3References, buildPrompt, profileBadge } from '@/lib/pipelines';
import { addImageAsH3Reference, uploadH3References } from '@/components/H3References';
import { BUILTIN_PRESETS } from '@/lib/presets';
import { describeNode } from '@/lib/stages';
import type { H3ReferenceSlot } from '@/types/comfy';

vi.hoisted(() => {
  const m = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, String(v)), removeItem: (k: string) => m.delete(k) },
  });
});

const { useStudio } = await import('@/store/studio');

const preset = (id: string) => BUILTIN_PRESETS.find((p) => p.id === id)!;

const refA: H3ReferenceSlot = {
  id: 'r1',
  image: { filename: 'obama.png', subfolder: 'studio_h3_refs', type: 'input' },
  enabled: true,
};
const refBypassed: H3ReferenceSlot = {
  id: 'r2',
  image: { filename: 'skipped.png', subfolder: 'studio_h3_refs', type: 'input' },
  enabled: false,
};
const refB: H3ReferenceSlot = {
  id: 'r3',
  image: { filename: 'trump.png', subfolder: 'studio/2026-12-16', type: 'output' },
  enabled: true,
};

describe('H3 multi-reference + Kandinsky ImageSR 2.0', () => {
  it('wires active reference images sequentially into MiniMaxH3ImageConditioning and chains Kandinsky SR 2.0', () => {
    useStudio.getState().clearH3References();
    useStudio.getState().applyPreset(preset('h3-ref-sr-4mp'));
    useStudio.setState((s) => ({
      positive: 'Photo of <Picture 1> and <Picture 2> shaking hands',
      loras: { ...s.loras, h3: [] },
      h3: { ...s.h3, references: [refA, refBypassed, refB] },
    }));
    useStudio.getState().updateSampling({ width: 2304, height: 1536, batch: 1 }, 'h3');

    const req = useStudio.getState().buildRequest();
    expect(activeH3References(req.h3.references).map((r) => r.id)).toEqual(['r1', 'r3']);
    expect(profileBadge(req)).toBe('H3-REF-SR');

    const { prompt, issues } = buildPrompt(req, 12345);
    expect(issues).toEqual([]);

    // Active references become LoadImage nodes ref_1 and ref_2 wired into images.image_0 and images.image_1
    expect(prompt.ref_1).toMatchObject({ class_type: 'LoadImage', inputs: { image: 'studio_h3_refs/obama.png [input]' } });
    expect(prompt.ref_2).toMatchObject({ class_type: 'LoadImage', inputs: { image: 'studio/2026-12-16/trump.png [output]' } });
    expect(prompt.ref_3).toBeUndefined();
    expect(prompt.pos.class_type).toBe('MiniMaxH3ImageConditioning');
    expect(prompt.pos.inputs['images.image_0']).toEqual(['ref_1', 0]);
    expect(prompt.pos.inputs['images.image_1']).toEqual(['ref_2', 0]);
    expect(prompt.pos.inputs['images.image_2']).toBeUndefined();
    expect(prompt.pos.inputs.vae).toEqual(['vae', 0]);

    // Zero LoRAs and direct H3 -> Kandinsky ImageSR 2.0 (2x, c=5) -> 4 MP downsize -> SaveImage
    expect(Object.values(prompt).some((n) => n.class_type.startsWith('Lora'))).toBe(false);
    expect(prompt.k2_sampler).toBeUndefined();
    expect(prompt.sr_upscale).toMatchObject({
      class_type: 'KandinskyImageSRUpscale',
      inputs: { scale: '2x', creativity: 5, image: ['decode', 0] },
    });
    expect(prompt.sr_down).toMatchObject({
      class_type: 'ImageScaleToTotalPixels',
      inputs: { image: ['sr_upscale', 0], megapixels: 4 },
    });
    expect(prompt.save.inputs.images).toEqual(['sr_down', 0]);
    expect(String(prompt.save.inputs.filename_prefix)).toMatch(/\/H3-REF-SR$/);

    // Stage descriptions name the reference loads and count
    expect(describeNode('ref_1', prompt.ref_1)).toBe('Reference 1 · Loading <Picture 1>');
    expect(describeNode('ref_2', prompt.ref_2)).toBe('Reference 2 · Loading <Picture 2>');
    expect(describeNode('pos', prompt.pos)).toBe('Encoding prompt + 2 refs for H3 (2304×1536)');
  });

  it('produces clean badges for every H3 reference/refine/SR combination', () => {
    const req = useStudio.getState().buildRequest();
    expect(profileBadge({ ...req, h3: { ...req.h3, references: [], refine: false, kandinskySr: false } })).toBe('H3-IMG');
    expect(profileBadge({ ...req, h3: { ...req.h3, references: [refBypassed], refine: false, kandinskySr: false } })).toBe('H3-IMG');
    expect(profileBadge({ ...req, h3: { ...req.h3, references: [refA], refine: false, kandinskySr: false } })).toBe('H3-REF');
    expect(profileBadge({ ...req, h3: { ...req.h3, references: [refA], refine: true, kandinskySr: false } })).toBe('H3-REF-K2');
    expect(profileBadge({ ...req, h3: { ...req.h3, references: [refA], refine: true, kandinskySr: true } })).toBe('H3-REF-K2-SR');
  });

  it('manages reference slots in the store, keeps them across preset switches, excludes them from saved presets, and restores them from history', () => {
    const st = useStudio.getState();
    st.clearH3References();
    st.addH3Reference(refA.image);
    st.addH3Reference(refB.image);
    expect(useStudio.getState().h3.references?.map((r) => r.image.filename)).toEqual(['obama.png', 'trump.png']);

    // Reorder
    useStudio.getState().reorderH3References(0, 1);
    expect(useStudio.getState().h3.references?.map((r) => r.image.filename)).toEqual(['trump.png', 'obama.png']);

    // Toggle bypass
    const firstId = useStudio.getState().h3.references![0].id;
    useStudio.getState().toggleH3Reference(firstId);
    expect(useStudio.getState().h3.references![0].enabled).toBe(false);

    // Preset switch preserves loaded references
    useStudio.getState().applyPreset(preset('h3-ref-sr-4mp'));
    expect(useStudio.getState().h3.references).toHaveLength(2);

    // Saved user preset does not bake personal reference images into the preset
    useStudio.getState().saveUserPreset('My H3 SR');
    const saved = useStudio.getState().userPresets.at(-1)!;
    expect(saved.h3?.references).toBeUndefined();

    // Restore from history brings back the result's exact references
    const snapshot = useStudio.getState().buildRequest();
    useStudio.getState().clearH3References();
    expect(useStudio.getState().h3.references).toEqual([]);
    useStudio.getState().restoreFromResult({
      id: 'hist1',
      promptId: 'p1',
      images: [{ filename: 'out.png', subfolder: '', type: 'output' }],
      profile: 'h3',
      badge: 'H3-REF-SR',
      createdAt: Date.now(),
      durationMs: 25000,
      request: snapshot,
      apiPrompt: {},
    });
    expect(useStudio.getState().h3.references).toEqual(snapshot.h3.references);

    // Remove single reference
    useStudio.getState().removeH3Reference(firstId);
    expect(useStudio.getState().h3.references).toHaveLength(1);
  });

  it('ignores reference additions and never switches engine away when Krea 2 is selected', async () => {
    const st = useStudio.getState();
    st.clearH3References();
    st.setProfile('krea2');
    addImageAsH3Reference(refA.image);
    expect(useStudio.getState().profile).toBe('krea2');
    expect(useStudio.getState().h3.references).toEqual([]);
    const added = await uploadH3References([new File(['a'], 'ref.png', { type: 'image/png' })]);
    expect(added).toBe(0);
    expect(useStudio.getState().profile).toBe('krea2');
    expect(useStudio.getState().h3.references).toEqual([]);
  });
});
