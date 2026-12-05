/**
 * Prompt expander: a short seed becomes one Krea 2 prompt, written by the selected
 * prompt model (installed Qwen3.5 9B or mradermacher's Qwen3.8 27B via LM Studio).
 * Output is capped at ~250 words: past ~350 words Krea 2 in ComfyUI breaks or degrades (ComfyUI #14782).
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ApiPrompt } from '@/types/comfy';
import { newId } from '@/lib/browser';
import { cancelJob } from './generation';
import {
  buildLmStudioChatPrompt,
  type Captioner,
  currentExpander,
  hasLmStudioNode,
  isLmStudioModel,
  lmStudioModelName,
  queueTextWork,
  type Qwen38ChatRequest,
  type TextWorkStatus,
} from './interrogate';

export const MAX_WORDS = 250;
export const BREAK_WORDS = 350;

const ENGINEER_RULES =
  "Convert the user's seed into one polished natural-language image prompt that the text encoder can bind cleanly to the diffusion model. Preserve every explicit subject, object, relationship, count, name, written word, action, style request, composition constraint, and safety constraint from the seed. Use positive constraints: describe what must appear and how it should look, instead of writing negative-prompt fragments. Keep compact constraint phrases contiguous when possible, such as written text, counts, colors, named objects, and spatial terms; do not hide them by inserting extra adjectives inside the phrase. Build the prompt around semantic cinematography: clear visual hierarchy, foreground/midground/background relationships, lens and depth cues, lighting direction and quality, material texture, color palette, atmosphere, era, medium, and controlled style language. Prefer coherent sentences over tag soup, keyword stacks, markdown, analysis, or meta commentary. Never include camera body brands, prompt labels, alternatives, apologies, reasoning traces, assistant chatter, or negative prompt sections. Aim for roughly 180-250 words unless the user explicitly asks for a shorter or longer prompt. Return only the final image prompt as one self-contained paragraph.";

export const systemPrompt = () => `You are a prompt-only cinematography and visual-language specialist for the Krea 2 image model and its Qwen3-VL text encoder. ${ENGINEER_RULES}`;

export const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Strip think blocks, markdown, a "Prompt:" label, line breaks and wrapping quotes. */
export function cleanExpansion(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/[*_#`]+/g, '')
    .replace(/^\s*(final\s+)?(image\s+)?prompt\s*:\s*/i, '')
    .replace(/\s*\n+\s*/g, ' ')
    .trim()
    .replace(/^["“](.*)["”]$/s, '$1')
    .trim();
}

/** Cut to `max` words, ending on a sentence when one ends past the halfway point. */
export function capWords(text: string, max = MAX_WORDS): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= max) return text;
  const head = words.slice(0, max).join(' ');
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '), head.endsWith('.') ? head.length - 1 : -1);
  return end > head.length / 2 ? head.slice(0, end + 1) : `${head.replace(/[,;:\s]+$/, '')}.`;
}

export function buildExpandPrompt(seed: string, captioner: Captioner): ApiPrompt {
  return {
    clip: { class_type: 'CLIPLoader', inputs: { ...captioner, device: 'default' } },
    gen: {
      class_type: 'TextGenerate',
      inputs: {
        clip: ['clip', 0],
        prompt: `${systemPrompt()}\n\nSeed:\n${seed}`,
        max_length: 512,
        sampling_mode: 'on',
        'sampling_mode.temperature': 0.7,
        'sampling_mode.top_k': 64,
        'sampling_mode.top_p': 0.95,
        'sampling_mode.min_p': 0.05,
        'sampling_mode.repetition_penalty': 1.05,
        'sampling_mode.seed': Math.floor(Math.random() * 2 ** 32),
        thinking: false,
        use_default_template: true,
        mtp: 'auto',
      },
    },
    out: { class_type: 'PreviewAny', inputs: { source: ['gen', 0] } },
  };
}

export interface ExpandJob {
  id: string;
  promptId?: string;
  seed: string;
  model: string;
  status: TextWorkStatus;
  result?: string;
  error?: string;
  queuedAt: number;
  startedAt?: number;
}

interface ExpandState {
  seed: string;
  result: string;
  status: 'idle' | TextWorkStatus;
  error: string;
  startedAt: number;
  queue: ExpandJob[];
  activeJobId: string | null;
}

export const useExpand = create<ExpandState>()(
  persist(
    (): ExpandState => ({ seed: '', result: '', status: 'idle', error: '', startedAt: 0, queue: [], activeJobId: null }),
    {
      name: 'comfy-studio-expand',
      partialize: (s) => ({ seed: s.seed, result: s.result }),
    },
  ),
);

const MAX_EXPAND_HISTORY = 24;

function patchExpandJob(id: string, patch: Partial<ExpandJob>) {
  useExpand.setState((s) => ({
    queue: s.queue.map((j) => (j.id === id ? { ...j, ...patch } : j)),
  }));
}

function buildExpandWork(seed: string, c: Captioner): { graph?: ApiPrompt; httpFallback?: Qwen38ChatRequest } {
  if (isLmStudioModel(c.clip_name)) {
    const req: Qwen38ChatRequest = {
      model: lmStudioModelName(c.clip_name),
      system: systemPrompt(),
      prompt: `Seed:\n${seed}`,
      max_tokens: 768,
      temperature: 0.7,
      top_p: 0.9,
      top_k: 40,
    };
    return hasLmStudioNode() ? { graph: buildLmStudioChatPrompt(req) } : { httpFallback: req };
  }
  return { graph: buildExpandPrompt(seed, c) };
}

/** Queue a prompt expansion job. Can be called repeatedly while other jobs or renders are running. */
export async function expand(): Promise<void> {
  const seed = useExpand.getState().seed.trim();
  if (!seed) return;
  let c: Captioner;
  try {
    c = currentExpander();
  } catch (e) {
    useExpand.setState({ status: 'error', error: e instanceof Error ? e.message : String(e) });
    return;
  }

  const id = newId(8);
  const now = Date.now();
  const job: ExpandJob = {
    id,
    seed,
    model: c.clip_name,
    status: 'queued',
    queuedAt: now,
  };
  useExpand.setState((s) => ({
    status: 'queued',
    error: '',
    startedAt: now,
    activeJobId: id,
    queue: [job, ...s.queue].slice(0, MAX_EXPAND_HISTORY),
  }));

  try {
    await queueTextWork({
      ...buildExpandWork(seed, c),
      kind: 'expand',
      onPromptId: (promptId) => patchExpandJob(id, { promptId }),
      onStart: () => {
        const startedAt = Date.now();
        patchExpandJob(id, { status: 'running', startedAt });
        if (useExpand.getState().activeJobId === id) {
          useExpand.setState({ status: 'running', startedAt, error: '' });
        }
      },
      onFinish: (status, info) => {
        const cleaned = info.text ? capWords(cleanExpansion(info.text)) : '';
        const err = info.error || (status === 'done' && !cleaned ? 'The model returned no text.' : status === 'interrupted' ? 'Interrupted' : '');
        const finalStatus: TextWorkStatus = status === 'done' && !cleaned ? 'error' : status;
        patchExpandJob(id, { status: finalStatus, result: cleaned || undefined, error: err || undefined });
        if (useExpand.getState().activeJobId === id) {
          useExpand.setState(
            finalStatus === 'done'
              ? { result: cleaned, status: 'done', error: '' }
              : { status: finalStatus, error: err },
          );
        }
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    patchExpandJob(id, { status: 'error', error: msg });
    if (useExpand.getState().activeJobId === id) {
      useExpand.setState({ status: 'error', error: msg });
    }
  }
}

export async function cancelExpandJob(id: string): Promise<void> {
  const job = useExpand.getState().queue.find((j) => j.id === id);
  if (!job) return;
  if ((job.status === 'queued' || job.status === 'running') && job.promptId) {
    await cancelJob(job.promptId);
  } else {
    useExpand.setState((s) => ({
      queue: s.queue.filter((j) => j.id !== id),
      ...(s.activeJobId === id ? { activeJobId: null } : {}),
    }));
  }
}

export function selectExpandJob(id: string): void {
  const job = useExpand.getState().queue.find((j) => j.id === id);
  if (!job) return;
  useExpand.setState({
    activeJobId: id,
    seed: job.seed,
    status: job.status,
    startedAt: job.startedAt ?? job.queuedAt,
    error: job.error ?? '',
    ...(job.result !== undefined ? { result: job.result } : {}),
  });
}

export function clearExpandQueue(): void {
  useExpand.setState((s) => ({
    queue: s.queue.filter((j) => j.status === 'queued' || j.status === 'running'),
  }));
}
