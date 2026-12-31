import type { H3Settings, Krea2Settings, ProfileId, SamplingParams } from '@/types/comfy';

export interface Preset {
  id: string;
  profile: ProfileId;
  label: string;
  description: string;
  /** Short badge pills shown on the preset card (e.g. "~19 s", "4 MP", "SR 2x"). */
  tags?: string[];
  sampling?: Partial<SamplingParams>;
  krea2?: Partial<Krea2Settings>;
  h3?: Partial<H3Settings>;
  /** target size; the current aspect ratio is kept */
  megapixels?: number;
  builtin?: boolean;
}

/** Defaults known to run on this install; resolved against /object_info at startup. */
export const DEFAULT_MODELS = {
  krea2: {
    unet: 'KREA2\\krea2Lustgpt_v10_int8.safetensors',
    textEncoder: 'qwen3vl_4b_uncensored_int8_convrot.safetensors',
    vae: 'krea2RealVae_v10.safetensors',
    turboLora: 'NEW\\krea2_turbo_4step_rank_64_lora_latest.safetensors',
  },
  h3: {
    unet: 'h3\\FineView-MMh3image-int8-pruned-ComfyMCP.safetensors',
    textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
    vae: 'p-h3-image_vae_int8_convrot.safetensors',
    videoVae: 'minimax_h3_video_vae_int8_convrot.safetensors',
  },
  kandinsky: {
    srModel: 'kandinsky-sr\\kandinsky_image_sr_2.0_int8_convrot.safetensors',
    srVae: 'ae.safetensors',
  },
} as const;

// Krea 2 / H3 / Kandinsky SR picks come from live RTX 3090 benchmarks (warm models, 3:4 editorial portrait):
// see the "Comfy Studio — Kandinsky ImageSR 2.0 vs SeedVR2 Benchmark" report artifact.
export const BUILTIN_PRESETS: Preset[] = [
  {
    id: 'k2-turbo-8',
    profile: 'krea2',
    label: 'Default · Turbo 8',
    description: 'Best speed/realism balance. Pair with Canvas Upscale (SeedVR2 +4 s or Kandinsky SR) for keepers.',
    tags: ['~15 s', '2 MP', '8 st'],
    sampling: { steps: 8, cfg: 1, sampler: 'er_sde', scheduler: 'simple', shift: 0, kitchenAttention: true },
    krea2: { variant: 'turbo', turboLora: '' },
    megapixels: 2,
  },
  {
    id: 'k2-turbo-4-lora',
    profile: 'krea2',
    label: 'Fast drafts · 4-step LoRA',
    description: 'A third faster via the 4-step distill LoRA; slightly rougher. Best for rapid prompt iteration.',
    tags: ['~10 s', '2 MP', '4 st'],
    sampling: { steps: 4, cfg: 1, sampler: 'er_sde', scheduler: 'simple', shift: 0, kitchenAttention: true },
    krea2: { variant: 'turbo', turboLora: DEFAULT_MODELS.krea2.turboLora, turboLoraStrength: 1 },
    megapixels: 2,
  },
  {
    id: 'k2-raw-quality',
    profile: 'krea2',
    label: 'RAW · Quality',
    description: 'Real negative prompt, cfg 4, 32 steps. For base (non-distilled) checkpoints; keeps current size.',
    tags: ['32 st', 'CFG 4', 'RAW'],
    sampling: { steps: 32, cfg: 4, sampler: 'dpmpp_2m', scheduler: 'sgm_uniform', shift: 0, kitchenAttention: true },
    krea2: { variant: 'raw', turboLora: '' },
  },
  {
    id: 'h3-image',
    profile: 'h3',
    label: 'Editorial · 4 MP',
    description: 'Fast film look and strong framing without extra stages. Ideal for iterating compositions.',
    tags: ['~11 s', '4 MP', 'H3'],
    sampling: { steps: 6, cfg: 1, sampler: 'sa_solver', scheduler: 'sgm_uniform', shift: 0, kitchenAttention: false },
    h3: { refine: false, kandinskySr: false },
    megapixels: 4,
  },
  {
    id: 'h3-ref-sr-4mp',
    profile: 'h3',
    label: 'RefMod / Ref Crisp 4 MP · SR 2x',
    description: 'Direct H3 RefMod/reference + Kandinsky 2x SR (no Krea 2 repaint, zero face drift). Best for likenesses.',
    tags: ['~26 s', '4 MP', 'H3', 'SR 2x · c5'],
    sampling: { steps: 6, cfg: 1, sampler: 'sa_solver', scheduler: 'sgm_uniform', shift: 0, kitchenAttention: false },
    h3: { refine: false, kandinskySr: true, srScale: '2x', srCreativity: 5, downsizeEnabled: true, downsizeMp: 4 },
    megapixels: 4,
  },
  {
    id: 'h3-ref-sr-16mp',
    profile: 'h3',
    label: 'RefMod Master 16 MP · SR 2x',
    description: 'Direct H3 RefMod + native 16 MP Kandinsky 2x at creativity 4 — zero Krea 2 drift, print-grade detail.',
    tags: ['~26 s', '16 MP', 'H3', 'SR 2x · c4'],
    sampling: { steps: 6, cfg: 1, sampler: 'sa_solver', scheduler: 'sgm_uniform', shift: 0, kitchenAttention: false },
    h3: { refine: false, kandinskySr: true, srScale: '2x', srCreativity: 4, downsizeEnabled: false },
    megapixels: 4,
  },
  {
    id: 'h3-k2-best',
    profile: 'h3',
    label: 'Keeper · H3 → Krea 2',
    description: 'H3 framing refined with Krea 2 skin and detail (0.5 denoise, 4 steps). Everyday keepers.',
    tags: ['~31 s', '4 MP', 'H3 → K2'],
    sampling: { steps: 6, cfg: 1, sampler: 'sa_solver', scheduler: 'sgm_uniform', shift: 0, kitchenAttention: false },
    h3: { refine: true, refineDenoise: 0.5, refineSteps: 4, refineScale: 1, kandinskySr: false },
    megapixels: 4,
  },
  {
    id: 'h3-k2-sr-4mp',
    profile: 'h3',
    label: 'Crisp 4 MP · Kandinsky 2x',
    description: 'Benchmark winner: native 4→16 MP supersampling (2.47× sharper), downsized cleanly to 4 MP.',
    tags: ['~55 s', '4 MP', 'SR 2x · c6'],
    sampling: { steps: 6, cfg: 1, sampler: 'sa_solver', scheduler: 'sgm_uniform', shift: 0, kitchenAttention: false },
    h3: { refine: true, refineDenoise: 0.5, refineSteps: 4, refineScale: 1, kandinskySr: true, srScale: '2x', srCreativity: 6, downsizeEnabled: true, downsizeMp: 4 },
    megapixels: 4,
  },
  {
    id: 'h3-k2-sr-16mp',
    profile: 'h3',
    label: 'Master 16 MP · Kandinsky 2x',
    description: 'Native 16 MP print-grade output at creativity 4 — lifelike 1:1 skin pores with zero over-etching.',
    tags: ['~55 s', '16 MP', 'SR 2x · c4'],
    sampling: { steps: 6, cfg: 1, sampler: 'sa_solver', scheduler: 'sgm_uniform', shift: 0, kitchenAttention: false },
    h3: { refine: true, refineDenoise: 0.5, refineSteps: 4, refineScale: 1, kandinskySr: true, srScale: '2x', srCreativity: 4, downsizeEnabled: false },
    megapixels: 4,
  },
].map((p) => ({ ...p, builtin: true })) as Preset[];
