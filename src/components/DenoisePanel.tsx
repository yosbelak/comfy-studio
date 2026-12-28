import { ImagePlus, Trash2, Wand2, X } from 'lucide-react';
import { useRef, useState, type DragEvent } from 'react';
import { cn } from '@/lib/cn';
import { comfy } from '@/services/comfyClient';
import { denoiseAll, denoiseSize, generate } from '@/services/generation';
import { useRuntime, useStudio } from '@/store/studio';
import type { DenoisePicture, GenerationResult, ImageRef } from '@/types/comfy';
import { LoraStack } from './RightDeck';
import { Thumb } from './Thumb';
import { Button, IconButton, Section, SliderField, Toggle } from './ui/primitives';

const ownPrompt = (r: GenerationResult) => r.request.positive.trim() || r.request.img2img?.caption || '';

/** Library entries for the Denoise tool's list: every image of each, with the prompt it was made with. */
export const denoisePictures = (results: GenerationResult[]): DenoisePicture[] => results.flatMap((r) => r.images.map((image) => ({ image, prompt: ownPrompt(r) })));

/**
 * Make `ref` the Denoise tool's image. Krea 2 renders at the picture's own shape and size (capped at the
 * target megapixels). A studio image brings its own prompt, so it needs no caption run.
 */
export async function pickForDenoise(ref: ImageRef, from?: GenerationResult) {
  const st = useStudio.getState();
  st.updateImg2Img({ image: ref, caption: from ? ownPrompt(from) : '' });
  st.updateSampling(await denoiseSize(ref, st.megapixels), 'krea2');
}

/** Pick an image, or a list of them, and denoise with Krea 2 + its LoRA stack. No prompt needed: each is captioned (or reuses its own prompt). */
export function DenoisePanel() {
  const i = useStudio((s) => s.img2img);
  const update = useStudio((s) => s.updateImg2Img);
  const size = useStudio((s) => s.sampling.krea2);
  const steps = useStudio((s) => s.sampling.krea2.steps);
  const history = useStudio((s) => s.history);
  const selectedId = useRuntime((s) => s.selectedId);
  const notify = useRuntime((s) => s.notify);
  const offline = useRuntime((s) => s.connection !== 'open');
  const megapixels = useStudio((s) => s.megapixels);
  const list = useRuntime((s) => s.denoiseList);
  const progress = useRuntime((s) => s.denoiseProgress);
  const add = useRuntime((s) => s.addToDenoise);
  const set = useRuntime((s) => s.set);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const shown = history.find((h) => h.id === selectedId) ?? history[0];

  /** one file is the tool's image; several, or any file while there is a list, go on the list */
  const upload = async (files: FileList | null) => {
    const images = [...(files ?? [])].filter((f) => f.type.startsWith('image/'));
    const many = images.length > 1 || list.length > 0;
    setBusy(true);
    for (const f of images) {
      try {
        const up = await comfy.uploadImage(f, { subfolder: 'studio_img2img' });
        const image: ImageRef = { filename: up.name, subfolder: up.subfolder, type: 'input' };
        if (many) add([{ image, prompt: '' }]);
        else await pickForDenoise(image);
      } catch (e) {
        notify('error', `${f.name}: ${(e as Error).message}`);
      }
    }
    setBusy(false);
  };
  const run = async () => {
    setBusy(true);
    if (list.length) await denoiseAll(list);
    else await generate(1, 'denoise');
    setBusy(false);
  };
  const drop = {
    onDragOver: (e: DragEvent) => (e.preventDefault(), setOver(true)),
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => (e.preventDefault(), setOver(false), void upload(e.dataTransfer.files)),
  };

  return (
    <>
      <Section
        title="Image"
        summary={list.length > 0 && <span className="font-mono text-[10.5px] text-ink-400">{list.length} listed</span>}
        right={
          list.length > 0 && (
            <IconButton label="Clear the list" onClick={() => set({ denoiseList: [] })} className="size-6 hover:text-danger">
              <Trash2 className="size-3" />
            </IconButton>
          )
        }
      >
        <div className="space-y-2">
          {list.length > 0 ? (
            <div {...drop} className={cn('grid max-h-80 grid-cols-4 gap-1.5 overflow-y-auto rounded-xl border border-dashed p-1.5', over ? 'border-accent' : 'border-ink-600')}>
              {list.map((p) => (
                <div key={comfy.viewUrl(p.image)} className="group relative aspect-square">
                  <Thumb image={p.image} size={160} alt={p.image.filename} title={p.image.filename} loading="lazy" className="size-full rounded-md bg-ink-950 object-cover" />
                  <button
                    aria-label={`Take ${p.image.filename} off the list`}
                    onClick={() => set({ denoiseList: list.filter((x) => x !== p) })}
                    className="absolute right-0.5 top-0.5 rounded bg-black/75 p-1 text-white/80 opacity-0 hover:text-white focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent group-hover:opacity-100 pointer-coarse:p-1.5 pointer-coarse:opacity-100"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ))}
              <button
                onClick={() => file.current?.click()}
                aria-label="Add images"
                className={cn('flex aspect-square items-center justify-center rounded-md border border-ink-700 text-ink-400 hover:border-ink-500 hover:text-ink-200 focus-visible:outline-2 focus-visible:outline-accent', busy && 'animate-pulse')}
              >
                <ImagePlus className="size-4" />
              </button>
            </div>
          ) : (
            <button
              onClick={() => file.current?.click()}
              {...drop}
              aria-label={i.image ? 'Replace the image' : 'Choose images'}
              className={cn(
                'checker flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-xl border border-dashed transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                over ? 'border-accent' : 'border-ink-600 hover:border-ink-500',
                busy && 'animate-pulse',
              )}
            >
              {i.image ? (
                <Thumb image={i.image} size={768} alt="Image to denoise" className="size-full object-contain" />
              ) : (
                <span className="flex flex-col items-center gap-1.5 text-[12px] text-ink-400">
                  <ImagePlus className="size-5" />
                  Drop or browse one or more images
                </span>
              )}
            </button>
          )}
          <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => (void upload(e.target.files), (e.target.value = ''))} />
          <Button
            size="sm"
            variant="ghost"
            className="w-full"
            disabled={!shown || busy}
            onClick={() => shown && (list.length ? add([{ image: shown.images[0], prompt: ownPrompt(shown) }]) : void pickForDenoise(shown.images[0], shown))}
          >
            {list.length ? 'Add the image on the canvas' : 'Use the image on the canvas'}
          </Button>
          {!list.length && <p className="text-[11px] leading-snug text-ink-500">Mass denoise: drop or browse several images, or use Select in the Library.</p>}
        </div>
      </Section>
      <Section title="Denoise">
        <div className="space-y-3">
          <SliderField label="Strength" hint="low = stays close to the original" value={i.denoise} onChange={(denoise) => update({ denoise })} min={0.05} max={1} step={0.05} accent="var(--color-k2)" />
          <Toggle checked={i.autoCaption} onChange={(autoCaption) => update({ autoCaption })} label="Write a prompt from the image" />
          <p className="-mt-1.5 text-[11px] leading-snug text-ink-500">Images made in the studio reuse their own prompt. Other images are described by the Interrogate model.</p>
          {i.autoCaption && i.caption && !list.length && (
            <p className="line-clamp-4 text-[11px] leading-snug text-ink-500" title={i.caption}>
              {i.caption}
            </p>
          )}
          {!i.autoCaption && <p className="text-[11px] text-ink-500">No prompt at all: Krea 2 only cleans up what is there. Keep the strength low.</p>}
          <Button variant="primary" size="lg" className="w-full rounded-xl" disabled={(!i.image && !list.length) || offline || busy || !!progress} onClick={() => void run()}>
            <Wand2 className="size-4" />
            {progress ? `Queueing ${progress.done} of ${progress.total}…` : list.length ? `Denoise ${list.length} image${list.length === 1 ? '' : 's'}` : 'Denoise with Krea 2'}
          </Button>
          {progress && <p className="text-[11px] leading-snug text-ink-400">Missing prompts are written first. Keep this page open until every image is queued.</p>}
          <p className="font-mono text-[10.5px] text-ink-500">
            {list.length ? `Each at its own size, up to ${megapixels} MP` : `Output ${size.width}×${size.height}`} · {steps} steps · Krea 2 model and sampler from Settings
          </p>
        </div>
      </Section>
      {/* inRefine renders without its own section frame */}
      <div className="border-b border-ink-800/80 px-4 py-3">
        <LoraStack inRefine note="Your Krea 2 LoRAs. The same list applies to Krea 2 renders and the H3 refine pass." />
      </div>
      <Section title="Use with Generate" defaultOpen={false} className="border-b-0">
        <Toggle checked={i.enabled} onChange={(enabled) => update({ enabled })} label="Generate starts from this image when Krea 2 is the engine" />
        <p className="mt-1.5 text-[11px] leading-snug text-ink-500">The prompt is your prompt box text, after the image's prompt if "Write a prompt from the image" is on. Off: Generate starts from noise as usual.</p>
      </Section>
    </>
  );
}
