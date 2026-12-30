import { beforeEach, describe, expect, it, vi } from 'vitest';
import { disk, image, quota } from './fakeComfy';
import type { GenerationResult } from '@/types/comfy';
import { buildPrompt } from '@/lib/pipelines';

// saved by v1.2.1: an H3 size its node cannot render
disk.set('comfy-studio', JSON.stringify({ version: 11, state: { sampling: { krea2: { width: 1328, height: 2864 }, h3: { width: 1328, height: 2864 } } } }));
const { selectHistoryResult, useRuntime, useStudio } = await import('@/store/studio');
const { useExpand } = await import('@/services/expand');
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
  const graphOf = (r = st().buildRequest('denoise')) => {
    const { save: _save, ...graph } = buildPrompt(r, 1).prompt;
    return graph;
  };

  it('restores a Denoise result into positive prompt + Denoise target without secretly hijacking Generate', async () => {
    useStudio.setState({ img2img: { enabled: false, image: source, denoise: 0.35, autoCaption: true, caption: 'a fox' } });
    const made = result('denoised', { request: st().buildRequest('denoise') });
    useStudio.setState({ ...useStudio.getInitialState(), positive: 'text I typed' });
    st().restoreFromResult(made);
    await Promise.resolve();
    expect(st().positive).toBe('a fox');
    expect(st().buildRequest().img2img).toBeUndefined();
    expect(useRuntime.getState().denoiseList).toEqual([{ image: source, prompt: 'a fox' }]);
    expect(graphOf()).toEqual(graphOf(made.request));
  });

  it('keeps image-to-image off for normal Generate even if persisted state had enabled: true', () => {
    useStudio.setState({ img2img: { enabled: true, image: source, denoise: 0.35, autoCaption: true, caption: 'a fox' } });
    expect(st().buildRequest().img2img).toBeUndefined();
  });

  it('selecting a history image updates positive prompt and Expand seed (falling back to Denoise caption) without touching engine or overwriting on empty prompt', () => {
    st().setProfile('h3');
    st().setPrompt('negative', 'keep this negative');

    // 1. Standard history entry
    const r1 = result('h1', { request: { ...st().buildRequest(), profile: 'krea2', positive: 'a neon alley in Tokyo' } });
    selectHistoryResult(r1);
    expect(useRuntime.getState()).toMatchObject({ selectedId: 'h1', followLive: false });
    expect(st().positive).toBe('a neon alley in Tokyo');
    expect(useExpand.getState().seed).toBe('a neon alley in Tokyo');
    // Engine & negative prompt stay untouched
    expect(st().profile).toBe('h3');
    expect(st().negative).toBe('keep this negative');

    // 2. Denoise history entry (positive is '', caption is in img2img.caption)
    const rDenoise = result('h2', {
      request: {
        ...st().buildRequest('denoise'),
        positive: '',
        img2img: { enabled: false, image: source, denoise: 0.4, autoCaption: true, caption: 'a red fox in winter snow' },
      },
    });
    selectHistoryResult(rDenoise);
    expect(st().positive).toBe('a red fox in winter snow');
    expect(useExpand.getState().seed).toBe('a red fox in winter snow');

    // 3. Empty/untitled history entry does not wipe an existing Composer prompt
    const rEmpty = result('h3', { request: { ...st().buildRequest(), positive: '   ', img2img: undefined } });
    selectHistoryResult(rEmpty);
    expect(useRuntime.getState().selectedId).toBe('h3');
    expect(st().positive).toBe('a red fox in winter snow');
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
