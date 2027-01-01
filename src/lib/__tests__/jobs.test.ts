import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { disk, dropConnection, endRun, image, send, server } from './fakeComfy';

type Studio = Awaited<ReturnType<typeof openStudio>>;
/** What a page load does: fresh modules, the same browser storage. */
async function openStudio() {
  vi.resetModules();
  for (const k of ['__studioPending', '__studioEarly', '__studioWired']) delete (globalThis as Record<string, unknown>)[k];
  const { useRuntime, useStudio } = await import('@/store/studio');
  const generation = await import('@/services/generation');
  const close = generation.initGeneration();
  await vi.advanceTimersByTimeAsync(50);
  return { ...generation, close, studio: useStudio, job: (id: string) => useRuntime.getState().jobs[id], rt: useRuntime.getState, library: () => useStudio.getState().history };
}

let s: Studio;
beforeEach(async () => {
  vi.useFakeTimers();
  disk.clear();
  Object.assign(server, { running: [], pending: [], history: {}, queued: [] });
  s = await openStudio();
  s.studio.getState().setPrompt('positive', 'a cat');
});
afterEach(() => {
  s.close();
  vi.useRealTimers();
});
/** ids of the runs queued so far */
const ids = () => server.queued.map((q) => q.id);
const reconnect = async () => {
  dropConnection();
  await vi.advanceTimersByTimeAsync(1500);
};

describe('runs whose events were missed', () => {
  it('a run that failed while disconnected ends with its own error', async () => {
    await s.generate(1);
    const [a] = ids();
    endRun(a, ['execution_error', { node_id: '3', node_type: 'KSampler', exception_message: 'out of memory' }]);
    await reconnect();
    expect(s.job(a).status).toBe('error');
    expect(s.rt().toast?.text).toBe('KSampler 3: out of memory');
  });

  it('a run ComfyUI lost in a restart ends as an error', async () => {
    await s.generate(1);
    server.pending = [];
    await reconnect();
    expect(s.job(ids()[0]).status).toBe('error');
    expect(s.rt().toast?.text).toMatch(/^ComfyUI no longer has this run/);
  });

  it('runs still in the queue are kept, and the running one shows as running', async () => {
    await s.generate(2);
    const [a, b] = ids();
    server.running = [a];
    server.pending = [b];
    await reconnect();
    expect([s.job(a).status, s.job(b).status]).toEqual(['running', 'queued']);
  });

  it('a finished run is filed once, without repeating an image whose event did arrive', async () => {
    await s.generate(1);
    const [a] = ids();
    send('execution_start', { prompt_id: a, timestamp: 1000 });
    send('executed', { prompt_id: a, node: 'save', output: { images: [image('a.png')] } });
    endRun(a, ['execution_success', {}], [image('a.png')]);
    await reconnect();
    expect(s.library()).toHaveLength(1);
    expect(s.library()[0].images).toEqual([image('a.png')]);
    expect(s.library()[0].durationMs).toBe(8000);
  });
});

describe('page reload', () => {
  it('files a render that finished while the page was gone', async () => {
    await s.generate(1);
    const [a] = ids();
    endRun(a, ['execution_success', {}], [image('a.png')]);
    s.close();
    s = await openStudio();
    expect(s.library().map((h) => h.images[0].filename)).toEqual(['a.png']);
    expect(s.library()[0].request.positive).toBe('a cat');
    s.close();
    s = await openStudio();
    expect(s.library()).toHaveLength(1);
  });

  it('keeps following a render that is still running, even when its events go to the old page', async () => {
    await s.generate(1);
    const [a] = ids();
    server.running = [a];
    server.pending = [];
    s.close();
    s = await openStudio();
    expect(s.job(a).status).toBe('running');
    endRun(a, ['execution_success', {}], [image('a.png')]);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(s.library()).toHaveLength(1);
  });
});

describe('job engine badges & non-hijacked Generate', () => {
  it('attaches K2 / H3 engine badges to queued jobs and never hijacks Generate with Denoise img2img', async () => {
    s.studio.setState({
      profile: 'krea2',
      img2img: { enabled: true, image: { filename: 'fox.png', subfolder: '', type: 'input' }, denoise: 0.5, autoCaption: true, caption: 'a fox' },
    });
    await s.generate(1);
    const [k2Id] = ids();
    expect(s.job(k2Id)).toMatchObject({ badge: 'K2-TURBO', profile: 'krea2' });
    expect(server.queued[0].prompt.i2i_load).toBeUndefined();

    s.studio.getState().setProfile('h3');
    await s.generate(1);
    const [, h3Id] = ids();
    expect(s.job(h3Id)).toMatchObject({ badge: 'H3-IMG', profile: 'h3', promptPreview: 'a cat' });
  });

  it('interruptRunning skips only the running job while keeping remaining queued jobs intact', async () => {
    await s.generate(3);
    const [first, second, third] = ids();
    send('execution_start', { prompt_id: first, timestamp: 100 });
    expect(s.job(first).status).toBe('running');
    expect([s.job(second).status, s.job(third).status]).toEqual(['queued', 'queued']);

    await s.interruptRunning();
    // Queued jobs remain untouched; only the running job was asked to interrupt
    expect(s.job(second).status).toBe('queued');
    expect(s.job(third).status).toBe('queued');
  });
});

describe('mass denoise', () => {
  const upload = (filename: string) => ({ image: { filename, subfolder: '', type: 'input' as const }, prompt: '' });
  const mine = { image: image('mine.png'), prompt: 'a house' };
  const SIZES: Record<string, [number, number]> = { 'fox.png': [1024, 1536], 'car.png': [1600, 1200], 'mine.png': [4096, 4096] };
  beforeEach(() => {
    vi.stubGlobal('Image', class {
      src = '';
      get size() { return SIZES[new URLSearchParams(this.src.split('?')[1]).get('filename')!]; }
      get naturalWidth() { return this.size[0]; }
      get naturalHeight() { return this.size[1]; }
      decode = async () => { if (!this.size) throw new Error('The source image cannot be decoded.'); };
    });
    s.rt().set({ objectInfo: new Proxy({ StudioLMStudioChat: {} }, { has: () => true }) as never });
    s.studio.setState({ img2img: { enabled: false, image: null, denoise: 0.3, autoCaption: true, caption: '' } });
  });
  afterEach(() => void vi.unstubAllGlobals());
  const answer = (id: string, text: string) => {
    send('executed', { prompt_id: id, node: 'out', output: { text: [text] } });
    send('execution_success', { prompt_id: id, timestamp: 1 });
  };
  const render = ({ prompt: g }: (typeof server.queued)[number]) => [
    g.i2i_load.inputs.image,
    g.pos.inputs.text,
    `${g.i2i_scale.inputs.width}x${g.i2i_scale.inputs.height}`,
    Object.values(g).find((n) => n.class_type === 'KSampler')!.inputs.denoise,
  ];

  it('gives every picture its own size and prompt, and writes all prompts before the first render', async () => {
    const run = s.denoiseAll([upload('fox.png'), mine, upload('car.png')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(server.queued).toHaveLength(2); // the two captions
    expect(s.rt().denoiseProgress).toEqual({ done: 0, total: 3 });
    s.studio.getState().updateImg2Img({ denoise: 0.9 }); // for the next run, not this one
    answer(ids()[0], 'a fox');
    answer(ids()[1], 'a car');
    expect(await run).toBe(3);
    expect(server.queued.slice(2).map(render)).toEqual([
      ['fox.png [input]', 'a fox', '1024x1536', 0.3],
      ['mine.png [output]', 'a house', '2048x2048', 0.3], // capped at the 4 MP target
      ['car.png [input]', 'a car', '1600x1200', 0.3],
    ]);
    expect(s.rt().denoiseProgress).toBeNull();
  });

  it('goes on after a picture that fails, and says which one', async () => {
    expect(await s.denoiseAll([mine, { ...mine, image: image('broken.png') }, mine])).toBe(2);
    expect(s.rt().toast).toMatchObject({ kind: 'error', text: expect.stringMatching(/2 of 3.*broken\.png/) });
  });

  it('cancel also stops the pictures that are not queued yet', async () => {
    const run = s.denoiseAll([upload('fox.png'), mine]);
    await vi.advanceTimersByTimeAsync(0);
    await s.cancelAll();
    expect(await run).toBe(0);
    expect(server.queued).toHaveLength(1); // only the caption that was cancelled
  });

  it('cancel also drops the render that is just being sent', async () => {
    const run = s.denoiseAll([mine, upload('fox.png')]);
    while (!server.queued.some((q) => q.prompt.i2i_load)) await Promise.resolve(); // ComfyUI has it, the studio has no answer yet
    const { id } = server.queued.find((q) => q.prompt.i2i_load)!;
    await s.cancelAll();
    await run;
    expect(s.job(id).status).toBe('interrupted');
  });

  it('always visually reads captions first even if autoCaption was false in old state', async () => {
    s.studio.getState().updateImg2Img({ autoCaption: false });
    const run = s.denoiseAll([upload('fox.png'), mine]);
    await vi.advanceTimersByTimeAsync(0);
    answer(ids()[0], 'a fresh visual fox caption');
    expect(await run).toBe(2);
    expect(server.queued.slice(1).map((q) => q.prompt.pos.inputs.text)).toEqual(['a fresh visual fox caption', 'a house']);
  });

  it('starts a new list with the first picture added after a run', async () => {
    s.rt().addToDenoise([mine, { ...mine, image: image('broken.png') }]);
    await s.denoiseAll(s.rt().denoiseList);
    expect(s.rt()).toMatchObject({ denoiseSent: 1, denoiseList: { length: 2 } }); // still there, to run again at another strength
    s.rt().addToDenoise([upload('fox.png')]);
    s.rt().addToDenoise([upload('car.png')]);
    expect(s.rt().denoiseList.map((p) => p.image.filename)).toEqual(['fox.png', 'car.png']);
    expect(s.rt().denoiseSent).toBe(0);
  });

  it('keeps the list when the run is cancelled, or changed while it was being sent', async () => {
    s.rt().addToDenoise([upload('fox.png')]);
    const cancelled = s.denoiseAll(s.rt().denoiseList);
    await vi.advanceTimersByTimeAsync(0);
    await s.cancelAll();
    await cancelled;
    s.rt().addToDenoise([mine]);
    expect(s.rt().denoiseList).toHaveLength(2);
    const run = s.denoiseAll([mine]);
    s.rt().addToDenoise([upload('car.png')]);
    await run;
    s.rt().addToDenoise([{ ...mine, image: image('broken.png') }]);
    expect(s.rt().denoiseList).toHaveLength(4);
  });

  it("leaves Generate's own Krea 2 size and picture alone", async () => {
    const { sampling, img2img } = s.studio.getState();
    await s.denoiseAll([mine]);
    const now = s.studio.getState();
    expect([now.sampling.krea2.width, now.sampling.krea2.height]).toEqual([sampling.krea2.width, sampling.krea2.height]);
    expect(now.img2img).toEqual(img2img);
  });

  it("has its own largest size, apart from Generate's", async () => {
    s.studio.setState({ megapixels: 1, denoiseMp: 2 });
    await s.denoiseAll([mine]);
    expect(render(server.queued[0])[2]).toBe('1456x1456');
  });

  describe('finished with Kandinsky', () => {
    const combo = (name: string, files: string[]) => ({ input: { required: { [name]: [files] } } });
    const installed = { KandinskyImageSRUpscale: {}, KandinskyImageSRLoader: combo('model', ['sr']), VAELoader: combo('vae_name', ['ae.safetensors']) };
    const nodes = (info: object) => s.rt().set({ objectInfo: new Proxy(info, { has: (o, k) => k in o || !String(k).startsWith('Kandinsky') }) as never });
    beforeEach(() => s.studio.setState({ denoiseMp: 8, denoiseUpscale: true }));

    it('doubles every picture after Krea 2, which works no larger than Kandinsky takes', async () => {
      nodes(installed);
      expect(await s.denoiseAll([mine, { ...mine, image: image('car.png') }])).toBe(2);
      expect(server.queued.map((q) => render(q)[2])).toEqual(['2512x2512', '1600x1200']);
      for (const { prompt: g } of server.queued) {
        expect(g.sr_upscale.inputs).toMatchObject({ image: ['decode', 0], scale: '2x' });
        expect(g.save.inputs.images).toEqual(['sr_upscale', 0]);
      }
    });

    it('stays out of Generate', async () => {
      nodes(installed);
      s.studio.getState().updateImg2Img({ enabled: true, image: mine.image, caption: 'a house' });
      await s.generate(1);
      expect(server.queued[0].prompt.i2i_load).toBeUndefined();
      expect(server.queued[0].prompt.sr_upscale).toBeUndefined();
    });

    it('says what is missing before it writes any prompt', async () => {
      nodes({ StudioLMStudioChat: {} });
      expect(await s.denoiseAll([upload('fox.png')])).toBe(0);
      expect(server.queued).toHaveLength(0);
      expect(s.rt().denoiseProgress).toBeNull();
      expect(s.rt().toast).toMatchObject({ kind: 'error', text: expect.stringMatching(/^Kandinsky SR needs/) });
    });
  });

  it('lists a picture once, however often it is added', () => {
    s.rt().addToDenoise([mine, upload('fox.png')]);
    s.rt().addToDenoise([upload('fox.png'), upload('car.png')]);
    expect(s.rt().denoiseList.map((p) => p.image.filename)).toEqual(['mine.png', 'fox.png', 'car.png']);
  });
});

describe('auto-generate from Expand and Interrogate', () => {
  beforeEach(() => s.rt().set({ objectInfo: new Proxy({ StudioLMStudioChat: {} }, { has: () => true }) as never }));
  const answerText = (id: string, text: string) => {
    send('executed', { prompt_id: id, node: 'out', output: { text: [text] } });
    send('execution_success', { prompt_id: id, timestamp: 1 });
  };

  it('auto-queues a render when Expand finishes with autoGenerate enabled', async () => {
    const { expand, useExpand } = await import('@/services/expand');
    useExpand.setState({ seed: 'a rainy cafe', autoGenerate: true });
    await expand();
    expect(server.queued).toHaveLength(1);
    answerText(ids()[0], 'A warm neon cafe in the rain at dusk.');
    await vi.advanceTimersByTimeAsync(10);
    expect(s.studio.getState().positive).toBe('A warm neon cafe in the rain at dusk.');
    expect(server.queued).toHaveLength(2);
    expect(server.queued[1].prompt.pos.inputs.text).toBe('A warm neon cafe in the rain at dusk.');
  });

  it('auto-queues a render when Interrogate finishes with autoGenerate enabled', async () => {
    const { interrogate, useInterrogate } = await import('@/services/interrogate');
    useInterrogate.setState({ autoGenerate: true, cache: {} });
    await interrogate(image('portrait.png'));
    expect(server.queued).toHaveLength(1);
    answerText(ids()[0], 'A close-up portrait of a woman in golden light.');
    await vi.advanceTimersByTimeAsync(10);
    expect(s.studio.getState().positive).toBe('A close-up portrait of a woman in golden light.');
    expect(server.queued).toHaveLength(2);
    expect(server.queued[1].prompt.pos.inputs.text).toBe('A close-up portrait of a woman in golden light.');
  });
});

describe('Kandinsky upscale', () => {
  it('sizes its input from the real picture, not from the sampling size', async () => {
    vi.stubGlobal('Image', class { src = ''; naturalWidth = 4096; naturalHeight = 4096; decode = async () => {}; });
    const combo = (name: string, files: string[]) => ({ input: { required: { [name]: [files] } } });
    s.rt().set({ objectInfo: { KandinskyImageSRUpscale: {}, KandinskyImageSRLoader: combo('model', ['sr']), VAELoader: combo('vae_name', ['ae.safetensors']) } as never });
    s.useUpscale.setState({ kandinskyScale: '2x' });
    const request = s.studio.getState().buildRequest();
    request.sampling = { ...request.sampling, width: 2048, height: 2048 };
    await s.upscale(image('master.png'), request);
    expect(server.queued[0].prompt.sr_pre?.inputs.megapixels).toBe(6);
    vi.unstubAllGlobals();
  });
});

describe('batch word prompt replacer', () => {
  it('auto-applies global rules to Generate when enabled, skips when skipGlobalReplace is set, and guards Denoise behind includeDenoise', async () => {
    const { usePromptReplace } = await import('@/services/promptReplace');
    usePromptReplace.getState().addRule({ find: 'cat', replace: 'snow leopard' });
    usePromptReplace.getState().set({ autoApply: true, includeDenoise: false });

    // Generate applies global rule
    await s.generate(1);
    expect(server.queued[0].prompt.pos.inputs.text).toBe('a snow leopard');

    // .txt Batch Queue with skipGlobalReplace does NOT double-apply
    await s.generateBatch(['a cat in mist'], 1, { skipGlobalReplace: true });
    expect(server.queued[1].prompt.pos.inputs.text).toBe('a cat in mist');

    // Denoise skips global rules when includeDenoise is false
    vi.stubGlobal('Image', class { src = ''; naturalWidth = 1024; naturalHeight = 1024; decode = async () => {}; });
    await s.denoiseAll([{ image: image('cat.png'), prompt: 'a cat sleeping' }]);
    expect(server.queued[2].prompt.pos.inputs.text).toBe('a cat sleeping');

    // Denoise applies global rules once includeDenoise is true
    usePromptReplace.getState().set({ includeDenoise: true });
    await s.denoiseAll([{ image: image('cat.png'), prompt: 'a cat sleeping' }]);
    expect(server.queued[3].prompt.pos.inputs.text).toBe('a snow leopard sleeping');
    vi.unstubAllGlobals();
  });

  it('rewrites matching pending Studio & external ComfyUI queue jobs while leaving the running job untouched', async () => {
    const { usePromptReplace, inspectLivePendingQueue, applyReplaceToLiveQueue } = await import('@/services/promptReplace');
    // Queue 3 Studio jobs: run1 (will be running), run2 (matches), run3 (does not match)
    await s.generateBatch(['a red cat', 'a red fox', 'a blue bird'], 1);
    const [runningId, matchId, untouchedId] = ids();
    server.running = [runningId];
    server.pending = [matchId, untouchedId];
    send('execution_start', { prompt_id: runningId, timestamp: 100 });

    // Add an external (non-Studio) pending job directly in ComfyUI's queue
    server.queued.push({
      id: 'ext1',
      num: 99,
      prompt: { pos: { class_type: 'CLIPTextEncode', inputs: { text: 'a red lantern' } } },
      extra_data: { extra_pnginfo: { studio: { profile: 'krea2', positive: 'a red lantern' } } },
    });
    server.pending.push('ext1');

    usePromptReplace.getState().addRule({ find: 'red', replace: 'golden' });
    const snap = await inspectLivePendingQueue();
    expect(snap.runningCount).toBe(1);
    expect(snap.items.map((i) => [i.promptId, i.changed, i.isStudio])).toEqual([
      [matchId, true, true],
      [untouchedId, false, true],
      ['ext1', true, false],
    ]);

    const res = await applyReplaceToLiveQueue();
    expect(res).toMatchObject({ updated: 2, skippedRunning: 1, failed: 0, totalReplacements: 2 });

    // Running job is completely untouched
    expect(server.running).toEqual([runningId]);
    expect(s.job(runningId).status).toBe('running');

    // Old matched IDs removed from pending; untouched job stayed; new rewritten jobs queued
    expect(server.pending).not.toContain(matchId);
    expect(server.pending).not.toContain('ext1');
    expect(server.pending).toContain(untouchedId);

    const newPendingPrompts = server.pending.map((pid) => server.queued.find((q) => q.id === pid)!.prompt.pos.inputs.text);
    expect(newPendingPrompts).toEqual(['a blue bird', 'a golden fox', 'a golden lantern']);

    // Swapped Studio job kept its Studio tracking & updated promptPreview without firing an interrupt error
    const swappedStudioId = server.pending.find((pid) => pid !== untouchedId && server.queued.find((q) => q.id === pid)?.prompt.pos.inputs.text === 'a golden fox')!;
    expect(s.job(matchId)).toBeUndefined();
    expect(s.job(swappedStudioId)).toMatchObject({ status: 'queued', promptPreview: 'a golden fox' });

    // And presets + bulk import work cleanly on the persisted store
    usePromptReplace.getState().savePreset('Golden swap');
    usePromptReplace.getState().clearRules();
    expect(usePromptReplace.getState().rules).toHaveLength(0);
    const presetId = usePromptReplace.getState().presets[0].id;
    usePromptReplace.getState().loadPreset(presetId, 'replace');
    expect(usePromptReplace.getState().rules).toHaveLength(1);
    expect(usePromptReplace.getState().importBulkRules('cat => lynx\nfox => wolf', 'append')).toBe(2);
    expect(usePromptReplace.getState().rules).toHaveLength(3);
  });
});
