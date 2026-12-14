/**
 * Glue between the stores, the graph builder and the ComfyUI client:
 * queues runs, tracks every job through WebSocket events, and files finished images into history.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ApiPrompt, GenerationRequest, ImageRef, ProfileId, WsMessage } from '@/types/comfy';
import { buildKandinskyUpscalePrompt, buildPrompt, buildUpscalePrompt, pickKandinskySR, pickSeedVR2, profileBadge, type ColorCorrection } from '@/lib/pipelines';
import { useRuntime, useStudio, type JobState } from '@/store/studio';
import { comboOptions, comfy, ComfyPromptError } from './comfyClient';
import { exifInputs, useExif } from './exif';
import { captionFor } from './interrogate';
import { describeNode, stageTimings } from '@/lib/stages';
import { newId } from '@/lib/browser';

export type TextJobKind = 'interrogate' | 'modify' | 'expand';

export interface TextJobCallbacks {
  onStart?: () => void;
  onFinish?: (status: 'done' | 'error' | 'interrupted', info: { text?: string; error?: string }) => void;
}

interface PendingMeta {
  request: GenerationRequest | null;
  prompt: ApiPrompt;
  images: ImageRef[];
  text?: string;
  kind: JobState['kind'];
  onStart?: () => void;
  onFinish?: TextJobCallbacks['onFinish'];
}

// Shared through globalThis: a dev hot-swap can load a second copy of this module, and both
// copies must see the same jobs as the socket handlers registered by the first one.
const shared = globalThis as typeof globalThis & {
  __studioPending?: Map<string, PendingMeta>;
  __studioEarly?: Map<string, (() => void)[]>;
  __studioWired?: boolean;
};
const pending = (shared.__studioPending ??= new Map<string, PendingMeta>());
// On an idle server, events for a prompt can arrive before /prompt has returned its id; hold them until enqueue() registers it.
const early = (shared.__studioEarly ??= new Map<string, (() => void)[]>());

type JobEvent = 'execution_start' | 'execution_cached' | 'executing' | 'progress' | 'executed' | 'execution_success' | 'execution_error' | 'execution_interrupted';

function track<T extends JobEvent>(type: T, fn: (d: Extract<WsMessage, { type: T }>['data']) => void) {
  return comfy.on(type, (d) => {
    // TS can't narrow the generic event union back to T here; callers keep full typing
    const run = () => fn(d as never);
    if (pending.has(d.prompt_id)) return run();
    early.set(d.prompt_id, [...(early.get(d.prompt_id) ?? []), run]);
    // prompts queued by other features (interrogate) are never claimed: keep only the newest few
    if (early.size > 16) early.delete(early.keys().next().value!);
  });
}

const MAX_SEED = 2 ** 50;
const randomSeed = () => Math.floor(Math.random() * MAX_SEED);

export function initGeneration(): () => void {
  if (shared.__studioWired) return () => {};
  shared.__studioWired = true;
  const rt = useRuntime.getState;
  const offs: (() => void)[] = [];

  offs.push(comfy.onConnectionState((connection) => rt().set({ connection })));

  offs.push(
    comfy.on('status', (d) => rt().set({ queueRemaining: d.status.exec_info.queue_remaining })),
    track('execution_start', (d) => {
      rt().patchJob(d.prompt_id, { status: 'running', startedAt: d.timestamp || Date.now() });
      rt().set({ activePromptId: d.prompt_id });
      pending.get(d.prompt_id)?.onStart?.();
    }),
    track('execution_cached', (d) => rt().patchJob(d.prompt_id, { cached: d.nodes.length })),
    track('executing', (d) => {
      const meta = pending.get(d.prompt_id);
      const job = rt().jobs[d.prompt_id];
      if (!meta || !job) return;
      const now = Date.now();
      // close the previous step; node === null means the run is over
      const stages = (job.stages ?? []).map((s) => (s.end ? s : { ...s, end: now }));
      if (d.node === null) return rt().patchJob(d.prompt_id, { stages });
      const n = meta.prompt[d.node];
      stages.push({ node: d.node, label: describeNode(d.node, n), start: now });
      rt().patchJob(d.prompt_id, { node: d.node, nodeClass: n?.class_type, nodeTitle: n?._meta?.title, value: 0, max: 0, lastStepAt: now, stages });
    }),
    track('progress', (d) => {
      const job = rt().jobs[d.prompt_id];
      if (!job) return;
      const now = Date.now();
      const dt = job.lastStepAt ? now - job.lastStepAt : undefined;
      const stepMs = dt && d.value > 1 ? (job.stepMs ? job.stepMs * 0.6 + dt * 0.4 : dt) : job.stepMs;
      const stages = job.stages?.map((s, i, all) => (i === all.length - 1 ? { ...s, value: d.value, max: d.max } : s));
      rt().patchJob(d.prompt_id, { value: d.value, max: d.max, stepMs, lastStepAt: now, stages });
    }),
    track('executed', (d) => {
      if (String(d.node).endsWith('_exif')) return; // the JPG twin of a PNG already in the results
      const meta = pending.get(d.prompt_id);
      if (!meta) return;
      const imgs = (d.output.images ?? []).filter((i) => i.type === 'output');
      meta.images.push(...imgs);
      if (d.node === 'out') {
        const txt = (d.output.text as string[] | undefined)?.[0];
        if (txt !== undefined) meta.text = String(txt);
      }
    }),
    track('execution_success', (d) => finish(d.prompt_id, 'done')),
    track('execution_error', (d) => finish(d.prompt_id, 'error', `${d.node_type || 'node'} ${d.node_id}: ${d.exception_message}`)),
    track('execution_interrupted', (d) => finish(d.prompt_id, 'interrupted')),
  );

  offs.push(
    comfy.onPreview((p) => {
      const active = rt().activePromptId;
      if (p.promptId && active && p.promptId !== active) return;
      const prev = rt().previewUrl;
      if (prev) URL.revokeObjectURL(prev);
      rt().set({ previewUrl: URL.createObjectURL(p.blob) });
    }),
  );

  comfy.connect();
  void loadObjectInfo();

  return () => {
    offs.forEach((o) => o());
    comfy.disconnect();
    shared.__studioWired = false;
  };
}

export async function loadObjectInfo(force = false) {
  try {
    const info = await comfy.getObjectInfo(force);
    useRuntime.getState().set({ objectInfo: info, objectInfoError: null });
    useStudio.getState().resolveModelDefaults(info);
  } catch (e) {
    useRuntime.getState().set({ objectInfoError: (e as Error).message });
  }
}

function finish(promptId: string, status: 'done' | 'error' | 'interrupted', error?: string) {
  const meta = pending.get(promptId);
  const rt = useRuntime.getState();
  const job = rt.jobs[promptId];
  if (!meta || !job) return;
  pending.delete(promptId);
  rt.patchJob(promptId, { status, error });
  if (rt.activePromptId === promptId) {
    if (rt.previewUrl) URL.revokeObjectURL(rt.previewUrl);
    rt.set({ activePromptId: null, previewUrl: null });
  }
  const dropLater = () =>
    setTimeout(() => {
      const { jobs } = useRuntime.getState();
      const { [promptId]: _done, ...rest } = jobs;
      useRuntime.getState().set({ jobs: rest });
    }, 1500);

  if (meta.onFinish) {
    const deliver = async () => {
      let text = meta.text?.trim() ?? '';
      if (status === 'done' && !text) {
        try {
          text = String((await comfy.getHistory(promptId))?.outputs.out?.text ?? '').trim();
        } catch {
          // leave empty
        }
      }
      meta.onFinish?.(status, { text, error });
    };
    void deliver();
    dropLater();
    return;
  }

  if (status === 'error') rt.notify('error', error ?? 'Execution failed');
  if (status === 'interrupted') rt.notify('info', 'Run interrupted');
  if (status !== 'done' || meta.images.length === 0) {
    dropLater();
    return;
  }

  const req = meta.request ?? useStudio.getState().buildRequest();
  const id = newId();
  useStudio.getState().addResult({
    id,
    promptId,
    images: meta.images,
    profile: req.profile,
    badge: meta.kind === 'upscale' ? (meta.prompt.sr_upscale ? 'KANDINSKY-SR' : 'UPSCALE') : profileBadge(req),
    createdAt: Date.now(),
    durationMs: job.startedAt ? Date.now() - job.startedAt : 0,
    timings: stageTimings(job.stages ?? [], Date.now()),
    request: req,
    apiPrompt: meta.prompt,
  });
  // don't pull the canvas away from an image the user is looking at
  if (useRuntime.getState().followLive) useRuntime.getState().set({ selectedId: id });
  // drop finished jobs after a moment so the overlay can show 100 %
  dropLater();
}

function nextSeed(profile: ProfileId): number {
  const studio = useStudio.getState();
  const s = studio.sampling[profile];
  if (s.seedMode === 'random') return randomSeed();
  if (s.seedMode === 'fixed') return s.seed;
  const seed = s.seed;
  studio.updateSampling({ seed: (seed + 1) % MAX_SEED }, profile);
  return seed;
}

/** Every SaveImage also writes a JPG with the camera EXIF from Preferences (ComfyUI-DSLRExif). Skipped when turned off there or the server lacks the node. */
function withDslrExif(prompt: ApiPrompt): ApiPrompt {
  const info = useRuntime.getState().objectInfo;
  const prefs = useExif.getState();
  if (!info?.SaveImageDSLRExif || !prefs.enabled) return prompt;
  const exif = exifInputs(prefs, comboOptions(info, 'SaveImageDSLRExif', 'camera'));
  const out = { ...prompt };
  for (const [id, n] of Object.entries(prompt)) {
    if (n.class_type !== 'SaveImage') continue;
    out[`${id}_exif`] = {
      class_type: 'SaveImageDSLRExif',
      inputs: { images: n.inputs.images, ...exif, filename_prefix: n.inputs.filename_prefix },
      _meta: { title: 'DSLR EXIF JPG' },
    };
  }
  return out;
}

async function enqueue(graph: ApiPrompt, request: GenerationRequest | null, kind: 'generate' | 'upscale') {
  const prompt = withDslrExif(graph);
  const res = await comfy.queuePrompt(prompt, { extra_data: { preview_method: 'auto', extra_pnginfo: request ? { studio: request } : {} } });
  pending.set(res.prompt_id, { request, prompt, images: [], kind });
  useRuntime.setState((s) => ({
    jobs: { ...s.jobs, [res.prompt_id]: { promptId: res.prompt_id, status: 'queued', queuedAt: Date.now(), value: 0, max: 0, kind } },
  }));
  const missed = early.get(res.prompt_id);
  early.delete(res.prompt_id);
  missed?.forEach((replay) => replay());
  return res.prompt_id;
}

/** Build and queue `count` runs with the current studio settings ('denoise': the Denoise tool's Krea 2 pass over its picked image). */
export async function generate(count = 1, mode?: 'denoise'): Promise<void> {
  const rt = useRuntime.getState();
  rt.set({ followLive: true });
  try {
    const first = useStudio.getState().buildRequest(mode);
    if (mode && !first.img2img) throw new Error('Pick an image to denoise first.');
    // Krea 2 image-to-image: caption the picture once (cached) before queueing the renders;
    // a studio image picked from the canvas arrives with its own prompt as the caption
    const i2i = first.img2img;
    if (i2i?.autoCaption && i2i.image && !i2i.caption.trim()) {
      rt.notify('info', 'Captioning the input image…');
      useStudio.getState().updateImg2Img({ caption: await captionFor(i2i.image) });
    }
    for (let i = 0; i < count; i++) {
      const seed = nextSeed(first.profile);
      const request = useStudio.getState().buildRequest(mode);
      request.sampling.seed = seed;
      const { prompt, issues } = buildPrompt(request, seed);
      if (issues.length) throw new Error(`Graph invalid: ${issues.map((x) => `${x.node}.${x.input ?? ''} ${x.message}`).join('; ')}`);
      const info = useRuntime.getState().objectInfo;
      if (info) {
        const missing = [...new Set(Object.values(prompt).map((n) => n.class_type).filter((cls) => !(cls in info)))];
        if (missing.length) throw new Error(`Missing ComfyUI node${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Install the required custom node pack or disable that stage in Settings.`);
      }
      if (request.sampling.seedMode === 'random') useStudio.getState().updateSampling({ seed }, first.profile);
      await enqueue(prompt, request, 'generate');
    }
  } catch (e) {
    rt.notify('error', e instanceof ComfyPromptError ? e.message : (e as Error).message);
  }
}

/** Queue a batch of imported `.txt` prompts using the active studio engine and settings (`runsPerPrompt` runs each). */
export async function generateBatch(prompts: string[], runsPerPrompt = 1): Promise<number> {
  const clean = prompts.map((p) => p.trim()).filter(Boolean);
  if (!clean.length) return 0;
  const runs = Math.max(1, Math.min(32, Math.round(runsPerPrompt)));
  const rt = useRuntime.getState();
  rt.set({ followLive: true });
  let queued = 0;
  try {
    const first = useStudio.getState().buildRequest();
    const info = rt.objectInfo;
    for (const positive of clean) {
      for (let i = 0; i < runs; i++) {
        const seed = nextSeed(first.profile);
        const request = useStudio.getState().buildRequest();
        request.positive = positive;
        request.sampling.seed = seed;
        const { prompt, issues } = buildPrompt(request, seed);
        if (issues.length) throw new Error(`Graph invalid: ${issues.map((x) => `${x.node}.${x.input ?? ''} ${x.message}`).join('; ')}`);
        if (info) {
          const missing = [...new Set(Object.values(prompt).map((n) => n.class_type).filter((cls) => !(cls in info)))];
          if (missing.length) throw new Error(`Missing ComfyUI node${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Install the required custom node pack or disable that stage in Settings.`);
        }
        if (request.sampling.seedMode === 'random') useStudio.getState().updateSampling({ seed }, first.profile);
        await enqueue(prompt, request, 'generate');
        queued++;
      }
    }
    rt.notify('info', `Queued ${clean.length} prompt${clean.length === 1 ? '' : 's'}${runs > 1 ? ` × ${runs} (${queued} runs)` : ''}`);
  } catch (e) {
    rt.notify('error', e instanceof ComfyPromptError ? e.message : (e as Error).message);
  }
  return queued;
}

export type UpscaleEngine = 'seedvr2' | 'kandinsky';

export interface UpscalePrefs {
  engine: UpscaleEngine;
  /** SeedVR2: output short side in px (the long side keeps the aspect) */
  shortSide: number;
  colorCorrection: ColorCorrection;
  /** Kandinsky ImageSR 2.0 */
  kandinskyScale: '2x' | '4x';
  kandinskyCreativity: number;
  kandinskyDownsize: boolean;
  kandinskyDownsizeMp: number;
}
// what the Upscale button always did before these options existed
export const UPSCALE_DEFAULTS: UpscalePrefs = {
  engine: 'kandinsky',
  shortSide: 2160,
  colorCorrection: 'lab',
  kandinskyScale: '4x',
  kandinskyCreativity: 6,
  kandinskyDownsize: false,
  kandinskyDownsizeMp: 4,
};
export const useUpscale = create<UpscalePrefs>()(
  persist(() => UPSCALE_DEFAULTS, {
    name: 'comfy-studio-upscale',
    version: 2,
    migrate: (persisted) => ({ ...UPSCALE_DEFAULTS, ...(persisted as Partial<UpscalePrefs>) }),
  }),
);

export async function upscale(ref: ImageRef, request: GenerationRequest | null, engineOverride?: UpscaleEngine) {
  try {
    const info = useRuntime.getState().objectInfo;
    const prefs = useUpscale.getState();
    const engine = engineOverride ?? prefs.engine;
    const prefix = request?.filenamePrefix || 'studio';
    if (engine === 'kandinsky') {
      const models =
        info && 'KandinskyImageSRUpscale' in info
          ? pickKandinskySR(comboOptions(info, 'KandinskyImageSRLoader', 'model'), comboOptions(info, 'VAELoader', 'vae_name'))
          : null;
      if (!models) throw new Error('Kandinsky SR needs ComfyUI-KandinskySR, kandinsky_image_sr_2.0 in diffusion_models/kandinsky-sr/, and ae.safetensors in vae/.');
      const sourceMp = request?.sampling ? (request.sampling.width * request.sampling.height) / 1048576 : undefined;
      await enqueue(
        buildKandinskyUpscalePrompt(
          ref,
          models,
          {
            scale: prefs.kandinskyScale,
            creativity: prefs.kandinskyCreativity,
            downsizeEnabled: prefs.kandinskyDownsize,
            downsizeMp: prefs.kandinskyDownsizeMp,
            sourceMp,
          },
          prefix,
        ),
        request,
        'upscale',
      );
      useRuntime
        .getState()
        .notify(
          'info',
          `Queued Kandinsky ImageSR ${prefs.kandinskyScale} (creativity ${prefs.kandinskyCreativity}${prefs.kandinskyDownsize ? ` → ${prefs.kandinskyDownsizeMp} MP` : ''})`,
        );
      return;
    }
    const models = info && 'SeedVR2Conditioning' in info ? pickSeedVR2(comboOptions(info, 'UNETLoader', 'unet_name'), comboOptions(info, 'VAELoader', 'vae_name')) : null;
    if (!models) throw new Error('Upscale needs a ComfyUI with the core SeedVR2 nodes, plus a SeedVR2 model in diffusion_models and its VAE in vae.');
    await enqueue(buildUpscalePrompt(ref, models, prefs.shortSide, prefix, prefs.colorCorrection), request, 'upscale');
    useRuntime.getState().notify('info', `Queued SeedVR2 upscale (short side ${prefs.shortSide}, ${prefs.colorCorrection} colour)`);
  } catch (e) {
    useRuntime.getState().notify('error', (e as Error).message);
  }
}

/** Queue a text-output graph (Interrogate, Modify, or Expand) in ComfyUI's real execution queue. */
export async function enqueueTextJob(graph: ApiPrompt, kind: TextJobKind, callbacks: TextJobCallbacks = {}): Promise<string> {
  const res = await comfy.queuePrompt(graph);
  pending.set(res.prompt_id, { request: null, prompt: graph, images: [], kind, onStart: callbacks.onStart, onFinish: callbacks.onFinish });
  useRuntime.setState((s) => ({
    jobs: { ...s.jobs, [res.prompt_id]: { promptId: res.prompt_id, status: 'queued', queuedAt: Date.now(), value: 0, max: 0, kind } },
  }));
  const missed = early.get(res.prompt_id);
  early.delete(res.prompt_id);
  missed?.forEach((replay) => replay());
  return res.prompt_id;
}

/** Cancel a single queued or running ComfyUI job by promptId. */
export async function cancelJob(promptId: string): Promise<void> {
  const job = useRuntime.getState().jobs[promptId];
  if (!job) return;
  try {
    if (job.status === 'queued') {
      await comfy.deleteFromQueue([promptId]);
      finish(promptId, 'interrupted');
    } else if (job.status === 'running') {
      await comfy.interrupt(promptId);
    }
  } catch (e) {
    useRuntime.getState().notify('error', (e as Error).message);
  }
}

/** Interrupt the running prompt and drop everything this studio queued. */
export async function cancelAll() {
  const { jobs } = useRuntime.getState();
  const queued = Object.values(jobs).filter((j) => j.status === 'queued').map((j) => j.promptId);
  try {
    if (queued.length) await comfy.deleteFromQueue(queued);
    queued.forEach((p) => finish(p, 'interrupted'));
    const running = Object.values(jobs).find((j) => j.status === 'running');
    if (running) await comfy.interrupt(running.promptId);
  } catch (e) {
    useRuntime.getState().notify('error', (e as Error).message);
  }
}
