/**
 * Prompt expander: turns a short seed into a full prompt tailored to the active engine:
 *  - Krea 2      : concise cinematography paragraph capped at ~250 words (ComfyUI #14782).
 *  - H3 T2I      : MiniMax H3 Image text-to-image skill (scene geometry, camera-relative orientation,
 *                  readable hands/expressions, exact quoted text, positive constraints).
 *  - H3 Ref/Edit : MiniMax H3 Image 3-part reference prompting skill (<Picture N> -> <Subject N>
 *                  definitions, target overview + per-subject preservation clauses, changed/new delta only).
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ApiPrompt, H3ReferenceSlot, H3RefModSlot, ProfileId } from '@/types/comfy';
import { newId } from '@/lib/browser';
import { activeH3References, activeH3RefMods, refModTagsFor } from '@/lib/pipelines';
import { browserStorage, onHistoryPromptSync, useRuntime, useStudio } from '@/store/studio';
import { cancelJob, generate } from './generation';
import {
  buildLmStudioChatPrompt,
  type Captioner,
  currentCaptioner,
  hasLmStudioNode,
  isLmStudioModel,
  lmStudioModelName,
  queueTextWork,
  type Qwen38ChatRequest,
  type TextWorkStatus,
} from './interrogate';

export const MAX_WORDS = 250;
export const BREAK_WORDS = 350;
export const H3_MAX_WORDS = 420;
export const H3_BREAK_WORDS = 600;

export type ExpandMode = 'auto' | 'krea2' | 'h3-t2i' | 'h3-ref';
export type ResolvedExpandMode = 'krea2' | 'h3-t2i' | 'h3-ref';

export function resolveExpandMode(
  mode: ExpandMode,
  profile: ProfileId,
  activeRefCount: number,
  activeRefModCount = 0,
  refModBindTags = false,
): ResolvedExpandMode {
  // Krea 2 has no H3 reference conditioning or H3 T2I pipeline: never leak H3 expand modes while Krea 2 is selected
  if (profile === 'krea2') return 'krea2';
  if (mode === 'h3-t2i' || mode === 'h3-ref') return mode;
  return activeRefCount > 0 || (activeRefModCount > 0 && refModBindTags) ? 'h3-ref' : 'h3-t2i';
}

const KREA2_RULES =
  "Convert the user's seed into one polished natural-language image prompt that the text encoder can bind cleanly to the diffusion model. Preserve every explicit subject, object, relationship, count, name, written word, action, style request, composition constraint, and safety constraint from the seed. Use positive constraints: describe what must appear and how it should look, instead of writing negative-prompt fragments. Keep compact constraint phrases contiguous when possible, such as written text, counts, colors, named objects, and spatial terms; do not hide them by inserting extra adjectives inside the phrase. Build the prompt around semantic cinematography: clear visual hierarchy, foreground/midground/background relationships, lens and depth cues, lighting direction and quality, material texture, color palette, atmosphere, era, medium, and controlled style language. Prefer coherent sentences over tag soup, keyword stacks, markdown, analysis, or meta commentary. Never include camera body brands, prompt labels, alternatives, apologies, reasoning traces, assistant chatter, or negative prompt sections. Aim for roughly 180-250 words unless the user explicitly asks for a shorter or longer prompt. Return only the final image prompt as one self-contained paragraph.";

const H3_T2I_RULES =
  "Convert the user's seed into one rich, natural-language English caption for the MiniMax H3 Image model and its Qwen3-VL 32B text encoder. Preserve every hard fact from the seed: named people or entities, exact subject count, left/right/top/bottom order, style, medium, and exact visible wording wrapped in double quotes (stating where the text sits and how it is rendered). Solve scene geometry before pose detail: establish one clear camera viewpoint first, place subjects explicitly at screen-left, center, or screen-right and foreground/midground/background depth, and state explicit camera-relative body orientation (front-facing, front three-quarter, left-facing profile, right-facing profile, back-facing) consistent with gaze, torso lean, and shadows. When hands, handshakes, grips, or facial expressions are central, choose readable medium or waist-up framing, state exact hand/limb contact, and describe concrete visible facial cues (crinkled eyes, raised cheeks, open laugh, sideways glance) instead of vague emotion labels. Ground realism with directional lighting, shadows, skin/fabric/material textures, depth of field, and atmosphere using positive constraints only (H3 runs at CFG 1 with zeroed negatives). Never output markdown, headings, bullets, JSON, prompt labels, negative prompts, or meta commentary. Aim for roughly 180-320 words and return only the final prompt as one continuous plain-text paragraph.";

const H3_REF_RULES =
  "You are a MiniMax H3 Image multi-reference and image-editing prompt specialist. Rewrite the user's short request into one continuous plain-text English paragraph following MiniMax H3 Image's three-part reference structure, with NO headings, NO labels like 'Part 1' or 'Section 1', NO bullets, NO markdown, NO JSON, NO backticks around tags, and NO negative prompt section. Write the three logical parts seamlessly in order: (1) Natural Reference Element Identification: assign <Subject 1>, <Subject 2>, ... only to source-derived elements from the active reference inputs that remain visible or transfer a property in the target image, defining each naturally with its exact provided tag (<Picture N> or <Video N>, for example, 'The man in <Picture 1> is <Subject 1>. The woman in <Video 1> is <Subject 2>.'). Never use ranges or vague phrases like 'the reference images' or 'all inputs'. Target-only new backgrounds or newly added objects get no <Subject N>. (2) Target Overview and Independent Relationships: write one natural sentence starting with 'The target image' that describes the overall intended scene using the <Subject N> tokens, then give EACH defined Subject its own separate preservation/change sentence (never merge multiple Subjects into one clause): use '<Subject N> is fully preserved.' only when the entire Subject is completely unchanged; use partially preserved when identity/hair/build remain while pose, expression, clothing, or lighting change; or state attribute transfer / weak reference when borrowing a color, garment, or style. (3) Changed and Newly Introduced Target Details Only: vividly describe only what changes or is newly introduced—explicit screen-left/screen-right placement, camera-relative body orientation (front-facing, front three-quarter, side profile), readable waist-up/medium framing when faces or hands matter, exact hand/limb contact, concrete visible expression cues (eyes crinkled, head tilted back, open natural laugh, amused half-smile, gaze direction), clothing, setting, lighting direction, shadows, materials, depth of field, and seamless integration. Strict non-repetition: never visually re-describe a fully preserved Subject after its clause (use bare <Subject N> only as a spatial anchor), and for partially preserved Subjects describe only their changed attributes. Preserve exact requested text in quotes. Aim for roughly 180-360 words and return only the final single-paragraph prompt.";

export const systemPrompt = (mode: ResolvedExpandMode = 'krea2') => {
  if (mode === 'h3-ref') return H3_REF_RULES;
  if (mode === 'h3-t2i') return H3_T2I_RULES;
  return `You are a prompt-only cinematography and visual-language specialist for the Krea 2 image model and its Qwen3-VL text encoder. ${KREA2_RULES}`;
};

export function formatExpandUserPrompt(
  seed: string,
  mode: ResolvedExpandMode,
  refs?: H3ReferenceSlot[],
  refMods?: H3RefModSlot[],
  refModBindTags = false,
): string {
  const activeRefs = activeH3References(refs);
  const activeMods = activeH3RefMods(refMods);

  if (mode === 'h3-t2i' && activeMods.length > 0 && !refModBindTags) {
    const names = activeMods.map((m) => m.label?.trim() || m.name.split('/').pop() || m.name).join(', ');
    return `Active H3 character RefMod(s) injected directly into DiT conditioning: ${names}. Do NOT write <Picture N> or <Video N> tags for them; describe the subject naturally in the scene so the RefMod supplies their exact facial identity.\n\nSeed:\n${seed}`;
  }

  if (mode !== 'h3-ref') return `Seed:\n${seed}`;

  const lines: string[] = [];
  activeRefs.forEach((slot, idx) => {
    const label = slot.label?.trim();
    const file = slot.image.filename;
    lines.push(`- <Picture ${idx + 1}>: ${label ? `${label} (file: ${file})` : file}`);
  });
  if (activeMods.length > 0 && refModBindTags && activeRefs.length === 0) {
    const tags = refModTagsFor(activeMods, 0);
    activeMods.forEach((mod) => {
      const tag = tags.get(mod.id) ?? '<Video 1>';
      const label = mod.label?.trim() || mod.name.split('/').pop() || mod.name;
      lines.push(`- ${tag}: ${label} (RefMod: ${mod.name})`);
    });
  }

  if (lines.length === 0) {
    return `Active reference images: none pre-attached (assume <Picture 1>, <Picture 2>, ... as implied by the request).\n\nSeed:\n${seed}`;
  }
  return `Active reference inputs in studio (use these exact tags):\n${lines.join('\n')}\n\nSeed:\n${seed}`;
}

export const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** If a prompt-rewriter LLM returned a JSON object like {"expanded_caption": "..."}, extract the caption cleanly. */
function unwrapJsonCaption(text: string): string {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return text;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.expanded_caption === 'string' && parsed.expanded_caption.trim()) {
      return parsed.expanded_caption;
    }
    if (typeof parsed.prompt === 'string' && parsed.prompt.trim()) {
      return parsed.prompt;
    }
  } catch {
    // not valid JSON; treat as plain text
  }
  return text;
}

/** Outside quotes only: quoted text is wording for the image, where "*24*" or "#1" may be meant. */
const stripMarkdown = (text: string) =>
  text
    .split(/(["“][^"“”]*["”])/)
    .map((part, i) => (i % 2 ? part : part.replace(/^\s*#+\s+/gm, '').replace(/[*`]+|(?<!\w)_+|_+(?!\w)/g, '')))
    .join('');

/** Quotes around the whole text; not `"OPEN" beside "CLOSED"`, whose second quote closes a word. */
const unquote = (text: string) => text.trim().replace(/^["“]((?:[^"“”]*|[^"“”]*\s["“].*))["”]$/s, '$1');

/** Strip thinking (also cut off, or without its opening tag), JSON wrappers, markdown, a "Prompt:" label, line breaks and wrapping quotes. */
export function cleanExpansion(text: string): string {
  const answer = text.replace(/^[\s\S]*<\/think>/, '').replace(/<think>[\s\S]*$/, '').trim();
  const body = unwrapJsonCaption(answer).replace(/^[\s*_#`]*(final\s+)?(image\s+)?prompt\s*:[\s*_`]*/i, '');
  return unquote(stripMarkdown(unquote(body))).replace(/\s*\n+\s*/g, ' ').trim();
}

/** Cut to `max` words, ending on a sentence when one ends past the halfway point. */
export function capWords(text: string, max = MAX_WORDS): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= max) return text;
  const head = words.slice(0, max).join(' ');
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '), head.endsWith('.') ? head.length - 1 : -1);
  return end > head.length / 2 ? head.slice(0, end + 1) : `${head.replace(/[,;:\s]+$/, '')}.`;
}

export function buildExpandPrompt(
  seed: string,
  captioner: Captioner,
  opts: { mode?: ResolvedExpandMode; refs?: H3ReferenceSlot[]; refMods?: H3RefModSlot[]; refModBindTags?: boolean } = {},
): ApiPrompt {
  const mode = opts.mode ?? 'krea2';
  return {
    clip: { class_type: 'CLIPLoader', inputs: { ...captioner, device: 'default' } },
    gen: {
      class_type: 'TextGenerate',
      inputs: {
        clip: ['clip', 0],
        prompt: `${systemPrompt(mode)}\n\n${formatExpandUserPrompt(seed, mode, opts.refs, opts.refMods, opts.refModBindTags)}`,
        max_length: mode === 'krea2' ? 512 : 768,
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
  mode?: ResolvedExpandMode;
  status: TextWorkStatus;
  result?: string;
  error?: string;
  queuedAt: number;
  startedAt?: number;
}

interface ExpandState {
  seed: string;
  /** Last Composer prompt automatically pre-filled into `seed`, so opening Expand refreshes cleanly without overwriting manual edits. */
  lastSyncedPrompt: string;
  result: string;
  mode: ExpandMode;
  autoGenerate: boolean;
  status: 'idle' | TextWorkStatus;
  error: string;
  startedAt: number;
  queue: ExpandJob[];
  activeJobId: string | null;
}

export const useExpand = create<ExpandState>()(
  persist(
    (): ExpandState => ({
      seed: '',
      lastSyncedPrompt: '',
      result: '',
      mode: 'auto',
      autoGenerate: false,
      status: 'idle',
      error: '',
      startedAt: 0,
      queue: [],
      activeJobId: null,
    }),
    {
      name: 'comfy-studio-expand',
      storage: browserStorage,
      partialize: (s) => ({ seed: s.seed, result: s.result, mode: s.mode, autoGenerate: s.autoGenerate }),
    },
  ),
);

onHistoryPromptSync((prompt) => useExpand.setState({ seed: prompt, lastSyncedPrompt: prompt }));

const MAX_EXPAND_HISTORY = 24;

function patchExpandJob(id: string, patch: Partial<ExpandJob>) {
  useExpand.setState((s) => ({
    queue: s.queue.map((j) => (j.id === id ? { ...j, ...patch } : j)),
  }));
}

function buildExpandWork(
  seed: string,
  c: Captioner,
  mode: ResolvedExpandMode,
  refs?: H3ReferenceSlot[],
  refMods?: H3RefModSlot[],
  refModBindTags = false,
): { graph?: ApiPrompt; httpFallback?: Qwen38ChatRequest } {
  if (isLmStudioModel(c.clip_name)) {
    const req: Qwen38ChatRequest = {
      model: lmStudioModelName(c.clip_name),
      system: systemPrompt(mode),
      prompt: formatExpandUserPrompt(seed, mode, refs, refMods, refModBindTags),
      max_tokens: mode === 'krea2' ? 768 : 1024,
      temperature: 0.7,
      top_p: 0.9,
      top_k: 40,
    };
    return hasLmStudioNode() ? { graph: buildLmStudioChatPrompt(req) } : { httpFallback: req };
  }
  return { graph: buildExpandPrompt(seed, c, { mode, refs, refMods, refModBindTags }) };
}

/** Queue a prompt expansion job. Can be called repeatedly while other jobs or renders are running. */
export async function expand(): Promise<void> {
  const { seed: rawSeed, mode } = useExpand.getState();
  const seed = rawSeed.trim();
  if (!seed) return;
  let c: Captioner;
  try {
    c = currentCaptioner();
  } catch (e) {
    useExpand.setState({ status: 'error', error: e instanceof Error ? e.message : String(e) });
    return;
  }

  const studio = useStudio.getState();
  const refs = activeH3References(studio.h3.references);
  const refMods = activeH3RefMods(studio.h3.refMods);
  const refModBindTags = Boolean(studio.h3.refModBindTags) && refs.length === 0;
  const resolved = resolveExpandMode(mode, studio.profile, refs.length, refMods.length, refModBindTags);
  const wordCap = resolved === 'krea2' ? MAX_WORDS : H3_MAX_WORDS;

  const id = newId(8);
  const now = Date.now();
  const job: ExpandJob = {
    id,
    seed,
    model: c.clip_name,
    mode: resolved,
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
      ...buildExpandWork(seed, c, resolved, refs, refMods, refModBindTags),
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
        const cleaned = info.text ? capWords(cleanExpansion(info.text), wordCap) : '';
        const err = info.error || (status === 'done' && !cleaned ? 'The model returned no text.' : status === 'interrupted' ? 'Interrupted' : '');
        const finalStatus: TextWorkStatus = status === 'done' && !cleaned ? 'error' : status;
        patchExpandJob(id, { status: finalStatus, result: cleaned || undefined, error: err || undefined });
        const isActive = useExpand.getState().activeJobId === id;
        if (isActive) {
          useExpand.setState(
            finalStatus === 'done'
              ? { result: cleaned, status: 'done', error: '' }
              : { status: finalStatus, error: err },
          );
        }
        if (finalStatus === 'done' && cleaned && isActive && useExpand.getState().autoGenerate) {
          useStudio.getState().setPrompt('positive', cleaned);
          useExpand.setState({ lastSyncedPrompt: cleaned });
          useRuntime.getState().notify('info', 'Expanded prompt → Generating…');
          void generate(1);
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
