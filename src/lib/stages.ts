/** Plain-language names for the steps of a studio graph, for the live progress panel and timings. */
import type { ApiNode } from '@/types/comfy';

const file = (v: unknown) => String(v ?? '').replace(/^.*[\\/]/, '').replace(/\.(safetensors|ckpt|pt|pth|gguf)$/i, '');

/** "Krea 2 refine · Sampling 4 steps (euler / simple)" style label for node `id`. */
export function describeNode(id: string, n: ApiNode | undefined): string {
  if (!n) return `Node ${id}`;
  const i = n.inputs ?? {};
  // node-id prefixes the pipeline gives its sub-graphs
  const refMatch = /^ref_(\d+)$/.exec(id);
  const stage = id.startsWith('k2_') ? 'Krea 2 refine · ' : id.startsWith('i2i_') ? 'Input image · ' : id.startsWith('sr_') ? 'Kandinsky SR · ' : refMatch ? `Reference ${refMatch[1]} · ` : '';
  const title = n._meta?.title ?? '';
  const what = ((): string => {
    switch (n.class_type) {
      case 'UNETLoader':
        return `Loading diffusion model ${file(i.unet_name)}`;
      case 'CheckpointLoaderSimple':
        return `Loading checkpoint ${file(i.ckpt_name)}`;
      case 'CLIPLoader':
        return `Loading text encoder ${file(i.clip_name)}`;
      case 'VAELoader':
        return `Loading VAE ${file(i.vae_name)}`;
      case 'LoraLoader':
      case 'LoraLoaderModelOnly':
        return `Applying LoRA ${file(i.lora_name)} ×${i.strength_model ?? 1}`;
      case 'CLIPTextEncode':
        return /negative/i.test(title) ? 'Encoding negative prompt' : 'Encoding prompt';
      case 'MiniMaxH3ImageConditioning': {
        const refCount = Object.keys(i).filter((k) => k.startsWith('images.image_')).length;
        return refCount > 0
          ? `Encoding prompt + ${refCount} ref${refCount === 1 ? '' : 's'} for H3 (${i.width}×${i.height})`
          : `Encoding prompt for H3 (${i.width}×${i.height})`;
      }
      case 'ConditioningZeroOut':
        return 'Zeroing the negative (cfg 1)';
      case 'EmptyLatentImage':
      case 'EmptyFlux2LatentImage':
        return `Preparing an empty ${i.width}×${i.height} latent`;
      case 'RepeatLatentBatch':
        return Number(i.amount) > 1 ? `Copying the latent ×${i.amount} for the batch` : 'Preparing the latent';
      case 'ModelSamplingAuraFlow':
      case 'ModelSamplingSD3':
        return `Patching the model: shift ${i.shift}`;
      case 'ModelAttentionBackend':
        return 'Patching the model: comfy-kitchen attention';
      case 'KSampler':
        return `Sampling ${i.steps} steps (${i.sampler_name} / ${i.scheduler}${Number(i.denoise) < 1 ? `, denoise ${i.denoise}` : ''})`;
      case 'VAEDecode':
      case 'VAEDecodeTiled':
        return 'Decoding the latent into pixels';
      case 'VAEEncode':
      case 'VAEEncodeTiled':
        return 'Encoding pixels into a latent';
      case 'ImageScale':
        return `Scaling the image to ${i.width}×${i.height}`;
      case 'LoadImage':
        return refMatch ? `Loading <Picture ${refMatch[1]}>` : 'Loading the input image';
      case 'SaveImage':
        return 'Saving the image';
      case 'TextGenerate':
        return 'Writing the text';
      case 'StudioLMStudioChat':
        return /joycaption/i.test(String(i.model ?? '')) ? 'Running JoyCaption Beta One' : 'Running Qwen3.8 27B Heretic';
      case 'PreviewAny':
        return 'Returning the text';
      case 'SeedVR2Conditioning':
        return 'SeedVR2 upscale: conditioning';
      case 'SeedVR2Preprocess':
      case 'SeedVR2PostProcessing':
      case 'ResizeImageMaskNode':
        return `SeedVR2 upscale: ${n.class_type.replace(/^SeedVR2/, '').replace(/Node$/, '').toLowerCase() || 'resize'}`;
      case 'KandinskyImageSRLoader':
        return `Loading ${file(i.model)}`;
      case 'KandinskyImageSRUpscale':
        return `Upscaling ${i.scale} (creativity ${i.creativity})`;
      case 'MiniMaxH3RefModsLoader': {
        const names = [1, 2, 3, 4, 5, 6, 7, 8]
          .map((idx) => String(i[`mod_${idx}`] ?? ''))
          .filter((x) => x && x !== '(none)');
        return names.length ? `Loading RefMods (${names.join(', ')})` : 'Loading RefMods';
      }
      case 'MiniMaxH3RefModApply':
        return `Applying RefMods (retention ${i.retention ?? 1})`;
      case 'MiniMaxH3RefModTextEncode':
        return 'Encoding prompt with labelled RefMods';
      case 'MiniMaxH3RefModFolderLoader':
        return `Loading dataset folder (${i.max_items ?? 24} max)`;
      case 'MiniMaxH3RefModExtract':
        return `Creating RefMod ${i.name ?? ''} (${i.ref_resolution ?? 448}px)`;
      case 'ImageScaleToTotalPixels':
        return id === 'sr_pre' ? `Pre-scaling input to ${i.megapixels} MP` : `Downsizing to ${i.megapixels} MP`;
      default:
        return title && !title.startsWith('studio:') ? title : n.class_type;
    }
  })();
  return stage + what;
}

/** One step of a run, as the live panel and the saved timings show it. */
export interface Stage {
  node: string;
  label: string;
  start: number;
  end?: number;
  /** sampler progress, when the node reports it */
  value?: number;
  max?: number;
}

/** Saved with each image, in run order. */
export const stageTimings = (stages: Stage[], endAt: number) => stages.map((s) => ({ label: s.label, ms: (s.end ?? endAt) - s.start }));
