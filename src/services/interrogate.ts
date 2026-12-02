/**
 * Image -> prompt captioning with core TextGenerate + a local Qwen3-VL text encoder
 * (same instruction as the "Moss + Krea2 - Auto Prompting" workflow). Interrogate runs Qwen3.5 9B only.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ApiPrompt, ImageRef } from '@/types/comfy';
import { useRuntime } from '@/store/studio';
import { comboOptions, comfy } from './comfyClient';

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

/** Interrogate offers installed Qwen3.5 9B text encoders plus LM Studio VLMs (Qwen3.8 27B & JoyCaption Beta One). */
export const interrogatorOptions = (clipFiles: string[], includeLmStudio = true): Captioner[] => {
  const local = captionerOptions(clipFiles).filter((c) => /qwen3.?5.*9b/i.test(c.clip_name));
  return includeLmStudio ? [...local, QWEN38_27B_CAPTIONER, JOYCAPTION_CAPTIONER] : local;
};

/** Expand offers installed Qwen3.5 9B plus Qwen3.8 27B (text-only prompt expansion). */
export const expanderOptions = (clipFiles: string[], includeLmStudio = true): Captioner[] => {
  const local = captionerOptions(clipFiles).filter((c) => /qwen3.?5.*9b/i.test(c.clip_name));
  return includeLmStudio ? [...local, QWEN38_27B_CAPTIONER] : local;
};

/** `preferred` if available, else the uncensored Qwen3.5 9B, else the first available option. */
export function pickCaptioner(clipFiles: string[], preferred = '', includeLmStudio = true): Captioner | null {
  const usable = interrogatorOptions(clipFiles, includeLmStudio);
  const by = (f: (n: string) => boolean) => usable.find((c) => f(c.clip_name));
  return by((n) => n === preferred) ?? by((n) => /uncensored/i.test(n)) ?? usable[0] ?? null;
}

/** Pick the active model for Expand (falls back from JoyCaption to Qwen3.5 9B / Qwen3.8 27B). */
export function pickExpander(clipFiles: string[], preferred = '', includeLmStudio = true): Captioner | null {
  const usable = expanderOptions(clipFiles, includeLmStudio);
  const by = (f: (n: string) => boolean) => usable.find((c) => f(c.clip_name));
  return by((n) => n === preferred) ?? by((n) => /uncensored/i.test(n)) ?? usable[0] ?? null;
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

interface InterrogateState {
  ref: ImageRef | null;
  status: 'idle' | 'running' | 'done' | 'error';
  /** what the running job is doing, for the label */
  task: 'caption' | 'modify';
  caption: string;
  /** caption before the last modify, for Undo */
  previous: string;
  error: string;
  startedAt: number;
  /** captions by captioner + image, so re-picking an image is instant */
  cache: Record<string, string>;
  /** chosen captioner file or QWEN38_27B_ID; '' = default */
  captioner: string;
  /** whether /studio/llm/status reports LM Studio / lms available */
  qwen38Available: boolean;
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
      setCaption: (caption) => set({ caption }),
    }),
    // version 2: reset the stored pick once (old 4B/8B/Bionic picks are dropped)
    { name: 'comfy-studio-interrogate', version: 2, migrate: () => ({ captioner: '' }), partialize: (s) => ({ captioner: s.captioner }) },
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
  if (!c) throw new Error('No Qwen3.5 9B in models/text_encoders and LM Studio Qwen3.8 27B is unavailable.');
  return c;
}

export function currentExpander(): Captioner {
  const { captioner, qwen38Available } = useInterrogate.getState();
  const c = pickExpander(comboOptions(useRuntime.getState().objectInfo, 'CLIPLoader', 'clip_name'), captioner, qwen38Available);
  if (!c) throw new Error('No Qwen3.5 9B in models/text_encoders and LM Studio Qwen3.8 27B is unavailable.');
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

function captionText(ref: ImageRef): Promise<string> {
  const c = currentCaptioner();
  if (isLmStudioModel(c.clip_name)) {
    const model = lmStudioModelName(c.clip_name);
    const system = isJoyCaption(c.clip_name) ? 'You are a helpful image captioner.' : '';
    return runQwen38Chat({ model, system, prompt: INSTRUCTION, image: ref, max_tokens: 512, temperature: 0.2, top_p: 0.85, top_k: 20 });
  }
  return runText((cap) => buildInterrogatePrompt(ref, cap), c);
}

function rewriteText(prompt: string, change: string): Promise<string> {
  const c = currentCaptioner();
  if (isLmStudioModel(c.clip_name)) {
    const model = lmStudioModelName(c.clip_name);
    return runQwen38Chat({ model, prompt: modifyInstruction(prompt, change), max_tokens: 768, temperature: 0.2, top_p: 0.85, top_k: 20 });
  }
  return runText((cap) => buildModifyPrompt(prompt, change, cap), c);
}

/** Caption with the Interrogate tab's model, cached per model + image (the same cache that tab uses). */
export async function captionFor(ref: ImageRef): Promise<string> {
  const key = `${useInterrogate.getState().captioner}|${refKey(ref)}`;
  const hit = useInterrogate.getState().cache[key];
  if (hit) return hit;
  const caption = await captionText(ref);
  if (!caption) throw new Error('The captioning model returned no text.');
  useInterrogate.setState((s) => ({ cache: { ...s.cache, [key]: caption } }));
  return caption;
}

/** Caption `ref` (cached per image). Later picks win: a stale run never overwrites a newer one. */
export async function interrogate(ref: ImageRef, force = false): Promise<void> {
  const key = `${useInterrogate.getState().captioner}|${refKey(ref)}`;
  const isMine = () => { const s = useInterrogate.getState(); return !!s.ref && `${s.captioner}|${refKey(s.ref)}` === key; };
  const cached = useInterrogate.getState().cache[key];
  if (cached && !force) {
    useInterrogate.setState({ ref, status: 'done', caption: cached, previous: '', error: '' });
    return;
  }
  useInterrogate.setState({ ref, status: 'running', task: 'caption', caption: '', previous: '', error: '', startedAt: Date.now() });
  try {
    const caption = await captionText(ref);
    const mine = isMine();
    useInterrogate.setState((s) => ({ cache: { ...s.cache, [key]: caption }, ...(mine ? { status: 'done', caption } : {}) }));
  } catch (e) {
    if (isMine()) useInterrogate.setState({ status: 'error', error: (e as Error).message });
  }
}

/** Rewrite the caption box with `change` applied ("she wears black shoes"); Undo restores the old text. */
export async function modifyCaption(change: string): Promise<void> {
  const { caption } = useInterrogate.getState();
  if (!caption.trim() || !change.trim()) return;
  const startedAt = Date.now();
  useInterrogate.setState({ status: 'running', task: 'modify', error: '', startedAt });
  try {
    const text = await rewriteText(caption, change);
    // a newer caption or modify started meanwhile: drop this result
    if (useInterrogate.getState().startedAt !== startedAt) return;
    if (!text) throw new Error('The model returned no text.');
    useInterrogate.setState({ status: 'done', caption: text, previous: caption });
  } catch (e) {
    if (useInterrogate.getState().startedAt === startedAt) useInterrogate.setState({ status: 'error', error: (e as Error).message });
  }
}

/** Upload a local file/clipboard image to input/studio_interrogate, then caption it. */
export async function interrogateFile(file: Blob): Promise<void> {
  useInterrogate.setState({ status: 'running', task: 'caption', caption: '', previous: '', error: '', startedAt: Date.now() });
  try {
    const up = await comfy.uploadImage(file, { subfolder: 'studio_interrogate' });
    await interrogate({ filename: up.name, subfolder: up.subfolder, type: 'input' });
  } catch (e) {
    useInterrogate.setState({ status: 'error', error: (e as Error).message });
  }
}
