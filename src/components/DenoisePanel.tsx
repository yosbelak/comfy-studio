import { FolderOpen, ImagePlus, Images, Wand2, X } from 'lucide-react';
import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { dimsForAspect } from '@/lib/text';
import { comfy } from '@/services/comfyClient';
import { cancelAll, denoiseAll, denoiseMaxMp, denoiseSize } from '@/services/generation';
import { useRuntime, useStudio } from '@/store/studio';
import type { DenoisePicture, GenerationResult } from '@/types/comfy';
import { droppedFiles, usePasteFiles } from './hooks';
import { LoraStack } from './RightDeck';
import { Thumb } from './Thumb';
import { Button, Section, SliderField, Toggle } from './ui/primitives';

/** Library entries for the Denoise tool: every image of each, with the prompt it was made with. */
export const denoisePictures = (results: GenerationResult[]): DenoisePicture[] =>
  results.flatMap((r) => r.images.map((image) => ({ image, prompt: r.request.positive.trim() || r.request.img2img?.caption || '' })));

const STRENGTHS = [
  { value: 0.25, name: 'Light', does: 'Removes noise. Closest to the original.' },
  { value: 0.5, name: 'Medium', does: 'Also redraws small details.' },
  { value: 0.75, name: 'Strong', does: 'Redraws a lot. Faces can change.' },
];

const count = (n: number) => `${n} image${n === 1 ? '' : 's'}`;

/** Krea 2's Generate starts from this picture, at its shape and size. */
async function generateFrom({ image, prompt }: DenoisePicture) {
  const st = useStudio.getState();
  st.updateImg2Img({ image, caption: prompt, enabled: true });
  try {
    st.updateSampling(await denoiseSize(image, st.megapixels), 'krea2');
  } catch (e) {
    useRuntime.getState().notify('error', (e as Error).message);
  }
}

/** Clear also stops the uploads under way, which with a folder can be many. */
let clears = 0;

/** Three steps and a button: add pictures, choose how much may change and how large, denoise. Everything else is under More options. */
export function DenoisePanel({ onLibrary }: { onLibrary: () => void }) {
  const i = useStudio((s) => s.img2img);
  const update = useStudio((s) => s.updateImg2Img);
  const maxMp = useStudio((s) => s.denoiseMp);
  const side = dimsForAspect(1, 1, maxMp).width;
  const upscale = useStudio((s) => s.denoiseUpscale);
  const updateDenoise = useStudio((s) => s.updateDenoise);
  const noKandinsky = useRuntime((s) => !!s.objectInfo && !s.objectInfo.KandinskyImageSRUpscale);
  const loras = useStudio((s) => s.loras.krea2.filter((l) => l.enabled && l.name).length);
  const history = useStudio((s) => s.history);
  const selectedId = useRuntime((s) => s.selectedId);
  const offline = useRuntime((s) => s.connection !== 'open');
  const list = useRuntime((s) => s.denoiseList);
  const adding = useRuntime((s) => s.denoiseAdding);
  const progress = useRuntime((s) => s.denoiseProgress);
  const sent = useRuntime((s) => s.denoiseSent);
  const add = useRuntime((s) => s.addToDenoise);
  const notify = useRuntime((s) => s.notify);
  const set = useRuntime((s) => s.set);
  const file = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const shown = history.find((h) => h.id === selectedId) ?? history[0];
  const strength = STRENGTHS.reduce((a, b) => (Math.abs(b.value - i.denoise) < Math.abs(a.value - i.denoise) ? b : a));

  const upload = async (files: FileList | File[] | null) => {
    const images = [...(files ?? [])].filter((f) => f.type.startsWith('image/'));
    if (!images.length) return notify('error', 'No images found. Only image files can be denoised.');
    const before = clears;
    const failed: string[] = [];
    const left = (n: number) => useRuntime.setState((s) => ({ denoiseAdding: s.denoiseAdding + n }));
    left(images.length);
    for (const f of images) {
      if (clears === before) {
        try {
          const up = await comfy.uploadImage(f, { subfolder: 'studio_img2img' });
          if (clears === before) add([{ image: { filename: up.name, subfolder: up.subfolder, type: 'input' }, prompt: '' }]);
        } catch (e) {
          failed.push(`${f.name}: ${(e as Error).message}`);
        }
      }
      left(-1);
    }
    if (failed.length) notify('error', `Could not add ${failed[0]}${failed.length > 1 ? ` (and ${failed.length - 1} more)` : ''}`);
  };
  const choose = (folder: boolean) => {
    file.current!.webkitdirectory = folder;
    file.current!.click();
  };
  usePasteFiles((files) => void upload(files));
  const drop = {
    onDragOver: (e: DragEvent) => (e.preventDefault(), setOver(true)),
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => (e.preventDefault(), setOver(false), void droppedFiles(e.dataTransfer).then(upload, (err: Error) => notify('error', err.message))),
  };

  const status = progress
    ? `Preparing image ${Math.min(progress.done + 1, progress.total)} of ${progress.total}. Keep this page open.`
    : adding
      ? `Adding images, ${adding} left…`
      : offline
        ? 'ComfyUI is not connected.'
        : !list.length
          ? 'Add an image to start.'
          : sent
            ? `${count(sent)} sent. Finished images appear in the Library.`
            : list.length === 1
              ? 'Makes a new image. Your original is kept.'
              : `Makes ${list.length} new images. Your originals are kept.`;

  return (
    <>
      <Step
        n={1}
        title="Add images"
        right={
          list.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => (clears++, set({ denoiseList: [], denoiseSent: 0 }))}>
              Clear
            </Button>
          )
        }
      >
        <div {...drop} className={cn('rounded-xl border border-dashed', over ? 'border-accent bg-white/[0.04]' : 'border-ink-600')}>
          {list.length ? (
            <div className="grid max-h-72 grid-cols-3 gap-2 overflow-y-auto p-2 max-md:grid-cols-4">
              {list.map((p) => (
                <div key={comfy.viewUrl(p.image)} className="relative aspect-square">
                  <Thumb image={p.image} size={256} alt={p.image.filename} title={p.image.filename} loading="lazy" className="size-full rounded-lg bg-ink-950 object-cover text-[10px]" />
                  <button
                    aria-label={`Remove ${p.image.filename}`}
                    title="Remove"
                    onClick={() => set({ denoiseList: list.filter((x) => x !== p) })}
                    className="absolute right-1 top-1 flex size-6 items-center justify-center rounded-md bg-black/75 text-white/85 hover:bg-black hover:text-white focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:size-8"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ))}
              <button
                title="Choose, drop, or paste with Ctrl+V"
                onClick={() => choose(false)}
                className="flex aspect-square flex-col items-center justify-center gap-1 rounded-lg bg-white/[0.04] text-[12px] text-ink-300 hover:bg-white/[0.08] hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-accent"
              >
                <ImagePlus className="size-4" /> Add more
              </button>
            </div>
          ) : (
            <button
              onClick={() => choose(false)}
              className="flex h-32 w-full flex-col items-center justify-center gap-1 rounded-xl text-[13px] font-medium text-ink-100 hover:bg-white/[0.03] focus-visible:outline-2 focus-visible:outline-accent"
            >
              <ImagePlus className="mb-1 size-5 text-ink-300" />
              Choose images
              <span className="text-[12px] font-normal text-ink-400 pointer-coarse:hidden">drop them here, or paste with Ctrl+V</span>
            </button>
          )}
        </div>
        <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => (void upload(e.target.files), (e.target.value = ''))} />
        <Button className="w-full" title="Adds every image in the folder and its subfolders" onClick={() => choose(true)}>
          <FolderOpen className="size-3.5" /> Choose a folder
        </Button>
        {history.length > 0 && (
          <div className="grid grid-cols-2 gap-2">
            <Button onClick={() => shown && add(denoisePictures([{ ...shown, images: shown.images.slice(0, 1) }]))}>Canvas image</Button>
            <Button onClick={onLibrary}>
              <Images className="size-3.5" /> From Library
            </Button>
          </div>
        )}
      </Step>

      <Step n={2} title="How much may change?">
        <div role="radiogroup" aria-label="How much may change?" className="space-y-1">
          {STRENGTHS.map((s) => (
            <label key={s.name} className={cn('flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 has-focus-visible:outline-2 has-focus-visible:outline-accent', s === strength ? 'bg-white/[0.07]' : 'hover:bg-white/[0.03]')}>
              <input type="radio" name="denoise-strength" checked={s === strength} onChange={() => update({ denoise: s.value })} className="mt-[3px] size-3.5 shrink-0 accent-k2 outline-none scheme-dark" />
              <span className="text-[13px] font-medium leading-5 text-ink-100">
                {s.name}
                <span className="block text-[12px] font-normal leading-snug text-ink-400">{s.does}</span>
              </span>
            </label>
          ))}
        </div>
      </Step>

      <Step n={3} title="How large?">
        <div>
          <SliderField label="Largest size (MP)" hint={maxMp > 16 ? 'high VRAM' : undefined} value={maxMp} onChange={(denoiseMp) => updateDenoise({ denoiseMp })} min={1} max={24} step={0.5} accent="var(--color-k2)" />
          <Note>About {side}×{side}. Smaller images keep their size.</Note>
        </div>
        <div>
          <Toggle checked={upscale} onChange={(denoiseUpscale) => updateDenoise({ denoiseUpscale })} disabled={noKandinsky && !upscale} label="Enlarge 2x with Kandinsky" />
          <Note>
            {noKandinsky
              ? 'Needs ComfyUI-KandinskySR, which is not installed.'
              : upscale
                ? `Doubles width and height after denoising, up to ${denoiseMaxMp({ denoiseMp: maxMp, denoiseUpscale: true }) * 4} MP. Takes longer.`
                : 'Doubles width and height after denoising. Takes longer.'}
          </Note>
        </div>
      </Step>

      {/* stays in view when the steps don't fit */}
      <div className="sticky bottom-0 z-10 mt-2 space-y-1.5 border-y border-white/[0.06] bg-[rgb(16_16_19)] px-4 pb-2 pt-3">
        <Button variant="primary" size="lg" className="w-full rounded-xl" disabled={!list.length || offline || adding > 0 || !!progress} onClick={() => void denoiseAll(list)}>
          <Wand2 className="size-4" />
          {list.length > 1 ? `Denoise ${count(list.length)}` : 'Denoise'}
          {sent > 0 && ' again'}
        </Button>
        <div className="flex min-h-7 items-center justify-between gap-2">
          <p role="status" className="text-[12px] leading-snug text-ink-400">
            {status}
          </p>
          {progress && (
            <Button size="sm" onClick={() => void cancelAll()}>
              Stop
            </Button>
          )}
        </div>
      </div>

      <Section
        title="More options"
        defaultOpen={false}
        className="border-b-0"
        summary={<span className="text-[11.5px] text-ink-400">{[loras > 0 && `${loras} LoRA${loras === 1 ? '' : 's'}`, !i.autoCaption && 'no description', i.enabled && 'used by Generate'].filter(Boolean).join(', ')}</span>}
      >
        <div className="space-y-5 pb-2">
          <SliderField label="Exact strength" value={i.denoise} onChange={(denoise) => update({ denoise })} min={0.05} max={1} step={0.05} accent="var(--color-k2)" />
          <div>
            <Toggle checked={i.autoCaption} onChange={(autoCaption) => update({ autoCaption })} label="Describe each image first" />
            <Note>{i.autoCaption ? 'Tells Krea 2 what is in the picture. Images made here use their own prompt.' : 'Krea 2 gets no description. Light works best then.'}</Note>
          </div>
          <LoraStack inRefine />
          {(i.enabled || list.length === 1) && (
            <div>
              <Toggle checked={i.enabled} onChange={(on) => (on ? void generateFrom(list[0]) : update({ enabled: false }))} label="Start Generate from this image too" />
              <Note>With Krea 2 as the engine, Generate then changes this image instead of starting from nothing.</Note>
              {i.enabled && i.image && <Thumb image={i.image} size={256} alt="The image Generate starts from" className="mt-2 h-20 rounded-lg" />}
            </div>
          )}
          <Note>The Krea 2 model and steps come from Settings.</Note>
        </div>
      </Section>
    </>
  );
}

function Step({ n, title, right, children }: { n: number; title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2.5 px-4 pt-4">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold text-ink-100">
          <span aria-hidden className="flex size-5 items-center justify-center rounded-full bg-white/10 text-[11px]">
            {n}
          </span>
          {title}
        </h3>
        {right}
      </div>
      {children}
    </section>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="mt-1.5 text-[12px] leading-snug text-ink-400">{children}</p>;
