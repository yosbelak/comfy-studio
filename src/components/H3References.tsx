import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Eye, EyeOff, GripVertical, ImagePlus, Plus, Trash2, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { activeH3References } from '@/lib/pipelines';
import { comfy } from '@/services/comfyClient';
import { useRuntime, useStudio } from '@/store/studio';
import type { H3ReferenceSlot, ImageRef } from '@/types/comfy';
import { Thumb } from './Thumb';
import { Button, IconButton, Section } from './ui/primitives';

/** Upload one or more local image files and append them to H3's multi-reference list. */
export async function uploadH3References(files: FileList | File[]): Promise<number> {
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
    notify('info', `Added ${added} H3 reference${added === 1 ? '' : 's'} (${tagSummary})`);
  }
  return added;
}

/** Add an existing ComfyUI image (e.g. from the canvas) as the next H3 reference and switch to H3 Image. */
export function addImageAsH3Reference(image: ImageRef): void {
  const st = useStudio.getState();
  st.addH3Reference(image);
  if (st.profile !== 'h3') st.setProfile('h3');
  const num = activeH3References(useStudio.getState().h3.references).length;
  useRuntime.getState().notify('info', `Added as <Picture ${num}> for H3 Image`);
}

/** Insert `<Picture N>` cleanly at the end of the positive prompt. */
export function insertH3PictureTag(pictureNumber: number): void {
  const st = useStudio.getState();
  const tag = `<Picture ${pictureNumber}>`;
  const cur = st.positive;
  const next = cur.trim() ? `${cur.trimEnd()} ${tag}` : tag;
  st.setPrompt('positive', next);
  useRuntime.getState().notify('info', `Inserted ${tag} into prompt`);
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

const StageBadge = ({ active, text }: { active: boolean; text: string }) => (
  <span
    className={cn(
      'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px]',
      active ? 'border-white/15 bg-white/[0.06] text-ink-200' : 'border-ink-800 text-ink-500',
    )}
  >
    <span className="size-1.5 rounded-full" style={{ background: active ? 'var(--color-h3)' : 'var(--color-ink-600)' }} />
    {text}
  </span>
);

/** Settings sidebar panel for MiniMax H3 Image multi-reference conditioning (<Picture 1>, <Picture 2>, ...). */
export function H3ReferencesPanel() {
  const refs = useStudio((s) => s.h3.references ?? []);
  const reorder = useStudio((s) => s.reorderH3References);
  const clear = useStudio((s) => s.clearH3References);
  const history = useStudio((s) => s.history);
  const selectedId = useRuntime((s) => s.selectedId);
  const shown = history.find((h) => h.id === selectedId) ?? history[0];

  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  const picNums = useMemo(() => pictureNumbersFor(refs), [refs]);
  const activeCount = picNums.size;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = refs.findIndex((r) => r.id === e.active.id);
    const to = refs.findIndex((r) => r.id === e.over!.id);
    if (from >= 0 && to >= 0) reorder(from, to);
  };

  const handleFiles = async (files?: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    await uploadH3References(files);
    setBusy(false);
  };

  return (
    <Section
      title="Reference images"
      defaultOpen
      summary={<StageBadge active={activeCount > 0} text={activeCount > 0 ? `${activeCount} active` : 'none'} />}
      right={
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => fileInput.current?.click()}>
          <Plus className="size-3.5" /> Add
        </Button>
      }
    >
      <div className="space-y-2.5">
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
            void handleFiles(e.dataTransfer.files);
          }}
          className={cn(
            'flex w-full items-center justify-center gap-2 rounded-lg border border-dashed px-3 text-[12px] transition-colors focus-visible:outline-2 focus-visible:outline-accent',
            refs.length === 0 ? 'py-4' : 'py-2.5',
            over ? 'border-h3 bg-h3/10 text-ink-100' : 'border-ink-700 text-ink-400 hover:border-ink-600 hover:text-ink-200',
            busy && 'animate-pulse',
          )}
        >
          <ImagePlus className="size-3.5 shrink-0" />
          <span>{refs.length === 0 ? 'Drop or add reference photos' : 'Add more reference photos'}</span>
        </button>

        <div className="flex items-center gap-1.5">
          {shown && (
            <Button size="sm" variant="ghost" className="flex-1" disabled={busy} onClick={() => addImageAsH3Reference(shown.images[0])}>
              <ImagePlus className="size-3.5" /> Use canvas image
            </Button>
          )}
          {refs.length > 0 && (
            <Button size="sm" variant="ghost" className="text-ink-400 hover:text-danger" onClick={clear}>
              <Trash2 className="size-3.5" /> Clear
            </Button>
          )}
        </div>

        <p className="text-[11px] leading-snug text-ink-500">
          Refer to active photos in your prompt as <code className="font-mono text-ink-300">&lt;Picture 1&gt;</code>,{' '}
          <code className="font-mono text-ink-300">&lt;Picture 2&gt;</code>… Click a tag to insert it. Anchored natively via H3 VAE + Qwen3-VL (no LoRA).
        </p>
      </div>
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
        'flex items-center gap-2 rounded-lg border bg-ink-850 p-1.5 transition-opacity',
        isDragging ? 'z-10 border-ink-500 shadow-xl' : 'border-ink-700',
        !slot.enabled && 'opacity-50',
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
      <Thumb image={slot.image} size={160} alt={slot.image.filename} className="size-11 shrink-0 rounded-md border border-ink-700 bg-ink-950 object-cover" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-1.5">
          {pictureNum ? (
            <button
              type="button"
              onClick={() => insertH3PictureTag(pictureNum)}
              title={`Insert <Picture ${pictureNum}> into the prompt`}
              className="inline-flex shrink-0 items-center rounded border border-h3/40 bg-h3/12 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-h3 transition-colors hover:bg-h3/20"
            >
              &lt;Picture {pictureNum}&gt;
            </button>
          ) : (
            <span className="inline-flex shrink-0 items-center rounded border border-ink-700 px-1.5 py-0.5 font-mono text-[10.5px] text-ink-500">bypassed</span>
          )}
          <span className="truncate text-[10.5px] text-ink-500" title={slot.image.filename}>
            {slot.image.filename}
          </span>
        </div>
        <input
          value={slot.label ?? ''}
          onChange={(e) => update(slot.id, { label: e.target.value })}
          placeholder="Label for Expand (e.g. Obama)…"
          aria-label={`Label for ${slot.image.filename}`}
          className="block w-full rounded border border-ink-800 bg-ink-950/70 px-1.5 py-0.5 text-[11px] text-ink-200 outline-none placeholder:text-ink-600 focus:border-h3/50"
        />
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton label={slot.enabled ? 'Bypass reference' : 'Enable reference'} onClick={() => toggle(slot.id)}>
          {slot.enabled ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        </IconButton>
        <IconButton label="Remove reference" onClick={() => remove(slot.id)} className="hover:text-danger">
          <X className="size-3.5" />
        </IconButton>
      </div>
    </div>
  );
}

/** Compact inline reference strip shown inside the Composer when H3 has reference images loaded. */
export function H3ComposerRefsBar({ onAddClick }: { onAddClick: () => void }) {
  const refs = useStudio((s) => s.h3.references ?? []);
  const toggle = useStudio((s) => s.toggleH3Reference);
  const remove = useStudio((s) => s.removeH3Reference);
  const picNums = useMemo(() => pictureNumbersFor(refs), [refs]);

  if (refs.length === 0) return null;

  return (
    <div className="mx-3.5 flex items-center gap-2 overflow-x-auto border-t border-ink-800/80 py-2">
      {refs.map((slot) => {
        const num = picNums.get(slot.id);
        return (
          <div
            key={slot.id}
            className={cn(
              'group relative flex shrink-0 items-center gap-1.5 rounded-lg border bg-ink-900/90 py-1 pl-1 pr-1.5 transition-opacity',
              slot.enabled ? 'border-h3/30' : 'border-ink-800 opacity-50',
            )}
          >
            <button
              type="button"
              onClick={() => toggle(slot.id)}
              title={slot.enabled ? 'Click thumbnail to bypass' : 'Click thumbnail to enable'}
              className="relative size-8 shrink-0 overflow-hidden rounded border border-ink-700 bg-ink-950"
            >
              <Thumb image={slot.image} size={128} alt={slot.image.filename} className="size-full object-cover" />
            </button>
            {num ? (
              <button
                type="button"
                onClick={() => insertH3PictureTag(num)}
                title={`Click to insert <Picture ${num}> into prompt`}
                className="font-mono text-[10.5px] font-medium text-h3 hover:underline"
              >
                &lt;Picture {num}&gt;
              </button>
            ) : (
              <span className="font-mono text-[10.5px] text-ink-500">off</span>
            )}
            <button
              type="button"
              aria-label={`Remove ${slot.image.filename}`}
              onClick={() => remove(slot.id)}
              className="rounded p-0.5 text-ink-500 transition-colors hover:bg-ink-800 hover:text-danger"
            >
              <X className="size-3" />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        onClick={onAddClick}
        title="Add reference image"
        className="flex h-10 shrink-0 items-center gap-1 rounded-lg border border-dashed border-ink-700 px-2.5 text-[11.5px] text-ink-400 transition-colors hover:border-h3/60 hover:text-ink-200"
      >
        <Plus className="size-3.5" /> Ref
      </button>
    </div>
  );
}
