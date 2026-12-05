/**
 * Profile templates + the full build pipeline (GenerationRequest -> ApiPrompt).
 *
 * Templates mirror graphs that run on this install (ComfyUI 0.43):
 *   Krea 2 : UNETLoader -> CLIPLoader(type krea2) -> EmptyLatentImage -> KSampler (er_sde/simple)
 *            Turbo uses ConditioningZeroOut as the negative (cfg 1), RAW encodes a real negative.
 *   H3 Img : UNETLoader -> CLIPLoader(type minimax, Qwen3-VL 32B) + H3 image VAE -> MiniMaxH3ImageConditioning
 *            (prompt + size, gives positive and the latent) -> ConditioningZeroOut negative -> KSampler cfg 1.
 *   H3 can end in a Krea 2 refine pass (img2img over the decoded image), see buildPrompt.
 */
import type { ApiPrompt, GenerationRequest, ImageRef, Krea2Style, LoraSlot, RefineSettings } from '@/types/comfy';
import { detectAnchors, insertBefore, setInputs, spliceLoraChain, validateGraph, type GraphIssue } from './workflowMutator';

export const KREA2_STYLES: Record<Krea2Style, { label: string; suffix: string }> = {
  cinematic: { label: 'Cinematic', suffix: 'cinematic film still, anamorphic lens, shallow depth of field, motivated lighting, rich colour grade' },
  editorial: { label: 'Editorial', suffix: 'editorial fashion photograph, magazine cover lighting, crisp detail, styled wardrobe, clean composition' },
  gritty_film: { label: 'Gritty film', suffix: 'gritty 35mm film photo, visible grain, pushed exposure, harsh flash, imperfect framing' },
  minimal_studio: { label: 'Minimal studio', suffix: 'minimal studio shot, seamless backdrop, soft key light, negative space, muted palette' },
};

/** The first-stage engine's Krea 2 refine settings, or null when refine is off (or the engine has none). */
export function refineOf(r: Pick<GenerationRequest, 'profile' | 'h3'>): RefineSettings | null {
  return r.profile === 'h3' && r.h3.refine ? r.h3 : null;
}

export function profileBadge(req: Pick<GenerationRequest, 'profile' | 'krea2' | 'h3' | 'img2img'>): string {
  if (req.profile === 'krea2') return req.img2img ? 'K2-I2I' : req.krea2.variant === 'turbo' ? 'K2-TURBO' : 'K2-RAW';
  return refineOf(req) ? 'H3-K2' : 'H3-IMG';
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ----------------------------------------------------------------- templates

function krea2Template(r: GenerationRequest): ApiPrompt {
  const k = r.krea2;
  const turbo = k.variant === 'turbo';
  return {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: k.unet, weight_dtype: 'default' }, _meta: { title: 'studio:loader' } },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: k.textEncoder, type: 'krea2', device: 'default' }, _meta: { title: 'Krea 2 text encoder' } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: k.vae }, _meta: { title: 'Krea 2 VAE' } },
    pos: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['clip', 0] }, _meta: { title: 'studio:positive' } },
    neg: turbo
      ? { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['pos', 0] }, _meta: { title: 'studio:negative (zero, turbo)' } }
      : { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['clip', 0] }, _meta: { title: 'studio:negative' } },
    latent: { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 }, _meta: { title: 'studio:latent' } },
    sampler: {
      class_type: 'KSampler',
      inputs: { model: ['unet', 0], positive: ['pos', 0], negative: ['neg', 0], latent_image: ['latent', 0], seed: 0, steps: 8, cfg: 1, sampler_name: 'er_sde', scheduler: 'simple', denoise: 1 },
      _meta: { title: 'studio:sampler' },
    },
    decode: { class_type: 'VAEDecode', inputs: { samples: ['sampler', 0], vae: ['vae', 0] }, _meta: { title: 'studio:decode' } },
    save: { class_type: 'SaveImage', inputs: { images: ['decode', 0], filename_prefix: 'studio' }, _meta: { title: 'studio:save' } },
  };
}

/** Prompt and size are set on the conditioning node in buildPrompt; the latent is repeated for batches. */
function h3Template(r: GenerationRequest): ApiPrompt {
  const h = r.h3;
  return {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: h.unet, weight_dtype: 'default' }, _meta: { title: 'studio:loader' } },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: h.textEncoder, type: 'minimax', device: 'default' }, _meta: { title: 'H3 text encoder (Qwen3-VL 32B)' } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: h.vae }, _meta: { title: 'H3 image VAE' } },
    pos: { class_type: 'MiniMaxH3ImageConditioning', inputs: { clip: ['clip', 0], vae: ['vae', 0], prompt: '', width: 2048, height: 2048 }, _meta: { title: 'studio:positive' } },
    neg: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['pos', 0] }, _meta: { title: 'studio:negative (zero)' } },
    latent: { class_type: 'RepeatLatentBatch', inputs: { samples: ['pos', 1], amount: 1 }, _meta: { title: 'studio:latent' } },
    sampler: {
      class_type: 'KSampler',
      inputs: { model: ['unet', 0], positive: ['pos', 0], negative: ['neg', 0], latent_image: ['latent', 0], seed: 0, steps: 6, cfg: 1, sampler_name: 'sa_solver', scheduler: 'sgm_uniform', denoise: 1 },
      _meta: { title: 'studio:sampler' },
    },
    decode: { class_type: 'VAEDecode', inputs: { samples: ['sampler', 0], vae: ['vae', 0] }, _meta: { title: 'studio:decode' } },
    save: { class_type: 'SaveImage', inputs: { images: ['decode', 0], filename_prefix: 'studio' }, _meta: { title: 'studio:save' } },
  };
}

// ------------------------------------------------------------------ pipeline

export function composePositive(r: GenerationRequest): string {
  const parts = [r.positive.trim()];
  // image-to-image: the auto caption describes the picture, the typed prompt adds to it
  if (r.profile === 'krea2' && r.img2img?.autoCaption && r.img2img.caption) parts.unshift(r.img2img.caption.trim());
  if (r.profile === 'krea2' && r.krea2.stylePreset) parts.push(KREA2_STYLES[r.krea2.stylePreset].suffix);
  return parts.filter(Boolean).join(', ');
}

/** LoRAs in final chain order, with architecture-specific distillation LoRAs prepended. */
export function effectiveLoras(r: GenerationRequest): LoraSlot[] {
  const pre: LoraSlot[] = [];
  if (r.profile === 'krea2' && r.krea2.variant === 'turbo' && r.krea2.turboLora)
    pre.push({ id: 'turbo', name: r.krea2.turboLora, strengthModel: r.krea2.turboLoraStrength, strengthClip: 0, enabled: true });
  // DiT LLM text encoders take no CLIP LoRA: force model-only there.
  return [...pre, ...r.loras.map((l) => ({ ...l, strengthClip: 0 }))];
}

export interface BuildResult {
  prompt: ApiPrompt;
  issues: GraphIssue[];
  seed: number;
}

export function buildPrompt(r: GenerationRequest, seed: number): BuildResult {
  // 1. template
  let g: ApiPrompt = r.profile === 'krea2' ? krea2Template(r) : h3Template(r);
  const a = detectAnchors(g);
  const s = r.sampling;

  // 2. core params
  g = setInputs(g, a.sampler, { seed, steps: s.steps, cfg: s.cfg, sampler_name: s.sampler, scheduler: s.scheduler });
  if (a.positive && 'text' in g[a.positive].inputs) g = setInputs(g, a.positive, { text: composePositive(r) });
  if (a.negative && 'text' in g[a.negative].inputs) g = setInputs(g, a.negative, { text: r.negative });
  if (a.latent && 'width' in g[a.latent].inputs) g = setInputs(g, a.latent, { width: s.width, height: s.height, batch_size: s.batch });
  if (r.profile === 'h3') {
    // the node takes sizes in steps of 32
    const s32 = (v: number) => Math.max(32, Math.round(v / 32) * 32);
    g = setInputs(g, 'pos', { prompt: composePositive(r), width: s32(s.width), height: s32(s.height) });
    g = setInputs(g, 'latent', { amount: s.batch });
  }
  if (r.profile === 'krea2' && r.img2img?.image) {
    // image-to-image: the picture, scaled to the chosen size, replaces the empty latent
    const ref = r.img2img.image;
    g.i2i_load = { class_type: 'LoadImage', inputs: { image: `${ref.subfolder ? `${ref.subfolder}/` : ''}${ref.filename} [${ref.type}]` }, _meta: { title: 'Input image' } };
    g.i2i_scale = { class_type: 'ImageScale', inputs: { image: ['i2i_load', 0], upscale_method: 'lanczos', width: s.width, height: s.height, crop: 'center' }, _meta: { title: 'Scale input' } };
    g.i2i_enc = { class_type: 'VAEEncode', inputs: { pixels: ['i2i_scale', 0], vae: ['vae', 0] }, _meta: { title: 'Encode input' } };
    g.latent = { class_type: 'RepeatLatentBatch', inputs: { samples: ['i2i_enc', 0], amount: s.batch }, _meta: { title: 'studio:latent (input image)' } };
    g = setInputs(g, a.sampler, { denoise: r.img2img.denoise });
  }
  for (const [id, n] of Object.entries(g)) {
    if (n.class_type === 'SaveImage') g = setInputs(g, id, { filename_prefix: `${r.filenamePrefix || 'studio'}/${today()}/${profileBadge(r)}` });
  }

  // 3. model patches, inserted right before the sampler (first inserted ends up furthest upstream)
  let patchN = 0;
  const patch = (class_type: string, inputs: Record<string, any>, title: string) => {
    g = insertBefore(g, a.sampler, 'model', { class_type, inputs, _meta: { title } }, 'model', 0, `patch_${++patchN}`).graph;
  };
  if (s.shift > 0) patch('ModelSamplingAuraFlow', { shift: s.shift, sampling: 'flow' }, `Shift ${s.shift}`);
  if (s.kitchenAttention) patch('ModelAttentionBackend', { attention: 'comfy kitchen attention' }, 'Attention: comfy kitchen');

  // 4. LoRA chain right after the loader (the first stage keeps its own LoRAs; refine uses r.refineLoras)
  const refine = refineOf(r);
  g = spliceLoraChain(g, effectiveLoras(r), a.modelSource, a.clipSource).graph;

  // 4b. Optional SelfLiftAvatarImageSampler (2-stage low-res -> high-res lift; requires standard Euler)
  if (s.selfLift && s.steps >= 2) {
    const samp = g[a.sampler];
    const modelIn = samp.inputs.model;
    const posIn = samp.inputs.positive;
    const negIn = samp.inputs.negative;
    const latIn = samp.inputs.latent_image;
    const denoise = typeof samp.inputs.denoise === 'number' ? samp.inputs.denoise : 1;
    const transitionStep = Math.max(1, Math.min(s.steps - 1, Math.round(s.steps * 0.65)));
    g.sl_sampler = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' }, _meta: { title: 'SelfLift Euler' } };
    g.sl_sigmas = {
      class_type: 'BasicScheduler',
      inputs: { model: modelIn, scheduler: s.scheduler, steps: s.steps, denoise },
      _meta: { title: 'SelfLift sigmas' },
    };
    g[a.sampler] = {
      class_type: 'SelfLiftAvatarImageSampler',
      inputs: {
        low_res_model: modelIn,
        positive: posIn,
        negative: negIn,
        vae: ['vae', 0],
        latent_image: latIn,
        sampler: ['sl_sampler', 0],
        sigmas: ['sl_sigmas', 0],
        seed,
        cfg: s.cfg,
        transition_step: transitionStep,
        lowres_scale: Math.max(0.25, Math.min(1.0, s.selfLiftScale ?? 0.5)),
        rho: Math.max(0.0, Math.min(1.0, s.selfLiftRho ?? 0.3)),
        w_min: 0.5,
        w_max: 1.0,
        latent_upsample: 'nearest',
      },
      _meta: { title: 'studio:sampler (SelfLift)' },
    };
  }

  // 5. Krea 2 refine (as in the "H3 Image + Krea2 - ... Auto Prompting" workflows): the decoded
  // first-stage image, optionally scaled, is encoded with the Krea 2 VAE and run through the full Krea 2
  // graph (LoRAs, attention) at `refineDenoise`
  if (refine) {
    const width = snap16(s.width * refine.refineScale);
    const height = snap16(s.height * refine.refineScale);
    const k = buildPrompt(
      {
        ...r,
        profile: 'krea2',
        img2img: undefined,
        loras: r.refineLoras ?? [],
        krea2: { ...r.krea2, variant: 'turbo' },
        sampling: { ...s, width, height, steps: refine.refineSteps, cfg: 1, sampler: 'euler', scheduler: 'simple', shift: 0, kitchenAttention: true, selfLift: false },
      },
      seed,
    ).prompt;
    const { save: _firstSave, ...first } = g;
    g = { ...first, ...prefixGraph(k, 'k2_') };
    let pixels: [string, number] = ['decode', 0];
    if (refine.refineScale !== 1) {
      g.k2_scale = { class_type: 'ImageScale', inputs: { image: pixels, upscale_method: 'lanczos', width, height, crop: 'center' }, _meta: { title: `Scale ×${refine.refineScale} for Krea 2` } };
      pixels = ['k2_scale', 0];
    }
    g.k2_latent = { class_type: 'VAEEncode', inputs: { pixels, vae: ['k2_vae', 0] }, _meta: { title: 'Encode first stage for Krea 2' } };
    g = setInputs(g, 'k2_sampler', { denoise: refine.refineDenoise });
    g = setInputs(g, 'k2_save', { filename_prefix: `${r.filenamePrefix || 'studio'}/${today()}/${profileBadge(r)}` });
  }

  return { prompt: g, issues: validateGraph(g), seed };
}

const snap16 = (v: number) => Math.max(16, Math.round(v / 16) * 16);

/** Same graph with every node id (and every link to it) prefixed, so two graphs can be merged. */
function prefixGraph(g: ApiPrompt, p: string): ApiPrompt {
  const out: ApiPrompt = {};
  for (const [id, n] of Object.entries(g)) {
    const inputs = Object.fromEntries(Object.entries(n.inputs).map(([k, v]) => [k, Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number' ? [p + v[0], v[1]] : v]));
    out[p + id] = { ...n, inputs };
  }
  return out;
}

/** SeedVR2 7B sharp upscale of an existing output (same wiring as "Krea2 Max Res + SeedVR2 4K"). */
/** SeedVR2 DiT + VAE from the installed files (prefers the 7B sharp build), or null if missing. */
export function pickSeedVR2(unets: string[], vaes: string[]): { unet: string; vae: string } | null {
  const dits = unets.filter((n) => /seedvr2/i.test(n));
  const unet = dits.find((n) => /7b.*sharp/i.test(n)) ?? dits.find((n) => /7b/i.test(n)) ?? dits[0];
  const vae = vaes.find((n) => /seedvr2/i.test(n));
  return unet && vae ? { unet, vae } : null;
}

export function buildUpscalePrompt(ref: ImageRef, models: { unet: string; vae: string }, shortSide = 2160, prefix = 'studio'): ApiPrompt {
  const annotated = `${ref.subfolder ? `${ref.subfolder}/` : ''}${ref.filename} [${ref.type}]`;
  return {
    load: { class_type: 'LoadImage', inputs: { image: annotated }, _meta: { title: 'Source' } },
    resize: {
      class_type: 'ResizeImageMaskNode',
      inputs: { input: ['load', 0], resize_type: 'scale shorter dimension', 'resize_type.shorter_size': shortSide, scale_method: 'lanczos' },
    },
    pre: { class_type: 'SeedVR2Preprocess', inputs: { resized_images: ['resize', 0] } },
    unet: { class_type: 'UNETLoader', inputs: { unet_name: models.unet, weight_dtype: 'default' } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: models.vae } },
    enc: { class_type: 'VAEEncodeTiled', inputs: { pixels: ['pre', 0], vae: ['vae', 0], tile_size: 512, overlap: 128, temporal_size: 64, temporal_overlap: 8 } },
    cond: { class_type: 'SeedVR2Conditioning', inputs: { model: ['unet', 0], vae_conditioning: ['enc', 0] } },
    sampler: {
      class_type: 'KSampler',
      inputs: { model: ['unet', 0], positive: ['cond', 0], negative: ['cond', 1], latent_image: ['enc', 0], seed: 42, steps: 1, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 },
    },
    dec: { class_type: 'VAEDecodeTiled', inputs: { samples: ['sampler', 0], vae: ['vae', 0], tile_size: 512, overlap: 128, temporal_size: 64, temporal_overlap: 8 } },
    post: { class_type: 'SeedVR2PostProcessing', inputs: { images: ['dec', 0], original_resized_images: ['resize', 0], color_correction_method: 'lab' } },
    save: { class_type: 'SaveImage', inputs: { images: ['post', 0], filename_prefix: `${prefix}/${today()}/UPSCALE` } },
  };
}
