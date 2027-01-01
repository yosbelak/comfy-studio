/**
 * Glue between the stores, the graph builder and the ComfyUI client:
 * queues runs, tracks every job through WebSocket events, and files finished images into history.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ApiPrompt, DenoisePicture, GenerationRequest, ImageRef, ProfileId, WsMessage } from '@/types/comfy';
import { buildKandinskyUpscalePrompt, buildPrompt, buildUpscalePrompt, kandinskyInputCapMp, pickKandinskySR, pickSeedVR2, profileBadge, type ColorCorrection } from '@/lib/pipelines';
import { browserStorage, useRuntime, useStudio, type JobState } from '@/store/studio';
import { comboOptions, comfy, imageSize } from './comfyClient';
import { exifInputs, useExif } from './exif';
import { captionFor } from './interrogate';
import { applyGlobalPromptReplace } from './promptReplace';
import { describeNode, stageTimings } from '@/lib/stages';
import { dimsForAspect } from '@/lib/text';
import { newId } from '@/lib/browser';

export type TextJobKind = 'interrogate' | 'modify' | 'expand' | 'refmod';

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

// Renders waiting in ComfyUI also live in the tab's sessionStorage, one key each, so a page reload can pick them up again.
const RUN_KEY = 'comfy-studio.run.';
type SavedRun = Pick<PendingMeta, 'request' | 'prompt' | 'images' | 'kind'> & Pick<JobState, 'queuedAt' | 'startedAt' | 'badge' | 'profile' | 'promptPreview'>;

function saveRun(promptId: string) {
  const meta = pending.get(promptId);
  const job = useRuntime.getState().jobs[promptId];
  // text jobs answer a callback of the page that asked, which a reload can't bring back
  if (!meta || !job || meta.onFinish) return;
  const run: SavedRun = {
    request: meta.request,
    prompt: meta.prompt,
    images: meta.images,
    kind: meta.kind,
    queuedAt: job.queuedAt,
    startedAt: job.startedAt,
    badge: job.badge,
    profile: job.profile,
    promptPreview: job.promptPreview,
  };
  try {
    sessionStorage.setItem(RUN_KEY + promptId, JSON.stringify(run));
  } catch {
    // storage blocked or full: only a reload would lose sight of this run
  }
}

function forgetRun(promptId: string) {
  try {
    sessionStorage.removeItem(RUN_KEY + promptId);
  } catch {
    // storage blocked: nothing was saved either
  }
}

function restoreRuns() {
  const jobs: Record<string, JobState> = {};
  try {
    const ids = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!).filter((k) => k.startsWith(RUN_KEY)).map((k) => k.slice(RUN_KEY.length));
    for (const id of ids) {
      if (pending.has(id)) continue;
      const { queuedAt, startedAt, badge, profile, promptPreview, ...meta } = JSON.parse(sessionStorage.getItem(RUN_KEY + id)!) as SavedRun;
      pending.set(id, meta);
      jobs[id] = { promptId: id, status: startedAt ? 'running' : 'queued', queuedAt, startedAt, value: 0, max: 0, kind: meta.kind, badge, profile, promptPreview };
    }
  } catch {
    // storage blocked: nothing to restore
  }
  const restored = Object.values(jobs).sort((a, b) => a.queuedAt - b.queuedAt);
  if (!restored.length) return;
  useRuntime.setState((s) => ({
    jobs: { ...s.jobs, ...Object.fromEntries(restored.map((j) => [j.promptId, j])) },
    activePromptId: restored.find((j) => j.status === 'running')?.promptId ?? s.activePromptId,
  }));
  comfy.resume(restored.map((j) => j.promptId));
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
      if (rt().jobs[d.prompt_id]?.status === 'running') return; // repeated when the client catches up
      rt().patchJob(d.prompt_id, { status: 'running', startedAt: d.timestamp || Date.now() });
      rt().set({ activePromptId: d.prompt_id });
      pending.get(d.prompt_id)?.onStart?.();
      saveRun(d.prompt_id);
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
      const meta = pending.get(d.prompt_id);
      if (!meta) return;
      const have = new Set(meta.images.map((i) => comfy.viewUrl(i)));
      meta.images.push(...(d.output.images ?? []).filter((i) => i.type === 'output' && !have.has(comfy.viewUrl(i))));
      saveRun(d.prompt_id);
      if (d.node === 'out') {
        const txt = (d.output.text as string[] | undefined)?.[0];
        if (txt !== undefined) meta.text = String(txt);
      }
    }),
    track('execution_success', (d) => finish(d.prompt_id, 'done', undefined, d.timestamp)),
    track('execution_error', (d) => finish(d.prompt_id, 'error', d.node_type ? `${d.node_type} ${d.node_id}: ${d.exception_message}` : d.exception_message)),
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

  restoreRuns();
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

/** `endedAt`: ComfyUI's clock, like the job's startedAt */
function finish(promptId: string, status: 'done' | 'error' | 'interrupted', error?: string, endedAt = Date.now()) {
  const meta = pending.get(promptId);
  const rt = useRuntime.getState();
  const job = rt.jobs[promptId];
  if (!meta || !job) return;
  pending.delete(promptId);
  forgetRun(promptId);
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
    durationMs: job.startedAt ? Math.max(0, endedAt - job.startedAt) : 0,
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

/** When Camera EXIF is on and ComfyUI-DSLRExif is installed, replace each SaveImage with SaveImageDSLRExif so every render writes one JPG carrying both DSLR EXIF and ComfyUI metadata. */
function withDslrExif(prompt: ApiPrompt): ApiPrompt {
  const info = useRuntime.getState().objectInfo;
  const prefs = useExif.getState();
  if (!info?.SaveImageDSLRExif || !prefs.enabled) return prompt;
  const exif = exifInputs(prefs, comboOptions(info, 'SaveImageDSLRExif', 'camera'));
  const out = { ...prompt };
  for (const [id, n] of Object.entries(prompt)) {
    if (n.class_type !== 'SaveImage') continue;
    out[id] = {
      class_type: 'SaveImageDSLRExif',
      inputs: { images: n.inputs.images, ...exif, filename_prefix: n.inputs.filename_prefix },
      _meta: { title: 'Save Image (DSLR EXIF)' },
    };
  }
  return out;
}

async function enqueue(graph: ApiPrompt, request: GenerationRequest | null, kind: 'generate' | 'upscale') {
  const prompt = withDslrExif(graph);
  const badge = kind === 'upscale' ? (prompt.sr_upscale ? 'KANDINSKY-SR' : 'UPSCALE') : request ? profileBadge(request) : undefined;
  const profile = request?.profile;
  const rawPreview = request?.positive.trim() || request?.img2img?.caption?.trim() || (kind === 'upscale' ? 'Upscale canvas image' : '');
  const promptPreview = rawPreview ? rawPreview.slice(0, 96) : undefined;
  const res = await comfy.queuePrompt(prompt, { extra_data: { preview_method: 'auto', extra_pnginfo: request ? { studio: request } : {} } });
  pending.set(res.prompt_id, { request, prompt, images: [], kind });
  useRuntime.setState((s) => ({
    jobs: {
      ...s.jobs,
      [res.prompt_id]: { promptId: res.prompt_id, status: 'queued', queuedAt: Date.now(), value: 0, max: 0, kind, badge, profile, promptPreview },
    },
  }));
  saveRun(res.prompt_id);
  const missed = early.get(res.prompt_id);
  early.delete(res.prompt_id);
  missed?.forEach((replay) => replay());
  return res.prompt_id;
}

/** Queue one render of these settings, with the next seed. */
async function queueRun(settings: GenerationRequest) {
  const seed = nextSeed(settings.profile);
  const request: GenerationRequest = { ...settings, sampling: { ...settings.sampling, seed } };
  const { prompt, issues } = buildPrompt(request, seed);
  if (issues.length) throw new Error(`Graph invalid: ${issues.map((x) => `${x.node}.${x.input ?? ''} ${x.message}`).join('; ')}`);
  const info = useRuntime.getState().objectInfo;
  if (info) {
    const missing = [...new Set(Object.values(prompt).map((n) => n.class_type).filter((cls) => !(cls in info)))];
    if (missing.length) throw new Error(`Missing ComfyUI node${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Install the required custom node pack or disable that stage in Settings.`);
  }
  if (request.sampling.seedMode === 'random') useStudio.getState().updateSampling({ seed }, settings.profile);
  return enqueue(prompt, request, 'generate');
}

/** Queue `count` runs of each prompt (null = the prompt box) and return how many were queued. */
async function queueRuns(prompts: (string | null)[], count: number, opts?: { skipGlobalReplace?: boolean }): Promise<number> {
  const rt = useRuntime.getState();
  rt.set({ followLive: true });
  let queued = 0;
  try {
    // one copy for every run: captioning takes seconds, and the picture or the settings may change meanwhile
    const base = useStudio.getState().buildRequest();
    // Krea 2 image-to-image: caption the picture once (cached) before queueing the renders;
    // a studio image arrives with its own prompt as the caption
    const i2i = base.img2img;
    if (i2i?.autoCaption && i2i.image && !i2i.caption.trim()) {
      rt.notify('info', 'Captioning the input image…');
      i2i.caption = await captionFor(i2i.image);
      const now = useStudio.getState().img2img;
      if (now.image && comfy.viewUrl(now.image) === comfy.viewUrl(i2i.image) && !now.caption.trim()) useStudio.getState().updateImg2Img({ caption: i2i.caption });
    }
    for (const positive of prompts) {
      for (let i = 0; i < count; i++) {
        const rawPos = positive ?? base.positive;
        const finalPos = opts?.skipGlobalReplace ? rawPos : applyGlobalPromptReplace(rawPos);
        await queueRun({ ...base, positive: finalPos });
        queued++;
      }
    }
  } catch (e) {
    rt.notify('error', (e as Error).message);
  }
  return queued;
}

/** Build and queue `count` runs with the current studio settings. */
export async function generate(count = 1): Promise<void> {
  await queueRuns([null], count);
}

/** Queue a batch of imported `.txt` prompts using the active studio engine and settings (`runsPerPrompt` runs each). */
export async function generateBatch(
  prompts: string[],
  runsPerPrompt = 1,
  opts?: { skipGlobalReplace?: boolean },
): Promise<number> {
  const clean = prompts.map((p) => p.trim()).filter(Boolean);
  if (!clean.length) return 0;
  const runs = Math.max(1, Math.min(32, Math.round(runsPerPrompt)));
  const queued = await queueRuns(clean, runs, opts);
  if (queued === clean.length * runs)
    useRuntime.getState().notify('info', `Queued ${clean.length} prompt${clean.length === 1 ? '' : 's'}${runs > 1 ? ` × ${runs} (${queued} runs)` : ''}`);
  return queued;
}

/** Krea 2 size to denoise `ref` at: the picture's own shape and size, capped at `maxMp`. */
export async function denoiseSize(ref: ImageRef, maxMp: number) {
  const { width, height } = await imageSize(ref);
  return dimsForAspect(width, height, Math.min((width * height) / 2 ** 20, maxMp), 16);
}

/** Kandinsky's 2x takes no more than this, so denoising larger than it would be wasted. */
export const denoiseMaxMp = ({ denoiseMp, denoiseUpscale }: { denoiseMp: number; denoiseUpscale: boolean }) => (denoiseUpscale ? Math.min(denoiseMp, kandinskyInputCapMp('2x', false, 0)) : denoiseMp);

/** The installed Kandinsky ImageSR files; throws with what to install when there are none. */
function kandinskyModels() {
  const info = useRuntime.getState().objectInfo;
  const models =
    info && 'KandinskyImageSRUpscale' in info
      ? pickKandinskySR(comboOptions(info, 'KandinskyImageSRLoader', 'model'), comboOptions(info, 'VAELoader', 'vae_name'))
      : null;
  if (!models) throw new Error('Kandinsky SR needs ComfyUI-KandinskySR, kandinsky_image_sr_2.0 in diffusion_models/kandinsky-sr/, and ae.safetensors in vae/.');
  return models;
}

/** The Denoise tool: queue a pass over every picture with the same settings, each at its own size and with its own prompt. */
export async function denoiseAll(pictures: DenoisePicture[]): Promise<number> {
  const rt = useRuntime.getState();
  const total = pictures.length;
  // one copy of the settings for all of them: writing the prompts can take minutes
  const settings = useStudio.getState();
  const { img2img } = settings;
  const maxMp = denoiseMaxMp(settings);
  const base = settings.buildRequest('denoise');
  try {
    if (settings.denoiseUpscale) base.kandinsky = kandinskyModels();
  } catch (e) {
    rt.notify('error', (e as Error).message);
    return 0;
  }
  const before = cancels;
  rt.set({ followLive: true, denoiseSent: 0, denoiseProgress: { done: 0, total } });
  // asked for all at once: ComfyUI then writes every prompt before the first render and swaps models once, not per picture.
  // Always read the image caption visually unless the user explicitly pre-read/edited a caption on this Denoise entry.
  const prompts = pictures.map((p) => {
    const key = `${p.image.type}/${p.image.subfolder}/${p.image.filename}`;
    const trimmed = p.prompt.trim();
    const prompt = trimmed
      ? Promise.resolve(trimmed)
      : captionFor(p.image).then((text) => {
          useRuntime.getState().updateDenoisePrompt(key, text);
          return text;
        });
    prompt.catch(() => {}); // reported when it's this picture's turn
    return prompt;
  });
  let queued = 0;
  const failed: string[] = [];
  for (const [i, { image }] of pictures.entries()) {
    try {
      const rawCaption = await prompts[i];
      const caption = applyGlobalPromptReplace(rawCaption, { isDenoise: true });
      const size = await denoiseSize(image, maxMp);
      if (cancels !== before) break;
      const id = await queueRun({ ...base, sampling: { ...base.sampling, ...size }, img2img: { ...img2img, autoCaption: true, image, caption } });
      if (cancels !== before) {
        await cancelJob(id); // cancelled while it was being sent
        break;
      }
      queued++;
    } catch (e) {
      if (cancels !== before) break;
      failed.push(`${image.filename}: ${(e as Error).message}`);
    }
    rt.set({ denoiseProgress: { done: i + 1, total } });
  }
  const stopped = cancels !== before;
  // a list that changed meanwhile holds pictures that were not sent
  rt.set({ denoiseProgress: null, denoiseSent: !stopped && useRuntime.getState().denoiseList === pictures ? queued : 0 });
  if (stopped) rt.notify('info', 'Denoise stopped');
  else if (failed.length) rt.notify('error', `Denoising ${queued} of ${total} image${total === 1 ? '' : 's'}. Skipped ${failed[0]}${failed.length > 1 ? ` (and ${failed.length - 1} more)` : ''}`);
  else rt.notify('info', `Denoising ${total} image${total === 1 ? '' : 's'}`);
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
    storage: browserStorage,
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
      const models = kandinskyModels();
      // the file can be larger than the sampling size (SR pass); without it, that size is the best guess
      const size = await imageSize(ref).catch(() => request?.sampling);
      const sourceMp = size && (size.width * size.height) / 1048576;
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
    jobs: { ...s.jobs, [res.prompt_id]: { promptId: res.prompt_id, status: 'queued', queuedAt: Date.now(), value: 0, max: 0, kind, badge: kind.toUpperCase() } },
  }));
  const missed = early.get(res.prompt_id);
  early.delete(res.prompt_id);
  missed?.forEach((replay) => replay());
  return res.prompt_id;
}

/** True when `promptId` is a Studio-tracked job still waiting in the queue (not yet running). */
export function isStudioPendingJob(promptId: string): boolean {
  const job = useRuntime.getState().jobs[promptId];
  return pending.has(promptId) && job?.status === 'queued';
}

/**
 * Swap a still-pending Studio job in ComfyUI's queue with an updated graph & prompt text,
 * preserving Studio WebSocket tracking, live previews, and history metadata without firing an interrupt error.
 */
export async function requeuePendingStudioJob(
  oldPromptId: string,
  nextGraph: ApiPrompt,
  nextPromptText: string,
  nextExtraData?: Record<string, unknown>,
): Promise<boolean> {
  const meta = pending.get(oldPromptId);
  const job = useRuntime.getState().jobs[oldPromptId];
  if (!meta || !job || job.status !== 'queued' || meta.onFinish) return false;

  await comfy.deleteFromQueue([oldPromptId]);
  pending.delete(oldPromptId);
  forgetRun(oldPromptId);
  useRuntime.setState((s) => {
    const { [oldPromptId]: _removed, ...rest } = s.jobs;
    return { jobs: rest };
  });

  const nextReq: GenerationRequest | null = meta.request
    ? {
        ...meta.request,
        positive: meta.request.img2img && !meta.request.positive.trim() ? meta.request.positive : nextPromptText,
        ...(meta.request.img2img && !meta.request.positive.trim()
          ? { img2img: { ...meta.request.img2img, caption: nextPromptText } }
          : {}),
      }
    : null;

  const extra = nextExtraData ? { ...nextExtraData } : undefined;
  if (extra && 'client_id' in extra) delete extra.client_id;
  const res = await comfy.queuePrompt(nextGraph, {
    extra_data: extra ?? { preview_method: 'auto', extra_pnginfo: nextReq ? { studio: nextReq } : {} },
  });
  const badge = job.badge ?? (meta.kind === 'upscale' ? (nextGraph.sr_upscale ? 'KANDINSKY-SR' : 'UPSCALE') : nextReq ? profileBadge(nextReq) : undefined);
  pending.set(res.prompt_id, { request: nextReq, prompt: nextGraph, images: [], kind: meta.kind });
  useRuntime.setState((s) => ({
    jobs: {
      ...s.jobs,
      [res.prompt_id]: {
        promptId: res.prompt_id,
        status: 'queued',
        queuedAt: job.queuedAt,
        value: 0,
        max: 0,
        kind: meta.kind,
        badge,
        profile: job.profile,
        promptPreview: nextPromptText ? nextPromptText.slice(0, 96) : job.promptPreview,
      },
    },
  }));
  saveRun(res.prompt_id);
  const missed = early.get(res.prompt_id);
  early.delete(res.prompt_id);
  missed?.forEach((replay) => replay());
  return true;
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

/** Interrupt only the currently running job, keeping all remaining queued jobs intact. */
export async function interruptRunning(): Promise<void> {
  const { jobs } = useRuntime.getState();
  const running = Object.values(jobs).find((j) => j.status === 'running');
  if (!running) return;
  try {
    await comfy.interrupt(running.promptId);
  } catch (e) {
    useRuntime.getState().notify('error', (e as Error).message);
  }
}

/** counts cancelAll calls, so a mass denoise that is still queueing knows to stop */
let cancels = 0;

/** Interrupt the running prompt and drop everything this studio queued. */
export async function cancelAll() {
  cancels++;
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
