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
import type { ApiPrompt, GenerationRequest, H3ReferenceSlot, H3RefModSlot, ImageRef, Krea2Style, LoraSlot, RefineSettings } from '@/types/comfy';
import { DEFAULT_MODELS } from './presets';
import { engineSize, snap } from './text';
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

/** Active H3 multi-reference images in prompt order (<Picture 1>, <Picture 2>, ...). */
export function activeH3References(refs?: H3ReferenceSlot[]): H3ReferenceSlot[] {
  return (refs ?? []).filter((ref) => ref.enabled && !!ref.image?.filename);
}

/** Active saved H3 RefMods in loader order (up to 8 slots, visual-only for H3 Image). */
export function activeH3RefMods(mods?: H3RefModSlot[]): H3RefModSlot[] {
  return (mods ?? [])
    .filter((m) => m.enabled && !!m.name?.trim() && m.name !== '(none)' && m.strength > 0)
    .slice(0, 8);
}

/** Map each active RefMod slot id to its 1-based `<Video N>` or `<Picture N>` label (matching MiniMaxH3RefModTextEncode). */
export function refModTagsFor(mods?: H3RefModSlot[], photoRefCount = 0): Map<string, string> {
  const map = new Map<string, string>();
  let pic = photoRefCount;
  let vid = 0;
  for (const m of activeH3RefMods(mods)) {
    const isImage = m.kind === 'image';
    if (isImage) {
      pic += 1;
      map.set(m.id, `<Picture ${pic}>`);
    } else {
      vid += 1;
      map.set(m.id, `<Video ${vid}>`);
    }
  }
  return map;
}

export function profileBadge(req: Pick<GenerationRequest, 'profile' | 'krea2' | 'h3' | 'img2img' | 'kandinsky'>): string {
  if (req.profile === 'krea2') return req.img2img ? `K2-I2I${req.kandinsky ? '-SR' : ''}` : req.krea2.variant === 'turbo' ? 'K2-TURBO' : 'K2-RAW';
  const hasRefs = activeH3References(req.h3.references).length > 0;
  const hasMods = activeH3RefMods(req.h3.refMods).length > 0;
  const sr = req.h3.kandinskySr && req.h3.srModel && req.h3.srVae ? '-SR' : '';
  const k2 = refineOf(req) ? '-K2' : '';
  if (hasRefs && hasMods) return `H3-REF-MOD${k2}${sr}`;
  if (hasMods) return `H3-MOD${k2}${sr}`;
  if (hasRefs) return `H3-REF${k2}${sr}`;
  return refineOf(req) ? `H3-K2${sr}` : `H3-IMG${sr}`;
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
  // image-to-image: the image's caption always leads when present, and any typed prompt adds to it
  if (r.profile === 'krea2' && r.img2img?.caption?.trim()) parts.unshift(r.img2img.caption.trim());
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

const TILED_VAE_MP = 4.5;
const TILED_VAE_OPTS = { tile_size: 1024, overlap: 64, temporal_size: 64, temporal_overlap: 8 };

/**
 * Optimal Kandinsky SR input cap (MP) so 4x (16x pixels) / 2x (4x pixels) doesn't compute
 * 200+ MP (350+ tiles) just to downsize back to 4 MP.
 * - With downsize ON: targets min(24, max(downsizeMp * 4, 8)) MP (2x supersampled per axis).
 * - With downsize OFF: caps output around 24 MP (~30-36 tiles, ~15s on 3090).
 */
export function kandinskyInputCapMp(scale: '2x' | '4x', downsizeEnabled: boolean, downsizeMp: number): number {
  const factor2 = scale === '4x' ? 16 : 4;
  const targetOutMp = downsizeEnabled ? Math.min(24, Math.max(downsizeMp * 4, 8)) : 24;
  return Math.round((targetOutMp / factor2) * 100) / 100;
}

function setVaeDecode(g: ApiPrompt, id: string, samples: [string, number], vae: [string, number], pixelsCount: number, title: string): ApiPrompt {
  const tiled = pixelsCount > TILED_VAE_MP * 1048576;
  return {
    ...g,
    [id]: tiled
      ? { class_type: 'VAEDecodeTiled', inputs: { samples, vae, ...TILED_VAE_OPTS }, _meta: { title: `${title} (tiled)` } }
      : { class_type: 'VAEDecode', inputs: { samples, vae }, _meta: { title } },
  };
}

function setVaeEncode(g: ApiPrompt, id: string, pixels: [string, number], vae: [string, number], pixelsCount: number, title: string): ApiPrompt {
  const tiled = pixelsCount > TILED_VAE_MP * 1048576;
  return {
    ...g,
    [id]: tiled
      ? { class_type: 'VAEEncodeTiled', inputs: { pixels, vae, ...TILED_VAE_OPTS }, _meta: { title: `${title} (tiled)` } }
      : { class_type: 'VAEEncode', inputs: { pixels, vae }, _meta: { title } },
  };
}

export function buildPrompt(r: GenerationRequest, seed: number): BuildResult {
  // 1. template
  let g: ApiPrompt = r.profile === 'krea2' ? krea2Template(r) : h3Template(r);
  const a = detectAnchors(g);
  const s = engineSize(r.profile, r.sampling);

  // 2. core params
  g = setInputs(g, a.sampler, { seed, steps: s.steps, cfg: s.cfg, sampler_name: s.sampler, scheduler: s.scheduler });
  if (a.positive && 'text' in g[a.positive].inputs) g = setInputs(g, a.positive, { text: composePositive(r) });
  if (a.negative && 'text' in g[a.negative].inputs) g = setInputs(g, a.negative, { text: r.negative });
  if (a.latent && 'width' in g[a.latent].inputs) g = setInputs(g, a.latent, { width: s.width, height: s.height, batch_size: s.batch });
  if (r.profile === 'h3') {
    const refInputs: Record<string, [string, number]> = {};
    const refs = activeH3References(r.h3.references);
    const mods = activeH3RefMods(r.h3.refMods);
    const useTagBind = mods.length > 0 && Boolean(r.h3.refModBindTags) && refs.length === 0;
    refs.forEach((slot, idx) => {
      const id = `ref_${idx + 1}`;
      const ref = slot.image;
      const annotated = `${ref.subfolder ? `${ref.subfolder}/` : ''}${ref.filename} [${ref.type}]`;
      g[id] = { class_type: 'LoadImage', inputs: { image: annotated }, _meta: { title: `Reference ${idx + 1} (<Picture ${idx + 1}>)` } };
      refInputs[`images.image_${idx}`] = [id, 0];
    });
    g = setInputs(g, 'pos', { prompt: useTagBind ? '' : composePositive(r), width: s.width, height: s.height, ...refInputs });
    g = setInputs(g, 'latent', { amount: s.batch });

    if (mods.length > 0) {
      const retention = Math.min(1, Math.max(0, r.h3.refModRetention ?? 1.0));
      const loaderInputs: Record<string, string | number | boolean> = { show_info: false };
      for (let i = 1; i <= 8; i++) {
        const m = mods[i - 1];
        const slotStrength = m ? Math.min(1, Math.max(0, useTagBind ? m.strength * retention : m.strength)) : 1.0;
        loaderInputs[`mod_${i}`] = m ? m.name : '(none)';
        loaderInputs[`strength_${i}`] = Math.round(slotStrength * 1000) / 1000;
        // Tag-bound text encoding assigns 1 tag per loader entry, so keep copies=1 there to preserve 1:1 <Video N> numbering
        loaderInputs[`copies_${i}`] = m && !useTagBind ? Math.max(1, Math.min(10, Math.round(m.copies ?? 1))) : 1;
        // Strip any audio tracks from bundles/audio mods — MiniMaxH3ImageModel has no audio stream
        loaderInputs[`components_${i}`] = 'Visual';
        loaderInputs[`visual_strength_${i}`] = 1.0;
        loaderInputs[`audio_strength_${i}`] = 0.0;
      }
      g.refmods_loader = {
        class_type: 'MiniMaxH3RefModsLoader',
        inputs: loaderInputs,
        _meta: { title: `Load ${mods.length} RefMod${mods.length === 1 ? '' : 's'}` },
      };

      if (useTagBind) {
        g.refmods_vae = {
          class_type: 'VAELoader',
          inputs: { vae_name: r.h3.videoVae || DEFAULT_MODELS.h3.videoVae },
          _meta: { title: 'H3 video VAE (RefMod tags)' },
        };
        g.refmods_encode = {
          class_type: 'MiniMaxH3RefModTextEncode',
          inputs: {
            clip: ['clip', 0],
            mods: ['refmods_loader', 0],
            prompt: composePositive(r),
            reference_fps: 24.0,
            max_total_tokens: 0,
            vae: ['refmods_vae', 0],
          },
          _meta: { title: `Encode prompt + ${mods.length} RefMod tag${mods.length === 1 ? '' : 's'}` },
        };
        g = setInputs(g, a.sampler, { positive: ['refmods_encode', 0] });
        if (a.negative && g[a.negative]?.class_type === 'ConditioningZeroOut') {
          g = setInputs(g, a.negative, { conditioning: ['refmods_encode', 0] });
        }
      } else {
        g.refmods_apply = {
          class_type: 'MiniMaxH3RefModApply',
          inputs: {
            conditioning: ['pos', 0],
            mods: ['refmods_loader', 0],
            override: false,
            retention,
            curve_direction: 'constant',
            scramble_seed: -1,
            curve_shape: 'linear',
            curve_value: 1.0,
          },
          _meta: { title: `Apply ${mods.length} RefMod${mods.length === 1 ? '' : 's'}` },
        };
        g = setInputs(g, a.sampler, { positive: ['refmods_apply', 0] });
        if (a.negative && g[a.negative]?.class_type === 'ConditioningZeroOut') {
          g = setInputs(g, a.negative, { conditioning: ['refmods_apply', 0] });
        }
      }
    }
  }
  if (r.profile === 'krea2' && r.img2img?.image) {
    // image-to-image: the picture, scaled to the chosen size, replaces the empty latent
    const ref = r.img2img.image;
    g.i2i_load = { class_type: 'LoadImage', inputs: { image: `${ref.subfolder ? `${ref.subfolder}/` : ''}${ref.filename} [${ref.type}]` }, _meta: { title: 'Input image' } };
    g.i2i_scale = { class_type: 'ImageScale', inputs: { image: ['i2i_load', 0], upscale_method: 'lanczos', width: s.width, height: s.height, crop: 'center' }, _meta: { title: 'Scale input' } };
    g = setVaeEncode(g, 'i2i_enc', ['i2i_scale', 0], ['vae', 0], s.width * s.height, 'Encode input');
    g.latent = { class_type: 'RepeatLatentBatch', inputs: { samples: ['i2i_enc', 0], amount: s.batch }, _meta: { title: 'studio:latent (input image)' } };
    g = setInputs(g, a.sampler, { denoise: r.img2img.denoise });
  }
  if (s.width * s.height > TILED_VAE_MP * 1048576 && g.decode?.class_type === 'VAEDecode') {
    g = setVaeDecode(g, 'decode', g.decode.inputs.samples as [string, number], g.decode.inputs.vae as [string, number], s.width * s.height, 'studio:decode');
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

  // 5. Krea 2 refine (as in the "H3 Image + Krea2 - ... Auto Prompting" workflows): the decoded
  // first-stage image, optionally scaled, is encoded with the Krea 2 VAE and run through the full Krea 2
  // graph (LoRAs, attention) at `refineDenoise`
  if (refine) {
    const width = snap(s.width * refine.refineScale);
    const height = snap(s.height * refine.refineScale);
    const k = buildPrompt(
      {
        ...r,
        profile: 'krea2',
        img2img: undefined,
        loras: r.refineLoras ?? [],
        krea2: { ...r.krea2, variant: 'turbo' },
        sampling: { ...s, width, height, steps: refine.refineSteps, cfg: 1, sampler: 'euler', scheduler: 'simple', shift: 0, kitchenAttention: true },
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
    g = setVaeEncode(g, 'k2_latent', pixels, ['k2_vae', 0], width * height, 'Encode first stage for Krea 2');
    g = setInputs(g, 'k2_sampler', { denoise: refine.refineDenoise });
    g = setInputs(g, 'k2_save', { filename_prefix: `${r.filenamePrefix || 'studio'}/${today()}/${profileBadge(r)}` });
  }

  // 5b. Optional Kandinsky ImageSR 2.0 pass: on H3 (after Krea 2 refine if enabled, or after H3 decode), or a plain 2x
  // at the release's creativity after a Denoise run
  const sr = r.profile === 'h3' ? (r.h3.kandinskySr ? r.h3 : null) : r.kandinsky ? { srModel: r.kandinsky.model, srVae: r.kandinsky.vae, srScale: '2x' as const, srCreativity: 4, downsizeEnabled: false, downsizeMp: undefined } : null;
  if (sr?.srModel && sr.srVae) {
    const saveId = refine ? 'k2_save' : 'save';
    let srcImg = (g[saveId]?.inputs.images ?? [refine ? 'k2_decode' : 'decode', 0]) as [string, number];
    const scale = sr.srScale ?? '2x';
    const creativity = sr.srCreativity ?? 6;
    const downsizeOn = sr.downsizeEnabled ?? true;
    const downsizeMp = sr.downsizeMp ?? 4;
    const grow = refine?.refineScale ?? 1;
    const inMp = (snap(s.width * grow) * snap(s.height * grow)) / 1048576;
    const capMp = kandinskyInputCapMp(scale, downsizeOn, downsizeMp);
    if (inMp > capMp * 1.05) {
      g.sr_pre = {
        class_type: 'ImageScaleToTotalPixels',
        inputs: { image: srcImg, upscale_method: 'lanczos', megapixels: capMp, resolution_steps: 16 },
        _meta: { title: `Pre-scale for SR (${capMp} MP)` },
      };
      srcImg = ['sr_pre', 0];
    }
    g.sr_model = { class_type: 'KandinskyImageSRLoader', inputs: { model: sr.srModel }, _meta: { title: 'Kandinsky ImageSR 2.0' } };
    g.sr_vae = { class_type: 'VAELoader', inputs: { vae_name: sr.srVae }, _meta: { title: 'FLUX.1 VAE' } };
    g.sr_upscale = {
      class_type: 'KandinskyImageSRUpscale',
      inputs: { model: ['sr_model', 0], vae: ['sr_vae', 0], image: srcImg, scale, creativity, tile_batch_size: 1, kernels: 'fast' },
      _meta: { title: `Kandinsky ImageSR ${scale} (c=${creativity})` },
    };
    let finalImg: [string, number] = ['sr_upscale', 0];
    if (downsizeOn) {
      g.sr_down = {
        class_type: 'ImageScaleToTotalPixels',
        inputs: { image: finalImg, upscale_method: 'lanczos', megapixels: downsizeMp, resolution_steps: 16 },
        _meta: { title: `Downsize (${downsizeMp} MP)` },
      };
      finalImg = ['sr_down', 0];
    }
    g = setInputs(g, saveId, { images: finalImg });
  }

  return { prompt: g, issues: validateGraph(g), seed };
}

/** Same graph with every node id (and every link to it) prefixed, so two graphs can be merged. */
function prefixGraph(g: ApiPrompt, p: string): ApiPrompt {
  const out: ApiPrompt = {};
  for (const [id, n] of Object.entries(g)) {
    const inputs = Object.fromEntries(Object.entries(n.inputs).map(([k, v]) => [k, Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number' ? [p + v[0], v[1]] : v]));
    out[p + id] = { ...n, inputs };
  }
  return out;
}

/** SeedVR2PostProcessing color_correction_method values. */
export type ColorCorrection = 'lab' | 'wavelet' | 'adain' | 'none';

/** SeedVR2 DiT + VAE from the installed files (prefers the 7B sharp build), or null if missing. */
export function pickSeedVR2(unets: string[], vaes: string[]): { unet: string; vae: string } | null {
  const dits = unets.filter((n) => /seedvr2/i.test(n));
  const unet = dits.find((n) => /7b.*sharp/i.test(n)) ?? dits.find((n) => /7b/i.test(n)) ?? dits[0];
  const vae = vaes.find((n) => /seedvr2/i.test(n));
  return unet && vae ? { unet, vae } : null;
}

/** SeedVR2 7B sharp upscale of an existing output (same wiring as "Krea2 Max Res + SeedVR2 4K"). */
export function buildUpscalePrompt(ref: ImageRef, models: { unet: string; vae: string }, shortSide = 2160, prefix = 'studio', colorCorrection: ColorCorrection = 'lab'): ApiPrompt {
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
    post: { class_type: 'SeedVR2PostProcessing', inputs: { images: ['dec', 0], original_resized_images: ['resize', 0], color_correction_method: colorCorrection } },
    save: { class_type: 'SaveImage', inputs: { images: ['post', 0], filename_prefix: `${prefix}/${today()}/UPSCALE` } },
  };
}

/** Pick Kandinsky ImageSR 2.0 transformer + FLUX.1 VAE from installed files, or null if missing. */
export function pickKandinskySR(srModels: string[], vaes: string[]): { model: string; vae: string } | null {
  const model = srModels.find((n) => /int8_convrot/i.test(n)) ?? srModels[0];
  const vae = vaes.find((n) => /^ae\.safetensors$/i.test(n)) ?? vaes.find((n) => /(^|[\\/])ae\.safetensors$/i.test(n));
  return model && vae ? { model, vae } : null;
}

/** Kandinsky ImageSR 2.0 upscale/sharpen of an existing canvas image (2x / 4x + optional downsize). */
export function buildKandinskyUpscalePrompt(
  ref: ImageRef,
  models: { model: string; vae: string },
  opts: { scale?: '2x' | '4x'; creativity?: number; downsizeEnabled?: boolean; downsizeMp?: number; sourceMp?: number } = {},
  prefix = 'studio',
): ApiPrompt {
  const annotated = `${ref.subfolder ? `${ref.subfolder}/` : ''}${ref.filename} [${ref.type}]`;
  const scale = opts.scale ?? '4x';
  const creativity = opts.creativity ?? 6;
  const downsizeOn = !!opts.downsizeEnabled;
  const downsizeMp = opts.downsizeMp ?? 4;
  const capMp = kandinskyInputCapMp(scale, downsizeOn, downsizeMp);
  const g: ApiPrompt = {
    load: { class_type: 'LoadImage', inputs: { image: annotated }, _meta: { title: 'Source' } },
  };
  let srcImg: [string, number] = ['load', 0];
  if (opts.sourceMp && opts.sourceMp > capMp * 1.05) {
    g.sr_pre = {
      class_type: 'ImageScaleToTotalPixels',
      inputs: { image: srcImg, upscale_method: 'lanczos', megapixels: capMp, resolution_steps: 16 },
      _meta: { title: `Pre-scale for SR (${capMp} MP)` },
    };
    srcImg = ['sr_pre', 0];
  }
  g.sr_model = { class_type: 'KandinskyImageSRLoader', inputs: { model: models.model }, _meta: { title: 'Kandinsky ImageSR 2.0' } };
  g.sr_vae = { class_type: 'VAELoader', inputs: { vae_name: models.vae }, _meta: { title: 'FLUX.1 VAE' } };
  g.sr_upscale = {
    class_type: 'KandinskyImageSRUpscale',
    inputs: { model: ['sr_model', 0], vae: ['sr_vae', 0], image: srcImg, scale, creativity, tile_batch_size: 1, kernels: 'fast' },
    _meta: { title: `Kandinsky ImageSR ${scale} (c=${creativity})` },
  };
  let cur: [string, number] = ['sr_upscale', 0];
  if (downsizeOn) {
    g.sr_down = {
      class_type: 'ImageScaleToTotalPixels',
      inputs: { image: cur, upscale_method: 'lanczos', megapixels: downsizeMp, resolution_steps: 16 },
      _meta: { title: `Downsize (${downsizeMp} MP)` },
    };
    cur = ['sr_down', 0];
  }
  g.save = { class_type: 'SaveImage', inputs: { images: cur, filename_prefix: `${prefix}/${today()}/KANDINSKY-SR` }, _meta: { title: 'studio:save' } };
  return g;
}

export interface RefModCreateOptions {
  name: string;
  /** Folder path containing staged source images (e.g. models/refmods/<name>_refs). */
  stageDir?: string;
  /** Fallback uploaded ImageRefs when staging endpoint isn't available. */
  images?: ImageRef[];
  videoVae?: string;
  mode?: 'Full Reference' | 'Compressed Reference';
  conceptType?: 'identity' | 'pose_motion' | 'clothing' | 'background' | 'style' | 'generic';
  refResolution?: number;
  maxItems?: number;
  maxTokens?: number;
  description?: string;
}

/** Build a queueable ComfyUI graph that creates and saves a MiniMax H3 RefMod (.safetensors) into models/refmods/. */
export function buildRefModCreatePrompt(opts: RefModCreateOptions): ApiPrompt {
  const name = opts.name.trim();
  const mode = opts.mode ?? 'Full Reference';
  const refResolution = Math.max(256, Math.min(2048, Math.round((opts.refResolution ?? 448) / 64) * 64));
  const maxItems = Math.max(1, Math.min(64, Math.round(opts.maxItems ?? 24)));
  const maxTokens = Math.max(0, Math.round(opts.maxTokens ?? 0));
  const vaeName = opts.videoVae || DEFAULT_MODELS.h3.videoVae;

  const g: ApiPrompt = {
    vae: {
      class_type: 'VAELoader',
      inputs: { vae_name: vaeName },
      _meta: { title: 'H3 video VAE' },
    },
  };

  const extractInputs: Record<string, any> = {
    vae: ['vae', 0],
    name,
    mode,
    concept_type: opts.conceptType ?? 'identity',
    background_retention: 0.0,
    ref_resolution: refResolution,
    pool_h: 16,
    pool_w: 16,
    latent_frames: 16,
    identity: mode === 'Compressed Reference' ? 500 : 0,
    merge: false,
    motion_only: false,
    multiplier: 1,
    max_tokens: maxTokens,
    extraction_preset: 'manual',
    subfolder: '',
    description: opts.description?.trim() || `RefMod dataset ${name}`,
    save: true,
    budget_policy: 'truncate',
  };

  if (opts.stageDir) {
    g.folder = {
      class_type: 'MiniMaxH3RefModFolderLoader',
      inputs: {
        folder: opts.stageDir,
        max_items: maxItems,
        max_frames: 240,
        max_edge: Math.max(1024, refResolution),
      },
      _meta: { title: `Load dataset (${name})` },
    };
    extractInputs.refs_bundle = ['folder', 0];
  } else {
    const imgs = (opts.images ?? []).slice(0, 16);
    imgs.forEach((ref, idx) => {
      const id = `img_${idx + 1}`;
      const annotated = `${ref.subfolder ? `${ref.subfolder}/` : ''}${ref.filename} [${ref.type}]`;
      g[id] = { class_type: 'LoadImage', inputs: { image: annotated }, _meta: { title: `Source ${idx + 1}` } };
      extractInputs[`refs_image.ref_image_${idx}`] = [id, 0];
    });
  }

  g.extract = {
    class_type: 'MiniMaxH3RefModExtract',
    inputs: extractInputs,
    _meta: { title: `Create RefMod · ${name}` },
  };
  g.out = {
    class_type: 'PreviewAny',
    inputs: { source: ['extract', 1] },
    _meta: { title: 'RefMod details' },
  };
  return g;
}
