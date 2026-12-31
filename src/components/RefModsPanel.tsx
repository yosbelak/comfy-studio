import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Database,
  Eye,
  EyeOff,
  FolderOpen,
  GripVertical,
  ImagePlus,
  Layers,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { cn } from '@/lib/cn';
import { activeH3References, activeH3RefMods, refModTagsFor } from '@/lib/pipelines';
import { DEFAULT_MODELS } from '@/lib/presets';
import { cancelAll, loadObjectInfo } from '@/services/generation';
import {
  buildRefModFromFiles,
  buildRefModsFromDatasets,
  DEFAULT_DATASETS_DIR,
  markRefModUsed,
  refreshRefModLibrary,
  refModThumbUrl,
  setRefModCoverFromImage,
  toggleFavoriteRefMod,
  useRefModLibrary,
  type RefModLibraryItem,
} from '@/services/refmods';
import { useRuntime, useStudio } from '@/store/studio';
import type { H3RefModSlot } from '@/types/comfy';
import { droppedFiles, isH3File, useCombo, usePasteFiles } from './hooks';
import { H3RefModRefineBanner } from './RefModConflict';
import { Button, FieldLabel, IconButton, ModelPicker, Section, Segmented, SliderField, Toggle } from './ui/primitives';

/** Insert a RefMod tag (`<Video N>` or `<Picture N>`) cleanly at the end of the positive prompt. */
export function insertRefModTag(tag: string): void {
  const st = useStudio.getState();
  const cur = st.positive;
  const next = cur.trim() ? `${cur.trimEnd()} ${tag}` : tag;
  st.setPrompt('positive', next);
  useRuntime.getState().notify('info', `Inserted ${tag}`);
}

/**
 * Select a RefMod for H3 Image (and auto-switch engine to H3).
 * Defaults to single-select (replaces the active RefMod so only 1 is active; clicking the sole active card deselects it).
 * Pass `{ stack: true }` (corner `+` button, Stack mode, or Ctrl/Shift+click) to add/toggle alongside other RefMods.
 */
export function useRefModInH3(item: Pick<RefModLibraryItem, 'name' | 'kind'>, opts?: { stack?: boolean }): void {
  const st = useStudio.getState();
  const label = item.name.split('/').pop() ?? item.name;
  if (opts?.stack) {
    const existing = (st.h3.refMods ?? []).find((m) => m.name === item.name);
    if (existing) {
      st.removeH3RefMod(existing.id);
      return;
    }
    if ((st.h3.refMods ?? []).length >= 8) {
      useRuntime.getState().notify('error', 'Maximum of 8 RefMods in the stack.');
      return;
    }
    st.addH3RefMod(item.name, { kind: item.kind });
    markRefModUsed(item.name);
    if (st.profile !== 'h3') st.setProfile('h3');
    const total = (useStudio.getState().h3.refMods ?? []).length;
    useRuntime.getState().notify('info', total > 1 ? `Stacked "${label}" (${total} active)` : `Selected RefMod "${label}" for H3 Image`);
    return;
  }

  const before = st.h3.refMods ?? [];
  const wasSole = before.length === 1 && before[0].name === item.name;
  st.selectH3RefMod(item.name, { kind: item.kind });
  if (!wasSole) {
    markRefModUsed(item.name);
    if (st.profile !== 'h3') st.setProfile('h3');
    useRuntime.getState().notify('info', `Selected RefMod "${label}" for H3 Image`);
  }
}

function fmtTokens(tokens: number): string {
  if (!tokens) return '';
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k tok` : `${tokens} tok`;
}

/** Character thumbnail for a RefMod or AI-Toolkit dataset with clean monogram fallback. */
export function RefModThumb({
  name,
  source = 'refmod',
  datasetsDir,
  size = 280,
  className,
}: {
  name: string;
  source?: 'refmod' | 'dataset';
  datasetsDir?: string;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const rev = useRefModLibrary((s) => (source === 'refmod' ? s.coverEpoch[name] : undefined));
  const src = refModThumbUrl(name, source, datasetsDir, size, rev);
  useEffect(() => setFailed(false), [src]);
  const display = name.split('/').pop() ?? name;

  if (failed) {
    return (
      <div className={cn('flex items-center justify-center bg-ink-900 text-h3/70', className)}>
        <User className="size-1/3 min-h-4 min-w-4" />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={display}
      draggable={false}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={cn('select-none bg-ink-950 object-cover object-top', className)}
    />
  );
}

const RETENTION_PRESETS: [number, string][] = [
  [1.0, 'Full'],
  [0.85, 'Balanced'],
  [0.7, 'Partial'],
  [0.4, 'Attribute'],
  [0.15, 'Weak'],
];

/** Active RefMod stack with drag-to-reorder, strength, copies, retention, and optional Bind Tags toggle. */
export function H3RefModStack({ compact = false }: { compact?: boolean }) {
  const mods = useStudio((s) => s.h3.refMods ?? []);
  const photoRefs = useStudio((s) => s.h3.references ?? []);
  const retention = useStudio((s) => s.h3.refModRetention ?? 1.0);
  const bindTags = useStudio((s) => Boolean(s.h3.refModBindTags));
  const updateH3 = useStudio((s) => s.updateH3);
  const reorder = useStudio((s) => s.reorderH3RefMods);
  const clear = useStudio((s) => s.clearH3RefMods);
  const datasetsDir = useRefModLibrary((s) => s.datasetsDir);

  const activePhotoCount = useMemo(() => activeH3References(photoRefs).length, [photoRefs]);
  const activeMods = useMemo(() => activeH3RefMods(mods), [mods]);
  const tagsMap = useMemo(() => refModTagsFor(mods, activePhotoCount), [mods, activePhotoCount]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  if (mods.length === 0) return null;

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = mods.findIndex((m) => m.id === e.active.id);
    const to = mods.findIndex((m) => m.id === e.over!.id);
    if (from >= 0 && to >= 0) reorder(from, to);
  };

  const bindBlockedByPhotos = bindTags && activePhotoCount > 0;

  return (
    <div className="space-y-2.5">
      <H3RefModRefineBanner />
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] font-semibold text-h3">
          Active Stack ({activeMods.length}/{mods.length})
        </span>
        <button
          type="button"
          onClick={clear}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-ink-400 hover:bg-white/[0.06] hover:text-danger"
        >
          <Trash2 className="size-3" /> Clear
        </button>
      </div>

      <div className="space-y-1.5">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={mods.map((m) => m.id)} strategy={verticalListSortingStrategy}>
            {mods.map((slot) => (
              <RefModSlotRow
                key={slot.id}
                slot={slot}
                tag={bindTags && activePhotoCount === 0 ? tagsMap.get(slot.id) : undefined}
                datasetsDir={datasetsDir}
                compact={compact}
              />
            ))}
          </SortableContext>
        </DndContext>
      </div>

      <div className="space-y-2.5 rounded-lg border border-white/[0.06] bg-ink-950/60 p-2.5">
        <div>
          <SliderField
            label="Master retention"
            value={retention}
            onChange={(refModRetention) => updateH3({ refModRetention })}
            min={0.05}
            max={1}
            step={0.05}
            accent="var(--color-h3)"
          />
          <div className="mt-1 flex flex-wrap gap-2 text-[10.5px]">
            {RETENTION_PRESETS.map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => updateH3({ refModRetention: val })}
                className={cn(
                  'underline-offset-2 hover:underline',
                  Math.abs(retention - val) < 0.01 ? 'font-medium text-h3' : 'text-ink-500 hover:text-ink-300',
                )}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1 border-t border-white/[0.06] pt-2">
          <div className="flex items-center justify-between gap-2">
            <Toggle
              checked={bindTags}
              onChange={(refModBindTags) => updateH3({ refModBindTags })}
              label="Bind prompt tags (<Video N>)"
            />
            {activeMods.length >= 2 && !bindTags && (
              <span className="shrink-0 rounded bg-h3/15 px-1.5 py-0.5 font-mono text-[9.5px] text-h3">2+ chars</span>
            )}
          </div>
          <p className="text-[10.5px] leading-snug text-ink-500">
            {bindBlockedByPhotos
              ? 'Raw photo refs are also loaded, so RefMods run in Direct Apply mode alongside <Picture N>.'
              : bindTags
                ? 'Presents RefMods to Qwen3-VL with <Video N> tags so multi-character prompts bind cleanly (and Expand uses them).'
                : 'Fast Direct Apply (~0.1 s load, zero VAE decode). Enable Bind tags for 2+ character scenes.'}
          </p>
        </div>
      </div>
    </div>
  );
}

function RefModSlotRow({
  slot,
  tag,
  datasetsDir,
  compact,
}: {
  slot: H3RefModSlot;
  tag?: string;
  datasetsDir: string;
  compact?: boolean;
}) {
  const update = useStudio((s) => s.updateH3RefMod);
  const toggle = useStudio((s) => s.toggleH3RefMod);
  const remove = useStudio((s) => s.removeH3RefMod);
  const history = useStudio((s) => s.history);
  const selectedId = useRuntime((s) => s.selectedId);
  const selectedImageIdx = useRuntime((s) => s.selectedImageIdx);
  const shown = history.find((h) => h.id === selectedId) ?? history[0];
  const canvasImg = shown?.images[Math.min(selectedImageIdx, Math.max(0, (shown?.images.length ?? 1) - 1))] ?? shown?.images[0];
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: slot.id });
  const display = slot.name.split('/').pop() ?? slot.name;

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'rounded-lg border bg-ink-900/75 p-2 transition-opacity',
        isDragging ? 'z-10 border-h3/60 shadow-xl' : 'border-white/[0.07]',
        !slot.enabled && 'opacity-45',
      )}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label="Drag to reorder RefMod"
          className="cursor-grab touch-none rounded p-0.5 text-ink-500 hover:text-ink-300 active:cursor-grabbing"
        >
          <GripVertical className="size-3.5" />
        </button>
        <RefModThumb name={slot.name} source="refmod" datasetsDir={datasetsDir} size={128} className="size-9 shrink-0 rounded-md" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {tag && (
              <button
                type="button"
                onClick={() => insertRefModTag(tag)}
                title={`Click to insert ${tag} into prompt`}
                className="shrink-0 font-mono text-[10.5px] font-semibold text-h3 hover:underline"
              >
                {tag}
              </button>
            )}
            <span className="truncate text-[12px] font-medium text-ink-100" title={slot.name}>
              {display}
            </span>
          </div>
          {!compact && (
            <input
              value={slot.label ?? ''}
              onChange={(e) => update(slot.id, { label: e.target.value })}
              placeholder="Prompt name / role…"
              aria-label={`Label for RefMod ${display}`}
              className="mt-0.5 w-full bg-transparent text-[11px] text-ink-400 outline-none placeholder:text-ink-600 focus:text-ink-200"
            />
          )}
        </div>
        <div className="flex shrink-0 items-center">
          {canvasImg && (
            <IconButton
              label="Set current canvas image as cover thumbnail"
              onClick={() => void setRefModCoverFromImage(slot.name, canvasImg)}
              className="size-6 hover:text-h3"
            >
              <Camera className="size-3" />
            </IconButton>
          )}
          <IconButton label={slot.enabled ? 'Bypass' : 'Enable'} onClick={() => toggle(slot.id)} className="size-6">
            {slot.enabled ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
          </IconButton>
          <IconButton label="Remove RefMod" onClick={() => remove(slot.id)} className="size-6 hover:text-danger">
            <X className="size-3" />
          </IconButton>
        </div>
      </div>

      <div className="mt-2 grid grid-cols-[1fr_auto] items-end gap-2 pl-5">
        <SliderField
          label="Strength"
          value={slot.strength}
          onChange={(strength) => update(slot.id, { strength })}
          min={0.05}
          max={1}
          step={0.05}
          accent="var(--color-h3)"
          disabled={!slot.enabled}
        />
        <div className="flex flex-col items-end">
          <span className="mb-1 text-[10.5px] text-ink-500">Copies</span>
          <div className="flex items-center gap-1">
            {[1, 2, 3].map((c) => (
              <button
                key={c}
                type="button"
                disabled={!slot.enabled}
                onClick={() => update(slot.id, { copies: c })}
                className={cn(
                  'h-6 w-6 rounded border font-mono text-[10px] transition-colors disabled:opacity-40',
                  (slot.copies ?? 1) === c ? 'border-h3/60 bg-h3/18 text-h3' : 'border-white/10 text-ink-400 hover:border-white/25 hover:text-ink-200',
                )}
              >
                {c}×
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Compact Settings card shown inside H3 Settings ONLY (hidden when Krea 2 is selected). */
export function H3RefModsSettingsSection({ onOpenRefMods }: { onOpenRefMods?: () => void }) {
  const profile = useStudio((s) => s.profile);
  const mods = useStudio((s) => s.h3.refMods ?? []);
  const activeCount = useMemo(() => activeH3RefMods(mods).length, [mods]);
  const libCount = useRefModLibrary((s) => s.refmods.length);

  useEffect(() => {
    if (profile === 'h3' && libCount === 0) void refreshRefModLibrary();
  }, [profile, libCount]);

  if (profile !== 'h3') return null;

  return (
    <Section
      title="RefMods"
      defaultOpen={mods.length > 0}
      autoOpen={mods.length > 0}
      summary={
        <span className={cn('font-mono text-[10.5px]', activeCount > 0 ? 'text-h3' : 'text-ink-500')}>
          {activeCount > 0 ? `${activeCount} active` : libCount > 0 ? `${libCount} saved` : 'none'}
        </span>
      }
      right={
        onOpenRefMods && (
          <Button size="sm" variant="ghost" onClick={onOpenRefMods} className="h-6 px-2 text-[11.5px] text-h3 hover:text-h3">
            <Layers className="size-3" /> Browse / Create
          </Button>
        )
      }
    >
      <div className="space-y-2.5">
        <H3RefModStack compact />
        {mods.length === 0 && (
          <button
            type="button"
            onClick={onOpenRefMods}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-white/10 py-2.5 text-[11.5px] text-ink-400 transition-colors hover:border-h3/50 hover:text-ink-200"
          >
            <Layers className="size-3.5 text-h3" />
            <span>{libCount > 0 ? `Browse ${libCount} saved RefMods or build from datasets` : 'Open RefMods library & creator'}</span>
          </button>
        )}
      </div>
    </Section>
  );
}

/** Dedicated left-rail RefMods panel: Library + Active Stack + AI-Toolkit Dataset / Photo Creator. */
export function RefModsPanel() {
  const profile = useStudio((s) => s.profile);
  const setProfile = useStudio((s) => s.setProfile);
  const activeSlots = useStudio((s) => s.h3.refMods ?? []);
  const info = useRuntime((s) => s.objectInfo);
  const offline = useRuntime((s) => s.connection !== 'open');
  const lib = useRefModLibrary();

  const [tab, setTab] = useState<'library' | 'create'>('library');
  const [multiStack, setMultiStack] = useState(false);
  const [tuneOpen, setTuneOpen] = useState(false);
  const [favOnly, setFavOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'alpha' | 'recent' | 'newest'>('alpha');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const clearH3RefMods = useStudio((s) => s.clearH3RefMods);
  const history = useStudio((s) => s.history);
  const selectedId = useRuntime((s) => s.selectedId);
  const selectedImageIdx = useRuntime((s) => s.selectedImageIdx);
  const shown = history.find((h) => h.id === selectedId) ?? history[0];
  const canvasImg = shown?.images[Math.min(selectedImageIdx, Math.max(0, (shown?.images.length ?? 1) - 1))] ?? shown?.images[0];

  const hasRefModNodes = !info || Boolean(info.MiniMaxH3RefModsLoader && info.MiniMaxH3RefModApply);

  useEffect(() => {
    void refreshRefModLibrary();
  }, []);

  const doRefresh = async () => {
    setRefreshing(true);
    await Promise.all([loadObjectInfo(true), refreshRefModLibrary()]);
    setRefreshing(false);
  };

  const activeNames = useMemo(() => new Set(activeSlots.map((m) => m.name)), [activeSlots]);
  const favSet = useMemo(() => new Set(lib.favorites), [lib.favorites]);
  const missingCount = useMemo(() => lib.datasets.filter((d) => !d.built).length, [lib.datasets]);

  const filteredMods = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = lib.refmods.filter((m) => m.kind !== 'audio');
    if (favOnly) list = list.filter((m) => favSet.has(m.name));
    if (q) {
      list = list.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.description.toLowerCase().includes(q) ||
          m.concept.toLowerCase().includes(q),
      );
    }
    if (sortBy === 'recent') {
      list = [...list].sort((a, b) => (lib.recentUsed[b.name] ?? 0) - (lib.recentUsed[a.name] ?? 0) || a.name.localeCompare(b.name));
    } else if (sortBy === 'newest') {
      list = [...list].sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0) || a.name.localeCompare(b.name));
    }
    return list;
  }, [lib.refmods, lib.recentUsed, favOnly, favSet, sortBy, query]);

  return (
    <div className="flex flex-col">
      {/* Sub-navigation: Library vs Create from Datasets */}
      <div className="border-b border-white/[0.06] px-4 py-3">
        <Segmented<'library' | 'create'>
          className="w-full"
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'library', label: `Library (${lib.refmods.filter((m) => m.kind !== 'audio').length})` },
            {
              value: 'create',
              label: missingCount > 0 ? `Create · ${missingCount} new` : 'Create',
            },
          ]}
        />

        {!hasRefModNodes && (
          <p className="mt-2.5 rounded-lg border border-danger/40 bg-danger/10 px-2.5 py-2 text-[11px] text-danger">
            ComfyUI-MiniMaxH3Mod nodes not detected on the server.
          </p>
        )}

        {profile !== 'h3' && tab === 'library' && (
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-k2/35 bg-k2/10 px-2.5 py-2 text-[11px] text-k2">
            <span>RefMods run on H3 Image. Picking one switches to H3.</span>
            <button
              type="button"
              onClick={() => setProfile('h3')}
              className="shrink-0 rounded-md border border-h3/50 bg-h3/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-h3 hover:bg-h3/30"
            >
              Use H3
            </button>
          </div>
        )}
      </div>

      {tab === 'library' ? (
        <div className="space-y-3 px-4 py-3">
          {/* Compact sticky Active Bar so picking a character never jumps the 100+ card grid down */}
          <div className="sticky top-0 z-10 -mx-4 border-b border-white/[0.06] bg-[rgb(16_16_19/0.96)] px-4 pb-2.5 pt-0.5 backdrop-blur">
            <div className="flex min-h-8 items-center justify-between gap-2">
              {activeSlots.length > 0 ? (
                <>
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <div className="flex -space-x-1.5">
                      {activeSlots.slice(0, 3).map((m) => (
                        <RefModThumb key={m.id} name={m.name} source="refmod" datasetsDir={lib.datasetsDir} size={64} className="size-6 rounded-full ring-1 ring-ink-900" />
                      ))}
                    </div>
                    <span className="truncate text-[11.5px] font-medium text-h3">
                      {activeSlots.length === 1
                        ? activeSlots[0].label?.trim() || activeSlots[0].name.split('/').pop()
                        : `${activeSlots.length} stacked`}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setTuneOpen((v) => !v)}
                      aria-expanded={tuneOpen}
                      className={cn(
                        'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] font-medium transition-colors',
                        tuneOpen ? 'border-h3/55 bg-h3/18 text-h3' : 'border-white/10 text-ink-300 hover:border-white/25 hover:text-ink-100',
                      )}
                    >
                      <SlidersHorizontal className="size-3" />
                      Tune
                      {tuneOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
                    </button>
                    <IconButton label="Clear active RefMods" onClick={() => (clearH3RefMods(), setTuneOpen(false))} className="size-6 hover:text-danger">
                      <X className="size-3" />
                    </IconButton>
                  </div>
                </>
              ) : (
                <span className="text-[11px] text-ink-500">Pick a character below · auto-switches to H3</span>
              )}
            </div>

            {activeSlots.length > 0 && !tuneOpen && <H3RefModRefineBanner className="mt-2" />}

            {activeSlots.length > 0 && tuneOpen && (
              <div className="mt-2.5 max-h-[50dvh] overflow-y-auto border-t border-white/[0.06] pt-2.5 pr-0.5">
                <H3RefModStack />
              </div>
            )}
          </div>

          {/* Search + Favorites / Sort / Single-Stack mode + Refresh */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-500" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={`Search ${lib.refmods.length || ''} RefMods…`}
                  aria-label="Search RefMods"
                  className="h-8 w-full rounded-lg border border-ink-700 bg-ink-950 pl-8 pr-7 text-[12px] text-ink-100 outline-none placeholder:text-ink-500 focus:border-h3/60"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-200"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                aria-pressed={favOnly}
                title={favOnly ? 'Showing favorites only' : 'Filter favorite RefMods'}
                onClick={() => setFavOnly((v) => !v)}
                className={cn(
                  'inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors',
                  favOnly ? 'border-amber-400/60 bg-amber-400/15 text-amber-300' : 'border-ink-700 text-ink-400 hover:border-ink-500 hover:text-ink-200',
                )}
              >
                <Star className={cn('size-3.5', favOnly && 'fill-current')} />
                {lib.favorites.length > 0 && <span className="font-mono text-[10px]">{lib.favorites.length}</span>}
              </button>
              <IconButton label="Refresh RefMods list" onClick={() => void doRefresh()} disabled={refreshing || offline}>
                <RefreshCw className={cn('size-3.5', (refreshing || lib.loading) && 'animate-spin')} />
              </IconButton>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <Segmented<'alpha' | 'recent' | 'newest'>
                size="sm"
                value={sortBy}
                onChange={setSortBy}
                options={[
                  { value: 'alpha', label: 'A–Z' },
                  { value: 'recent', label: 'Recent' },
                  { value: 'newest', label: 'Newest' },
                ]}
              />
              <Segmented<'single' | 'stack'>
                size="sm"
                value={multiStack ? 'stack' : 'single'}
                onChange={(v) => setMultiStack(v === 'stack')}
                options={[
                  { value: 'single', label: '1' },
                  { value: 'stack', label: 'Stack' },
                ]}
              />
            </div>
          </div>

          {!lib.studioRoutesAvailable && lib.refmods.length > 0 && (
            <p className="text-[10.5px] leading-snug text-ink-500">
              Restart ComfyUI once to enable character face thumbnails &amp; AI-Toolkit dataset scanning.
            </p>
          )}

          {filteredMods.length === 0 ? (
            <div className="rounded-xl border border-dashed border-ink-700 bg-ink-950/40 px-4 py-8 text-center text-[12px] text-ink-500">
              {lib.loading
                ? 'Scanning models/refmods/…'
                : favOnly
                  ? 'No favorite RefMods yet — click the star on any character card.'
                  : query
                    ? 'No RefMods match that search.'
                    : 'No RefMods found in models/refmods/.'}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {filteredMods.map((item) => {
                const isOn = activeNames.has(item.name);
                const isFav = favSet.has(item.name);
                const display = item.name.split('/').pop() ?? item.name;
                return (
                  <div
                    key={item.name}
                    className={cn(
                      'group relative overflow-hidden rounded-xl border transition-all',
                      isOn
                        ? 'border-h3 bg-h3/12 ring-1 ring-h3/40'
                        : 'border-white/[0.08] bg-ink-950/70 hover:border-h3/45 hover:bg-ink-900/90',
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={isOn}
                      onClick={(e) => useRefModInH3(item, { stack: multiStack || e.ctrlKey || e.metaKey || e.shiftKey })}
                      title={`${item.name}${item.tokens ? ` · ${item.tokens.toLocaleString()} tokens` : ''}${item.pool ? ` · ${item.pool}` : ''}`}
                      className="flex w-full flex-col text-left focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      <div className="relative aspect-[4/5] w-full overflow-hidden bg-ink-950">
                        <RefModThumb name={item.name} source="refmod" datasetsDir={lib.datasetsDir} size={280} className="size-full transition-transform duration-200 group-hover:scale-[1.03]" />
                        {item.tokens > 0 && (
                          <span className="absolute bottom-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9.5px] text-ink-200">
                            {fmtTokens(item.tokens)}
                            {item.frames > 0 ? ` · ${item.frames}f` : ''}
                          </span>
                        )}
                      </div>
                      <div className="px-2 py-1.5">
                        <span className={cn('block truncate text-[11.5px] font-medium', isOn ? 'text-h3' : 'text-ink-100')}>
                          {display}
                        </span>
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={isFav ? `Unstar ${display}` : `Favorite ${display}`}
                      title={isFav ? 'Remove from favorites' : 'Favorite RefMod'}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleFavoriteRefMod(item.name);
                      }}
                      className={cn(
                        'absolute left-1.5 top-1.5 flex size-6 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                        isFav
                          ? 'border-amber-400/70 bg-black/75 text-amber-300'
                          : 'border-white/20 bg-black/65 text-white/75 opacity-0 hover:text-amber-300 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100',
                      )}
                    >
                      <Star className={cn('size-3', isFav && 'fill-current')} />
                    </button>
                    {!item.hasThumb && canvasImg && (
                      <button
                        type="button"
                        aria-label={`Set canvas image as cover for ${display}`}
                        title="Use current canvas image as cover thumbnail"
                        onClick={(e) => {
                          e.stopPropagation();
                          void setRefModCoverFromImage(item.name, canvasImg);
                        }}
                        className="absolute bottom-9 right-1.5 flex size-6 items-center justify-center rounded-full border border-white/25 bg-black/75 text-white/85 opacity-0 transition-opacity hover:border-h3 hover:text-h3 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                      >
                        <Camera className="size-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={isOn ? `Remove ${display} from active RefMods` : `Add ${display} to RefMod stack`}
                      title={isOn ? 'Remove from active RefMods' : activeSlots.length > 0 ? 'Add to stack (keep current)' : 'Select RefMod'}
                      onClick={(e) => {
                        e.stopPropagation();
                        useRefModInH3(item, { stack: true });
                      }}
                      className={cn(
                        'absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full border text-xs transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                        isOn
                          ? 'border-h3 bg-h3 text-ink-950 hover:brightness-110'
                          : 'border-white/25 bg-black/70 text-white/85 opacity-0 hover:border-h3 hover:bg-h3 hover:text-ink-950 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100',
                      )}
                    >
                      {isOn ? <Check className="size-3.5 stroke-[2.5]" /> : <Plus className="size-3.5" />}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <CreateRefModView />
      )}
    </div>
  );
}

function CreateRefModView() {
  const lib = useRefModLibrary();
  const h3 = useStudio((s) => s.h3);
  const updateH3 = useStudio((s) => s.updateH3);
  const offline = useRuntime((s) => s.connection !== 'open');
  const notify = useRuntime((s) => s.notify);
  const vaes = useCombo('VAELoader', 'vae_name');

  const [sourceMode, setSourceMode] = useState<'datasets' | 'upload'>('datasets');
  const [dsInput, setDsInput] = useState(lib.datasetsDir || DEFAULT_DATASETS_DIR);
  const [dsFilter, setDsFilter] = useState<'missing' | 'all' | 'built'>(() =>
    lib.datasets.some((d) => !d.built) ? 'missing' : 'all',
  );
  const [dsQuery, setDsQuery] = useState('');

  // Upload Photos state
  const [customName, setCustomName] = useState('');
  const [customDesc, setCustomDesc] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDsInput(lib.datasetsDir || DEFAULT_DATASETS_DIR);
  }, [lib.datasetsDir]);

  // Auto-switch from Missing to All when all missing datasets finish building
  const missingDatasets = useMemo(() => lib.datasets.filter((d) => !d.built), [lib.datasets]);
  const builtDatasets = useMemo(() => lib.datasets.filter((d) => d.built), [lib.datasets]);

  const visibleDatasets = useMemo(() => {
    const base = dsFilter === 'missing' ? missingDatasets : dsFilter === 'built' ? builtDatasets : lib.datasets;
    const q = dsQuery.trim().toLowerCase();
    return q ? base.filter((d) => d.name.toLowerCase().includes(q)) : base;
  }, [dsFilter, missingDatasets, builtDatasets, lib.datasets, dsQuery]);

  const addLocalFiles = (incoming: FileList | File[] | null) => {
    const imgs = [...(incoming ?? [])].filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    setFiles((prev) => {
      const seen = new Set(prev.map((x) => `${x.name}:${x.size}`));
      const merged = [...prev, ...imgs.filter((x) => !seen.has(`${x.name}:${x.size}`))];
      return merged;
    });
  };

  usePasteFiles((pasted) => {
    if (sourceMode === 'upload') addLocalFiles(pasted);
  });

  const drop = {
    onDragOver: (e: DragEvent) => (e.preventDefault(), setOver(true)),
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => (
      e.preventDefault(),
      setOver(false),
      void droppedFiles(e.dataTransfer).then(addLocalFiles, (err: Error) => notify('error', err.message))
    ),
  };

  const busy = !!lib.building;

  return (
    <div className="space-y-3.5 px-4 py-3.5">
      <Segmented<'datasets' | 'upload'>
        className="w-full"
        size="sm"
        value={sourceMode}
        onChange={setSourceMode}
        options={[
          { value: 'datasets', label: 'AI-Toolkit Datasets' },
          { value: 'upload', label: 'Upload Photos' },
        ]}
      />

      {lib.building && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-h3/45 bg-h3/12 px-3 py-2.5 text-[11.5px]">
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-h3">
              Building {Math.min(lib.building.done + 1, lib.building.total)}/{lib.building.total}: {lib.building.current}
            </p>
            <p className="text-[10.5px] text-ink-400">Staging &amp; encoding into models/refmods/…</p>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void cancelAll()}>
            <Square className="size-3 fill-current" /> Stop
          </Button>
        </div>
      )}

      {sourceMode === 'datasets' ? (
        <div className="space-y-3">
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              const next = dsInput.trim();
              lib.set({ datasetsDir: next });
              void refreshRefModLibrary(next);
            }}
          >
            <input
              value={dsInput}
              onChange={(e) => setDsInput(e.target.value)}
              placeholder={DEFAULT_DATASETS_DIR}
              spellCheck={false}
              aria-label="AI-Toolkit datasets folder"
              className="h-8 min-w-0 flex-1 rounded-lg border border-ink-700 bg-ink-950 px-2.5 font-mono text-[11px] text-ink-100 outline-none focus:border-h3/60"
            />
            <Button type="submit" size="sm" variant="outline" disabled={lib.loading || offline}>
              <RefreshCw className={cn('size-3', lib.loading && 'animate-spin')} /> Scan
            </Button>
          </form>

          {!lib.studioRoutesAvailable ? (
            <div className="rounded-xl border border-amber-400/35 bg-amber-400/10 p-3 text-[11.5px] leading-snug text-amber-200">
              Restart ComfyUI once to activate the <code className="font-mono">/studio/refmods</code> backend route for live AI-Toolkit dataset scanning and one-click builds. (You can still use <strong>Upload Photos</strong> right now.)
            </div>
          ) : !lib.datasetsExists ? (
            <div className="rounded-xl border border-ink-700 bg-ink-950/60 p-3 text-[11.5px] text-ink-400">
              Folder not found on server: <code className="font-mono text-ink-200">{lib.datasetsDir}</code>. Enter your AI-Toolkit datasets path above and click Scan.
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <Segmented<'missing' | 'all' | 'built'>
                  size="sm"
                  value={dsFilter}
                  onChange={setDsFilter}
                  options={[
                    { value: 'missing', label: `Missing (${missingDatasets.length})` },
                    { value: 'all', label: `All (${lib.datasets.length})` },
                    { value: 'built', label: `Built (${builtDatasets.length})` },
                  ]}
                />
              </div>

              {missingDatasets.length > 0 && (
                <button
                  type="button"
                  disabled={busy || offline}
                  onClick={() => void buildRefModsFromDatasets(missingDatasets.map((d) => d.name))}
                  className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-xl bg-h3 px-3 text-[12.5px] font-semibold text-ink-950 shadow-sm transition-all hover:brightness-110 disabled:pointer-events-none disabled:opacity-40"
                >
                  <Sparkles className="size-3.5" />
                  Build All Missing ({missingDatasets.length})
                </button>
              )}

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-500" />
                <input
                  value={dsQuery}
                  onChange={(e) => setDsQuery(e.target.value)}
                  placeholder="Filter AI-Toolkit datasets…"
                  aria-label="Filter datasets"
                  className="h-8 w-full rounded-lg border border-ink-700 bg-ink-950 pl-8 pr-7 text-[12px] text-ink-100 outline-none placeholder:text-ink-500 focus:border-h3/60"
                />
                {dsQuery && (
                  <button
                    type="button"
                    aria-label="Clear filter"
                    onClick={() => setDsQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-200"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              {visibleDatasets.length === 0 ? (
                <div className="rounded-xl border border-dashed border-ink-700 bg-ink-950/40 px-4 py-6 text-center text-[12px] text-ink-500">
                  {dsFilter === 'missing' ? 'Every AI-Toolkit dataset already has a RefMod built!' : 'No matching datasets.'}
                </div>
              ) : (
                <div className="max-h-80 space-y-1.5 overflow-y-auto pr-0.5">
                  {visibleDatasets.map((ds) => (
                    <div
                      key={ds.name}
                      className="flex items-center gap-2.5 rounded-xl border border-white/[0.07] bg-ink-950/70 p-2 transition-colors hover:border-white/15"
                    >
                      <RefModThumb name={ds.name} source="dataset" datasetsDir={lib.datasetsDir} size={128} className="size-10 shrink-0 rounded-lg" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[12px] font-medium text-ink-100" title={ds.name}>
                            {ds.name}
                          </span>
                          <span
                            className={cn(
                              'shrink-0 rounded px-1.5 py-px font-mono text-[9.5px]',
                              ds.built ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300',
                            )}
                          >
                            {ds.built ? 'Built' : 'Missing'}
                          </span>
                        </div>
                        <span className="font-mono text-[10.5px] text-ink-500">{ds.imageCount} photos</span>
                      </div>
                      <Button
                        size="sm"
                        variant={ds.built ? 'ghost' : 'primary'}
                        disabled={busy || offline}
                        onClick={() => void buildRefModsFromDatasets([ds.name])}
                        className="shrink-0"
                      >
                        <Database className="size-3" /> {ds.built ? 'Rebuild' : 'Build'}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div>
            <FieldLabel>RefMod name</FieldLabel>
            <input
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="e.g. wonyoung"
              className="h-8 w-full rounded-lg border border-ink-700 bg-ink-950 px-2.5 text-[12.5px] text-ink-100 outline-none placeholder:text-ink-500 focus:border-h3/60"
            />
          </div>

          <div {...drop} className={cn('rounded-xl border border-dashed p-3 transition-colors', over ? 'border-h3 bg-h3/10' : 'border-ink-700 bg-ink-950/40')}>
            {files.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11.5px] text-ink-300">
                  <span>{files.length} photo{files.length === 1 ? '' : 's'} queued</span>
                  <button type="button" onClick={() => setFiles([])} className="text-ink-500 hover:text-danger">
                    Clear
                  </button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {files.slice(0, 6).map((f) => (
                    <span key={`${f.name}-${f.size}`} className="max-w-32 truncate rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-ink-300">
                      {f.name}
                    </span>
                  ))}
                  {files.length > 6 && <span className="font-mono text-[10px] text-ink-500">+{files.length - 6} more</span>}
                </div>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      fileRef.current!.webkitdirectory = false;
                      fileRef.current!.click();
                    }}
                  >
                    <ImagePlus className="size-3" /> Add photos
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      fileRef.current!.webkitdirectory = true;
                      fileRef.current!.click();
                    }}
                  >
                    <FolderOpen className="size-3" /> Folder
                  </Button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  fileRef.current!.webkitdirectory = false;
                  fileRef.current!.click();
                }}
                className="flex h-24 w-full flex-col items-center justify-center gap-1 text-[12px] text-ink-300 hover:text-ink-100"
              >
                <ImagePlus className="size-5 text-h3" />
                <span>Drop photos, a folder, or Ctrl+V</span>
                <span className="text-[10.5px] text-ink-500">Up to {lib.createMaxItems} curated photos encoded into models/refmods/</span>
              </button>
            )}
          </div>
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => (addLocalFiles(e.target.files), (e.target.value = ''))} />

          <div>
            <FieldLabel hint="optional">Description</FieldLabel>
            <input
              value={customDesc}
              onChange={(e) => setCustomDesc(e.target.value)}
              placeholder={`RefMod dataset ${customName || 'name'}`}
              className="h-8 w-full rounded-lg border border-ink-700 bg-ink-950 px-2.5 text-[12px] text-ink-100 outline-none placeholder:text-ink-500 focus:border-h3/60"
            />
          </div>

          <button
            type="button"
            disabled={busy || offline || !customName.trim() || files.length === 0}
            onClick={async () => {
              const ok = await buildRefModFromFiles(customName, files, customDesc);
              if (ok) {
                setCustomName('');
                setCustomDesc('');
                setFiles([]);
              }
            }}
            className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-xl bg-h3 px-3 text-[12.5px] font-semibold text-ink-950 shadow-sm transition-all hover:brightness-110 disabled:pointer-events-none disabled:opacity-40"
          >
            <Sparkles className="size-3.5" /> Create RefMod ({files.length} photo{files.length === 1 ? '' : 's'})
          </button>
        </div>
      )}

      {/* Extraction Recipe (defaults match existing 98 character RefMods: 24 photos @ 448px Full Reference) */}
      <Section
        title="Extraction recipe"
        defaultOpen={false}
        className="-mx-4 border-b-0 border-t border-white/[0.06]"
        summary={
          <span className="font-mono text-[10.5px] text-ink-400">
            {lib.createMaxItems} img · {lib.createResolution}px · {lib.createMode === 'Full Reference' ? 'Full' : 'Comp'}
          </span>
        }
      >
        <div className="space-y-3">
          <div>
            <FieldLabel>Encoding mode</FieldLabel>
            <Segmented<'Full Reference' | 'Compressed Reference'>
              className="w-full"
              size="sm"
              value={lib.createMode}
              onChange={(createMode) => lib.set({ createMode })}
              options={[
                { value: 'Full Reference', label: 'Full (identity)' },
                { value: 'Compressed Reference', label: 'Compressed' },
              ]}
            />
          </div>
          <SliderField
            label="Max curated photos"
            value={lib.createMaxItems}
            onChange={(v) => lib.set({ createMaxItems: Math.round(v) })}
            min={4}
            max={48}
            step={1}
            accent="var(--color-h3)"
          />
          <SliderField
            label="Short-edge resolution"
            hint="448px default"
            value={lib.createResolution}
            onChange={(v) => lib.set({ createResolution: Math.round(v / 64) * 64 })}
            min={256}
            max={1024}
            step={64}
            format={(v) => `${v} px`}
            accent="var(--color-h3)"
          />
          <SliderField
            label="Token cap"
            hint={lib.createMaxTokens === 0 ? 'unlimited' : `${lib.createMaxTokens}`}
            value={lib.createMaxTokens}
            onChange={(v) => lib.set({ createMaxTokens: Math.round(v / 512) * 512 })}
            min={0}
            max={16384}
            step={512}
            accent="var(--color-h3)"
          />
          <div>
            <FieldLabel>H3 Video VAE</FieldLabel>
            <ModelPicker
              value={h3.videoVae ?? DEFAULT_MODELS.h3.videoVae}
              options={vaes}
              onChange={(videoVae) => updateH3({ videoVae })}
              filter={(n) => isH3File(n) && /video/i.test(n)}
            />
          </div>
        </div>
      </Section>
    </div>
  );
}
