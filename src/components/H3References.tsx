import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Eye, EyeOff, GripVertical, ImagePlus, Plus, Trash2, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { activeH3References, activeH3RefMods, refModTagsFor } from '@/lib/pipelines';
import { comfy } from '@/services/comfyClient';
import { useRefModLibrary } from '@/services/refmods';
import { useRuntime, useStudio } from '@/store/studio';
import type { H3ReferenceSlot, ImageRef } from '@/types/comfy';
import { droppedFiles } from './hooks';
import { insertRefModTag, RefModThumb } from './RefModsPanel';
import { Thumb } from './Thumb';
import { Button, IconButton, Section } from './ui/primitives';

/** Upload one or more local image files and append them to H3's multi-reference list. */
export async function uploadH3References(files: FileList | File[]): Promise<number> {
  if (useStudio.getState().profile !== 'h3') return 0;
  const images = [...files].filter((f) => f.type.startsWith('image/'));
  if (!images.length) return 0;
  const add = useStudio.getState().addH3Reference;
  const notify = useRuntime.getState().notify;
  let added = 0;
  for (const file of images) {
    try {
      const up = await comfy.uploadImage(file, { subfolder: 'studio_h3_refs' });
      add({ filename: up.name, subfolder: up.subfolder, type: 'input' });
      added++;
    } catch (e) {
      notify('error', (e as Error).message);
    }
  }
  if (added > 0) {
    const activeCount = activeH3References(useStudio.getState().h3.references).length;
    const firstNum = Math.max(1, activeCount - added + 1);
    const tagSummary = added === 1 ? `<Picture ${activeCount}>` : `<Picture ${firstNum}>–<Picture ${activeCount}>`;
    notify('info', `Added ${added} reference${added === 1 ? '' : 's'} (${tagSummary})`);
  }
  return added;
}

/** Add an existing ComfyUI image (e.g. from the canvas) as the next H3 reference (only while H3 Image is active). */
export function addImageAsH3Reference(image: ImageRef): void {
  const st = useStudio.getState();
  if (st.profile !== 'h3') return;
  st.addH3Reference(image);
  const num = activeH3References(useStudio.getState().h3.references).length;
  useRuntime.getState().notify('info', `Added as <Picture ${num}>`);
}

/** Insert `<Picture N>` cleanly at the end of the positive prompt. */
export function insertH3PictureTag(pictureNumber: number): void {
  const st = useStudio.getState();
  const tag = `<Picture ${pictureNumber}>`;
  const cur = st.positive;
  const next = cur.trim() ? `${cur.trimEnd()} ${tag}` : tag;
  st.setPrompt('positive', next);
  useRuntime.getState().notify('info', `Inserted ${tag}`);
}

/** Map each enabled slot's id to its 1-based `<Picture N>` number in prompt order. */
export function pictureNumbersFor(refs: H3ReferenceSlot[]): Map<string, number> {
  const map = new Map<string, number>();
  let n = 0;
  for (const r of refs) {
    if (r.enabled && r.image?.filename) {
      n += 1;
      map.set(r.id, n);
    }
  }
  return map;
}

/**
 * Shared H3 multi-reference manager used identically in Settings and Expand (and synced with Composer).
 * Never renders when Krea 2 is selected.
 */
export function H3ReferencesManager({ compact = false }: { compact?: boolean }) {
  const profile = useStudio((s) => s.profile);
  const refs = useStudio((s) => s.h3.references ?? []);
  const reorder = useStudio((s) => s.reorderH3References);
  const clear = useStudio((s) => s.clearH3References);
  const history = useStudio((s) => s.history);
  const selectedId = useRuntime((s) => s.selectedId);
  const notify = useRuntime((s) => s.notify);
  const shown = history.find((h) => h.id === selectedId) ?? history[0];

  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  const picNums = useMemo(() => pictureNumbersFor(refs), [refs]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  if (profile !== 'h3') return null;

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = refs.findIndex((r) => r.id === e.active.id);
    const to = refs.findIndex((r) => r.id === e.over!.id);
    if (from >= 0 && to >= 0) reorder(from, to);
  };

  const handleFiles = async (files?: FileList | File[] | null) => {
    if (!files?.length) return;
    setBusy(true);
    await uploadH3References(files);
    setBusy(false);
  };

  return (
    <div className="space-y-2">
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          void handleFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {refs.length > 0 && (
        <div className="space-y-1.5">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={refs.map((r) => r.id)} strategy={verticalListSortingStrategy}>
              {refs.map((slot) => (
                <ReferenceRow key={slot.id} slot={slot} pictureNum={picNums.get(slot.id)} />
              ))}
            </SortableContext>
          </DndContext>
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void droppedFiles(e.dataTransfer).then(handleFiles, (err: Error) => notify('error', err.message));
          }}
          className={cn(
            'flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-dashed px-3 text-[11.5px] transition-colors focus-visible:outline-2 focus-visible:outline-accent',
            compact ? 'py-1.5' : 'py-2',
            over ? 'border-h3 bg-h3/10 text-ink-100' : 'border-white/10 text-ink-400 hover:border-h3/40 hover:text-ink-200',
            busy && 'animate-pulse',
          )}
        >
          <ImagePlus className="size-3.5 shrink-0 text-h3" />
          <span>{refs.length > 0 ? 'Add or drop photos' : 'Drop or browse reference photos'}</span>
        </button>
        {shown && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => addImageAsH3Reference(shown.images[0])} title="Add the current canvas image as a reference">
            Canvas
          </Button>
        )}
        {compact && refs.length > 0 && (
          <IconButton label="Clear all references" onClick={clear} className="size-7 hover:text-danger">
            <Trash2 className="size-3.5" />
          </IconButton>
        )}
      </div>
    </div>
  );
}

/** Settings panel wrapper for H3 multi-reference images (<Picture 1>, <Picture 2>, ...). Hidden on Krea 2. */
export function H3ReferencesPanel() {
  const profile = useStudio((s) => s.profile);
  const refs = useStudio((s) => s.h3.references ?? []);
  const clear = useStudio((s) => s.clearH3References);
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const picNums = useMemo(() => pictureNumbersFor(refs), [refs]);
  const activeCount = picNums.size;

  if (profile !== 'h3') return null;

  return (
    <Section
      title="References"
      defaultOpen={refs.length > 0}
      autoOpen={refs.length > 0}
      summary={
        <span className={cn('font-mono text-[10.5px]', activeCount > 0 ? 'text-h3' : 'text-ink-500')}>
          {activeCount > 0 ? `${activeCount} active` : 'none'}
        </span>
      }
      right={
        <div className="flex items-center gap-1">
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={async (e) => {
              const files = e.target.files;
              e.target.value = '';
              if (!files?.length) return;
              setBusy(true);
              await uploadH3References(files);
              setBusy(false);
            }}
          />
          {refs.length > 0 && (
            <IconButton label="Clear all references" onClick={clear} className="size-6 hover:text-danger">
              <Trash2 className="size-3" />
            </IconButton>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => fileInput.current?.click()} className="h-6 px-2 text-[11.5px]">
            <Plus className="size-3" /> Add
          </Button>
        </div>
      }
    >
      <H3ReferencesManager />
    </Section>
  );
}

function ReferenceRow({ slot, pictureNum }: { slot: H3ReferenceSlot; pictureNum?: number }) {
  const update = useStudio((s) => s.updateH3Reference);
  const toggle = useStudio((s) => s.toggleH3Reference);
  const remove = useStudio((s) => s.removeH3Reference);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: slot.id });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'flex items-center gap-2 rounded-lg border bg-ink-900/70 p-1.5 transition-opacity',
        isDragging ? 'z-10 border-h3/50 shadow-xl' : 'border-white/[0.07]',
        !slot.enabled && 'opacity-45',
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label="Drag to reorder reference"
        className="cursor-grab touch-none rounded p-0.5 text-ink-500 hover:text-ink-300 active:cursor-grabbing"
      >
        <GripVertical className="size-3.5" />
      </button>
      <Thumb image={slot.image} size={128} alt={slot.image.filename} className="size-9 shrink-0 rounded-md bg-ink-950 object-cover" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-1.5">
          {pictureNum ? (
            <button
              type="button"
              onClick={() => insertH3PictureTag(pictureNum)}
              title={`Insert <Picture ${pictureNum}> into prompt`}
              className="shrink-0 font-mono text-[10.5px] font-medium text-h3 hover:underline"
            >
              &lt;Picture {pictureNum}&gt;
            </button>
          ) : (
            <span className="shrink-0 font-mono text-[10.5px] text-ink-500">off</span>
          )}
          <input
            value={slot.label ?? ''}
            onChange={(e) => update(slot.id, { label: e.target.value })}
            placeholder="Name / role (optional)…"
            aria-label={`Label for ${slot.image.filename}`}
            className="min-w-0 flex-1 bg-transparent text-[11.5px] text-ink-200 outline-none placeholder:text-ink-500"
          />
        </div>
      </div>
      <div className="flex shrink-0 items-center">
        <IconButton label={slot.enabled ? 'Bypass' : 'Enable'} onClick={() => toggle(slot.id)} className="size-6">
          {slot.enabled ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
        </IconButton>
        <IconButton label="Remove" onClick={() => remove(slot.id)} className="size-6 hover:text-danger">
          <X className="size-3" />
        </IconButton>
      </div>
    </div>
  );
}

/** Compact inline reference & RefMod pills shown inside the Composer ONLY when H3 is active. */
export function H3ComposerRefsBar() {
  const profile = useStudio((s) => s.profile);
  const refs = useStudio((s) => s.h3.references ?? []);
  const mods = useStudio((s) => s.h3.refMods ?? []);
  const bindTags = useStudio((s) => Boolean(s.h3.refModBindTags));
  const update = useStudio((s) => s.updateH3Reference);
  const toggle = useStudio((s) => s.toggleH3Reference);
  const remove = useStudio((s) => s.removeH3Reference);
  const clear = useStudio((s) => s.clearH3References);
  const toggleMod = useStudio((s) => s.toggleH3RefMod);
  const removeMod = useStudio((s) => s.removeH3RefMod);
  const clearMods = useStudio((s) => s.clearH3RefMods);
  const datasetsDir = useRefModLibrary((s) => s.datasetsDir);
  const picNums = useMemo(() => pictureNumbersFor(refs), [refs]);
  const activePhotoCount = picNums.size;
  const modTags = useMemo(() => refModTagsFor(mods, activePhotoCount), [mods, activePhotoCount]);

  if (profile !== 'h3' || (refs.length === 0 && mods.length === 0)) return null;

  const activeModCount = activeH3RefMods(mods).length;
  const showModTags = bindTags && activePhotoCount === 0 && activeModCount > 0;

  return (
    <div className="mx-3 flex items-center gap-1.5 overflow-x-auto border-t border-white/[0.06] py-2">
      {mods.map((mod) => {
        const display = mod.label?.trim() || mod.name.split('/').pop() || mod.name;
        const tag = showModTags ? modTags.get(mod.id) : undefined;
        return (
          <div
            key={mod.id}
            className={cn(
              'flex shrink-0 items-center gap-1.5 rounded-full border bg-h3/10 py-0.5 pl-0.5 pr-1.5 transition-opacity',
              mod.enabled ? 'border-h3/50' : 'border-white/[0.06] opacity-45',
            )}
          >
            <button
              type="button"
              onClick={() => toggleMod(mod.id)}
              title={mod.enabled ? 'Click avatar to bypass RefMod' : 'Click avatar to enable RefMod'}
              className="size-6 shrink-0 overflow-hidden rounded-full bg-ink-950"
            >
              <RefModThumb name={mod.name} source="refmod" datasetsDir={datasetsDir} size={96} className="size-full" />
            </button>
            {tag ? (
              <button
                type="button"
                onClick={() => insertRefModTag(tag)}
                title={`Click to insert ${tag} into prompt`}
                className="shrink-0 font-mono text-[10.5px] font-semibold text-h3 hover:underline"
              >
                {tag}
              </button>
            ) : (
              <span className="shrink-0 rounded bg-h3/20 px-1 py-px font-mono text-[9.5px] font-semibold text-h3">MOD</span>
            )}
            <span className="max-w-28 truncate text-[11px] font-medium text-ink-100" title={mod.name}>
              {display}
            </span>
            {(mod.strength < 0.99 || (mod.copies ?? 1) > 1) && (
              <span className="font-mono text-[10px] text-ink-400">
                {mod.strength < 0.99 ? mod.strength.toFixed(2) : ''}
                {(mod.copies ?? 1) > 1 ? ` ×${mod.copies}` : ''}
              </span>
            )}
            <button
              type="button"
              aria-label={`Remove RefMod ${display}`}
              onClick={() => removeMod(mod.id)}
              className="rounded-full p-0.5 text-ink-400 transition-colors hover:text-danger"
            >
              <X className="size-3" />
            </button>
          </div>
        );
      })}
      {refs.map((slot) => {
        const num = picNums.get(slot.id);
        return (
          <div
            key={slot.id}
            className={cn(
              'flex shrink-0 items-center gap-1.5 rounded-full border bg-ink-900/90 py-0.5 pl-0.5 pr-1.5 transition-opacity',
              slot.enabled ? 'border-h3/35' : 'border-white/[0.06] opacity-45',
            )}
          >
            <button
              type="button"
              onClick={() => toggle(slot.id)}
              title={slot.enabled ? 'Click thumbnail to bypass' : 'Click thumbnail to enable'}
              className="size-6 shrink-0 overflow-hidden rounded-full bg-ink-950"
            >
              <Thumb image={slot.image} size={96} alt={slot.image.filename} className="size-full object-cover" />
            </button>
            {num ? (
              <button
                type="button"
                onClick={() => insertH3PictureTag(num)}
                title={`Click to insert <Picture ${num}> into prompt`}
                className="shrink-0 font-mono text-[11px] font-semibold text-h3 hover:underline"
              >
                #{num}
              </button>
            ) : (
              <span className="font-mono text-[10.5px] text-ink-500">off</span>
            )}
            <input
              value={slot.label ?? ''}
              onChange={(e) => update(slot.id, { label: e.target.value })}
              placeholder="label…"
              aria-label={`Label for ${slot.image.filename}`}
              className="w-20 bg-transparent text-[11px] text-ink-200 outline-none placeholder:text-ink-500 focus:w-28 transition-[width]"
            />
            <button
              type="button"
              aria-label={`Remove ${slot.image.filename}`}
              onClick={() => remove(slot.id)}
              className="rounded-full p-0.5 text-ink-500 transition-colors hover:text-danger"
            >
              <X className="size-3" />
            </button>
          </div>
        );
      })}
      {refs.length + mods.length > 1 && (
        <button
          type="button"
          onClick={() => {
            if (refs.length) clear();
            if (mods.length) clearMods();
          }}
          title="Clear all references and RefMods"
          className="flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[10.5px] text-ink-500 transition-colors hover:bg-white/[0.06] hover:text-danger"
        >
          <Trash2 className="size-3" /> Clear
        </button>
      )}
    </div>
  );
}
