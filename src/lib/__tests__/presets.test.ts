import { describe, expect, it, vi } from 'vitest';
import { BUILTIN_PRESETS } from '@/lib/presets';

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
  it('sets the target size and keeps the aspect ratio', () => {
    useStudio.setState((s) => ({ sampling: { ...s.sampling, h3: { ...s.sampling.h3, width: 1536, height: 2048 } } }));
    useStudio.getState().applyPreset(preset('h3-k2-best'));
    const s = useStudio.getState();
    expect(s.profile).toBe('h3');
    expect(s.megapixels).toBe(4);
    expect(s.h3).toMatchObject({ refine: true, refineDenoise: 0.5, refineSteps: 4, refineScale: 1 });
    const { width, height } = s.sampling.h3;
    expect(width / height).toBeCloseTo(0.75, 2);
    expect((width * height) / 2 ** 20).toBeCloseTo(4, 0);
  });

  it('only Krea 2 and H3 presets are left', () => {
    expect(new Set(BUILTIN_PRESETS.map((p) => p.profile))).toEqual(new Set(['krea2', 'h3']));
  });

  it('a preset without a size leaves the size alone', () => {
    const before = useStudio.getState().sampling.krea2;
    useStudio.getState().applyPreset(preset('k2-raw-quality'));
    const after = useStudio.getState().sampling.krea2;
    expect([after.width, after.height]).toEqual([before.width, before.height]);
  });
});
