/**
 * Prompt expander: a short seed becomes one Krea 2 prompt, written by the selected
 * prompt model (installed Qwen3.5 9B or mradermacher's Qwen3.8 27B via LM Studio).
 * Output is capped at ~250 words: past ~350 words Krea 2 in ComfyUI breaks or degrades (ComfyUI #14782).
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ApiPrompt } from '@/types/comfy';
import { type Captioner, currentExpander, isQwen38, runQwen38Chat, runText } from './interrogate';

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

interface ExpandState {
  seed: string;
  result: string;
  status: 'idle' | 'running' | 'done' | 'error';
  error: string;
  startedAt: number;
}

export const useExpand = create<ExpandState>()(
  persist((): ExpandState => ({ seed: '', result: '', status: 'idle', error: '', startedAt: 0 }), {
    name: 'comfy-studio-expand',
    partialize: (s) => ({ seed: s.seed, result: s.result }),
  }),
);

export async function expand(): Promise<void> {
  const seed = useExpand.getState().seed.trim();
  if (!seed) return;
  const startedAt = Date.now();
  useExpand.setState({ status: 'running', error: '', startedAt });
  try {
    const c = currentExpander();
    const raw = isQwen38(c.clip_name)
      ? await runQwen38Chat({
          system: systemPrompt(),
          prompt: `Seed:\n${seed}`,
          max_tokens: 768,
          temperature: 0.7,
          top_p: 0.9,
          top_k: 40,
        })
      : await runText((cap) => buildExpandPrompt(seed, cap), c);
    const result = capWords(cleanExpansion(raw));
    if (useExpand.getState().startedAt !== startedAt) return;
    if (!result) throw new Error('The model returned no text.');
    useExpand.setState({ result, status: 'done' });
  } catch (e) {
    if (useExpand.getState().startedAt === startedAt) useExpand.setState({ status: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}
