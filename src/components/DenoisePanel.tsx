import { ImagePlus, Wand2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { dimsForAspect } from '@/lib/text';
import { comfy } from '@/services/comfyClient';
import { generate } from '@/services/generation';
import { useRuntime, useStudio } from '@/store/studio';
import type { GenerationResult, ImageRef } from '@/types/comfy';
import { LoraStack } from './RightDeck';
import { Thumb } from './Thumb';
import { Button, Section, SliderField, Toggle } from './ui/primitives';

/**
 * Make `ref` the Denoise tool's image. Krea 2 renders at the picture's own shape and size (capped at the
 * target megapixels). A studio image brings its own prompt, so it needs no caption run.
 */
export async function pickForDenoise(ref: ImageRef, from?: GenerationResult) {
  const st = useStudio.getState();
  const prompt = from ? from.request.positive.trim() || from.request.img2img?.caption || '' : '';
  st.updateImg2Img({ image: ref, caption: prompt });
  const img = new window.Image();
  img.src = comfy.viewUrl(ref);
  await img.decode();
  const own = (img.naturalWidth * img.naturalHeight) / 2 ** 20;
  st.updateSampling(dimsForAspect(img.naturalWidth, img.naturalHeight, Math.min(own, st.megapixels), 16), 'krea2');
}

/** Pick an image, denoise it with Krea 2 + its LoRA stack. No prompt needed: it is captioned (or reuses its own prompt). */
export function DenoisePanel() {
  const i = useStudio((s) => s.img2img);
  const update = useStudio((s) => s.updateImg2Img);
  const size = useStudio((s) => s.sampling.krea2);
  const steps = useStudio((s) => s.sampling.krea2.steps);
  const history = useStudio((s) => s.history);
  const selectedId = useRuntime((s) => s.selectedId);
  const notify = useRuntime((s) => s.notify);
  const offline = useRuntime((s) => s.connection !== 'open');
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const shown = history.find((h) => h.id === selectedId) ?? history[0];

  const upload = async (f?: File | null) => {
    if (!f?.type.startsWith('image/')) return;
    setBusy(true);
    try {
      const up = await comfy.uploadImage(f, { subfolder: 'studio_img2img' });
      await pickForDenoise({ filename: up.name, subfolder: up.subfolder, type: 'input' });
    } catch (e) {
      notify('error', (e as Error).message);
    }
    setBusy(false);
  };
  const run = async () => {
    setBusy(true);
    await generate(1, 'denoise');
    setBusy(false);
  };

  return (
    <>
      <Section title="Image">
        <div className="space-y-2">
          <button
            onClick={() => file.current?.click()}
            onDragOver={(e) => (e.preventDefault(), setOver(true))}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => (e.preventDefault(), setOver(false), void upload(e.dataTransfer.files[0]))}
            aria-label={i.image ? 'Replace the image' : 'Choose an image'}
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
                Drop or browse an image
              </span>
            )}
          </button>
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => (void upload(e.target.files?.[0]), (e.target.value = ''))} />
          <Button size="sm" variant="ghost" className="w-full" disabled={!shown || busy} onClick={() => shown && void pickForDenoise(shown.images[0], shown)}>
            Use the image on the canvas
          </Button>
        </div>
      </Section>
      <Section title="Denoise">
        <div className="space-y-3">
          <SliderField label="Strength" hint="low = stays close to the original" value={i.denoise} onChange={(denoise) => update({ denoise })} min={0.05} max={1} step={0.05} accent="var(--color-k2)" />
          <Toggle checked={i.autoCaption} onChange={(autoCaption) => update({ autoCaption })} label="Write a prompt from the image" />
          <p className="-mt-1.5 text-[11px] leading-snug text-ink-500">Images made in the studio reuse their own prompt. Other images are described by the Interrogate model.</p>
          {i.autoCaption && i.caption && (
            <p className="line-clamp-4 text-[11px] leading-snug text-ink-500" title={i.caption}>
              {i.caption}
            </p>
          )}
          {!i.autoCaption && <p className="text-[11px] text-ink-500">No prompt at all: Krea 2 only cleans up what is there. Keep the strength low.</p>}
          <Button variant="primary" size="lg" className="w-full rounded-xl" disabled={!i.image || offline || busy} onClick={() => void run()}>
            <Wand2 className="size-4" /> Denoise with Krea 2
          </Button>
          <p className="font-mono text-[10.5px] text-ink-500">
            Output {size.width}×{size.height} · {steps} steps · Krea 2 model and sampler from Settings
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
