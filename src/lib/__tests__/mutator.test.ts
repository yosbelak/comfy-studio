import { describe, expect, it } from 'vitest';
import type { ApiPrompt, GenerationRequest, LoraSlot } from '@/types/comfy';
import { buildPrompt } from '../pipelines';
import { detectAnchors, modelChain, removePassthrough, spliceLoraChain, stripLoras, validateGraph } from '../workflowMutator';
import { adjustEmphasis, dimsForAspect } from '../text';

const lora = (name: string, enabled = true, clip = 0): LoraSlot => ({ id: name, name, strengthModel: 0.8, strengthClip: clip, enabled });

const base: GenerationRequest = {
  profile: 'h3',
  positive: 'a red fox',
  negative: 'blurry',
  sampling: { seed: 1, seedMode: 'fixed', steps: 6, cfg: 1, shift: 5, sampler: 'sa_solver', scheduler: 'sgm_uniform', width: 2050, height: 1500, batch: 2, kitchenAttention: true },
  loras: [lora('a'), lora('b', false), lora('c')],
  krea2: { variant: 'turbo', unet: 'k2', textEncoder: 'te', vae: 'vae', turboLora: 'turbo4', turboLoraStrength: 1, stylePreset: 'cinematic' },
  h3: { unet: 'h3img', textEncoder: 'q32', vae: 'h3vae', refine: false, refineDenoise: 0.5, refineSteps: 4, refineScale: 1 },
  filenamePrefix: 'studio',
};

/** A plain checkpoint graph (MODEL + CLIP from one loader), for the generic graph ops with CLIP LoRAs. */
const ckptGraph = (): ApiPrompt => ({
  ckpt: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sdxl' } },
  pos: { class_type: 'CLIPTextEncode', inputs: { text: 'a', clip: ['ckpt', 1] } },
  neg: { class_type: 'CLIPTextEncode', inputs: { text: 'b', clip: ['ckpt', 1] } },
  latent: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
  sampler: { class_type: 'KSampler', inputs: { model: ['ckpt', 0], positive: ['pos', 0], negative: ['neg', 0], latent_image: ['latent', 0], seed: 0, steps: 20, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1 } },
  decode: { class_type: 'VAEDecode', inputs: { samples: ['sampler', 0], vae: ['ckpt', 2] } },
  save: { class_type: 'SaveImage', inputs: { images: ['decode', 0], filename_prefix: 'x' } },
});
const withLoras = (loras: LoraSlot[]) => {
  const g = ckptGraph();
  const a = detectAnchors(g);
  return spliceLoraChain(g, loras, a.modelSource, a.clipSource).graph;
};

describe('buildPrompt', () => {
  it('H3 Image: prompt + size (x32) on the conditioning node, zero negative, batch, model-only LoRAs -> shift -> attention', () => {
    const { prompt, issues } = buildPrompt(base, 7);
    expect(issues).toEqual([]);
    expect(modelChain(prompt, 'sampler')).toEqual(['UNETLoader', 'LoraLoaderModelOnly', 'LoraLoaderModelOnly', 'ModelSamplingAuraFlow', 'ModelAttentionBackend']);
    expect(prompt.lora_2.inputs.lora_name).toBe('c');
    expect(prompt.clip.inputs).toMatchObject({ clip_name: 'q32', type: 'minimax' });
    expect(prompt.pos.class_type).toBe('MiniMaxH3ImageConditioning');
    expect(prompt.pos.inputs).toMatchObject({ prompt: 'a red fox', width: 2048, height: 1504, clip: ['clip', 0], vae: ['vae', 0] });
    expect(prompt.neg.class_type).toBe('ConditioningZeroOut');
    expect(prompt.latent.inputs).toEqual({ samples: ['pos', 1], amount: 2 });
    expect(prompt.sampler.inputs).toMatchObject({ seed: 7, steps: 6, cfg: 1, sampler_name: 'sa_solver', scheduler: 'sgm_uniform', latent_image: ['latent', 0] });
  });

  it('H3 + Krea 2 refine: H3 keeps its own LoRAs, the Krea 2 stage gets refineLoras (turbo first), one save', () => {
    const { prompt, issues } = buildPrompt({ ...base, h3: { ...base.h3, refine: true, refineDenoise: 0.45, refineSteps: 5 }, refineLoras: [lora('k2style')] }, 9);
    expect(issues).toEqual([]);
    expect(modelChain(prompt, 'sampler')).toEqual(['UNETLoader', 'LoraLoaderModelOnly', 'LoraLoaderModelOnly', 'ModelSamplingAuraFlow', 'ModelAttentionBackend']);
    expect([prompt.lora_1.inputs.lora_name, prompt.lora_2.inputs.lora_name]).toEqual(['a', 'c']);
    expect(modelChain(prompt, 'k2_sampler')).toEqual(['UNETLoader', 'LoraLoaderModelOnly', 'LoraLoaderModelOnly', 'ModelAttentionBackend']);
    expect([prompt.k2_lora_1.inputs.lora_name, prompt.k2_lora_2.inputs.lora_name]).toEqual(['turbo4', 'k2style']);
    expect(prompt.k2_latent).toMatchObject({ class_type: 'VAEEncode', inputs: { pixels: ['decode', 0], vae: ['k2_vae', 0] } });
    expect(prompt.k2_sampler.inputs).toMatchObject({ seed: 9, steps: 5, cfg: 1, denoise: 0.45, latent_image: ['k2_latent', 0], sampler_name: 'euler', scheduler: 'simple' });
    expect(prompt.k2_pos.inputs.text).toContain('a red fox');
    const saves = Object.entries(prompt).filter(([, n]) => n.class_type === 'SaveImage');
    expect(saves.map(([id]) => id)).toEqual(['k2_save']);
    expect(String(prompt.k2_save.inputs.filename_prefix)).toMatch(/\/H3-K2$/);
  });

  it('Krea2 image-to-image: input scaled + encoded replaces the empty latent, caption leads the prompt, LoRAs kept', () => {
    const img2img = { enabled: true, image: { filename: 'a.png', subfolder: 'studio_img2img', type: 'input' as const }, denoise: 0.45, autoCaption: true, caption: 'a woman on a beach' };
    const { prompt, issues } = buildPrompt({ ...base, profile: 'krea2', img2img, sampling: { ...base.sampling, width: 1088, height: 1920, batch: 1 } }, 5);
    expect(issues).toEqual([]);
    expect(prompt.i2i_load.inputs.image).toBe('studio_img2img/a.png [input]');
    expect(prompt.i2i_scale.inputs).toMatchObject({ image: ['i2i_load', 0], width: 1088, height: 1920 });
    expect(prompt.i2i_enc.inputs).toEqual({ pixels: ['i2i_scale', 0], vae: ['vae', 0] });
    expect(prompt.latent.inputs).toEqual({ samples: ['i2i_enc', 0], amount: 1 });
    expect(prompt.sampler.inputs).toMatchObject({ denoise: 0.45, latent_image: ['latent', 0] });
    expect(String(prompt.pos.inputs.text)).toMatch(/^a woman on a beach, a red fox, cinematic film still/);
    expect(modelChain(prompt, 'sampler').filter((c) => c.startsWith('Lora'))).toHaveLength(3);
    expect(String(prompt.save.inputs.filename_prefix)).toMatch(/\/K2-I2I$/);
    // always uses the caption when present, and falls back to typed prompt when caption is empty
    const stillCaptioned = buildPrompt({ ...base, profile: 'krea2', img2img: { ...img2img, autoCaption: false } }, 5).prompt;
    expect(String(stillCaptioned.pos.inputs.text)).toMatch(/^a woman on a beach, a red fox/);
    const plain = buildPrompt({ ...base, profile: 'krea2', img2img: { ...img2img, caption: '' } }, 5).prompt;
    expect(String(plain.pos.inputs.text)).toMatch(/^a red fox/);
  });

  it('Krea2 turbo: zero-out negative, style suffix, turbo LoRA first', () => {
    const { prompt, issues } = buildPrompt({ ...base, profile: 'krea2' }, 1);
    expect(issues).toEqual([]);
    expect(prompt.neg.class_type).toBe('ConditioningZeroOut');
    expect(String(prompt.pos.inputs.text)).toContain('cinematic film still');
    expect(prompt.lora_1.inputs.lora_name).toBe('turbo4');
    expect(modelChain(prompt, 'sampler').at(-1)).toBe('ModelAttentionBackend');
  });

  it('Krea2 raw encodes a real negative', () => {
    const { prompt } = buildPrompt({ ...base, profile: 'krea2', krea2: { ...base.krea2, variant: 'raw' } }, 1);
    expect(prompt.neg.class_type).toBe('CLIPTextEncode');
    expect(prompt.neg.inputs.text).toBe('blurry');
  });

  it('LoRAs with clip strength pipe both MODEL and CLIP into both encoders', () => {
    const prompt = withLoras([lora('x', true, 1), lora('y', true, 0.5)]);
    expect(validateGraph(prompt)).toEqual([]);
    expect(prompt.pos.inputs.clip).toEqual(['lora_2', 1]);
    expect(prompt.neg.inputs.clip).toEqual(['lora_2', 1]);
    expect(prompt.lora_2.inputs.clip).toEqual(['lora_1', 1]);
    expect(prompt.sampler.inputs.model).toEqual(['lora_2', 0]);
  });
});

describe('graph ops', () => {
  it('stripLoras splices chains out without orphans', () => {
    const prompt = withLoras([lora('x', true, 1), lora('y', true, 0)]);
    const clean = stripLoras(prompt);
    expect(Object.values(clean).some((n) => n.class_type.startsWith('Lora'))).toBe(false);
    expect(validateGraph(clean)).toEqual([]);
    expect(clean.sampler.inputs.model).toEqual(['ckpt', 0]);
    expect(clean.pos.inputs.clip).toEqual(['ckpt', 1]);
  });

  it('removePassthrough refuses to orphan an unmapped output', () => {
    const prompt = withLoras([lora('x', true, 1)]);
    expect(() => removePassthrough(prompt, 'lora_1', { 0: 'model' })).toThrow();
  });

  it('empty LoRA list is a no-op and anchors trace through patches', () => {
    const { prompt } = buildPrompt({ ...base, loras: [] }, 1);
    const a = detectAnchors(prompt);
    expect(a.modelSource).toEqual(['unet', 0]);
    expect(spliceLoraChain(prompt, [], a.modelSource).graph).toBe(prompt);
  });
});

describe('interrogate graph', () => {
  it('annotates output images and keeps input subfolders plain', async () => {
    const { buildInterrogatePrompt, pickCaptioner } = await import('@/services/interrogate');
    const { captionerOptions, captionerLabel, buildModifyPrompt, interrogatorOptions, JOYCAPTION_ID, QWEN38_27B_ID } = await import('@/services/interrogate');
    const files = ['qwen3vl_4b_uncensored_int8_convrot.safetensors', 'qwen3.5_9b_int8_convrot.safetensors', 'qwen3vl_32b_h3.safetensors', 'umt5.safetensors'];
    // Interrogate offers installed Qwen3.5 9B plus LM Studio VLMs (Qwen3.8 27B, JoyCaption Beta One)
    expect(captionerOptions(files).map((c) => c.type)).toEqual(['krea2', 'moss_image']);
    expect(interrogatorOptions(files).map((c) => c.clip_name)).toEqual([files[1], QWEN38_27B_ID, JOYCAPTION_ID]);
    expect(interrogatorOptions(files, false).map((c) => c.clip_name)).toEqual([files[1]]);
    const cap = pickCaptioner(files, 'qwen3vl_4b_uncensored_int8_convrot.safetensors')!;
    expect(cap).toEqual({ clip_name: files[1], type: 'moss_image' });
    expect(pickCaptioner(['qwen3vl_8b.safetensors', 'qwen3vl_4b_x.safetensors'], '', false)).toBeNull();
    expect(pickCaptioner([...files, 'qwen3.5_9b_uncensored_int8_convrot.safetensors'])?.clip_name).toBe('qwen3.5_9b_uncensored_int8_convrot.safetensors');
    expect(captionerLabel(files[1])).toBe('Qwen3.5 9B · int8');
    expect(captionerLabel(files[0])).toBe('Qwen3-VL 4B · int8');
    expect(captionerLabel('qwen35ForMossImage_v10_fp16.safetensors')).toBe('Qwen3.5 · fp16');
    const mod = buildModifyPrompt('a woman in red heels', 'she wears black shoes', cap);
    expect(mod.load).toBeUndefined();
    expect(String(mod.gen.inputs.prompt)).toContain('she wears black shoes');
    const out = buildInterrogatePrompt({ filename: 'a.png', subfolder: 'studio/2026', type: 'output' }, cap);
    expect(out.load.inputs.image).toBe('studio/2026/a.png [output]');
    // a small copy: a 12 MP photo takes the model ten times as long to read
    expect(out.gen.inputs.image).toEqual(['small', 0]);
    expect(out.small.inputs).toMatchObject({ image: ['load', 0], megapixels: 1 });
    expect(out.out.inputs.source).toEqual(['gen', 0]);
    const inp = buildInterrogatePrompt({ filename: 'b.png', subfolder: 'studio_interrogate', type: 'input' }, cap);
    expect(inp.load.inputs.image).toBe('studio_interrogate/b.png');
  });
});

describe('pickSeedVR2', () => {
  it('prefers the 7B sharp DiT and needs a VAE', async () => {
    const { pickSeedVR2 } = await import('../pipelines');
    expect(pickSeedVR2(['seedvr2/seedvr2_3b.safetensors', 'seedvr2/seedvr2_7b_sharp_int8.safetensors'], ['seedvr2/seedvr2_ema_vae.safetensors'])?.unet).toContain('7b_sharp');
    expect(pickSeedVR2(['seedvr2/seedvr2_3b.safetensors'], ['flux2vae.safetensors'])).toBeNull();
  });
});

describe('newId', () => {
  it('returns hex ids of the requested length without crypto.randomUUID', async () => {
    const { newId } = await import('../browser');
    expect(newId()).toMatch(/^[0-9a-f]{32}$/);
    expect(newId(6)).toMatch(/^[0-9a-f]{6}$/);
    expect(newId()).not.toBe(newId());
  });
});

describe('text helpers', () => {
  it('wraps the word under the caret and steps the weight', () => {
    const a = adjustEmphasis('a red fox', 3, 3, 0.1);
    expect(a.text).toBe('a (red:1.1) fox');
    const b = adjustEmphasis(a.text, a.selStart, a.selEnd, 0.1);
    expect(b.text).toBe('a (red:1.2) fox');
    const c = adjustEmphasis('a (red:1.1) fox', 4, 4, -0.1);
    expect(c.text).toBe('a red fox');
  });
  it('screen presets cover the whole screen, in the size steps of each engine', async () => {
    const { SCREENS, screenSize } = await import('../text');
    expect(SCREENS.map((d) => screenSize(d.native))).toEqual([
      { width: 2560, height: 1440 },
      { width: 2800, height: 1760 },
      { width: 1328, height: 2880 },
      { width: 1184, height: 2560 },
    ]);
    expect(SCREENS.map((d) => screenSize(d.native, 32))).toEqual([
      { width: 2560, height: 1440 },
      { width: 2816, height: 1760 },
      { width: 1344, height: 2880 },
      { width: 1184, height: 2560 },
    ]);
  });
  it('snaps dimensions to multiples of 16', () => {
    const d = dimsForAspect(16, 9, 2);
    expect(d.width % 16).toBe(0);
    expect(d.height % 16).toBe(0);
  });
});

describe('fmtDuration', () => {
  it('formats render times for library cards', async () => {
    const { fmtDuration } = await import('../text');
    expect(fmtDuration(8100)).toBe('8.1 s');
    expect(fmtDuration(65_000)).toBe('1 m 05 s');
    expect(fmtDuration(3_720_000)).toBe('1 h 02 m');
  });
});

describe('stage labels', () => {
  it('names the steps of a refine graph in plain words', async () => {
    const { describeNode, stageTimings } = await import('../stages');
    const { prompt } = buildPrompt({ ...base, h3: { ...base.h3, refine: true }, refineLoras: [lora('k2style')] }, 1);
    expect(describeNode('unet', prompt.unet)).toBe('Loading diffusion model h3img');
    expect(describeNode('pos', prompt.pos)).toBe('Encoding prompt for H3 (2048×1504)');
    expect(describeNode('sampler', prompt.sampler)).toBe('Sampling 6 steps (sa_solver / sgm_uniform)');
    expect(describeNode('k2_sampler', prompt.k2_sampler)).toBe('Krea 2 refine · Sampling 4 steps (euler / simple, denoise 0.5)');
    expect(describeNode('k2_lora_2', prompt.k2_lora_2)).toBe('Krea 2 refine · Applying LoRA k2style ×0.8');
    expect(describeNode('x', undefined)).toBe('Node x');
    expect(stageTimings([{ node: 'a', label: 'A', start: 0, end: 500 }, { node: 'b', label: 'B', start: 500 }], 1200)).toEqual([{ label: 'A', ms: 500 }, { label: 'B', ms: 700 }]);
  });
});
