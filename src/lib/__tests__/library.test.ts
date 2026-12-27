import { beforeEach, describe, expect, it, vi } from 'vitest';
import { disk, image, quota } from './fakeComfy';
import type { GenerationResult } from '@/types/comfy';
import { buildPrompt } from '@/lib/pipelines';

// saved by v1.2.1: an H3 size its node cannot render
disk.set('comfy-studio', JSON.stringify({ version: 11, state: { sampling: { krea2: { width: 1328, height: 2864 }, h3: { width: 1328, height: 2864 } } } }));
const { useRuntime, useStudio } = await import('@/store/studio');
const st = useStudio.getState;
const migrated = st().sampling;

const result = (id: string, more: Partial<GenerationResult> = {}): GenerationResult => {
  const request = st().buildRequest();
  return { id, promptId: id, images: [image(`${id}.png`)], profile: request.profile, badge: 'K2-TURBO', createdAt: 0, durationMs: 0, request, apiPrompt: buildPrompt(request, 1).prompt, ...more };
};

beforeEach(() => {
  quota.max = Infinity;
  useStudio.setState(useStudio.getInitialState());
});

describe('library limit', () => {
  it('drops the oldest image, but never a favorite', () => {
    useStudio.setState({ history: Array.from({ length: 300 }, (_, i) => result(`r${i}`, { favorite: i === 299 })) });
    st().addResult(result('new'));
    expect(st().history).toHaveLength(301);
    expect(st().history.at(-1)?.id).toBe('r299');
    st().addResult(result('newer'));
    expect(st().history.map((h) => h.id)).not.toContain('r298');
    expect(st().history.at(-1)?.id).toBe('r299');
  });

  it('keeps the full graph for the newest 50 renders and for every upscale', () => {
    useStudio.setState({ history: Array.from({ length: 60 }, (_, i) => result(`r${i}`, { badge: i === 59 ? 'UPSCALE' : 'K2-TURBO' })) });
    st().addResult(result('new'));
    expect(st().history.filter((h) => h.apiPrompt).map((h) => h.id)).toEqual(['new', ...Array.from({ length: 49 }, (_, i) => `r${i}`), 'r59']);
  });
});

describe('full browser storage', () => {
  it('says so once and keeps working', async () => {
    quota.max = 10;
    expect(() => st().setPrompt('positive', 'a cat')).not.toThrow();
    expect(st().positive).toBe('a cat');
    await vi.waitFor(() => expect(useRuntime.getState().toast?.text).toMatch(/storage is full/));
    useRuntime.setState({ toast: null });
    st().setPrompt('positive', 'a dog');
    await Promise.resolve();
    expect(useRuntime.getState().toast).toBeNull();
  });
});

describe('Reuse settings', () => {
  const source = { filename: 'fox.png', subfolder: '', type: 'input' as const };
  const graphOf = (r = st().buildRequest()) => {
    const { save: _save, ...graph } = buildPrompt(r, 1).prompt;
    return graph;
  };

  it('brings back the source picture of an image-to-image result', () => {
    useStudio.setState({ positive: 'in snow', img2img: { enabled: true, image: source, denoise: 0.35, autoCaption: true, caption: 'a fox' } });
    const made = result('i2i');
    useStudio.setState(useStudio.getInitialState());
    st().restoreFromResult(made);
    expect(graphOf()).toEqual(graphOf(made.request));
  });

  it('shows the caption as the prompt of a Denoise result, and Generate makes the same image', () => {
    useStudio.setState({ img2img: { enabled: false, image: source, denoise: 0.35, autoCaption: true, caption: 'a fox' } });
    const made = result('denoised', { request: st().buildRequest('denoise') });
    useStudio.setState({ ...useStudio.getInitialState(), positive: 'text I typed' });
    st().restoreFromResult(made);
    expect(st().positive).toBe('a fox');
    expect(graphOf()).toEqual(graphOf(made.request));
  });

  it('turns image-to-image off for a text-to-image result', () => {
    const made = result('t2i');
    useStudio.setState({ img2img: { enabled: true, image: source, denoise: 0.35, autoCaption: true, caption: 'a fox' } });
    st().restoreFromResult(made);
    expect(st().buildRequest().img2img).toBeUndefined();
  });
});

describe('H3 sizes', () => {
  it('are stored in the steps of 32 the H3 node renders', () => {
    expect(migrated.h3).toMatchObject({ width: 1344, height: 2880 });
    expect(migrated.krea2).toMatchObject({ width: 1328, height: 2864 });
    useStudio.setState((s) => ({ sampling: { ...s.sampling, h3: { ...s.sampling.h3, width: 1184, height: 2560 } } }));
    st().applyPreset({ id: 'x', profile: 'h3', label: '', description: '', megapixels: 4 });
    const { width, height } = st().sampling.h3;
    expect([width % 32, height % 32]).toEqual([0, 0]);
  });
});
