import { FolderOpen, Image as ImageIcon, ImagePlus, Images, Replace, ScanText, Trash2, Wand2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { cn } from '@/lib/cn';
import { dimsForAspect } from '@/lib/text';
import { comfy } from '@/services/comfyClient';
import { cancelAll, denoiseAll, denoiseMaxMp } from '@/services/generation';
import { captionerLabel, captionFor, interrogatorOptions, pickCaptioner, refreshQwen38Status, useInterrogate } from '@/services/interrogate';
import { activeReplaceRules, usePromptReplace } from '@/services/promptReplace';
import { denoisePictures, useRuntime, useStudio } from '@/store/studio';
import type { DenoisePicture, ImageRef } from '@/types/comfy';
import { droppedFiles, useCombo, usePasteFiles } from './hooks';
import { ModelRadios } from './InterrogatePanel';
import { DenoiseRefModBanner, guardDenoiseRun } from './RefModConflict';
import { LoraStack } from './RightDeck';
import { Thumb } from './Thumb';
import { Button, FieldLabel, IconButton, Section, SliderField, Toggle } from './ui/primitives';

const imgKey = (r: ImageRef) => `${r.type}/${r.subfolder}/${r.filename}`;

export { denoisePictures };

const count = (n: number) => `${n} image${n === 1 ? '' : 's'}`;

/** Clear also stops any folder uploads still under way. */
let clears = 0;

/**
 * Streamlined Krea 2 Denoise panel:
 * - Pre-fills the current canvas image by default whenever opened (without hijacking a manual batch/upload).
 * - Direct sliders for Denoise Strength and Max Resolution (MP) + Kandinsky 2x SR toggle.
 * - Always visually reads image captions via the VLM captioner first (with a live preview/edit box when 1 image is loaded).
 */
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
  const manual = useRuntime((s) => s.denoiseManual);
  const cleared = useRuntime((s) => s.denoiseCleared);
  const adding = useRuntime((s) => s.denoiseAdding);
  const progress = useRuntime((s) => s.denoiseProgress);
  const sent = useRuntime((s) => s.denoiseSent);
  const add = useRuntime((s) => s.addToDenoise);
  const updatePrompt = useRuntime((s) => s.updateDenoisePrompt);
  const notify = useRuntime((s) => s.notify);
  const set = useRuntime((s) => s.set);

  const captioner = useInterrogate((s) => s.captioner);
  const qwen38Available = useInterrogate((s) => s.qwen38Available);
  const captionCache = useInterrogate((s) => s.cache);
  const replaceRules = usePromptReplace((s) => s.rules);
  const replaceAutoApply = usePromptReplace((s) => s.autoApply);
  const replaceIncludeDenoise = usePromptReplace((s) => s.includeDenoise);
  const activeDenoiseReplaceCount = useMemo(
    () => (replaceAutoApply && replaceIncludeDenoise ? activeReplaceRules(replaceRules).length : 0),
    [replaceAutoApply, replaceIncludeDenoise, replaceRules],
  );
  const clips = useCombo('CLIPLoader', 'clip_name');
  const models = useMemo(() => interrogatorOptions(clips, qwen38Available).map((c) => c.clip_name), [clips, qwen38Available]);
  const activeModel = useMemo(() => pickCaptioner(clips, captioner, qwen38Available)?.clip_name, [clips, captioner, qwen38Available]);

  const file = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [readingSingle, setReadingSingle] = useState(false);

  const shown = history.find((h) => h.id === selectedId) ?? history[0];
  const shownImg = shown?.images[0];

  useEffect(() => {
    void refreshQwen38Status();
  }, []);

  // Default to the current canvas image whenever Denoise is opened without a manual batch/upload
  useEffect(() => {
    if (!shownImg || adding > 0 || progress) return;
    if (!cleared && (list.length === 0 || !manual)) {
      const key = imgKey(shownImg);
      if (list.length !== 1 || imgKey(list[0].image) !== key) {
        add([{ image: shownImg, prompt: '' }], { replace: true, manual: false });
      }
    }
  }, [shownImg, cleared, manual, list, adding, progress, add]);

  const single = list.length === 1 ? list[0] : null;
  const singleKey = single ? imgKey(single.image) : '';
  const cachedSingleCaption = single && activeModel ? captionCache[`${activeModel}|${singleKey}`] ?? '' : '';
  const singleCaption = single ? single.prompt || cachedSingleCaption : '';
  const isCanvasSingle = !!(single && shownImg && imgKey(single.image) === imgKey(shownImg));
  const canResetToCanvas = !!(shownImg && (!single || !isCanvasSingle));

  const readSingleCaption = async (force = false) => {
    if (!single || readingSingle || offline) return;
    setReadingSingle(true);
    try {
      if (force && activeModel) {
        const cacheKey = `${activeModel}|${singleKey}`;
        useInterrogate.setState((s) => {
          const next = { ...s.cache };
          delete next[cacheKey];
          return { cache: next };
        });
      }
      const text = await captionFor(single.image);
      updatePrompt(singleKey, text);
    } catch (e) {
      notify('error', (e as Error).message);
    } finally {
      setReadingSingle(false);
    }
  };

  const upload = async (files: FileList | File[] | null) => {
    const images = [...(files ?? [])].filter((f) => f.type.startsWith('image/'));
    if (!images.length) return notify('error', 'No images found. Only image files can be denoised.');
    const before = clears;
    const failed: string[] = [];
    const replaceAutoCanvas = !useRuntime.getState().denoiseManual;
    let firstReplaced = false;
    const left = (n: number) => useRuntime.setState((s) => ({ denoiseAdding: s.denoiseAdding + n }));
    left(images.length);
    for (const f of images) {
      if (clears === before) {
        try {
          const up = await comfy.uploadImage(f, { subfolder: 'studio_img2img' });
          if (clears === before) {
            const shouldReplace = replaceAutoCanvas && !firstReplaced;
            firstReplaced = true;
            add([{ image: { filename: up.name, subfolder: up.subfolder, type: 'input' }, prompt: '' }], { replace: shouldReplace, manual: true });
          }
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

  const useCanvasNow = () => {
    if (!shownImg) return;
    add([{ image: shownImg, prompt: '' }], { replace: true, manual: false });
  };

  const removeOne = (target: DenoisePicture) => {
    const rest = list.filter((x) => x !== target);
    set({
      denoiseList: rest,
      denoiseSent: 0,
      denoiseManual: true,
      denoiseCleared: rest.length === 0,
    });
  };

  const clearAllImages = () => {
    clears++;
    set({ denoiseList: [], denoiseSent: 0, denoiseManual: true, denoiseCleared: true });
  };

  const runDenoise = () => {
    if (!list.length || offline || adding > 0 || !!progress) return;
    guardDenoiseRun(list, () => {
      // Sync cached caption onto single image if user hasn't overridden it, otherwise denoiseAll reads via captionFor()
      const payload = list.map((p) => {
        if (p.prompt.trim()) return p;
        const hit = activeModel ? captionCache[`${activeModel}|${imgKey(p.image)}`] : '';
        return hit ? { ...p, prompt: hit } : p;
      });
      void denoiseAll(payload);
    });
  };

  const status = progress
    ? `Captioning & queueing ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`
    : readingSingle
      ? 'Reading image caption…'
      : adding
        ? `Uploading images (${adding} left)…`
        : offline
          ? 'ComfyUI is not connected.'
          : !list.length
            ? 'Drop, paste, or pick images to denoise.'
            : sent
              ? `${count(sent)} queued → results appear on Canvas & Library.`
              : `Reads each image caption first, then denoises with Krea 2.`;

  return (
    <div className="flex flex-col">
      <DenoiseRefModBanner list={list} className="mx-4 mt-3.5" />
      {/* Target image(s) */}
      <div className="space-y-2.5 border-b border-white/[0.06] px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-[12px] font-medium text-ink-200">
            <span>Target</span>
            {isCanvasSingle && (
              <span className="rounded-full border border-k2/40 bg-k2/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-k2">
                Canvas image
              </span>
            )}
            {list.length > 1 && (
              <span className="rounded-full bg-white/10 px-2 py-0.5 font-mono text-[10px] text-ink-200">
                {count(list.length)}
              </span>
            )}
          </span>
          <div className="flex items-center gap-1">
            {canResetToCanvas && (
              <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px] text-k2 hover:text-k2" onClick={useCanvasNow} title="Reset target to the current canvas image">
                <ImageIcon className="size-3" /> This canvas
              </Button>
            )}
            {list.length > 0 && (
              <IconButton label="Clear images" onClick={clearAllImages} className="size-6 hover:text-danger">
                <Trash2 className="size-3" />
              </IconButton>
            )}
          </div>
        </div>

        <div {...drop} className={cn('rounded-xl border border-dashed transition-colors', over ? 'border-k2 bg-k2/10' : 'border-ink-700 bg-ink-950/40')}>
          {single ? (
            <div className="relative flex items-center gap-3 p-2.5">
              <Thumb image={single.image} size={320} alt={single.image.filename} className="size-20 shrink-0 rounded-lg bg-ink-950 object-cover ring-1 ring-white/10" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="truncate font-mono text-[11px] text-ink-200" title={single.image.filename}>
                  {single.image.filename}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => choose(false)}>
                    <ImagePlus className="size-3" /> Add / Replace
                  </Button>
                  <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => choose(true)} title="Add all images in a folder">
                    <FolderOpen className="size-3" /> Folder
                  </Button>
                  {history.length > 0 && (
                    <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={onLibrary}>
                      <Images className="size-3" /> Library
                    </Button>
                  )}
                </div>
              </div>
              <button
                type="button"
                aria-label={`Remove ${single.image.filename}`}
                onClick={() => removeOne(single)}
                className="self-start rounded-md p-1 text-ink-500 hover:bg-white/[0.06] hover:text-ink-100"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : list.length > 1 ? (
            <div className="grid max-h-60 grid-cols-3 gap-2 overflow-y-auto p-2 max-md:grid-cols-4">
              {list.map((p) => (
                <div key={comfy.viewUrl(p.image)} className="relative aspect-square">
                  <Thumb image={p.image} size={256} alt={p.image.filename} title={p.image.filename} loading="lazy" className="size-full rounded-lg bg-ink-950 object-cover text-[10px]" />
                  <button
                    type="button"
                    aria-label={`Remove ${p.image.filename}`}
                    title="Remove"
                    onClick={() => removeOne(p)}
                    className="absolute right-1 top-1 flex size-6 items-center justify-center rounded-md bg-black/75 text-white/85 hover:bg-black hover:text-white focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:size-8"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                title="Choose, drop, or paste with Ctrl+V"
                onClick={() => choose(false)}
                className="flex aspect-square flex-col items-center justify-center gap-1 rounded-lg bg-white/[0.04] text-[11.5px] text-ink-300 hover:bg-white/[0.08] hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-accent"
              >
                <ImagePlus className="size-4" /> Add
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => choose(false)}
              className="flex h-28 w-full flex-col items-center justify-center gap-1 rounded-xl text-[12.5px] font-medium text-ink-200 hover:bg-white/[0.03] focus-visible:outline-2 focus-visible:outline-accent"
            >
              <ImagePlus className="mb-0.5 size-5 text-k2" />
              Drop, paste, or browse images
              <span className="text-[11px] font-normal text-ink-500 pointer-coarse:hidden">Ctrl+V pastes · folders supported</span>
            </button>
          )}
        </div>

        <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => (void upload(e.target.files), (e.target.value = ''))} />

        {!single && (
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" className="flex-1" title="Adds every image in the folder and its subfolders" onClick={() => choose(true)}>
              <FolderOpen className="size-3.5" /> Folder
            </Button>
            {shownImg && (
              <Button size="sm" className="flex-1" onClick={useCanvasNow}>
                <ImageIcon className="size-3.5" /> This canvas
              </Button>
            )}
            {history.length > 0 && (
              <Button size="sm" className="flex-1" onClick={onLibrary}>
                <Images className="size-3.5" /> Library
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Direct Denoise Sliders */}
      <div className="space-y-3.5 border-b border-white/[0.06] px-4 py-3.5">
        <SliderField
          label="Denoise strength"
          value={i.denoise}
          onChange={(denoise) => update({ denoise })}
          min={0.05}
          max={1}
          step={0.05}
          accent="var(--color-k2)"
        />
        <SliderField
          label="Max resolution"
          hint={maxMp > 16 ? 'high VRAM' : `~${side}×${side}`}
          value={maxMp}
          onChange={(denoiseMp) => updateDenoise({ denoiseMp })}
          min={1}
          max={24}
          step={0.5}
          format={(v) => `${v} MP`}
          accent="var(--color-k2)"
        />
        <div className="space-y-1">
          <Toggle
            checked={upscale}
            onChange={(denoiseUpscale) => updateDenoise({ denoiseUpscale })}
            disabled={noKandinsky && !upscale}
            label="Kandinsky SR 2.0 2x upscale"
          />
          {noKandinsky ? (
            <p className="text-[11px] text-danger">ComfyUI-KandinskySR is not installed.</p>
          ) : upscale ? (
            <p className="text-[11px] text-ink-500">
              Doubles width &amp; height after Krea 2 (up to {denoiseMaxMp({ denoiseMp: maxMp, denoiseUpscale: true }) * 4} MP).
            </p>
          ) : null}
        </div>
      </div>

      {/* Image Caption (Always Read First) */}
      <div className="space-y-2.5 border-b border-white/[0.06] px-4 py-3.5">
        {single ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel>
                {readingSingle ? 'Reading image caption…' : 'Image caption (read first)'}
              </FieldLabel>
              <Button
                size="sm"
                variant="ghost"
                disabled={offline || readingSingle || !activeModel}
                onClick={() => void readSingleCaption(!!singleCaption)}
                className="h-6 px-2 text-[11px]"
                title="Read or refresh visual caption from the image pixels"
              >
                <ScanText className="size-3" /> {singleCaption ? 'Re-read' : 'Read now'}
              </Button>
            </div>
            <div className="relative">
              <textarea
                rows={4}
                value={singleCaption}
                onChange={(e) => updatePrompt(singleKey, e.target.value)}
                placeholder={
                  readingSingle
                    ? ''
                    : `Automatically read from the image by ${activeModel ? captionerLabel(activeModel) : 'the VLM captioner'} when you press Denoise (or click Read now to preview & edit).`
                }
                aria-label="Image caption for Denoise"
                className="block w-full resize-y rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-[12.5px] leading-relaxed text-ink-100 outline-none placeholder:text-ink-500 focus:border-k2/60"
              />
              {readingSingle && <div className="shimmer pointer-events-none absolute inset-0 overflow-hidden rounded-lg" />}
            </div>
          </>
        ) : (
          <p className="text-[11.5px] leading-snug text-ink-400">
            Every image is visually captioned first with{' '}
            <span className="font-medium text-ink-200">{activeModel ? captionerLabel(activeModel) : 'the VLM captioner'}</span>{' '}
            before Krea 2 denoises it.
          </p>
        )}

        {activeDenoiseReplaceCount > 0 && (
          <p className="flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[11px] text-amber-200">
            <Replace className="size-3.5 shrink-0 text-amber-400" />
            <span>
              Global Word Replacer ({activeDenoiseReplaceCount} rule{activeDenoiseReplaceCount === 1 ? '' : 's'}) will also run on Denoise captions.
            </span>
          </p>
        )}

        {models.length > 1 && (
          <ModelRadios
            label="Captioner"
            hint="shared with Interrogate"
            models={models}
            active={activeModel}
            onPick={(name) => useInterrogate.setState({ captioner: name })}
          />
        )}
      </div>

      {/* Krea 2 LoRAs */}
      <Section
        title="Krea 2 LoRAs"
        defaultOpen={false}
        className="border-b-0"
        summary={<span className="font-mono text-[10.5px] text-ink-500">{loras > 0 ? `${loras} active` : 'none'}</span>}
      >
        <LoraStack inRefine />
      </Section>

      {/* Sticky Action Bar */}
      <div className="sticky bottom-0 z-10 mt-auto space-y-1.5 border-t border-white/[0.06] bg-[rgb(16_16_19)] px-4 pb-3 pt-3">
        <button
          type="button"
          disabled={!list.length || offline || adding > 0 || readingSingle || !!progress}
          onClick={runDenoise}
          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-k2 px-4 text-[13.5px] font-semibold text-ink-950 shadow-sm transition-all hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-k2 disabled:pointer-events-none disabled:opacity-40"
        >
          <Wand2 className="size-4" />
          <span>
            {list.length > 1 ? `Denoise ${count(list.length)} · K2` : isCanvasSingle ? 'Denoise This · K2' : 'Denoise · K2'}
            {sent > 0 ? ' again' : ''}
          </span>
        </button>
        <div className="flex min-h-6 items-center justify-between gap-2">
          <p role="status" className="text-[11.5px] leading-snug text-ink-400">
            {status}
          </p>
          {progress && (
            <Button size="sm" onClick={() => void cancelAll()}>
              Stop
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
