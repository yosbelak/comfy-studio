import { describe, expect, it, vi } from 'vitest';

// a v6 saved state with the MOSS engine selected, before the store is imported
vi.hoisted(() => {
  const m = new Map<string, string>();
  m.set(
    'comfy-studio',
    JSON.stringify({
      version: 6,
      state: {
        profile: 'moss',
        moss: { unet: 'moss' },
        standard: { checkpoint: 'sdxl' },
        sampling: { moss: { steps: 8 }, standard: { steps: 30 }, krea2: { steps: 8, width: 1536, height: 2736 }, h3: { steps: 6 } },
        loras: { moss: [], standard: [], krea2: [], h3: [] },
        userPresets: [{ id: 'u1', profile: 'moss', label: 'm' }, { id: 'u2', profile: 'krea2', label: 'k' }],
      },
    }),
  );
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, String(v)), removeItem: (k: string) => m.delete(k) },
  });
});
const { useStudio } = await import('@/store/studio');

describe('v7 migration', () => {
  it('drops MOSS and Standard and falls back to Krea 2', () => {
    const s = useStudio.getState() as unknown as Record<string, any>;
    expect(s.profile).toBe('krea2');
    expect(s.moss).toBeUndefined();
    expect(s.standard).toBeUndefined();
    expect(Object.keys(s.sampling).sort()).toEqual(['h3', 'krea2']);
    expect(Object.keys(s.loras).sort()).toEqual(['h3', 'krea2']);
    expect(s.realism).toBeUndefined();
    expect(s.userPresets.map((p: { id: string }) => p.id)).toEqual(['u2']);
  });
});
