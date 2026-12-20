/**
 * Image -> prompt captioning with core TextGenerate + a local Qwen3-VL text encoder
 * (same instruction as the "Moss + Krea2 - Auto Prompting" workflow). Interrogate runs Qwen3.5 9B only.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ApiPrompt, ImageRef, InputValue } from '@/types/comfy';
import { newId } from '@/lib/browser';
import { useRuntime } from '@/store/studio';
import { comboOptions, comfy } from './comfyClient';
import { cancelJob, enqueueTextJob, type TextJobKind } from './generation';

export interface Captioner {
  clip_name: string;
  type: string;
}

/** Local LM Studio backends (GGUF + mmproj for vision). */
export const QWEN38_27B_MODEL = 'minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic';
export const QWEN38_27B_ID = `lmstudio:${QWEN38_27B_MODEL}`;
export const QWEN38_27B_CAPTIONER: Captioner = { clip_name: QWEN38_27B_ID, type: 'lmstudio' };

export const JOYCAPTION_MODEL = 'llama-joycaption-beta-one-hf-llava';
export const JOYCAPTION_ID = `lmstudio:${JOYCAPTION_MODEL}`;
export const JOYCAPTION_CAPTIONER: Captioner = { clip_name: JOYCAPTION_ID, type: 'lmstudio' };

export const isLmStudioModel = (name: string) => name.startsWith('lmstudio:');
export const lmStudioModelName = (name: string) => name.slice('lmstudio:'.length);
export const isQwen38 = (name: string) => name === QWEN38_27B_ID;
export const isJoyCaption = (name: string) => name === JOYCAPTION_ID;

/**
 * Text encoders that can caption, with the CLIPLoader type that keeps their vision tower and LM head:
 * Qwen3-VL 4B as krea2, 8B as qwen_image, Qwen3.5 (MOSS's encoder, also a VLM) as moss_image.
 * shortcut: matched by file name; Qwen3-VL 32B files are skipped because they are H3 conditioning cuts
 * (50 layers, no lm_head) that cannot generate text.
 */
export function captionerOptions(clipFiles: string[]): Captioner[] {
  return clipFiles.flatMap((n) => {
    if (/qwen3.?5|qwen35/i.test(n)) return [{ clip_name: n, type: 'moss_image' }];
    if (/qwen3.?vl/i.test(n) && !/32b/i.test(n) && /[48]b/i.test(n)) return [{ clip_name: n, type: /4b/i.test(n) ? 'krea2' : 'qwen_image' }];
    return [];
  });
}

/** Sort Qwen 3.5 encoders fastest-first (smallest parameter count, then int8/fp8 quant, preferring uncensored at the same size). */
function qwen35SpeedRank(name: string): number {
  const b = Number(name.match(/(\d+(?:\.\d+)?)b(?![a-z])/i)?.[1] ?? 99);
  const quantPenalty = /int4|nvfp4|w4/i.test(name) ? 0 : /int8|fp8/i.test(name) ? 0.1 : 0.5;
  const uncensoredBonus = /uncensored/i.test(name) ? -0.01 : 0;
  return b + quantPenalty + uncensoredBonus;
}

const localQwen35Options = (clipFiles: string[]): Captioner[] =>
  captionerOptions(clipFiles)
    .filter((c) => /qwen3.?5|qwen35/i.test(c.clip_name))
    .sort((a, b) => qwen35SpeedRank(a.clip_name) - qwen35SpeedRank(b.clip_name));

/** Interrogate offers installed Qwen3.5 text encoders (fastest first) plus LM Studio VLMs (Qwen3.8 27B, JoyCaption Beta One). */
export const interrogatorOptions = (clipFiles: string[], includeLmStudio = true): Captioner[] => {
  const local = localQwen35Options(clipFiles);
  return includeLmStudio ? [...local, QWEN38_27B_CAPTIONER, JOYCAPTION_CAPTIONER] : local;
};

/** Expand offers the same models as Interrogate (text-only prompt expansion). */
export const expanderOptions = (clipFiles: string[], includeLmStudio = true): Captioner[] => {
  const local = localQwen35Options(clipFiles);
  return includeLmStudio ? [...local, QWEN38_27B_CAPTIONER, JOYCAPTION_CAPTIONER] : local;
};

/** `preferred` if available, else the fastest installed Qwen3.5 (preferring uncensored at the same size), else the first available option. */
export function pickCaptioner(clipFiles: string[], preferred = '', includeLmStudio = true): Captioner | null {
  const usable = interrogatorOptions(clipFiles, includeLmStudio);
  const by = (f: (n: string) => boolean) => usable.find((c) => f(c.clip_name));
  return by((n) => n === preferred) ?? usable[0] ?? null;
}

/** Pick the active model for Expand. */
export function pickExpander(clipFiles: string[], preferred = '', includeLmStudio = true): Captioner | null {
  const usable = expanderOptions(clipFiles, includeLmStudio);
  const by = (f: (n: string) => boolean) => usable.find((c) => f(c.clip_name));
  return by((n) => n === preferred) ?? usable[0] ?? null;
}

/** "Qwen3.5 9B · int8", "Qwen3.8 27B Heretic", or "JoyCaption Beta One" label from a model id or file name. */
export const captionerLabel = (name: string) => {
  if (isQwen38(name)) return 'Qwen3.8 27B Heretic';
  if (isJoyCaption(name)) return 'JoyCaption Beta One';
  const m = name.match(/qwen(\d)(?:\.?(\d))?(?:[-_. ]?(vl))?/i);
  const family = m ? `Qwen${m[1]}${m[2] ? `.${m[2]}` : ''}${m[3] ? '-VL' : ''}` : name;
  const size = name.match(/(\d+(?:\.\d+)?)b(?![a-z])/i)?.[1];
  const tail = /int8/i.test(name) ? 'int8' : /fp16|bf16/i.test(name) ? 'fp16' : 'full';
  return `${family}${size ? ` ${size}B` : ''}${/heretic/i.test(name) ? ' Heretic' : ''} · ${tail}`;
};

export const captionerSubLabel = (name: string) => {
  if (isQwen38(name)) return 'mradermacher · LM Studio';
  if (isJoyCaption(name)) return 'Q8_0 · NSFW · LM Studio';
  return name.replace(/\.safetensors$/, '');
};

const INSTRUCTION =
  'Describe this image as one dense natural-language paragraph that an image generator could use to recreate it. Output ONLY the paragraph: no JSON, no markdown, no headings, no text before or after. Cover, in this order: each main subject (age, ethnicity, build, skin, face, hair colour/length/style; or shape, material and condition for objects), their clothing (garments, colours, materials, accessories), pose and what the hands are doing, facial expression and gaze, and position in the frame; the setting, background and foreground, time of day and weather; shot type, camera angle, framing and depth of field; lighting type, direction, quality and colour temperature; medium, aesthetic, mood and visible technique (lens, grain, film stock); the dominant colours; and any visible text, quoted exactly. Describe only what is visible. Be specific and concrete. Keep it under 200 words.';

export function buildInterrogatePrompt(ref: ImageRef, captioner: Captioner): ApiPrompt {
  const image = ref.type === 'input' ? (ref.subfolder ? `${ref.subfolder}/${ref.filename}` : ref.filename) : `${ref.subfolder ? `${ref.subfolder}/` : ''}${ref.filename} [${ref.type}]`;
  return {
    load: { class_type: 'LoadImage', inputs: { image } },
    clip: { class_type: 'CLIPLoader', inputs: { ...captioner, device: 'default' } },
    gen: {
      class_type: 'TextGenerate',
      inputs: { clip: ['clip', 0], prompt: INSTRUCTION, max_length: 400, sampling_mode: 'off', image: ['load', 0], thinking: false, use_default_template: true, mtp: 'auto' },
    },
    out: { class_type: 'PreviewAny', inputs: { source: ['gen', 0] } },
  };
}

/** Build a queueable ComfyUI graph using StudioLMStudioChat (+ optional LoadImage) -> PreviewAny. */
export function buildLmStudioChatPrompt(req: Qwen38ChatRequest & { seed?: number }): ApiPrompt {
  const inputs: Record<string, InputValue> = {
    prompt: req.prompt,
    model: req.model || QWEN38_27B_MODEL,
    system: req.system ?? '',
    max_tokens: req.max_tokens ?? 768,
    temperature: req.temperature ?? 0.7,
    top_p: req.top_p ?? 0.9,
    top_k: req.top_k ?? 40,
    seed: req.seed ?? Math.floor(Math.random() * 2 ** 32),
  };
  const graph: ApiPrompt = {};
  if (req.image) {
    const r = req.image;
    const image = r.type === 'input' ? (r.subfolder ? `${r.subfolder}/${r.filename}` : r.filename) : `${r.subfolder ? `${r.subfolder}/` : ''}${r.filename} [${r.type}]`;
    graph.load = { class_type: 'LoadImage', inputs: { image } };
    inputs.image = ['load', 0];
  }
  graph.gen = { class_type: 'StudioLMStudioChat', inputs };
  graph.out = { class_type: 'PreviewAny', inputs: { source: ['gen', 0] } };
  return graph;
}

export const hasLmStudioNode = () => !!useRuntime.getState().objectInfo?.StudioLMStudioChat;

/** Text-only rewrite: apply `change` to `prompt` with the same captioner LLM. */
const modifyInstruction = (prompt: string, change: string) =>
  `Rewrite this image-generation prompt so that it reflects the requested change. Change only what the request asks for (and anything that would now contradict it); keep every other detail, the order and the style. Output ONLY the rewritten prompt as one paragraph, with no preamble or explanation.\n\nPrompt:\n${prompt}\n\nRequested change:\n${change}`;

export function buildModifyPrompt(prompt: string, change: string, captioner: Captioner): ApiPrompt {
  return {
    clip: { class_type: 'CLIPLoader', inputs: { ...captioner, device: 'default' } },
    gen: {
      class_type: 'TextGenerate',
      inputs: { clip: ['clip', 0], prompt: modifyInstruction(prompt, change), max_length: 600, sampling_mode: 'off', thinking: false, use_default_template: true, mtp: 'auto' },
    },
    out: { class_type: 'PreviewAny', inputs: { source: ['gen', 0] } },
  };
}

const refKey = (r: ImageRef) => `${r.type}/${r.subfolder}/${r.filename}`;

export type TextWorkStatus = 'queued' | 'running' | 'done' | 'error' | 'interrupted';

export interface InterrogateJob {
  id: string;
  promptId?: string;
  task: 'caption' | 'modify';
  ref?: ImageRef;
  label: string;
  model: string;
  status: TextWorkStatus;
  text?: string;
  error?: string;
  queuedAt: number;
  startedAt?: number;
}

interface InterrogateState {
  ref: ImageRef | null;
  status: 'idle' | TextWorkStatus;
  /** what the active job is doing, for the label */
  task: 'caption' | 'modify';
  caption: string;
  /** caption before the last modify, for Undo */
  previous: string;
  error: string;
  startedAt: number;
  /** captions by captioner + image, so re-picking an image is instant */
  cache: Record<string, string>;
  /** chosen captioner file or LM Studio model id; '' = default */
  captioner: string;
  /** whether /studio/llm/status reports LM Studio / lms available */
  qwen38Available: boolean;
  /** queued, running, and recent interrogate / modify jobs */
  queue: InterrogateJob[];
  /** currently inspected job id (if any) */
  activeJobId: string | null;
  setCaption: (caption: string) => void;
}

export const useInterrogate = create<InterrogateState>()(
  persist(
    (set) => ({
      ref: null,
      status: 'idle',
      task: 'caption',
      caption: '',
      previous: '',
      error: '',
      startedAt: 0,
      cache: {},
      captioner: '',
      qwen38Available: true,
      queue: [],
      activeJobId: null,
      setCaption: (caption) => set({ caption }),
    }),
    // version 2: reset old 4B/8B/Bionic picks; version 4: drop Qwen4; version 5: switch default to fastest local Qwen3.5
    {
      name: 'comfy-studio-interrogate',
      version: 5,
      migrate: (state, version) => {
        if (version < 2) return { captioner: '' };
        const c = String((state as { captioner?: string } | undefined)?.captioner ?? '');
        if (version < 5 && /qwen4|qwen3\.?8/i.test(c)) return { captioner: '' };
        return { captioner: /qwen4/i.test(c) ? '' : c };
      },
      partialize: (s) => ({ captioner: s.captioner }),
    },
  ),
);

let statusChecked = false;
export async function refreshQwen38Status(force = false): Promise<boolean> {
  if (statusChecked && !force) return useInterrogate.getState().qwen38Available;
  statusChecked = true;
  try {
    const r = await fetch(`${comfy.baseUrl}/studio/llm/status`);
    if (!r.ok) return useInterrogate.getState().qwen38Available;
    const data = (await r.json()) as { available?: boolean };
    const available = data.available !== false;
    useInterrogate.setState({ qwen38Available: available });
    return available;
  } catch {
    return useInterrogate.getState().qwen38Available;
  }
}

export function currentCaptioner(): Captioner {
  const { captioner, qwen38Available } = useInterrogate.getState();
  const c = pickCaptioner(comboOptions(useRuntime.getState().objectInfo, 'CLIPLoader', 'clip_name'), captioner, qwen38Available);
  if (!c) throw new Error('No Qwen3.5 9B in models/text_encoders and LM Studio is unavailable.');
  return c;
}

export function currentExpander(): Captioner {
  const { captioner, qwen38Available } = useInterrogate.getState();
  const c = pickExpander(comboOptions(useRuntime.getState().objectInfo, 'CLIPLoader', 'clip_name'), captioner, qwen38Available);
  if (!c) throw new Error('No Qwen3.5 9B in models/text_encoders and LM Studio is unavailable.');
  return c;
}

export interface Qwen38ChatRequest {
  model?: string;
  system?: string;
  prompt: string;
  image?: ImageRef;
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  top_k?: number;
}

/** Run an LM Studio VLM/LLM (Qwen3.8 27B or JoyCaption Beta One) through /studio/llm/chat. */
export async function runQwen38Chat(req: Qwen38ChatRequest): Promise<string> {
  const res = await fetch(`${comfy.baseUrl}/studio/llm/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: QWEN38_27B_MODEL, ...req }),
  });
  let data: { text?: string; error?: string } = {};
  try {
    data = (await res.json()) as { text?: string; error?: string };
  } catch {
    // non-JSON error body
  }
  if (!res.ok) {
    throw new Error(data.error || `LM Studio request failed (HTTP ${res.status})`);
  }
  return String(data.text ?? '').trim();
}

/** Queue one TextGenerate graph and resolve with the text from its PreviewAny `out` node. */
export async function runText(build: (c: Captioner) => ApiPrompt, captioner: Captioner = currentCaptioner()): Promise<string> {
  // subscribe before queueing: a fully cached prompt can finish before /prompt returns
  const events: { pid: string; kind: 'text' | 'done' | 'error'; value: string }[] = [];
  let wake = () => {};
  const push = (e: (typeof events)[number]) => (events.push(e), wake());
  const offs = [
    comfy.on('executed', (d) => d.node === 'out' && push({ pid: d.prompt_id, kind: 'text', value: String((d.output.text as string[] | undefined)?.[0] ?? '') })),
    comfy.on('execution_success', (d) => push({ pid: d.prompt_id, kind: 'done', value: '' })),
    comfy.on('execution_error', (d) => push({ pid: d.prompt_id, kind: 'error', value: `${d.node_type}: ${d.exception_message}` })),
    comfy.on('execution_interrupted', (d) => push({ pid: d.prompt_id, kind: 'error', value: 'Interrupted' })),
  ];
  try {
    const { prompt_id } = await comfy.queuePrompt(build(captioner));
    let text = '';
    for (;;) {
      const mine = events.filter((e) => e.pid === prompt_id);
      text = mine.find((e) => e.kind === 'text')?.value ?? text;
      const err = mine.find((e) => e.kind === 'error');
      if (err) throw new Error(err.value);
      if (mine.some((e) => e.kind === 'done')) break;
      await new Promise<void>((r) => (wake = r));
    }
    if (!text) text = String((await comfy.getHistory(prompt_id))?.outputs.out?.text ?? '');
    return text.trim();
  } finally {
    offs.forEach((o) => o());
  }
}

let lmHttpChain: Promise<void> = Promise.resolve();

/**
 * Queue a text-output ComfyUI graph (or serialized /studio/llm/chat fallback if the
 * StudioLMStudioChat node isn't loaded in ComfyUI yet). Returns the promptId if queued in ComfyUI.
 */
export async function queueTextWork(opts: {
  graph?: ApiPrompt;
  httpFallback?: Qwen38ChatRequest;
  kind: TextJobKind;
  onPromptId?: (promptId: string) => void;
  onStart?: () => void;
  onFinish: (status: 'done' | 'error' | 'interrupted', info: { text?: string; error?: string }) => void;
}): Promise<void> {
  if (opts.graph) {
    const promptId = await enqueueTextJob(opts.graph, opts.kind, {
      onStart: opts.onStart,
      onFinish: opts.onFinish,
    });
    opts.onPromptId?.(promptId);
    return;
  }
  if (!opts.httpFallback) {
    opts.onFinish('error', { error: 'No execution backend available.' });
    return;
  }
  const req = opts.httpFallback;
  lmHttpChain = lmHttpChain.then(async () => {
    opts.onStart?.();
    try {
      const text = await runQwen38Chat(req);
      opts.onFinish('done', { text });
    } catch (e) {
      opts.onFinish('error', { error: e instanceof Error ? e.message : String(e) });
    }
  });
}

/** Run a text job to completion (used by img2img auto-caption). */
export function runQueuedText(opts: { graph?: ApiPrompt; httpFallback?: Qwen38ChatRequest; kind: TextJobKind }): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    void queueTextWork({
      ...opts,
      onFinish: (status, info) => {
        if (status === 'done') resolve((info.text ?? '').trim());
        else reject(new Error(info.error || (status === 'interrupted' ? 'Interrupted' : 'Failed')));
      },
    }).catch(reject);
  });
}

function buildCaptionWork(ref: ImageRef, c: Captioner): { graph?: ApiPrompt; httpFallback?: Qwen38ChatRequest } {
  if (isLmStudioModel(c.clip_name)) {
    const req: Qwen38ChatRequest = {
      model: lmStudioModelName(c.clip_name),
      system: isJoyCaption(c.clip_name) ? 'You are a helpful image captioner.' : '',
      prompt: INSTRUCTION,
      image: ref,
      max_tokens: 512,
      temperature: 0.2,
      top_p: 0.85,
      top_k: 20,
    };
    return hasLmStudioNode() ? { graph: buildLmStudioChatPrompt(req) } : { httpFallback: req };
  }
  return { graph: buildInterrogatePrompt(ref, c) };
}

function buildModifyWork(prompt: string, change: string, c: Captioner): { graph?: ApiPrompt; httpFallback?: Qwen38ChatRequest } {
  if (isLmStudioModel(c.clip_name)) {
    const req: Qwen38ChatRequest = {
      model: lmStudioModelName(c.clip_name),
      prompt: modifyInstruction(prompt, change),
      max_tokens: 768,
      temperature: 0.2,
      top_p: 0.85,
      top_k: 20,
    };
    return hasLmStudioNode() ? { graph: buildLmStudioChatPrompt(req) } : { httpFallback: req };
  }
  return { graph: buildModifyPrompt(prompt, change, c) };
}

/** Caption with the Interrogate tab's model, cached per model + image (the same cache that tab uses). */
export async function captionFor(ref: ImageRef): Promise<string> {
  const c = currentCaptioner();
  const key = `${c.clip_name}|${refKey(ref)}`;
  const hit = useInterrogate.getState().cache[key];
  if (hit) return hit;
  const caption = await runQueuedText({ ...buildCaptionWork(ref, c), kind: 'interrogate' });
  if (!caption) throw new Error('The captioning model returned no text.');
  useInterrogate.setState((s) => ({ cache: { ...s.cache, [key]: caption } }));
  return caption;
}

const MAX_QUEUE_HISTORY = 24;

function patchInterrogateJob(id: string, patch: Partial<InterrogateJob>) {
  useInterrogate.setState((s) => ({
    queue: s.queue.map((j) => (j.id === id ? { ...j, ...patch } : j)),
  }));
}

/** Queue an image interrogation job. Can be called repeatedly while other jobs or renders are running. */
export async function interrogate(ref: ImageRef, force = false): Promise<void> {
  let c: Captioner;
  try {
    c = currentCaptioner();
  } catch (e) {
    useInterrogate.setState({ ref, status: 'error', error: (e as Error).message });
    return;
  }
  const key = `${c.clip_name}|${refKey(ref)}`;
  const cached = useInterrogate.getState().cache[key];
  if (cached && !force) {
    useInterrogate.setState({ ref, status: 'done', caption: cached, previous: '', error: '', activeJobId: null });
    return;
  }
  const id = newId(8);
  const now = Date.now();
  const job: InterrogateJob = {
    id,
    task: 'caption',
    ref,
    label: ref.filename,
    model: c.clip_name,
    status: 'queued',
    queuedAt: now,
  };
  useInterrogate.setState((s) => ({
    ref,
    status: 'queued',
    task: 'caption',
    error: '',
    startedAt: now,
    activeJobId: id,
    queue: [job, ...s.queue].slice(0, MAX_QUEUE_HISTORY),
  }));

  try {
    await queueTextWork({
      ...buildCaptionWork(ref, c),
      kind: 'interrogate',
      onPromptId: (promptId) => patchInterrogateJob(id, { promptId }),
      onStart: () => {
        const startedAt = Date.now();
        patchInterrogateJob(id, { status: 'running', startedAt });
        if (useInterrogate.getState().activeJobId === id) {
          useInterrogate.setState({ status: 'running', task: 'caption', startedAt, error: '' });
        }
      },
      onFinish: (status, info) => {
        const text = (info.text ?? '').trim();
        const err = info.error || (status === 'done' && !text ? 'The model returned no text.' : status === 'interrupted' ? 'Interrupted' : '');
        const finalStatus: TextWorkStatus = status === 'done' && !text ? 'error' : status;
        patchInterrogateJob(id, { status: finalStatus, text: text || undefined, error: err || undefined });
        useInterrogate.setState((s) => {
          const nextCache = finalStatus === 'done' && text ? { ...s.cache, [key]: text } : s.cache;
          const isCurrent = s.activeJobId === id || (!s.activeJobId && s.ref && refKey(s.ref) === refKey(ref));
          if (!isCurrent) return { cache: nextCache };
          return {
            cache: nextCache,
            ref,
            status: finalStatus,
            ...(finalStatus === 'done' ? { caption: text, previous: '', error: '' } : { error: err }),
          };
        });
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    patchInterrogateJob(id, { status: 'error', error: msg });
    if (useInterrogate.getState().activeJobId === id) {
      useInterrogate.setState({ status: 'error', error: msg });
    }
  }
}

/** Queue a prompt modification job ("she wears black shoes"); Undo restores the old text. */
export async function modifyCaption(change: string): Promise<void> {
  const { caption, ref } = useInterrogate.getState();
  if (!caption.trim() || !change.trim()) return;
  let c: Captioner;
  try {
    c = currentCaptioner();
  } catch (e) {
    useInterrogate.setState({ status: 'error', error: (e as Error).message });
    return;
  }
  const id = newId(8);
  const now = Date.now();
  const baseCaption = caption;
  const job: InterrogateJob = {
    id,
    task: 'modify',
    ref: ref ?? undefined,
    label: `Modify: ${change.trim()}`,
    model: c.clip_name,
    status: 'queued',
    queuedAt: now,
  };
  useInterrogate.setState((s) => ({
    status: 'queued',
    task: 'modify',
    error: '',
    startedAt: now,
    activeJobId: id,
    queue: [job, ...s.queue].slice(0, MAX_QUEUE_HISTORY),
  }));

  try {
    await queueTextWork({
      ...buildModifyWork(baseCaption, change.trim(), c),
      kind: 'modify',
      onPromptId: (promptId) => patchInterrogateJob(id, { promptId }),
      onStart: () => {
        const startedAt = Date.now();
        patchInterrogateJob(id, { status: 'running', startedAt });
        if (useInterrogate.getState().activeJobId === id) {
          useInterrogate.setState({ status: 'running', task: 'modify', startedAt, error: '' });
        }
      },
      onFinish: (status, info) => {
        const text = (info.text ?? '').trim();
        const err = info.error || (status === 'done' && !text ? 'The model returned no text.' : status === 'interrupted' ? 'Interrupted' : '');
        const finalStatus: TextWorkStatus = status === 'done' && !text ? 'error' : status;
        patchInterrogateJob(id, { status: finalStatus, text: text || undefined, error: err || undefined });
        if (useInterrogate.getState().activeJobId === id) {
          useInterrogate.setState(
            finalStatus === 'done'
              ? { status: 'done', caption: text, previous: baseCaption, error: '' }
              : { status: finalStatus, error: err },
          );
        }
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    patchInterrogateJob(id, { status: 'error', error: msg });
    if (useInterrogate.getState().activeJobId === id) {
      useInterrogate.setState({ status: 'error', error: msg });
    }
  }
}

export async function cancelInterrogateJob(id: string): Promise<void> {
  const job = useInterrogate.getState().queue.find((j) => j.id === id);
  if (!job) return;
  if ((job.status === 'queued' || job.status === 'running') && job.promptId) {
    await cancelJob(job.promptId);
  } else {
    useInterrogate.setState((s) => ({
      queue: s.queue.filter((j) => j.id !== id),
      ...(s.activeJobId === id ? { activeJobId: null } : {}),
    }));
  }
}

export function selectInterrogateJob(id: string): void {
  const job = useInterrogate.getState().queue.find((j) => j.id === id);
  if (!job) return;
  useInterrogate.setState({
    activeJobId: id,
    task: job.task,
    status: job.status,
    startedAt: job.startedAt ?? job.queuedAt,
    error: job.error ?? '',
    ...(job.ref ? { ref: job.ref } : {}),
    ...(job.text !== undefined ? { caption: job.text } : {}),
  });
}

export function clearInterrogateQueue(): void {
  useInterrogate.setState((s) => ({
    queue: s.queue.filter((j) => j.status === 'queued' || j.status === 'running'),
  }));
}

/** Upload a local file/clipboard image to input/studio_interrogate, then queue interrogation. */
export async function interrogateFile(file: Blob): Promise<void> {
  try {
    const up = await comfy.uploadImage(file, { subfolder: 'studio_interrogate' });
    await interrogate({ filename: up.name, subfolder: up.subfolder, type: 'input' });
  } catch (e) {
    useInterrogate.setState({ status: 'error', error: (e as Error).message });
  }
}
