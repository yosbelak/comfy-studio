import type { H3Settings, Krea2Settings, ProfileId, SamplingParams } from '@/types/comfy';

export interface Preset {
  id: string;
  profile: ProfileId;
  label: string;
  description: string;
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
    unet: 'KREA2\\finepornV5INT8FP8_v5INT8.safetensors',
    textEncoder: 'qwen3vl_4b_uncensored_int8_convrot.safetensors',
    vae: 'krea2RealVae_v10.safetensors',
    turboLora: 'NEW\\krea2_turbo_4step_rank_64_lora_latest.safetensors',
  },
  h3: {
    unet: 'h3\\minimax_h3_image_pruned_int8_convrot.safetensors',
    textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
    vae: 'p-h3-image_vae_int8_convrot.safetensors',
  },
} as const;

// Krea 2 / H3 picks come from the 2026-11-25 settings benchmark on the RTX 3090 (ComfyUI exec
// times, models warm, fresh prompt): see the "Studio Render Bench" artifact.
export const BUILTIN_PRESETS: Preset[] = [
  {
    id: 'k2-turbo-8',
    profile: 'krea2',
    label: 'Default · Turbo 8 · 2 MP',
    description: 'Best balance of speed and realism, ~15 s. For a high-res keeper press Upscale after: SeedVR2 adds ~9 s, ends at about 2160×2900 and is sharper than a native 4 MP render.',
    sampling: { steps: 8, cfg: 1, sampler: 'er_sde', scheduler: 'simple', shift: 0, kitchenAttention: true },
    krea2: { variant: 'turbo', turboLora: '' },
    megapixels: 2,
  },
  {
    id: 'k2-turbo-4-lora',
    profile: 'krea2',
    label: 'Fast drafts · 4-step LoRA · 2 MP',
    description: 'A third faster than 8 steps (~10 s), slightly rougher. For iterating on a prompt.',
    sampling: { steps: 4, cfg: 1, sampler: 'er_sde', scheduler: 'simple', shift: 0, kitchenAttention: true },
    krea2: { variant: 'turbo', turboLora: DEFAULT_MODELS.krea2.turboLora, turboLoraStrength: 1 },
    megapixels: 2,
  },
  {
    id: 'k2-raw-quality',
    profile: 'krea2',
    label: 'RAW · quality',
    description: 'Real negative prompt, cfg 4, 32 steps. For base (non-distilled) checkpoints.',
    sampling: { steps: 32, cfg: 4, sampler: 'dpmpp_2m', scheduler: 'sgm_uniform', shift: 0, kitchenAttention: true },
    krea2: { variant: 'raw', turboLora: '' },
  },
  {
    id: 'h3-image',
    profile: 'h3',
    label: 'Editorial · 4 MP',
    description: 'Film look and the best framing, ~19 s: faster than Krea 2 at 4 MP. 1–2 MP saves little and looks worse.',
    sampling: { steps: 6, cfg: 1, sampler: 'sa_solver', scheduler: 'sgm_uniform', shift: 0, kitchenAttention: false },
    h3: { refine: false },
    megapixels: 4,
  },
  {
    id: 'h3-k2-best',
    profile: 'h3',
    label: 'Best look · 4 MP + Krea 2 refine',
    description: 'H3 framing with Krea 2 skin and detail (0.5, 4 steps), ~40 s. For keepers, not for iterating.',
    sampling: { steps: 6, cfg: 1, sampler: 'sa_solver', scheduler: 'sgm_uniform', shift: 0, kitchenAttention: false },
    h3: { refine: true, refineDenoise: 0.5, refineSteps: 4, refineScale: 1 },
    megapixels: 4,
  },
].map((p) => ({ ...p, builtin: true })) as Preset[];
